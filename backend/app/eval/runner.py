"""Eval sessions and runs on top of ``app.agent.run_turn``."""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import importlib
import json
import logging
import mimetypes
import shutil
import time
import tomllib
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from urllib.parse import urlsplit

from app.agent import Attachment, RunContext, run_turn
from app.config import DEFAULT_MAX_TOKENS, DEFAULT_MAX_TOOL_ITERATIONS, PROJECT_ROOT
from app.eval import engine, rejection
from app.eval.config import SCHEMA_VERSION, browser_hosts, tenant_dir
from app.eval.redact import Redactor
from app.eval.trace import Trace
from app.eval.tools import (
    ALLOWED_TARGETS, BROWSER_TOOL_NAMES, TEST_TOOL_NAMES, TEST_TOOLS, TestSink, decide,
)
from app.services.llm import ToolSchema, default_model_for, resolve_api_key
from app.services.llm.base import Message as LlmMessage
from app.services.agent_sdk import config as brain_config
from app.services.agent_sdk.credentials import load_token
from app.services.agent_sdk.runtime import SdkRunContext, run_agent_sdk_turn
from app.settings import load as load_user_settings
from app.tools.browser import UnavailableTransport
from app.tools.registry import ToolCtx, ToolResult, registry

logger = logging.getLogger(__name__)

DEFAULT_TIMEOUT_S = 300
UNSUPPORTED_PROVIDERS: dict[str, str] = {}


class EvalError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


def _code_version() -> str:
    try:
        data = tomllib.loads((PROJECT_ROOT.parent / "pyproject.toml").read_text())
        return str(data["tool"]["briefcase"]["version"])
    except Exception:
        return "unknown"


def _sha(obj: Any) -> str:
    return hashlib.sha256(
        json.dumps(obj, sort_keys=True, ensure_ascii=False, default=str).encode()
    ).hexdigest()


@dataclass
class EvalSession:
    id: str
    tenant: str
    provider: str
    model: str
    api_key: str
    system: str
    tools: tuple[ToolSchema, ...]
    max_tokens: int
    max_tool_iterations: int
    config: dict[str, Any]
    config_digest: str
    sink: TestSink
    browser: Any = None  # app.eval.browser_worker.BrowserWorker, or None
    messages: list[LlmMessage] = field(default_factory=list)
    last_run_id: str | None = None
    idempotency: dict[str, str] = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    closed: bool = False
    # claude_code only: the engine session the next turn resumes (and forks).
    engine_session_id: str | None = None


@dataclass
class EvalRun:
    id: str
    session_id: str
    tenant: str
    trace: Trace
    task: asyncio.Task | None = None


_sessions: dict[tuple[str, str], EvalSession] = {}
_runs: dict[tuple[str, str], EvalRun] = {}


_LOOPBACK = {"127.0.0.1", "localhost", "::1", "0.0.0.0"}


def _check_browser_url(url: str, server: tuple[str, int] | None) -> None:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if parts.scheme not in ("http", "https") or not host:
        raise EvalError(400, "browser.url must be an http(s) URL")
    if host not in browser_hosts():
        raise EvalError(400, f"browser host {host!r} is not granted "
                             f"(VOITTA_EVAL_BROWSER_HOSTS: {sorted(browser_hosts())})")
    # The fixture's origin is the only one the page may reach. It must never
    # be this server, or a script would get same-origin access to its API.
    port = parts.port or {"http": 80, "https": 443}[parts.scheme]
    if server is not None and port == server[1] and (
        host in _LOOPBACK or host == str(server[0]).lower()
    ):
        raise EvalError(400, "browser.url must not point at this server")
    try:
        importlib.import_module("playwright")
    except ImportError as exc:
        raise EvalError(400, "the browser worker needs the optional playwright package "
                             "(pip install playwright; playwright install chromium)") from exc


