"""Send a message from the panel to a Claude Code session on this Mac (#74).

Two server tools: ``list_claude_sessions`` and ``message_claude_session``.
The first use is handing a write-up from the panel to a session that is
already running, such as the one that drafts blog posts.

Prior art: shmobster's ``peers.py`` (voitta-ai/shmobster, read at v0.67.0)
messages Claude Code sessions from Slack. The discovery and the message shape
below are borrowed from it. Its grants, reply sockets and hop limit are left
out: this version is one-way, so nothing comes back to receive or bound.

How it reaches a session. Claude Code registers each session as
``~/.claude/sessions/<pid>.json`` with ``name``, ``messagingSocketPath`` and
``peerProtocol``, and binds that socket (the "inbox socket",
https://code.claude.com/docs/en/cross-session-messaging). One JSON line written
to it is delivered to the session as a user turn wrapped in a
``<cross-session-message>`` tag. The message carries no ``from``, so the
session gets no reply address; a probe against Claude Code 2.1.351 confirmed
that such a message is delivered. The registry and the line's shape are not a
published API, so a session whose ``peerProtocol`` is not 1 is not listed.

Gates, and what each one actually stops:

* **Desktop only.** Server mode refuses: the sessions belong to whoever runs
  the backend, not to the signed-in user. A backend in Docker cannot see the
  registry or the sockets, so the tools stay hidden there.
* **Allow-list.** Only names listed under ``claudeSessions.allowed`` in
  ``settings.json`` can be messaged, and the tools are hidden while the list
  is empty. No tool writes that key. This guards against mistakes, not
  against a determined model: scripts the model runs are unconfined Python
  under the same OS user and could open the socket directly.
* **Confirmation.** Every send shows the target and the full text to the user
  and waits for "Send". The receiving session acts with the user's own
  permissions, and the panel's model reads untrusted web pages. With no user
  attached (``vb_call_tool`` over ``/mcp``, the eval runner) the send is
  refused.
* **Two live sessions with one name are refused**, as shmobster does.
"""

from __future__ import annotations

import glob
import json
import logging
import os
import socket
import uuid
from typing import Any

from app import config
from app.services import user_settings
from app.tools.registry import ToolCtx, ToolSpec, registry
from app.tools.server import ask_user

logger = logging.getLogger(__name__)

_SESSIONS = os.path.expanduser("~/.claude/sessions")
_PROTOCOL = 1
_MAX_TEXT = 50_000
_SEND = "Send"
_CANCEL = "Don't send"


def _allowed() -> list[str]:
    raw = (user_settings.read().get("claudeSessions") or {}).get("allowed")
    retval = [n for n in raw if isinstance(n, str) and n] if isinstance(raw, list) else []
    return retval


def _available() -> bool:
    retval = not config.SERVER_MODE and os.path.isdir(_SESSIONS) and bool(_allowed())
    return retval


def _alive(pid: Any) -> bool:
    try:
        os.kill(int(pid), 0)
    except PermissionError:
        return True
    except (OSError, ValueError, TypeError):
        return False
    return True


def _sessions() -> list[dict[str, str]]:
    """Live, named sessions that speak protocol 1, sorted by name."""
    retval = []
    for path in glob.glob(os.path.join(_SESSIONS, "*.json")):
        try:
            with open(path, encoding="utf-8") as f:
                rec = json.load(f)
        except (OSError, ValueError):
            continue
        if not isinstance(rec, dict):
            continue
        name, sock = rec.get("name"), rec.get("messagingSocketPath")
        if not name or not sock or rec.get("peerProtocol") != _PROTOCOL or not _alive(rec.get("pid")):
            continue
        retval.append({"name": name, "status": rec.get("status") or "unknown",
                       "cwd": rec.get("cwd") or "", "socket": sock})
    retval.sort(key=lambda r: r["name"])
    return retval


def _refuse_server_mode() -> None:
    if config.SERVER_MODE:
        raise RuntimeError("Claude sessions can only be messaged from the desktop app, not in server mode.")


