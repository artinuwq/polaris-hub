from __future__ import annotations

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field

from polaris.infra.settings import Settings
from polaris.integrations.telegram.auth import TelegramWebAppUser, authenticate_webapp
from polaris.modules.devices import service as devices_service
from polaris.modules.stories import repository
from polaris.modules.stories.service import (
    DEFAULT_PROJECT_ID,
    THEMES,
    StoryServiceError,
    get_story_service,
)
from polaris.shared.auth import is_authenticated_device, require_admin
from polaris.shared.exceptions import AuthorizationError

router = APIRouter(prefix="/api/stories", tags=["stories"])
settings = Settings.from_env()


class StoryInput(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(min_length=1, max_length=200_000)
    project_id: str = DEFAULT_PROJECT_ID
    published: bool = False


class StoryUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=160)
    body: str | None = Field(default=None, min_length=1, max_length=200_000)
    project_id: str | None = None
    published: bool | None = None


class ProjectInput(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    theme: str
    parent_id: str | None = None


class ReaderInput(BaseModel):
    user_id: int = Field(gt=0)


class CommentInput(BaseModel):
    body: str = Field(min_length=1, max_length=4000)
    quote: str = Field(default="", max_length=5000)
    quote_prefix: str = Field(default="", max_length=120)
    quote_suffix: str = Field(default="", max_length=120)


def require_story_access(
    x_telegram_init_data: str | None = Header(default=None, alias="X-Telegram-Init-Data"),
    x_polaris_token: str | None = Header(default=None, alias="X-Polaris-Token"),
    x_polaris_device_id: str | None = Header(default=None, alias="X-Polaris-Device-Id"),
    authorization: str | None = Header(default=None),
) -> TelegramWebAppUser | None:
    if x_telegram_init_data:
        try:
            user = authenticate_webapp(
                x_telegram_init_data,
                settings.telegram_bot_token,
                max_age_seconds=settings.telegram_init_data_max_age,
                require_admin=False,
            )
        except AuthorizationError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        if user.id in settings.telegram_admin_ids or repository.has_reader_access(user.id):
            return user
        raise HTTPException(status_code=403, detail="У вас нет разрешения на чтение историй")

    return require_admin(None, x_polaris_token, x_polaris_device_id, authorization)


def _is_admin(user: TelegramWebAppUser | None) -> bool:
    return user is None or user.id in settings.telegram_admin_ids


def _require_commenter(user: TelegramWebAppUser | None) -> TelegramWebAppUser:
    if user is None:
        raise HTTPException(status_code=403, detail="Для комментария откройте Mini App в Telegram")
    return user


def require_story_commenter(
    x_telegram_init_data: str | None = Header(default=None, alias="X-Telegram-Init-Data"),
    x_polaris_token: str | None = Header(default=None, alias="X-Polaris-Token"),
    x_polaris_device_id: str | None = Header(default=None, alias="X-Polaris-Device-Id"),
    authorization: str | None = Header(default=None),
) -> TelegramWebAppUser:
    user = require_story_access(
        x_telegram_init_data,
        x_polaris_token,
        x_polaris_device_id,
        authorization,
    )
    if user is not None:
        return user
    if is_authenticated_device(x_polaris_device_id, authorization):
        device = devices_service.authenticate_device(x_polaris_device_id, authorization.partition(" ")[2].strip())
        if device is not None:
            admin_id = settings.telegram_admin_ids[0] if settings.telegram_admin_ids else 0
            return TelegramWebAppUser(id=admin_id, first_name=device.get("name") or "Polaris Forge")
    raise HTTPException(status_code=403, detail="Для комментария откройте Mini App в Telegram")


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except StoryServiceError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from None


def _project_payload(project: dict) -> dict:
    return {key: project[key] for key in ("id", "name", "theme", "created_at", "story_count", "parent_id") if key in project}


def _story_payload(story: dict, *, include_body: bool = False) -> dict:
    fields = ("id", "title", "project_id", "project_name", "project_theme",
              "published", "created_at", "updated_at", "can_view_comments", "storage_warning")
    result = {key: story[key] for key in fields if key in story}
    if include_body:
        result["body"] = story["body"]
        if "comment_quotes" in story:
            result["comment_quotes"] = story["comment_quotes"]
    return result


@router.get("")
def list_stories(
    project_id: str | None = Query(default=None),
    user: TelegramWebAppUser | None = Depends(require_story_access),
):
    stories = _run(
        get_story_service().list_stories,
        published_only=not _is_admin(user),
        project_id=project_id,
    )
    return {"success": True, "data": {"stories": [_story_payload(story) for story in stories]}}


@router.post("")
def create_story(body: StoryInput = Body(...), _user: TelegramWebAppUser | None = Depends(require_admin)):
    title = body.title.strip()
    if not title or not body.body.strip():
        raise HTTPException(status_code=422, detail="Название и текст истории не могут быть пустыми")
    owner_id = _user.id if _user is not None else (settings.telegram_admin_ids[0] if settings.telegram_admin_ids else 0)
    story = _run(
        get_story_service().create_story,
        title,
        body.body,
        body.project_id,
        body.published,
        owner_id,
    )
    return {"success": True, "data": _story_payload(story)}


@router.get("/projects")
def list_projects(user: TelegramWebAppUser | None = Depends(require_story_access)):
    projects = _run(get_story_service().list_projects, published_only=not _is_admin(user))
    return {"success": True, "data": {"projects": [_project_payload(project) for project in projects]}}


@router.post("/projects")
def create_project(body: ProjectInput = Body(...), _user: TelegramWebAppUser | None = Depends(require_admin)):
    if body.theme not in THEMES:
        raise HTTPException(status_code=422, detail="Выберите одну из доступных тем оформления")
    project = _run(get_story_service().create_project, body.name, body.theme, body.parent_id)
    return {"success": True, "data": _project_payload(project)}


@router.get("/access")
def list_readers(_user: TelegramWebAppUser | None = Depends(require_admin)):
    return {"success": True, "data": {"readers": repository.list_readers()}}


@router.post("/access")
def add_reader(body: ReaderInput = Body(...), _user: TelegramWebAppUser | None = Depends(require_admin)):
    return {"success": True, "data": repository.add_reader(body.user_id)}


@router.delete("/access/{user_id}")
def remove_reader(user_id: int, _user: TelegramWebAppUser | None = Depends(require_admin)):
    return {"success": True, "data": {"removed": repository.remove_reader(user_id)}}


@router.get("/{story_id}/comments")
def get_comments(story_id: str, user: TelegramWebAppUser | None = Depends(require_admin)):
    story = repository.get_story(story_id)
    if story is None:
        raise HTTPException(status_code=404, detail="История не найдена")
    if user is not None and user.id != story["owner_id"]:
        raise HTTPException(status_code=403, detail="Комментарии доступны только автору истории")
    return {"success": True, "data": {"comments": repository.list_comments(story_id)}}


@router.post("/{story_id}/comments")
def add_comment(
    story_id: str,
    body: CommentInput = Body(...),
    user: TelegramWebAppUser = Depends(require_story_commenter),
):
    commenter = _require_commenter(user)
    comment_text = body.body.strip()
    if not comment_text:
        raise HTTPException(status_code=422, detail="Комментарий не может быть пустым")
    story = repository.get_story(story_id)
    if story is None or not story["published"]:
        raise HTTPException(status_code=404, detail="Опубликованная история не найдена")
    comment = repository.add_comment(
        story_id,
        commenter.id,
        commenter.display_name,
        body.quote,
        body.quote_prefix,
        body.quote_suffix,
        comment_text,
    )
    if comment is None:
        raise HTTPException(status_code=404, detail="Опубликованная история не найдена")
    return {"success": True, "data": {"created": True}}


@router.get("/{story_id}")
def get_story(story_id: str, user: TelegramWebAppUser | None = Depends(require_story_access)):
    story = _run(
        get_story_service().get_story,
        story_id,
        published_only=not _is_admin(user),
    )
    if story is None:
        raise HTTPException(status_code=404, detail="История не найдена")
    story["can_view_comments"] = user is None or user.id == story["owner_id"]
    story["comment_quotes"] = repository.list_comment_quotes(story_id)
    return {"success": True, "data": _story_payload(story, include_body=True)}


@router.patch("/{story_id}")
def update_story(
    story_id: str,
    body: StoryUpdate = Body(...),
    _user: TelegramWebAppUser | None = Depends(require_admin),
):
    if body.title is None and body.body is None and body.project_id is None and body.published is None:
        raise HTTPException(status_code=422, detail="Укажите хотя бы одно поле для изменения")
    if body.title is not None and not body.title.strip():
        raise HTTPException(status_code=422, detail="Название не может быть пустым")
    if body.body is not None and not body.body.strip():
        raise HTTPException(status_code=422, detail="Текст истории не может быть пустым")
    story = _run(
        get_story_service().update_story,
        story_id,
        title=body.title.strip() if body.title is not None else None,
        body=body.body,
        project_id=body.project_id,
        published=body.published,
    )
    if story is None:
        raise HTTPException(status_code=404, detail="История не найдена")
    return {"success": True, "data": _story_payload(story)}


@router.delete("/{story_id}")
def delete_story(story_id: str, _user: TelegramWebAppUser | None = Depends(require_admin)):
    result = _run(get_story_service().delete_story, story_id)
    if result is None:
        raise HTTPException(status_code=404, detail="История не найдена")
    return {"success": True, "data": result}


