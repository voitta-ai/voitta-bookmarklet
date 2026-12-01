"""NVIDIA (build.nvidia.com) adapter — OpenAI Chat Completions wire.

NVIDIA's hosted API at ``integrate.api.nvidia.com/v1`` serves only
``/chat/completions`` (no Responses API, no Anthropic Messages endpoint),
so neither the OpenAI adapter nor the router subclasses of the Anthropic
adapter fit. Mapping:

  request:
    system            -> {"role": "system"} message
    text / image      -> user content (string, or parts when images are present)
    tool_use          -> assistant ``tool_calls``
    tool_result       -> {"role": "tool", "tool_call_id"} messages
    tools             -> [{type: "function", function: {name, description, parameters}}]

  response (streamed):
    delta.content     -> text block
    delta.tool_calls  -> tool_use blocks, keyed by the tool-call index
"""

from __future__ import annotations

import json
import os
from typing import Any, AsyncIterator

from openai import AsyncOpenAI

from app.services.llm.base import (
    BaseProvider,
    Message,
    NormalisedRequest,
    Usage,
)
from app.services.llm.stream import (
    BlockDelta,
    BlockStart,
    BlockStop,
    MessageStop,
    StreamEvent,
)


NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1"

# Substrings that mark a catalog id as not a chat model. The models
# endpoint carries no capability fields, so this is name-based.
_NON_CHAT_MARKERS = (
    "embed",
    "retriever",
    "rerank",
    "clip",
    "safety",
    "guard",
    "topic-control",
    "detector",
    "translate",
    "gliner",
    "starcoder",
    "calibration",
    "reward",
)

_FINISH_TO_STOP = {
    "stop": "end_turn",
    "tool_calls": "tool_use",
    "length": "max_tokens",
}


def _is_chat_model(mid: str) -> bool:
    low = mid.lower()
    return not any(marker in low for marker in _NON_CHAT_MARKERS)


class NvidiaProvider(BaseProvider):
    id = "nvidia"

    def __init__(self, api_key: str) -> None:
        base_url = os.environ.get("NVIDIA_BASE_URL") or NVIDIA_BASE_URL
        self._client = AsyncOpenAI(api_key=api_key, base_url=base_url)

    async def list_models(self) -> list[str]:
        """Hosted catalog minus embedding, safety and other non-chat ids.

        ``created`` is a placeholder on this endpoint, so ids are sorted by
        name.
        """
        ids: list[str] = []
        async for model in self._client.models.list():
            mid = getattr(model, "id", None)
            if isinstance(mid, str) and _is_chat_model(mid):
                ids.append(mid)
        retval = sorted(ids)
        return retval

    def _build_kwargs(self, req: NormalisedRequest) -> dict[str, Any]:
        messages: list[dict[str, Any]] = []
        if req.system:
            messages.append({"role": "system", "content": req.system})
        messages.extend(_messages_to_chat(req.messages))
        kwargs: dict[str, Any] = dict(
            model=req.model,
            max_tokens=req.max_tokens,
            messages=messages,
            stream=True,
            stream_options={"include_usage": True},
        )
        if req.tools:
            kwargs["tools"] = [
                {
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.input_schema,
                    },
                }
                for t in req.tools
            ]
        return kwargs

    def stream(self, req: NormalisedRequest):
        return _ChatStreamCM(self._client, self._build_kwargs(req))


class _ChatStreamCM:
    """Async context manager over a streamed Chat Completions response."""

    def __init__(self, client: AsyncOpenAI, kwargs: dict[str, Any]) -> None:
        self._client = client
        self._kwargs = kwargs
        self._stream_obj = None

    async def __aenter__(self) -> AsyncIterator[StreamEvent]:
        self._stream_obj = await self._client.chat.completions.create(**self._kwargs)
        return _iter_events(self._stream_obj)

    async def __aexit__(self, exc_type, exc, tb):
        if self._stream_obj is not None:
            await self._stream_obj.close()
        return False