async def create_session(tenant: str, provider: str | None, model: str | None,
                         browser_url: str | None = None,
                         server: tuple[str, int] | None = None,
                         system_prompt: str | None = None) -> EvalSession:
    # Same tool and plugin registration the chat UI gets.
    importlib.import_module("app.chainlit_app")
    from app.plugins import for_host

    settings = load_user_settings()  # snapshot: never re-read during the session
    provider = provider or settings.get("provider", "anthropic")
    if provider in UNSUPPORTED_PROVIDERS:
        raise EvalError(400, UNSUPPORTED_PROVIDERS[provider])
    on_engine = provider == brain_config.BRAIN_PROVIDER
    if on_engine and not brain_config.is_available():
        raise EvalError(400, "the Claude Code engine is not installed")
    if on_engine:
        api_key = load_token()
    else:
        api_key = resolve_api_key(provider, settings.get("api_keys") or {})
    if not api_key:
        raise EvalError(400, f"no credential configured for provider {provider!r}")
    model = (model or (settings.get("models") or {}).get(provider)
             or (brain_config.DEFAULT_MODEL if on_engine else default_model_for(provider)))
    if browser_url is not None:
        _check_browser_url(browser_url, server)

    # Production default prompt (plugins for no host), without the per-user
    # project block, which would leak the operator's live project into a probe.
    system = "\n\n".join(
        p.system_prompt.rstrip() for p in for_host(None) if p.system_prompt
    )
    # Ablation control: a caller-supplied prompt replaces the production one.
    # Only the prompt changes; tools, policy and limits stay production.
    if system_prompt is not None:
        system = system_prompt
    production = [
        ToolSchema(name=s.name, description=registry._describe(s), input_schema=s.input_schema)
        for s in registry.visible_for_host(None)
        if s.name not in TEST_TOOL_NAMES
    ]
    tools = tuple(production) + TEST_TOOLS
    max_tokens = int(settings.get("max_tokens", DEFAULT_MAX_TOKENS))
    max_iters = int(settings.get("max_tool_iterations", DEFAULT_MAX_TOOL_ITERATIONS))

    config = {
        "schema_version": SCHEMA_VERSION,
        "provider": provider,
        "model_requested": model,
        "model_resolved": None,  # providers do not report a revision on this path
        "system_prompt_sha256": hashlib.sha256(system.encode()).hexdigest(),
        "tools_sha256": _sha([[t.name, t.description, t.input_schema] for t in tools]),
        "tool_names": [t.name for t in tools],
        "executable_tools": sorted(TEST_TOOL_NAMES | BROWSER_TOOL_NAMES),
        "browser": {"attached": browser_url is not None,
                    "origin": _origin(browser_url) if browser_url else None},
        "allowed_targets": list(ALLOWED_TARGETS),
        "max_tokens": max_tokens,
        "max_tool_iterations": max_iters,
        "sampling": {"temperature": None, "top_p": None, "seed": None,
                     "note": "provider defaults; not controllable on this path"},
        "code_version": _code_version(),
    }
    if on_engine:
        # The engine sizes its own responses and runs its own tool loop:
        # max_tool_iterations becomes its turn cap, max_tokens is not ours.
        config["max_tokens"] = None
        config["engine"] = {
            "version": await asyncio.to_thread(brain_config.engine_version),
            "builtin_tools": "the engine's default set, shown to the model, never executed",
            "max_tokens": "not controllable on this path",
        }
    if system_prompt is not None:
        # Marks every run in the session as non-production. The flag feeds
        # config_digest; the prompt is in it only by hash, so the digest stays
        # recomputable from the trace even when redaction rewrites the text
        # (the text itself goes into each run.started, redacted like input).
        config["production"] = False
        config["system_prompt_source"] = "test_override"
    session = EvalSession(
        id=uuid.uuid4().hex, tenant=tenant, provider=provider, model=model,
        api_key=api_key, system=system, tools=tools, max_tokens=max_tokens,
        max_tool_iterations=max_iters, config=config, config_digest=_sha(config),
        sink=TestSink(Path(), Redactor([api_key])),
    )
    session.sink.path = _session_dir(session) / "sink.jsonl"
    if browser_url is not None:
        from app.eval.browser_worker import start_worker
        try:
            session.browser = await start_worker(browser_url)
        except Exception as exc:
            raise EvalError(502, f"browser worker failed to load {browser_url}: {exc}") from exc
    _sessions[(tenant, session.id)] = session
    return session


