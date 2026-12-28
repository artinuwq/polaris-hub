from __future__ import annotations

from pydantic import BaseModel, Field


class DeviceRegistrationTokenOut(BaseModel):
    token: str
    expires_at: str
    expires_in_seconds: int


class DeviceRegisterRequest(BaseModel):
    token: str = Field(..., min_length=1, max_length=256)
    hostname: str = Field(default="", max_length=128)
    device_name: str = Field(default="", max_length=128)
    os: str = Field(default="", max_length=64)
    architecture: str = Field(default="", max_length=64)
    app_version: str = Field(default="", max_length=64)


class DeviceRegisterResponse(BaseModel):
    device_id: str
    device_token: str
    heartbeat_interval_seconds: int


class DeviceHeartbeatRequest(BaseModel):
    app_version: str = Field(default="", max_length=64)


class DeviceRenameRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=80)


class DeviceOut(BaseModel):
    device_id: str
    name: str
    hostname: str
    os: str
    architecture: str
    app_version: str
    token_hint: str
    status: str
    created_at: str
    last_seen: str | None = None
    revoked_at: str | None = None
