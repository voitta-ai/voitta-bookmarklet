"""Shared conversion of registry results into text and image content.

Used by the subscription brain's tool bridge (app.services.agent_sdk.bridge)
and by the MCP endpoint's ``vb_call_tool`` (app.services.mcp_registry). The
API-key agent loop (app.agent) does its own conversion but shares
:func:`downsize_for_context`.
"""
from __future__ import annotations

import base64
import json
import logging
from io import BytesIO
from typing import Any

logger = logging.getLogger(__name__)

# Bounding box and quality for the copy of a screenshot the model sees: enough
# to read a layout without spending context on a multi-MB PNG.
_CONTEXT_MAX = (1280, 2400)
_CONTEXT_QUALITY = 75


def downsize_for_context(full_bytes: bytes) -> tuple[bytes, tuple[int, int]]:
    """Shrink a PNG/WebP into the webp the model sees, keeping the aspect
    ratio inside the bounding box. Transparent backgrounds are flattened to
    white so they don't render black. Returns (webp bytes, (width, height))."""
    from PIL import Image

    img = Image.open(BytesIO(full_bytes))
    if img.mode not in ("RGB", "RGBA"):
        img = img.convert("RGBA")
    img.thumbnail(_CONTEXT_MAX, Image.LANCZOS)
    if img.mode == "RGBA":
        bg = Image.new("RGB", img.size, (255, 255, 255))
        bg.paste(img, mask=img.split()[-1])
        img = bg
    buf = BytesIO()
    img.save(buf, format="WEBP", quality=_CONTEXT_QUALITY, method=4)
    retval = (buf.getvalue(), img.size)
    return retval


def _stash_images(refs: list[Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Take each stashed screenshot out of the backend's stash and downsize
    it for the model. Returns (image dicts, one summary per ref). A ref whose
    entry is gone, or whose bytes cannot be read, is reported in its summary
    instead of silently dropped."""
    from app.main import _screenshot_stash_pop

    images: list[dict[str, Any]] = []
    summary: list[dict[str, Any]] = []
    for ref in refs:
        if not isinstance(ref, dict) or not isinstance(ref.get("stash_id"), str):
            continue
        meta = {k: v for k, v in ref.items() if k != "stash_id"}
        entry = _screenshot_stash_pop(ref["stash_id"])
        if entry is None:
            summary.append({**meta, "stash_miss": True})
            continue
        try:
            full_bytes = base64.b64decode(entry["data"])
            webp, dims = downsize_for_context(full_bytes)
        except Exception as exc:
            logger.exception("downsize failed for %s", meta.get("label"))
            summary.append({**meta, "downsize_error": str(exc)})
            continue
        images.append({"data": base64.b64encode(webp).decode("ascii"), "mimeType": "image/webp"})
        summary.append({**meta, "full_bytes": len(full_bytes), "context_webp_bytes": len(webp),
                        "context_dims": list(dims)})
    return (images, summary)


def tool_result_content(payload: Any) -> list[dict[str, Any]]:
    """Convert a registry tool result into MCP content blocks.

    Inline image sentinels (``_image`` / ``_images`` / ``_images_chat_only``)
    become ``image`` blocks. Stashed screenshots (``_images_stash``, from
    ``screenshot_report``) are taken out of the stash and downsized the same
    way the API-key loop does, so the model sees what rendered; the result
    text lists them under ``captured``.
    """
    if not isinstance(payload, dict):
        return [{"type": "text", "text": str(payload)}]

    images: list[dict[str, Any]] = []
    rest = dict(payload)

    single = rest.pop("_image", None)
    if isinstance(single, dict) and isinstance(single.get("data"), str):
        images.append(single)
    for key in ("_images", "_images_chat_only"):
        many = rest.pop(key, None)
        if isinstance(many, list):
            images.extend(i for i in many if isinstance(i, dict) and isinstance(i.get("data"), str))
    stash = rest.pop("_images_stash", None)
    if isinstance(stash, list) and stash:
        stashed, summary = _stash_images(stash)
        images.extend(stashed)
        rest["captured"] = summary

    blocks: list[dict[str, Any]] = [
        {"type": "text", "text": json.dumps(rest, ensure_ascii=False, default=str)}
    ]
    for img in images:
        mime = img.get("media_type") or img.get("mimeType") or "image/png"
        blocks.append({"type": "image", "data": img["data"], "mimeType": mime})
    return blocks