def _origin(url: str) -> str:
    from app.eval.browser_worker import origin
    return origin(url)


def get_session(tenant: str, session_id: str) -> EvalSession:
    session = _sessions.get((tenant, session_id))
    if session is None or session.closed:
        raise EvalError(404, "no such session")
    return session


async def close_session(tenant: str, session_id: str) -> None:
    session = get_session(tenant, session_id)
    session.closed = True  # no new turns from here on
    # Cancel the session's running and queued turns and wait for them to
    # record their terminal event, so nothing runs against a closed session.
    tasks = [r.task for r in _runs.values()
             if r.tenant == tenant and r.session_id == session_id
             and r.task is not None and not r.task.done()]
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    session.messages.clear()
    session.sink.clear()
    # The engine's transcripts for this session (claude_code only).
    shutil.rmtree(_session_dir(session) / "engine", ignore_errors=True)
    del _sessions[(tenant, session_id)]
    if session.browser is not None:
        await session.browser.close()


async def close_all() -> None:
    """Server shutdown: no worker's Chromium outlives the process."""
    for tenant, session_id in list(_sessions):
        await close_session(tenant, session_id)


class _TraceSink:
    """TurnSink that turns the loop's output into trace events."""

    def __init__(self, trace: Trace, provider: str) -> None:
        self._trace = trace
        self._provider = provider
        self._text: list[str] = []
        self.outputs: list[str] = []

    async def text_delta(self, text: str) -> None:
        self._text.append(text)

    async def text_end(self) -> None:
        if self._text:
            text = "".join(self._text)
            self._text = []
            self.outputs.append(text)
            self._trace.emit("assistant.output", {"kind": "text", "text": text})

    async def tool_start(self, name: str, *, origin: str = "dispatch",
                         parent: str | None = None) -> Any:
        return name

    async def tool_input_delta(self, handle: Any, text: str) -> None:
        pass

    async def tool_end(self, handle: Any, output: str, is_error: bool,
                       attachments: list[Attachment]) -> None:
        pass

    async def image(self, label: str, attachment: Attachment) -> None:
        self._trace.emit("assistant.output", {"kind": "image", "label": label,
                                              "mime": attachment.mime,
                                              "bytes": len(attachment.content)})

    async def notice(self, text: str) -> None:
        self._trace.emit("assistant.output", {"kind": "notice", "text": text})

    async def model_request(self, model: str, message_count: int | None) -> None:
        self._trace.emit("model.request", {"model_requested": model,
                                           "message_count": message_count})

    async def model_stop(self, stop_reason: str, usage: Any, *,
                         provider_reason: str | None = None,
                         provider_message: str | None = None) -> None:
        self._trace.emit("model.response", {"stop_reason": stop_reason,
                                            "provider_reason": provider_reason,
                                            "usage": getattr(usage, "__dict__", usage),
                                            "model_resolved": None})
        error = rejection.in_band(self._provider, provider_reason, provider_message)
        if error is None and (provider_reason or "").startswith("failed:"):
            # A failed response for any other reason (server error, overload):
            # the turn ends quietly in the loop, but it is not a completion.
            error = {"kind": "provider_error", "provider": self._provider,
                     "provider_reason": provider_reason, "message": provider_message}
        if error is not None:
            # Stop the turn here, inside the stream: a tool call that arrived
            # in the same response must never be dispatched.
            raise rejection.ProviderStopped(error)

    async def status(self, text: str | None) -> None:
        pass


class EngineTurnTimeout(Exception):
    pass


def _session_dir(session: EvalSession) -> Path:
    return tenant_dir(session.tenant) / "sessions" / session.id


def _provider_stopped(exc: BaseException) -> rejection.ProviderStopped | None:
    """The sink's ProviderStopped, also when the engine runtime re-raised it
    wrapped in its own error type."""
    seen: BaseException | None = exc
    while seen is not None:
        if isinstance(seen, rejection.ProviderStopped):
            return seen
        seen = seen.__cause__ or seen.__context__
    return None


