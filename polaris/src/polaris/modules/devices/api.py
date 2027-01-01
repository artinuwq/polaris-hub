from __future__ import annotations

from fastapi import APIRouter, Depends, Header, HTTPException

from polaris.integrations.telegram.auth import TelegramWebAppUser
from polaris.modules.devices import service
from polaris.modules.devices.models import (
    DeviceHeartbeatRequest,
    DeviceRegisterRequest,
    DeviceRenameRequest,
)
from polaris.shared.auth import require_admin

router = APIRouter(prefix="/api/v1/devices", tags=["devices"])


def require_device(
    x_polaris_device_id: str | None = Header(default=None, alias="X-Polaris-Device-Id"),
    authorization: str | None = Header(default=None),
) -> dict:
    if not x_polaris_device_id or not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Нужны X-Polaris-Device-Id и Authorization: Bearer <token>")
    token = authorization.split(" ", 1)[1].strip()
    device = service.authenticate_device(x_polaris_device_id, token)
    if not device:
        raise HTTPException(status_code=401, detail="Устройство не авторизовано или доступ отозван")
    return device


@router.get("")
def list_devices(_user: TelegramWebAppUser | None = Depends(require_admin)):
    return {"success": True, "data": {"devices": [item.model_dump() for item in service.list_devices()]}}


@router.post("/registration-token")
def create_registration_token(_user: TelegramWebAppUser | None = Depends(require_admin)):
    token = service.generate_registration_token()
    return {"success": True, "data": token.model_dump()}


@router.post("/register")
def register_device(body: DeviceRegisterRequest):
    try:
        result = service.register_device(body)
    except service.DeviceRegistrationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"success": True, "data": result.model_dump()}


@router.post("/heartbeat")
def device_heartbeat(body: DeviceHeartbeatRequest, device: dict = Depends(require_device)):
    if not service.heartbeat(device["id"], body):
        raise HTTPException(status_code=401, detail="Устройство отключено")
    return {"success": True}


@router.get("/navigation")
def device_navigation(_device: dict = Depends(require_device)):
    return {"success": True, "data": service.navigation_catalog()}


@router.patch("/{device_id}")
def rename_device(
    device_id: str,
    body: DeviceRenameRequest,
    _user: TelegramWebAppUser | None = Depends(require_admin),
):
    try:
        result = service.rename_device(device_id, body.name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not result:
        raise HTTPException(status_code=404, detail="Устройство не найдено или уже отключено")
    return {"success": True, "data": result.model_dump()}


@router.delete("/{device_id}")
def revoke_device(device_id: str, _user: TelegramWebAppUser | None = Depends(require_admin)):
    result = service.revoke_device(device_id)
    if not result:
        raise HTTPException(status_code=404, detail="Устройство не найдено")
    return {"success": True, "data": result.model_dump()}
