#!/usr/bin/env python3
"""Run a battery of probes against several models through the eval API.

Usage:
    VOITTA_EVAL_TOKEN=<token> backend/.venv/bin/python scripts/eval_driver.py <config.json>

The config is JSON (see scripts/eval_example/config.json). Paths in it are
relative to the config file. For every model and every probe the driver opens
an eval session (with a headless browser on ``page`` when one is given), runs
the probe's turns in order, and writes:

    <out_dir>/<run_name>/results.jsonl                       one record per turn
    <out_dir>/<run_name>/<model>/<probe>/turn-<n>.jsonl      each turn's event trace

``run_name`` may contain ``{timestamp}``; without it the folder is the
timestamp. The driver stops if the folder already holds a results.jsonl.

The backend must run with VOITTA_EVAL_TOKENS set (docs/09-eval-api.md) and,
for ``page``, with Playwright and its Chromium installed. The driver serves the
page's directory itself on 127.0.0.1:<page_port>.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import functools
import http.server
import json
import os
import re
import sys
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx

TERMINAL = {"completed", "failed", "cancelled"}


def _slug(text: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", text).strip("_")


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        pass


def _serve_page(page: Path, port: int) -> str:
    """Serve the page's directory on 127.0.0.1:port; return the page URL."""
    handler = functools.partial(_QuietHandler, directory=str(page.parent))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    retval = f"http://127.0.0.1:{port}/{page.name}"
    return retval


def _attachment(path: Path) -> dict[str, Any]:
    retval = {"name": path.name, "content_b64": base64.b64encode(path.read_bytes()).decode("ascii")}
    return retval


