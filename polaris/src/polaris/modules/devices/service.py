from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from polaris.modules.devices import repository as repo
from polaris.modules.devices.models import (
    DeviceHeartbeatRequest,
    DeviceOut,
    DeviceRegisterRequest,
    DeviceRegisterResponse,
    DeviceRegistrationTokenOut,
)

REGISTRATION_TOKEN_TTL_SECONDS = 900
HEARTBEAT_INTERVAL_SECONDS = 60
OFFLINE_THRESHOLD_SECONDS = 180

NAVIGATION_CATALOG = {
    "version": 1,
    "spaces": [
        {
            "id": "time",
            "title": "Time Management",
            "icon": "calendar",
            "sections": [
                {"id": "tasks", "title": "Задачи", "icon": "tasks", "route": "tasks"},
                {"id": "calendar", "title": "Календарь", "icon": "calendar", "route": "calendar"},
                {"id": "finance", "title": "Финансы", "icon": "finance", "route": "finance"},
                {"id": "email", "title": "Почта", "icon": "mail", "route": "email"},
            ],
        },
        {
            "id": "infrastructure",
            "title": "Infrastructure",
            "icon": "servers",
            "sections": [
                {"id": "servers", "title": "Серверы", "icon": "servers", "route": "servers"},
            ],
        },
        {
            "id": "home",
            "title": "Умный дом и Athena",
            "icon": "home",
            "sections": [
                {"id": "home", "title": "Умный дом", "icon": "home", "route": "home"},
                {"id": "athena", "title": "Athena", "icon": "athena", "route": "athena"},
            ],
        },
        {
            "id": "files",
            "title": "Файлы и хранилище",
            "icon": "folder",
            "sections": [
                {"id": "files", "title": "Файлы", "icon": "folder", "route": "files"},
                {"id": "storage", "title": "Хранилище", "icon": "database", "route": "storage"},
            ],
        },
        {
            "id": "other",
            "title": "Other",
            "icon": "image",
            "sections": [
                {"id": "story", "title": "Story", "icon": "book", "route": "story"},
                {"id": "meme", "title": "Meme", "icon": "image", "route": "meme"},
            ],
        },
        {
            "id": "overview",
            "title": "Обзор и настройки",
            "icon": "star",
            "sections": [
                {"id": "attention", "title": "Главная", "icon": "star", "route": "attention"},
                {"id": "settings", "title": "Настройки", "icon": "settings", "route": "settings"},
            ],
        },
    ],
}


class DeviceRegistrationError(ValueError):
    pass


def generate_registration_token() -> DeviceRegistrationTokenOut:
    token, expires_at = repo.create_registration_token(REGISTRATION_TOKEN_TTL_SECONDS)
    return DeviceRegistrationTokenOut(
        token=token,
        expires_at=expires_at,
        expires_in_seconds=REGISTRATION_TOKEN_TTL_SECONDS,
    )


def register_device(payload: DeviceRegisterRequest) -> DeviceRegisterResponse:
    hostname = payload.hostname.strip()[:128]
    name = payload.device_name.strip() or hostname or "Polaris Device"
    device_token = repo.generate_token("plr_device")
    try:
        row = repo.register_device(
            payload.token,
            name=name[:80],
            hostname=hostname,
            os_name=payload.os.strip()[:64],
            architecture=payload.architecture.strip()[:64],
            app_version=payload.app_version.strip()[:64],
            device_token=device_token,
        )
    except ValueError as exc:
        raise DeviceRegistrationError(str(exc)) from exc
    return DeviceRegisterResponse(
        device_id=row["id"],
        device_token=device_token,
        heartbeat_interval_seconds=HEARTBEAT_INTERVAL_SECONDS,
    )


def authenticate_device(device_id: str, token: str) -> dict[str, Any] | None:
    return repo.authenticate_device(device_id, token)


def navigation_catalog() -> dict[str, Any]:
    return NAVIGATION_CATALOG


def heartbeat(device_id: str, payload: DeviceHeartbeatRequest) -> bool:
    return repo.record_heartbeat(device_id, payload.app_version.strip()[:64])


def _status(row: dict[str, Any]) -> str:
    if row.get("revoked_at"):
        return "revoked"
    last_seen = row.get("last_seen")
    if not last_seen:
        return "offline"
    try:
        seen = datetime.fromisoformat(str(last_seen).replace("Z", "+00:00"))
    except ValueError:
        return "offline"
    return "online" if (datetime.now(timezone.utc) - seen).total_seconds() <= OFFLINE_THRESHOLD_SECONDS else "offline"


def _to_model(row: dict[str, Any]) -> DeviceOut:
    return DeviceOut(
        device_id=row["id"],
        name=row["name"],
        hostname=row.get("hostname", ""),
        os=row.get("os", ""),
        architecture=row.get("architecture", ""),
        app_version=row.get("app_version", ""),
        token_hint=row.get("token_hint", ""),
        status=_status(row),
        created_at=row["created_at"],
        last_seen=row.get("last_seen"),
        revoked_at=row.get("revoked_at"),
    )


def list_devices() -> list[DeviceOut]:
    return [_to_model(row) for row in repo.get_all_devices()]


def rename_device(device_id: str, name: str) -> DeviceOut | None:
    normalized = " ".join(name.split())
    if not normalized or len(normalized) > 80 or any(ord(char) < 32 for char in normalized):
        raise ValueError("Название устройства должно содержать от 1 до 80 символов")
    row = repo.update_device_name(device_id, normalized)
    return _to_model(row) if row else None


def revoke_device(device_id: str) -> DeviceOut | None:
    row = repo.revoke_device(device_id)
    return _to_model(row) if row else None