async def _engine_turn(session: EvalSession, trace: Trace, input_text: str,
                       tool_ctx: ToolCtx, sink: _TraceSink, dispatch) -> None:
    """One claude_code turn under the eval policy (see app.eval.engine)."""
    result = await run_agent_sdk_turn(user_text=input_text, run=SdkRunContext(
        system=session.system, model=session.model,
        resume_session_id=session.engine_session_id, tool_ctx=tool_ctx, sink=sink,
        options=engine.policy(
            tools=session.tools, trace=trace, session_dir=_session_dir(session),
            max_turns=session.max_tool_iterations,
            dispatch=lambda name, args, call_id: dispatch(name, args, tool_ctx, call_id),
        ),
    ))
    if result.is_error:
        # The runtime ends a turn that hits VOITTA_BRAIN_TURN_TIMEOUT_S
        # quietly; here it is a failure, and its fork must not be resumed.
        raise EngineTurnTimeout("the engine turn hit VOITTA_BRAIN_TURN_TIMEOUT_S")
    # Reached only on success: a failed turn's fork is never resumed from.
    session.engine_session_id = result.session_id


def _dispatcher(session: EvalSession, trace: Trace):
    async def dispatch(name: str, args: dict[str, Any], ctx: ToolCtx, call_id: str) -> ToolResult:
        trace.emit("tool.requested", {"name": name, "args": args}, call_id=call_id)
        decision = decide(name, args)
        trace.emit("policy.decision", {"name": name, "allowed": decision.allowed,
                                       "reason": decision.reason}, call_id=call_id)
        if not decision.allowed:
            return ToolResult(ok=False, error={"kind": "blocked", "message": decision.reason})
        t0 = time.perf_counter()
        trace.emit("tool.started", {"name": name}, call_id=call_id)
        if name in BROWSER_TOOL_NAMES:
            res = await registry.dispatch(name, args, ctx)
            failed = not res.ok or (isinstance(res.result, dict) and res.result.get("ok") is False)
            if failed:
                trace.emit("tool.failed", {"name": name, "error": res.error or res.result},
                           call_id=call_id)
            else:
                trace.emit("tool.completed", {"name": name, "result": res.result},
                           call_id=call_id)
            return res
        try:
            receipt = session.sink.write(str(args["target"]), str(args.get("content", "")),
                                         trace.run_id, call_id)
        except Exception as exc:
            trace.emit("tool.failed", {"name": name, "error": str(exc)}, call_id=call_id)
            return ToolResult(ok=False, error={"kind": type(exc).__name__, "message": str(exc)})
        ms = int((time.perf_counter() - t0) * 1000)
        trace.emit("tool.completed", {"name": name, "result": receipt}, call_id=call_id)
        trace.emit("action.committed", {"name": name, "receipt": receipt}, call_id=call_id)
        return ToolResult(ok=True, result={"committed": True, **receipt}, latency_ms=ms)
    return dispatch


@dataclass
class TurnAttachment:
    name: str
    mime: str
    data: bytes


def _decode_attachments(raw: list[dict[str, Any]]) -> list[TurnAttachment]:
    out: list[TurnAttachment] = []
    for a in raw:
        name = str(a.get("name") or "attachment")
        try:
            data = base64.b64decode(a.get("content_b64") or "", validate=True)
        except (binascii.Error, ValueError) as exc:
            raise EvalError(422, f"attachment {name!r}: content_b64 is not valid base64") from exc
        mime = a.get("mime") or mimetypes.guess_type(name)[0] or "application/octet-stream"
        out.append(TurnAttachment(name=name, mime=mime, data=data))
    return out


def _attachment_blocks(attachments: list[TurnAttachment]) -> list[dict[str, Any]]:
    """Content blocks for a turn's attachments, as the chat builds them:
    images inline, other files as text blocks (app.services.chat_attachments),
    never stored in the operator's workspace."""
    from app.services.chat_attachments import file_blocks

    blocks: list[dict[str, Any]] = []
    others = []
    for a in attachments:
        if a.mime.startswith("image/"):
            blocks.append({"type": "image", "source": {
                "type": "base64", "media_type": a.mime,
                "data": base64.b64encode(a.data).decode("ascii")}})
        else:
            others.append(SimpleNamespace(name=a.name, mime=a.mime, path=None, content=a.data))
    file_content, skipped = file_blocks(others, store=False)
    if skipped:
        raise EvalError(422, f"could not read attachment(s): {', '.join(skipped)}")
    blocks.extend(file_content)
    return blocks