async def _iter_events(stream_obj: Any) -> AsyncIterator[StreamEvent]:
    next_block_index = 0
    text_block: int | None = None
    # Chat Completions tool-call index -> our block index.
    tool_blocks: dict[int, int] = {}
    open_blocks: list[int] = []
    finish_reason: str | None = None
    usage = Usage()

    async for chunk in stream_obj:
        u = getattr(chunk, "usage", None)
        if u is not None:
            usage.input_tokens = getattr(u, "prompt_tokens", 0) or 0
            usage.output_tokens = getattr(u, "completion_tokens", 0) or 0
            details = getattr(u, "prompt_tokens_details", None)
            if details is not None:
                usage.cache_read_input_tokens = getattr(details, "cached_tokens", 0) or 0

        for choice in getattr(chunk, "choices", None) or []:
            delta = getattr(choice, "delta", None)
            text = getattr(delta, "content", None) if delta is not None else None
            if text:
                if text_block is None:
                    text_block = next_block_index
                    next_block_index += 1
                    open_blocks.append(text_block)
                    yield BlockStart(block_index=text_block, kind="text")
                yield BlockDelta(block_index=text_block, kind="text", text=text)

            for tc in (getattr(delta, "tool_calls", None) or []) if delta is not None else []:
                tc_index = getattr(tc, "index", 0) or 0
                fn = getattr(tc, "function", None)
                bi = tool_blocks.get(tc_index)
                if bi is None:
                    bi = next_block_index
                    next_block_index += 1
                    tool_blocks[tc_index] = bi
                    open_blocks.append(bi)
                    yield BlockStart(
                        block_index=bi,
                        kind="tool_use",
                        tool_id=getattr(tc, "id", "") or f"call_{bi}",
                        tool_name=getattr(fn, "name", "") or "",
                    )
                args = getattr(fn, "arguments", None) if fn is not None else None
                if args:
                    yield BlockDelta(block_index=bi, kind="tool_args", text=args)

            fr = getattr(choice, "finish_reason", None)
            if fr:
                finish_reason = fr

    for bi in open_blocks:
        yield BlockStop(block_index=bi)
    if tool_blocks:
        stop_reason = "tool_use"
    else:
        stop_reason = _FINISH_TO_STOP.get(finish_reason or "stop", "end_turn")
    yield MessageStop(stop_reason=stop_reason, usage=usage,  # type: ignore[arg-type]
                      provider_reason=finish_reason)


def _tool_result_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        texts = [b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text"]
        if texts:
            return "\n".join(texts)
    return json.dumps(content, default=str)


def _messages_to_chat(messages: list[Message]) -> list[dict[str, Any]]:
    """Translate Anthropic-shaped messages to Chat Completions messages.

    Tool results become ``tool`` messages placed before any user text of
    the same turn, so they directly follow the assistant's ``tool_calls``.
    """
    out: list[dict[str, Any]] = []
    for m in messages:
        if m.role == "assistant":
            texts: list[str] = []
            tool_calls: list[dict[str, Any]] = []
            for block in m.content:
                btype = block.get("type")
                if btype == "text":
                    texts.append(block.get("text", ""))
                elif btype == "tool_use":
                    tool_calls.append({
                        "id": block["id"],
                        "type": "function",
                        "function": {
                            "name": block["name"],
                            "arguments": json.dumps(block.get("input") or {}, default=str),
                        },
                    })
            msg: dict[str, Any] = {"role": "assistant", "content": "".join(texts) or None}
            if tool_calls:
                msg["tool_calls"] = tool_calls
            out.append(msg)
            continue

        parts: list[dict[str, Any]] = []
        has_image = False
        for block in m.content:
            btype = block.get("type")
            if btype == "tool_result":
                out.append({
                    "role": "tool",
                    "tool_call_id": block["tool_use_id"],
                    "content": _tool_result_text(block.get("content", "")),
                })
            elif btype == "text":
                parts.append({"type": "text", "text": block.get("text", "")})
            elif btype == "image":
                src = block.get("source") or {}
                media = src.get("media_type", "image/png")
                data = src.get("data", "")
                parts.append({"type": "image_url", "image_url": {"url": f"data:{media};base64,{data}"}})
                has_image = True
        if parts:
            content: Any = parts if has_image else "\n".join(p["text"] for p in parts)
            out.append({"role": "user", "content": content})
    return out