async def _list(_args: dict[str, Any], _ctx: ToolCtx) -> dict[str, Any]:
    _refuse_server_mode()
    allowed = set(_allowed())
    live = _sessions()
    retval = {
        "sessions": [{"name": s["name"], "status": s["status"], "cwd": s["cwd"]}
                     for s in live if s["name"] in allowed],
        "allowed_not_running": sorted(allowed - {s["name"] for s in live}),
    }
    return retval


def _wrap(text: str) -> str:
    retval = ('<cross-session-message from-name="Voitta panel" from-mode="prompting">\n'
              "[Sent from the Voitta assistant panel in the user's browser. The user read this text "
              "and confirmed sending it. One-way: there is no reply address.]\n\n"
              f"{text}\n</cross-session-message>")
    return retval


def _deliver(sock_path: str, text: str) -> str:
    msg_id = str(uuid.uuid4())
    line = json.dumps({
        "msgV": 1, "msg_id": msg_id, "type": "user", "priority": "next",
        "message": {"role": "user", "content": _wrap(text)},
    }) + "\n"
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
        s.settimeout(10)
        s.connect(sock_path)
        s.sendall(line.encode("utf-8"))
    return msg_id


async def _send(args: dict[str, Any], ctx: ToolCtx) -> dict[str, Any]:
    _refuse_server_mode()
    name = str(args.get("name") or "").strip()
    text = str(args.get("text") or "").strip()
    if not name or not text:
        raise ValueError("message_claude_session needs a session name and a non-empty text")
    if len(text) > _MAX_TEXT:
        raise ValueError(f"the text is {len(text)} characters; the limit is {_MAX_TEXT}")
    if name not in _allowed():
        raise PermissionError(
            f"'{name}' is not in claudeSessions.allowed in settings.json; only the user can add it there")
    found = [s for s in _sessions() if s["name"] == name]
    if not found:
        raise LookupError(f"no live Claude session is named '{name}'")
    if len(found) > 1:
        raise LookupError(f"{len(found)} live sessions are named '{name}'; the user must rename one first")

    preview = f"**To:** `{name}`\n\n```text\n{text.replace('```', '` ` `')}\n```"
    answer = await ask_user._handler({"questions": [{
        "question": f"Send this message to the Claude session '{name}'?",
        "header": "Send",
        "options": [
            {"label": _SEND, "description": "Deliver the text shown, as it is.", "preview": preview},
            {"label": _CANCEL, "description": "Send nothing.", "preview": preview},
        ],
    }]}, ctx)
    picked = (answer.get("answers") or {}).values() if answer.get("answered") else ()
    if list(picked) != [_SEND]:
        return {"sent": False, "reason": "The user did not confirm. Nothing was sent; do not retry unasked."}

    try:
        msg_id = _deliver(found[0]["socket"], text)
    except OSError as exc:
        logger.warning("claude_sessions: could not message %r: %s", name, exc)
        raise RuntimeError(f"could not reach session '{name}' ({exc.__class__.__name__})") from exc
    logger.info("claude_sessions: sent [%s] to %r (%d chars)", msg_id, name, len(text))
    retval = {"sent": True, "session": name,
              "note": "Delivered one-way. The session does not reply here; the user can check it directly."}
    return retval


_NAME = {"type": "string", "description": "The session's name exactly as list_claude_sessions shows it."}

registry.register(ToolSpec(
    name="list_claude_sessions",
    description=(
        "List the Claude Code sessions on this Mac that the user allows the panel to message, "
        "with each one's status and working directory."
    ),
    input_schema={"type": "object", "properties": {}, "additionalProperties": False},
    handler=_list,
    side="server",
    global_tool=True,
    visibility_check=_available,
))

registry.register(ToolSpec(
    name="message_claude_session",
    description=(
        "Send one message to a Claude Code session on this Mac that the user allows. The user sees "
        "the full text and must confirm before it is sent. One-way: the session does not reply here. "
        "Write the message so it stands on its own; the session has none of this conversation."
    ),
    input_schema={
        "type": "object",
        "properties": {"name": _NAME, "text": {"type": "string", "description": "The message."}},
        "required": ["name", "text"],
        "additionalProperties": False,
    },
    handler=_send,
    side="server",
    global_tool=True,
    visibility_check=_available,
    timeout_s=ask_user.ASK_TIMEOUT_S + ask_user._BRIDGE_HEADROOM_S,
))
