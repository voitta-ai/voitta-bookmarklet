"""Stories for the test recorder (app.services.stories).

Only the extension's own pages may call these, not the widget: the widget's requests can be made
by any script on the page, and the stories and the GitHub token belong to the person testing.
"""

from __future__ import annotations

import logging

import httpx
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.services import site_check, stories, users
from app.services.current_user import get_current_email

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/stories")


def _site(request: Request, site: str) -> str | None:
    """The approved site that has stories set up, or None."""
    if not site_check.is_own(request.scope):
        raise HTTPException(403, "Only the Voitta extension can use this.")
    origin = users.normalize_origin(site)
    owner = get_current_email() or users.LOCAL_OWNER
    if not origin or not users.site_approved(owner, origin) or not stories.configured_for(origin):
        return None
    return origin


@router.get("")
async def get_stories(request: Request, site: str) -> dict:
    if _site(request, site) is None:
        return {"configured": False, "stories": []}
    try:
        return {"configured": True, "repo": stories.repo_name(), "stories": await stories.list_stories()}
    except stories.StoriesError as exc:
        return {"configured": True, "stories": [], "error": str(exc)}
    except httpx.HTTPError:
        logger.warning("stories: GitHub unreachable", exc_info=True)
        return {"configured": True, "stories": [], "error": "GitHub could not be reached."}


class Post(BaseModel):
    site: str
    repo: str
    body: str = Field(min_length=1, max_length=stories.MAX_COMMENT)


class Comment(Post):
    issue: int = Field(gt=0)


class Issue(Post):
    title: str = Field(min_length=1, max_length=stories.MAX_TITLE)


def _check_post(request: Request, p: Post) -> None:
    if _site(request, p.site) is None:
        raise HTTPException(400, "No stories are set up for this site.")
    # The person agreed to post to the repository they were shown.
    if p.repo != stories.repo_name():
        raise HTTPException(409, "The repository in Settings has changed. Reload the page.")


@router.post("/comment")
async def comment(request: Request, c: Comment) -> dict:
    try:
        _check_post(request, c)
        return {"url": await stories.post_comment(c.issue, c.body)}
    except stories.StoriesError as exc:
        raise HTTPException(502, str(exc)) from exc
    except httpx.HTTPError as exc:
        logger.warning("stories: comment failed", exc_info=True)
        raise HTTPException(502, "GitHub did not answer. Look at the issue before you try again.") from exc


@router.post("/issue")
async def issue(request: Request, i: Issue) -> dict:
    try:
        _check_post(request, i)
        return await stories.create_issue(i.title, i.body)
    except stories.StoriesError as exc:
        raise HTTPException(502, str(exc)) from exc
    except httpx.HTTPError as exc:
        logger.warning("stories: creating an issue failed", exc_info=True)
        raise HTTPException(502, "GitHub did not answer. Look at the repository's issues before you try again.") from exc