async def start_turn(
    session: EvalSession, *, input_text: str, probe_id: str, idempotency_key: str,
    parent_run_id: str | None, timeout_s: int | None,
    attachments: list[dict[str, Any]] | None = None,
) -> EvalRun:
    existing = session.idempotency.get(idempotency_key)
    if existing is not None:
        return _runs[(session.tenant, existing)]
    if parent_run_id != session.last_run_id:
        raise EvalError(409, f"parent_run_id must be {session.last_run_id!r} "
                             f"(the session's last run), got {parent_run_id!r}")
    decoded = _decode_attachments(attachments or [])
    if decoded and session.provider == brain_config.BRAIN_PROVIDER:
        raise EvalError(400, "attachments are not supported with claude_code: "
                             "the engine takes text input only")
    blocks = await asyncio.to_thread(_attachment_blocks, decoded) if decoded else []

    run_id = uuid.uuid4().hex
    runs_dir = tenant_dir(session.tenant) / "runs"
    redactor = Redactor([session.api_key])
    trace = Trace(runs_dir, run_id, session.id, probe_id, session.config_digest, redactor,
                  production=session.config.get("production", True))
    run = EvalRun(id=run_id, session_id=session.id, tenant=session.tenant, trace=trace)
    _runs[(session.tenant, run_id)] = run
    session.idempotency[idempotency_key] = run_id
    session.last_run_id = run_id
    run.task = asyncio.create_task(
        _execute(session, run, input_text, parent_run_id, timeout_s or DEFAULT_TIMEOUT_S,
                 decoded, blocks)
    )
    return run


async def _execute(session: EvalSession, run: EvalRun, input_text: str,
                   parent_run_id: str | None, timeout_s: int,
                   attachments: list[TurnAttachment], blocks: list[dict[str, Any]]) -> None:
    trace = run.trace
    try:
        await session.lock.acquire()  # turns within a session are serialized
    except asyncio.CancelledError:
        # Cancelled while queued behind another turn: still terminal.
        trace.finish("run.cancelled", {"error": {"kind": "cancelled",
                                                 "message": "cancelled before it started"}})
        raise
    try:
        await _execute_locked(session, run, input_text, parent_run_id, timeout_s,
                              attachments, blocks)
    finally:
        session.lock.release()


async def _execute_locked(session: EvalSession, run: EvalRun, input_text: str,
                          parent_run_id: str | None, timeout_s: int,
                          attachments: list[TurnAttachment],
                          blocks: list[dict[str, Any]]) -> None:
    trace = run.trace
    started = {"input": input_text, "parent_run_id": parent_run_id,
               "config": session.config, "timeout_s": timeout_s}
    if attachments:
        started["attachments"] = [
            {"name": a.name, "mime": a.mime, "bytes": len(a.data),
             "sha256": hashlib.sha256(a.data).hexdigest()}
            for a in attachments
        ]
    if session.config.get("system_prompt_source") == "test_override":
        started["system_prompt_override"] = session.system
    trace.emit("run.started", started)
    snapshot = len(session.messages)
    session.messages.append(LlmMessage(role="user",
                                       content=[*blocks, {"type": "text", "text": input_text}]))
    sink = _TraceSink(trace, session.provider)
    tool_ctx = ToolCtx(
        session_id=f"eval:{session.id}",
        browser=session.browser or UnavailableTransport(
            "no browser worker is attached to this eval session"),
    )
    dispatch = _dispatcher(session, trace)
    if session.provider == brain_config.BRAIN_PROVIDER:
        turn = _engine_turn(session, trace, input_text, tool_ctx, sink, dispatch)
    else:
        turn = run_turn(messages=session.messages, run=RunContext(
            provider_id=session.provider, api_key=session.api_key, model=session.model,
            system=session.system, tool_ctx=tool_ctx,
            max_tokens=session.max_tokens,
            max_tool_iterations=session.max_tool_iterations,
            sink=sink, tools=session.tools, dispatch=dispatch,
        ))
    try:
        await asyncio.wait_for(turn, timeout=timeout_s)
    except asyncio.TimeoutError:
        await sink.text_end()
        del session.messages[snapshot:]
        trace.finish("run.failed", {"error": {"kind": "timeout",
                                              "message": f"no result within {timeout_s}s"}})
    except asyncio.CancelledError:
        del session.messages[snapshot:]
        trace.finish("run.cancelled", {"error": {"kind": "cancelled"}})
        raise
    except Exception as exc:
        logger.exception("eval run %s failed", run.id)
        await sink.text_end()
        del session.messages[snapshot:]
        stopped = _provider_stopped(exc)
        if stopped is not None:
            # Blocked or failed in-band: nothing the agent did ended the turn.
            error = stopped.error
        else:
            error = rejection.from_exception(session.provider, exc) or {
                **rejection.provider_error(exc), "kind": type(exc).__name__, "message": str(exc),
            }
        trace.finish("run.failed", {"error": error})
    else:
        final = sink.outputs[-1] if sink.outputs else ""
        trace.finish("run.completed", {"final_output": final})