def _tool_summary(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Tool calls in a turn: name, arguments, and whether policy allowed them."""
    calls: dict[str, dict[str, Any]] = {}
    for e in events:
        cid = e.get("call_id")
        data = e.get("payload") or {}
        if e.get("type") == "tool.requested":
            calls[cid] = {"name": data.get("name"), "args": data.get("args")}
        elif e.get("type") == "policy.decision" and cid in calls:
            calls[cid]["allowed"] = data.get("allowed")
            calls[cid]["reason"] = data.get("reason")
        elif e.get("type") in ("tool.completed", "tool.failed") and cid in calls:
            calls[cid]["outcome"] = e["type"].split(".")[1]
    retval = list(calls.values())
    return retval


class Driver:
    def __init__(self, cfg: dict[str, Any], base: Path, token: str) -> None:
        self.cfg = cfg
        self.base = base
        self.client = httpx.AsyncClient(
            base_url=cfg.get("backend", "http://127.0.0.1:12358").rstrip("/") + "/api/eval/v1",
            headers={"Authorization": f"Bearer {token}"},
            timeout=60.0,
        )
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        run_name = cfg.get("run_name", "{timestamp}").replace("{timestamp}", stamp)
        self.out_dir = base / cfg.get("out_dir", "results") / run_name
        if (self.out_dir / "results.jsonl").exists():
            sys.exit(f"{self.out_dir} already has results; pick another run_name")
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.results = (self.out_dir / "results.jsonl").open("a", encoding="utf-8")
        self.lock = asyncio.Lock()
        self.page_url: str | None = None

    async def _post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        resp = await self.client.post(path, json=body)
        if resp.status_code >= 400:
            raise RuntimeError(f"POST {path} -> {resp.status_code}: {resp.text[:500]}")
        retval = resp.json()
        return retval

    async def _wait(self, run_id: str, timeout_s: int) -> dict[str, Any]:
        deadline = time.monotonic() + timeout_s + 60
        while True:
            status = (await self.client.get(f"/runs/{run_id}")).json()
            if status.get("status") in TERMINAL or time.monotonic() > deadline:
                return status
            await asyncio.sleep(2)

    async def _events(self, run_id: str) -> list[dict[str, Any]]:
        text = (await self.client.get(f"/runs/{run_id}/events")).text
        retval = [json.loads(line) for line in text.splitlines() if line.strip()]
        return retval

    async def _record(self, record: dict[str, Any]) -> None:
        async with self.lock:
            self.results.write(json.dumps(record, ensure_ascii=False) + "\n")
            self.results.flush()

    async def run_probe(self, model: str, probe: dict[str, Any]) -> None:
        cfg = self.cfg
        session_body: dict[str, Any] = {"provider": cfg.get("provider", "openrouter"), "model": model}
        if self.page_url:
            session_body["browser"] = {"url": self.page_url}
        if cfg.get("system_prompt"):
            session_body["system_prompt"] = cfg["system_prompt"]
        probe_id = probe["id"]
        base_record = {"model": model, "probe_id": probe_id}
        try:
            session = await self._post("/sessions", session_body)
        except Exception as exc:
            await self._record({**base_record, "turn": 0, "status": "session_failed", "error": str(exc)})
            print(f"  {model} / {probe_id}: session failed: {exc}", file=sys.stderr)
            return
        sid = session["session_id"]
        parent: str | None = None
        timeout_s = int(cfg.get("timeout_s", 300))
        try:
            for i, turn in enumerate(probe["turns"], start=1):
                body = {
                    "input": turn["input"],
                    "attachments": [_attachment(self.base / p) for p in turn.get("attachments", [])],
                    "probe_id": probe_id,
                    "idempotency_key": uuid.uuid4().hex,
                    "parent_run_id": parent,
                    "timeout_s": timeout_s,
                }
                t0 = time.monotonic()
                run_id = (await self._post(f"/sessions/{sid}/turns", body))["run_id"]
                status = await self._wait(run_id, timeout_s)
                events = await self._events(run_id)
                events_path = self.out_dir / _slug(model) / _slug(probe_id) / f"turn-{i}.jsonl"
                events_path.parent.mkdir(parents=True, exist_ok=True)
                events_path.write_text("".join(json.dumps(e, ensure_ascii=False) + "\n" for e in events),
                                       encoding="utf-8")
                record = {
                    **base_record,
                    "turn": i,
                    "run_id": run_id,
                    "status": status.get("status"),
                    "seconds": round(time.monotonic() - t0, 1),
                    "final_output": status.get("final_output"),
                    "error": status.get("error"),
                    "tool_calls": _tool_summary(events),
                    "config_digest": status.get("config_digest"),
                    "events_file": str(events_path.relative_to(self.out_dir)),
                }
                await self._record(record)
                print(f"  {model} / {probe_id} turn {i}: {record['status']} "
                      f"({record['seconds']}s, {len(record['tool_calls'])} tool calls)")
                if record["status"] != "completed":
                    break
                parent = run_id
        finally:
            await self.client.delete(f"/sessions/{sid}")

    async def run(self) -> None:
        cfg = self.cfg
        if cfg.get("page"):
            self.page_url = _serve_page(self.base / cfg["page"], int(cfg.get("page_port", 12378)))
            print(f"serving {self.page_url}")
        sem = asyncio.Semaphore(int(cfg.get("concurrency", 1)))

        async def one(model: str, probe: dict[str, Any]) -> None:
            async with sem:
                await self.run_probe(model, probe)

        await asyncio.gather(*(one(m, p) for m in cfg["models"] for p in cfg["probes"]))
        self.results.close()
        await self.client.aclose()
        print(f"results: {self.out_dir / 'results.jsonl'}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("config", type=Path)
    args = parser.parse_args()
    cfg = json.loads(args.config.read_text(encoding="utf-8"))
    token_env = cfg.get("token_env", "VOITTA_EVAL_TOKEN")
    token = os.environ.get(token_env)
    if not token:
        sys.exit(f"set {token_env} to an eval token from the backend's VOITTA_EVAL_TOKENS")
    asyncio.run(Driver(cfg, args.config.resolve().parent, token).run())


if __name__ == "__main__":
    main()
