"""``screenshot_page`` - capture the host page as an image the model can see.

Hybrid wrapper around the FE's ``screenshot_page`` primitive
([frontend/src/lib/primitives.ts]). The primitive renders the page with the
bundled html-to-image and returns base64; this handler moves that into the
``_image`` sentinel, so the agent loop sends it to the model as an image
block and not as text.
"""

from __future__ import annotations

from typing import Any

from app.tools.browser import call_browser
from app.tools.registry import ToolCtx, ToolSpec, registry


async def _handler(args: dict[str, Any], ctx: ToolCtx) -> Any:
    retval = await call_browser("screenshot_page", args, ctx, timeout_ms=30_000)
    if isinstance(retval, dict) and isinstance(retval.get("data"), str):
        retval = dict(retval)
        data = retval.pop("data")
        retval["_image"] = {"media_type": retval.get("media_type") or "image/png", "data": data}
    return retval


registry.register(
    ToolSpec(
        name="screenshot_page",
        description=(
            "Capture the page the user is viewing as an image and look at it: the "
            "visible part of the page, or one element chosen by a CSS selector. "
            "Read-only. Use it when what matters is how the page looks and not its "
            "DOM text: text drawn with a custom font, charts, layout.\n"
            "\n"
            "Inputs:\n"
            "  selector (string, optional) - CSS selector; the first match is "
            "captured. Omitted: the visible viewport. Scroll first, or pass a "
            "selector, to capture something below the fold.\n"
            "\n"
            "Returns: {ok: true, url, title, selector, width, height, truncated, "
            "media_type} and the image itself as an image block. The image is at "
            "most 1280 px wide; an element taller than 2400 px is cut off and "
            "`truncated` is true.\n"
            "\n"
            "The image is a re-render of the DOM with the page's own styles and "
            "fonts, not a copy of the screen: cross-origin iframes, video and "
            "WebGL canvases can come out blank. The Voitta widget is left out. It "
            "fails with an error on a page whose Content-Security-Policy refuses "
            "data: images.\n"
            "\n"
            "Only Claude models receive the image; other providers get a note "
            "saying an image was captured."
        ),
        input_schema={
            "type": "object",
            "properties": {
                "selector": {
                    "type": "string",
                    "description": "CSS selector; the first match is captured. Omitted: the visible viewport.",
                },
            },
            "additionalProperties": False,
        },
        side="hybrid",
        global_tool=True,
        handler=_handler,
    )
)