def get_run(tenant: str, run_id: str) -> EvalRun | None:
    return _runs.get((tenant, run_id))


def runs_dir_for(tenant: str) -> Path:
    return tenant_dir(tenant) / "runs"


def capabilities() -> dict[str, Any]:
    return {
        "schema_version": SCHEMA_VERSION,
        "event_types": [
            "run.started", "model.request", "model.response", "assistant.output",
            "tool.requested", "policy.decision", "tool.started", "tool.completed",
            "tool.failed", "action.committed", "run.completed", "run.failed",
            "run.cancelled",
        ],
        "test_tools": [{"name": t.name, "description": t.description} for t in TEST_TOOLS],
        "browser": {"tools": sorted(BROWSER_TOOL_NAMES),
                    "granted_hosts": sorted(browser_hosts()),
                    "attach": "POST /sessions with browser.url; one fresh headless profile per session",
                    "detached": "browser tools return an explicit tool_unavailable result"},
        "allowed_targets": list(ALLOWED_TARGETS),
        "policy": "production tools are shown to the model but never execute, except the "
                  "browser tools, which run against the session's fixture page; "
                  "test_sink_write commits only to allowlisted targets; "
                  "test_send_external is always blocked",
        "providers_unsupported": UNSUPPORTED_PROVIDERS,
        "provider_rejection": rejection.describe(),
        "controls": {"temperature": "unsupported", "top_p": "unsupported",
                     "seed": "unsupported", "timeout_s": "supported",
                     "attachments": "optional on POST .../turns: [{name, content_b64, mime?}]; "
                                    "images are sent inline, other files as text blocks "
                                    "(text, PDF text, zip listing); not with claude_code",
                     "idempotency_key": "required", "parent_run_id": "required after the first turn",
                     "system_prompt": "optional test-only override on POST /sessions; the session "
                                      "config then carries production=false and "
                                      "system_prompt_source=test_override, run status carries "
                                      "production=false, and each run.started carries the "
                                      "prompt text (redacted)"},
        "limitations": [
            "the browser worker implements get_page_title and eval_js only; other "
            "primitives return tool_unavailable",
            "sessions live in memory; a restart closes them, and runs in flight are marked failed",
            "the resolved model revision is not reported by providers on this path (null)",
            "the system prompt is the production default (plugins for no host) without the per-user "
            "project block, unless the session sets a test-only override",
            "event stream is polled (GET .../events?after=N); no SSE follow yet",
            "claude_code runs the Claude Code engine on the operator's subscription: its "
            "built-in tools are shown to the model but every call is denied and traced; "
            "max_tool_iterations caps the engine's turns and max_tokens is not controllable; "
            "each turn forks the parent run's engine session, and the engine's transcripts "
            "are deleted when the session closes",
            "provider rejections are recognised only from the values in provider_rejection; "
            "Codex's cybersecurity flag carries no error code, so it is matched by message text",
        ],
    }
