from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
import subprocess

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from polaris.infra.migrations import migrate
from polaris.infra.settings import Settings
from polaris.integrations.telegram.auth import TelegramWebAppUser, authenticate_webapp
from polaris.modules.calendar.api import router as calendar_router
from polaris.modules.events.api import router as events_router
from polaris.modules.finance.api import router as finance_router
from polaris.modules.servers.api import admin_router as servers_admin_router
from polaris.modules.servers.api import agent_router as servers_agent_router
from polaris.modules.devices.api import router as devices_router
from polaris.modules.todo.api import router as tasks_router
from polaris.modules.attention.api import router as attention_router
from polaris.modules.mail.api import router as mail_router
from polaris.modules.stories import repository as stories_repository
from polaris.modules.stories.api import router as stories_router
import logging

from polaris.shared.auth import authenticated_device_user
from polaris.shared.exceptions import AuthorizationError, PolarisError
from polaris.update.manager import UpdateManager

settings = Settings.from_env()
FRONTEND_DIR = Path(__file__).resolve().parents[3] / "frontend"


def _git_version() -> str:
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=Path(__file__).resolve().parents[3],
        ).decode().strip()
    except Exception:
        return "dev"


VERSION = _git_version()


def _render_index(*, forge_embed: bool = False) -> str:
    template = (FRONTEND_DIR / "index.html").read_text(encoding="utf-8")
    telegram_script = "" if forge_embed else '<script src="https://telegram.org/js/telegram-web-app.js"></script>'
    template = template.replace("{{ TELEGRAM_WEBAPP_SCRIPT }}", telegram_script)
    return template.replace("{{ VERSION }}", VERSION)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Application lifespan: run migrations on startup."""
    # Единая точка миграций (polaris.infra.migrations): Bot вызывает её же, процессы друг друга ждут.
    migrate()
    try:
        # Storage не должен ронять весь сервис: при любых проблемах он остаётся unavailable
        from polaris.storage import init_storage

        init_storage(settings)
    except Exception:  # noqa: BLE001
        logging.getLogger(__name__).exception("Storage отключён: ошибка запуска")
    try:
        yield
    finally:
        if s3_app is not None:
            s3_app.close()
        try:
            from polaris.storage import shutdown_storage

            shutdown_storage()
        except Exception:  # noqa: BLE001
            logging.getLogger(__name__).exception("Storage: ошибка остановки")


app = FastAPI(title="Polaris API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class TgAuthBody(BaseModel):
    initData: str = Field(default="", description="Telegram.WebApp.initData")


# ─── Auth dependency ───


def _user_from_init_data(init_data: str) -> TelegramWebAppUser:
    return authenticate_webapp(
        init_data,
        settings.telegram_bot_token,
        admin_ids=settings.telegram_admin_ids,
        require_admin=True,
        max_age_seconds=settings.telegram_init_data_max_age,
    )


def _require_admin(
    x_telegram_init_data: str | None = Header(default=None, alias="X-Telegram-Init-Data"),
    x_polaris_token: str | None = Header(default=None, alias="X-Polaris-Token"),
    x_polaris_device_id: str | None = Header(default=None, alias="X-Polaris-Device-Id"),
    authorization: str | None = Header(default=None),
) -> TelegramWebAppUser | None:
    """Доступ: Telegram admin, API token, or an active registered device."""
    if x_telegram_init_data:
        try:
            return _user_from_init_data(x_telegram_init_data)
        except AuthorizationError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

    device_user = authenticated_device_user(x_polaris_device_id, authorization)
    if device_user is not None:
        return device_user

    expected = settings.update_api_token
    if expected and x_polaris_token == expected:
        return None

    if settings.debug and not expected and not settings.telegram_bot_token:
        return None

    raise HTTPException(
        status_code=401,
        detail="Откройте Mini App из Telegram, передайте X-Polaris-Token или авторизуйте устройство",
    )


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/api/tg/auth")
def tg_auth(body: TgAuthBody):
    """Проверить Mini App и выдать полный либо ограниченный доступ к историям."""
    try:
        user = authenticate_webapp(
            body.initData,
            settings.telegram_bot_token,
            admin_ids=settings.telegram_admin_ids,
            require_admin=False,
            max_age_seconds=settings.telegram_init_data_max_age,
        )
        is_admin = user.id in settings.telegram_admin_ids
        if not is_admin and not stories_repository.has_reader_access(user.id):
            raise AuthorizationError("Нет доступа: попросите владельца открыть доступ к историям")
        return _me_payload(user, is_admin=is_admin)
    except AuthorizationError as exc:
        raise HTTPException(status_code=401, detail=str(exc)) from exc


@app.get("/api/me")
def me(user: TelegramWebAppUser | None = Depends(_require_admin)):
    return _me_payload(user)


@app.get("/api/update/status")
def update_status(_user: TelegramWebAppUser | None = Depends(_require_admin)):
    try:
        status = UpdateManager(settings).check()
        return {
            "success": True,
            "message": status.message,
            "data": {
                "branch": status.branch,
                "local_sha": status.local_sha,
                "remote_sha": status.remote_sha,
                "up_to_date": status.up_to_date,
                "dirty": status.dirty,
            },
        }
    except PolarisError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/update")
def run_update(_user: TelegramWebAppUser | None = Depends(_require_admin)):
    try:
        result = UpdateManager(settings).apply()
        return {
            "success": True,
            "message": result.message,
            "data": {
                "previous_sha": result.previous_sha,
                "current_sha": result.current_sha,
                "restarted": result.restarted,
            },
        }
    except PolarisError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/restart")
def restart_service(_user: TelegramWebAppUser | None = Depends(_require_admin)):
    try:
        restarted, message = UpdateManager(settings).restart_service()
        return {
            "success": True,
            "message": message,
            "data": {
                "restarted": restarted,
            },
        }
    except PolarisError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ─── Include routers ───
app.include_router(tasks_router)
app.include_router(calendar_router)
app.include_router(events_router)
app.include_router(finance_router)
app.include_router(servers_admin_router)
app.include_router(servers_agent_router)
app.include_router(devices_router)
app.include_router(attention_router)
app.include_router(mail_router)
app.include_router(stories_router)
try:
    # Athena API не должна ронять весь сервис, если с ней что-то не так
    from polaris.modules.athena.api import admin_router as agent_router
    from polaris.modules.athena.api import router as athena_router

    app.include_router(athena_router)
    app.include_router(agent_router)
except Exception:  # noqa: BLE001
    logging.getLogger(__name__).exception("Athena API отключена: ошибка импорта")

# API управления Storage (раздел Storage в Mini App): только для админа, не должен ронять сервис
try:
    from polaris.modules.storage.api import router as storage_router

    app.include_router(storage_router)
except Exception:  # noqa: BLE001
    logging.getLogger(__name__).exception("Storage management API отключён: ошибка импорта")

# Polaris Meme (библиотека изображений поверх Storage): не должен ронять сервис, если с ним что-то не так
try:
    from polaris.modules.meme.api import router as meme_router

    app.include_router(meme_router)
except Exception:  # noqa: BLE001
    logging.getLogger(__name__).exception("Meme API отключён: ошибка импорта")

# S3-совместимый API поверх Storage (выключен по умолчанию, S3_ENABLED=true). Как и Athena, не должен ронять сервис.
s3_app = None
try:
    from polaris.s3 import create_s3_app

    s3_app = create_s3_app(settings)
    if s3_app is not None:
        app.mount(s3_app.config.path_prefix, s3_app, name="s3")
except Exception:  # noqa: BLE001
    s3_app = None
    logging.getLogger(__name__).exception("S3 API отключён: ошибка запуска")


# ─── Helpers ───


def _me_payload(user: TelegramWebAppUser | None, *, is_admin: bool = True) -> dict:
    if user is None:
        return {
            "success": True,
            "ok": True,
            "message": "Авторизован по API-токену",
            "data": {"auth": "token", "is_admin": True},
        }
    is_device = bool(user.username and user.username.startswith("forge-device-"))
    return {
        "success": True,
        "ok": True,
        "message": f"Привет, {user.display_name}",
        "data": {
            "auth": "device" if is_device else "telegram",
            "is_admin": is_admin,
            "can_read_stories": True,
            "id": user.id,
            "username": user.username,
            "first_name": user.first_name,
            "last_name": user.last_name,
            "display_name": user.display_name,
        },
        "user": {
            "id": user.id,
            "username": user.username,
            "first_name": user.first_name,
        },
    }


# ─── Static files & SPA fallback ───

class NoCacheStaticFiles(StaticFiles):
    """Файлы отдаются с ETag, но браузер обязан сверяться с сервером перед каждым использованием.

    Без этого Telegram WebView и браузеры держат старый app.js/index.html после обновления
    и новые экраны «не появляются» (304 Not Modified — это дёшево, трафика почти нет).
    """

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


if FRONTEND_DIR.exists():
    assets_dir = FRONTEND_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", NoCacheStaticFiles(directory=assets_dir), name="assets")

    @app.get("/", response_class=HTMLResponse)
    def mini_app(request: Request):
        forge_embed = request.query_params.get("forge_embed") == "1"
        return HTMLResponse(
            content=_render_index(forge_embed=forge_embed),
            headers={"Cache-Control": "no-cache"},
        )
