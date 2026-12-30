"""Stories for the test recorder, read from a project's own pages on GitHub.

The ``test-stories`` plugin's settings name one repository, branch and folder, and its
activation hosts (Settings -> Plugins) name the sites the stories are for. The pages are
Markdown with numbered stories and examples; ``plugins/test-stories/docs`` describes the format.

No library reads this format. GitHub is two REST calls, so plain httpx does.
"""

from __future__ import annotations

import asyncio
import re
import time
from typing import Any
from urllib.parse import quote, urlsplit

import httpx

from app.services import host_activation, user_settings

PLUGIN = "test-stories"
API = "https://api.github.com"
CACHE_S = 300  # the panel asks again on every page load during a recording
MAX_PAGES = 100
MAX_EXPECTED = 8000  # what the recorder's "What should happen" field holds
MAX_COMMENT = 60_000  # GitHub refuses more than 65,536 characters, also in an issue
MAX_TITLE = 250  # GitHub refuses more than 256

_REPO = re.compile(r"[A-Za-z0-9-]+/[A-Za-z0-9._-]+")
_STORY = re.compile(r"### ([A-Z]+\d+)\. +(.+)")
_EXAMPLE = re.compile(r"- \*\*([A-Z]+\d+\.\d+)\*\* *(.*)")

_cache: dict[tuple, tuple[float, list[dict[str, Any]]]] = {}


class StoriesError(Exception):
    """Something the person can fix; the message is shown to them."""


def _config() -> dict[str, str]:
    conf = (user_settings.read().get("plugins") or {}).get(PLUGIN) or {}
    retval = {k: str(conf.get(k) or "").strip() for k in ("repo", "ref", "folder", "token")}
    return retval


def configured_for(site: str) -> bool:
    """Whether the person set up stories for this site (an origin)."""
    entries = host_activation.extra_hosts_map().get(PLUGIN, [])
    retval = bool(_config()["repo"]) and host_activation.matches(urlsplit(site).netloc, entries)
    return retval


def repo_name() -> str:
    return _repo(_config())


def _repo(conf: dict[str, str]) -> str:
    repo = conf["repo"]
    if not _REPO.fullmatch(repo) or repo.split("/")[1] in (".", ".."):
        raise StoriesError("The repository in Settings must look like owner/name.")
    return repo


def _contents_url(repo: str, path: str) -> str:
    parts = [p for p in path.split("/") if p]
    if any(p in (".", "..") for p in parts):
        raise StoriesError("The folder in Settings is not a valid path.")
    retval = f"{API}/repos/{repo}/contents/{'/'.join(quote(p, safe='') for p in parts)}"
    return retval


def _client(token: str) -> httpx.AsyncClient:
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "voitta-bookmarklet"}
    if token:
        if not token.isascii() or any(c.isspace() for c in token):
            raise StoriesError("The GitHub token in Settings contains characters that no token has.")
        headers["Authorization"] = f"Bearer {token}"
    retval = httpx.AsyncClient(headers=headers, timeout=15)
    return retval


def _check(r: httpx.Response, doing: str, needs: str) -> None:
    if r.is_success:
        return
    if r.status_code == 401:
        raise StoriesError("GitHub does not accept the token in Settings. It may have expired.")
    if r.headers.get("x-ratelimit-remaining") == "0":
        raise StoriesError("GitHub's limit on requests is used up. Try again later.")
    if r.status_code in (403, 404):
        raise StoriesError(f"GitHub answered {r.status_code} when {doing}. Check the settings, and that the token has {needs}.")
    raise StoriesError(f"GitHub answered {r.status_code} when {doing}.")


def parse_page(text: str, repo: str) -> list[dict[str, Any]]:
    """The stories of one page that can be tried: not the planned or dropped ones."""
    lines = text.replace("\r\n", "\n").split("\n")
    # The page's issue: the first link to one in this repository on its "Work:" line.
    work = next((line for line in lines if "**Work:**" in line), "").split("**Work:**")[-1]
    link = re.search(rf"github\.com/{re.escape(repo)}/issues/(\d+)", work, re.I)
    issue = int(link.group(1)) if link else None

    blocks: list[tuple[str, str, list[str]]] = []
    body: list[str] | None = None
    for line in lines:
        head = _STORY.fullmatch(line.rstrip())
        if head:
            body = []
            blocks.append((head.group(1), head.group(2).strip(), body))
        elif re.match(r"#{1,3} ", line):
            body = None
        elif body is not None:
            body.append(line)

    stories = []
    for number, title, body in blocks:
        joined = "\n".join(body).strip()
        if re.search(r"^\*Status: *(Planned|Dropped)\b", joined, re.M):
            continue
        examples: list[dict[str, str]] = []
        open_example = False
        for line in body:
            m = _EXAMPLE.match(line)
            if m:
                examples.append({"id": m.group(1), "text": m.group(2).strip()})
                open_example = True
            elif open_example and line.startswith("  ") and line.strip():
                examples[-1]["text"] += " " + line.strip()  # an example goes on over the next lines
            else:
                open_example = False
        examples = [e for e in examples if not e["text"].startswith("Dropped")]
        if not examples:
            continue
        plain = re.sub(r"\*\*(.+?)\*\*", r"\1", re.sub(r"^\*Status:[^*]*\*\n*", "", joined, flags=re.M))
        stories.append({
            "id": number, "title": title, "issue": issue, "examples": examples,
            "expected": f"{number}. {title}\n\n{plain}"[:MAX_EXPECTED],
        })
    return stories


async def list_stories() -> list[dict[str, Any]]:
    conf = _config()
    repo = _repo(conf)
    key = (repo, conf["ref"], conf["folder"], conf["token"])
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < CACHE_S:
        return hit[1]
    params = {"ref": conf["ref"]} if conf["ref"] else {}
    doing, needs = "reading the story pages", "Contents: Read-only for this repository"
    async with _client(conf["token"]) as gh:
        r = await gh.get(_contents_url(repo, conf["folder"]), params=params)
        _check(r, doing, needs)
        listing = r.json()
        if not isinstance(listing, list):
            raise StoriesError("The folder in Settings is a file, not a folder.")
        paths = [f["path"] for f in listing if f.get("type") == "file" and f["name"].endswith(".md")][:MAX_PAGES]
        pages = await asyncio.gather(*(
            gh.get(_contents_url(repo, p), params=params, headers={"Accept": "application/vnd.github.raw+json"})
            for p in paths
        ))
    stories = []
    for page in pages:
        _check(page, doing, needs)
        stories += parse_page(page.text, repo)
    if len(_cache) > 20:
        _cache.clear()
    _cache[key] = (time.monotonic(), stories)
    return stories


async def _post(path: str, doing: str, payload: dict[str, str]) -> dict[str, Any]:
    conf = _config()
    repo = _repo(conf)
    if not conf["token"]:
        raise StoriesError("Posting needs a GitHub token in Settings.")
    async with _client(conf["token"]) as gh:
        r = await gh.post(f"{API}/repos/{repo}/{path}", json=payload)
    _check(r, doing, "Issues: Read and write for this repository")
    return r.json()


async def post_comment(issue: int, body: str) -> str:
    """Post one comment and return its address."""
    made = await _post(f"issues/{issue}/comments", f"posting to #{issue}", {"body": body})
    return made["html_url"]


async def create_issue(title: str, body: str) -> dict[str, Any]:
    """Create one issue and return its address and number."""
    made = await _post("issues", "creating the issue", {"title": title, "body": body})
    retval = {"url": made["html_url"], "number": made["number"]}
    return retval
