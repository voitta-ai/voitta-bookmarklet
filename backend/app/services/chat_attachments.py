"""Non-image chat attachments for the API-provider chat path.

Images become inline image blocks elsewhere (``chainlit_app``). Every other
attachment is stored as a ``python_storage`` snapshot (kind ``chat_upload``),
so ``list_data`` lists it and scripts open it with ``ctx.file(handle)``, and
the model gets a text block describing it:

* text files (``.md``, ``.txt``, ``.csv``, ``.json``, ...): their contents;
* PDFs: the text ``pypdf`` extracts;
* zips: the member list (nothing is extracted);
* anything else: name, type and size only.

Inline text stops at ``INLINE_CHAR_LIMIT`` per file; the note says where the
full file is. The eval API passes ``store=False``: its runs must not write to
the operator's workspace, so files are described but not stored.
"""

from __future__ import annotations

import logging
import tempfile
import zipfile
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

# About 25K tokens per file.
INLINE_CHAR_LIMIT = 100_000
ZIP_LIST_LIMIT = 200

_TEXT_SUFFIXES = {
    ".md", ".markdown", ".txt", ".text", ".csv", ".tsv", ".json", ".jsonl",
    ".yaml", ".yml", ".xml", ".html", ".htm", ".log", ".ini", ".toml",
}


def _kind(name: str, mime: str) -> str:
    suffix = Path(name).suffix.lower()
    if mime == "application/pdf" or suffix == ".pdf":
        retval = "pdf"
    elif mime in ("application/zip", "application/x-zip-compressed") or suffix == ".zip":
        retval = "zip"
    elif mime.startswith("text/") or suffix in _TEXT_SUFFIXES or mime == "application/json":
        retval = "text"
    else:
        retval = "other"
    return retval


def _pdf_text(path: Path) -> str:
    from pypdf import PdfReader

    reader = PdfReader(str(path))
    parts: list[str] = []
    total = 0
    for i, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        parts.append(f"[page {i}]\n{text}")
        total += len(text)
        if total > INLINE_CHAR_LIMIT:
            break
    retval = "\n\n".join(parts)
    return retval


def _zip_listing(path: Path) -> str:
    with zipfile.ZipFile(path) as zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
    lines = [f"{i.filename} ({i.file_size} bytes)" for i in infos[:ZIP_LIST_LIMIT]]
    if len(infos) > ZIP_LIST_LIMIT:
        lines.append(f"... and {len(infos) - ZIP_LIST_LIMIT} more files")
    retval = f"{len(infos)} files:\n" + "\n".join(lines)
    return retval


def _store(src: Path, name: str, mime: str) -> dict[str, Any]:
    from app.services import python_storage

    retval = python_storage.put_file(
        src_path=src,
        original_name=name,
        kind="chat_upload",
        move=False,
        meta={"origin": python_storage.make_origin(source="chat_upload", extra={"mime_type": mime})},
    )
    return retval


def _describe(el: Any, store: bool) -> dict[str, Any] | None:
    """One attachment -> a text block, or None if it can't be read."""
    name = getattr(el, "name", None) or "attachment"
    mime = getattr(el, "mime", None) or "application/octet-stream"
    src = getattr(el, "path", None)
    content = getattr(el, "content", None)

    tmp: Path | None = None
    if src:
        path = Path(src)
    elif isinstance(content, (bytes, bytearray)):
        with tempfile.NamedTemporaryFile(delete=False) as fh:
            fh.write(bytes(content))
        tmp = path = Path(fh.name)
    else:
        return None

    try:
        kind = _kind(name, mime)
        size = path.stat().st_size
        if store:
            handle = _store(path, name, mime)["handle"]
            header = (
                f"[Attached file: {name} ({mime}, {size} bytes). Stored in python_storage as "
                f"handle {handle!r}; in run_script open it with ctx.file({handle!r}).]"
            )
            full_at = f"read the rest with ctx.file({handle!r})"
        else:
            header = f"[Attached file: {name} ({mime}, {size} bytes).]"
            full_at = "the rest is not shown"
        body = ""
        if kind == "text":
            body = path.read_text(encoding="utf-8", errors="replace")
        elif kind == "pdf":
            try:
                body = _pdf_text(path)
            except Exception as exc:
                logger.warning("pdf text extraction failed for %r: %s", name, exc)
                header += f"\n[Text extraction failed ({type(exc).__name__}).]"
            else:
                if not body.strip():
                    header += "\n[No extractable text: the PDF may be scanned images.]"
        elif kind == "zip":
            try:
                body = _zip_listing(path)
            except zipfile.BadZipFile:
                header += "\n[Not a readable zip archive.]"
            else:
                header += "\n[Archive contents are listed below.]"

        if len(body) > INLINE_CHAR_LIMIT:
            body = body[:INLINE_CHAR_LIMIT]
            header += f"\n[Only the first {INLINE_CHAR_LIMIT} characters are shown; {full_at}.]"
        text = header if not body else f"{header}\n--- {name} ---\n{body}\n--- end of {name} ---"
        retval = {"type": "text", "text": text}
        return retval
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def file_blocks(elements: list[Any], store: bool = True) -> tuple[list[dict[str, Any]], list[str]]:
    """Text blocks for the non-image ``elements``, and names that failed.

    ``store=False`` skips saving the files to python_storage.
    """
    blocks: list[dict[str, Any]] = []
    skipped: list[str] = []
    for el in elements:
        try:
            block = _describe(el, store)
        except Exception:
            logger.exception("could not read attachment %r", getattr(el, "name", None))
            block = None
        if block is None:
            skipped.append(getattr(el, "name", None) or "attachment")
        else:
            blocks.append(block)
    return blocks, skipped
