from __future__ import annotations

from fastapi import APIRouter, Body, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from polaris.infra.settings import Settings
from polaris.integrations.telegram.auth import TelegramWebAppUser, authenticate_webapp
from polaris.modules.stories import repository
from polaris.shared.auth import require_admin
from polaris.shared.exceptions import AuthorizationError

router = APIRouter(prefix="/api/stories", tags=["stories"])
settings = Settings.from_env()


class StoryInput(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(min_length=1, max_length=200_000)
    published: bool = False


class StoryUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=160)
    body: str | None = Field(default=None, min_length=1, max_length=200_000)
    published: bool | None = None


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

    return require_admin(None, x_polaris_token)


def _is_admin(user: TelegramWebAppUser | None) -> bool:
    return user is None or user.id in settings.telegram_admin_ids


def _require_commenter(user: TelegramWebAppUser | None) -> TelegramWebAppUser:
    if user is None:
        raise HTTPException(status_code=403, detail="Для комментария откройте Mini App в Telegram")
    return user


@router.get("")
def list_stories(user: TelegramWebAppUser | None = Depends(require_story_access)):
    stories = repository.list_stories(published_only=not _is_admin(user))
    return {"success": True, "data": {"stories": stories}}


@router.post("")
def create_story(body: StoryInput = Body(...), _user: TelegramWebAppUser | None = Depends(require_admin)):
    title = body.title.strip()
    if not title or not body.body.strip():
        raise HTTPException(status_code=422, detail="Название и текст истории не могут быть пустыми")
    owner_id = _user.id if _user is not None else (settings.telegram_admin_ids[0] if settings.telegram_admin_ids else 0)
    story = repository.create_story(title, body.body, body.published, owner_id)
    return {"success": True, "data": story}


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
    user: TelegramWebAppUser | None = Depends(require_story_access),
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
    story = repository.get_story(story_id)
    if story is None or (not story["published"] and not _is_admin(user)):
        raise HTTPException(status_code=404, detail="История не найдена")
    story["can_view_comments"] = user is None or user.id == story["owner_id"]
    if not _is_admin(user):
        story.pop("owner_id")
    return {"success": True, "data": story}


@router.patch("/{story_id}")
def update_story(
    story_id: str,
    body: StoryUpdate = Body(...),
    _user: TelegramWebAppUser | None = Depends(require_admin),
):
    if body.title is None and body.body is None and body.published is None:
        raise HTTPException(status_code=422, detail="Укажите хотя бы одно поле для изменения")
    if body.title is not None and not body.title.strip():
        raise HTTPException(status_code=422, detail="Название не может быть пустым")
    if body.body is not None and not body.body.strip():
        raise HTTPException(status_code=422, detail="Текст истории не может быть пустым")
    story = repository.update_story(
        story_id,
        title=body.title.strip() if body.title is not None else None,
        body=body.body,
        published=body.published,
    )
    if story is None:
        raise HTTPException(status_code=404, detail="История не найдена")
    return {"success": True, "data": story}


@router.delete("/{story_id}")
def delete_story(story_id: str, _user: TelegramWebAppUser | None = Depends(require_admin)):
    if not repository.delete_story(story_id):
        raise HTTPException(status_code=404, detail="История не найдена")
    return {"success": True, "data": {"deleted": story_id}}


