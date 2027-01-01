"""API router for Attention Engine."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query

from polaris.integrations.telegram.auth import TelegramWebAppUser
from polaris.shared.auth import require_admin, settings as auth_settings
from polaris.modules.attention import service
from polaris.modules.attention.models import (
    AttentionFeed,
    UserActionRequest,
    UserAction,
)

router = APIRouter(prefix="/api/attention", tags=["attention"])


def require_attention_user(
    _user: TelegramWebAppUser | None = Depends(require_admin),
) -> TelegramWebAppUser:
    if _user is not None:
        return _user
    admin_id = auth_settings.telegram_admin_ids[0] if auth_settings.telegram_admin_ids else 0
    return TelegramWebAppUser(id=admin_id, first_name="Polaris Admin")


@router.get("/feed")
def attention_feed(
    _user: TelegramWebAppUser = Depends(require_attention_user),
):
    """Get ranked attention feed for current user."""
    feed: AttentionFeed = service.get_attention_feed(str(_user.id))
    return {
        "success": True,
        "data": feed.model_dump(),
    }


@router.post("/action")
def attention_action(
    request: UserActionRequest,
    _user: TelegramWebAppUser = Depends(require_attention_user),
):
    """Perform user action on an attention item (dismiss/snooze/pin)."""
    try:
        result = service.perform_user_action(str(_user.id), request)
        return {"success": True, "data": result}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/action/{item_id}/{action}")
def attention_remove_action(
    item_id: str,
    action: UserAction,
    _user: TelegramWebAppUser = Depends(require_attention_user),
):
    """Remove a user action (unpin, unsnooze, undismiss)."""
    ok = service.remove_user_action(str(_user.id), item_id, action)
    return {"success": True, "data": {"removed": ok}}