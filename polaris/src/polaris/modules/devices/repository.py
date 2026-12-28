from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from polaris.infra.database import get_db


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def generate_uuid() -> str:
    return str(uuid.uuid4())


def generate_token(prefix: str) -> str:
    return f"{prefix}_{secrets.token_urlsafe(32)}"


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_registration_token(ttl_seconds: int) -> tuple[str, str]:
    raw_token = generate_token("plr_device_reg")
    expires_iso = (datetime.now(timezone.utc) + timedelta(seconds=ttl_seconds)).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
    with get_db() as conn:
        conn.execute(
            "DELETE FROM device_registration_tokens WHERE used_at IS NOT NULL OR expires_at <= ?",
            (now_iso(),),
        )
        conn.execute(
            """INSERT INTO device_registration_tokens (id, token_hash, expires_at, created_at)
               VALUES (?, ?, ?, ?)""",
            (generate_uuid(), hash_token(raw_token), expires_iso, now_iso()),
        )
    return raw_token, expires_iso


def register_device(
    registration_token: str,
    *,
    name: str,
    hostname: str,
    os_name: str,
    architecture: str,
    app_version: str,
    device_token: str,
) -> dict[str, Any]:
    """Атомарно использует одноразовый ключ и создаёт устройство."""
    now = now_iso()
    with get_db() as conn:
        # Не допускаем параллельной регистрации по одному одноразовому ключу.
        conn.execute("BEGIN IMMEDIATE")
        token_row = conn.execute(
            "SELECT * FROM device_registration_tokens WHERE token_hash = ?",
            (hash_token(registration_token),),
        ).fetchone()
        if not token_row:
            raise ValueError("Неверный ключ подключения")
        if token_row["used_at"]:
            raise ValueError("Ключ подключения уже использован")
        if token_row["expires_at"] <= now:
            raise ValueError("Срок действия ключа подключения истёк")

        device_id = generate_uuid()
        conn.execute(
            """INSERT INTO devices
               (id, name, hostname, os, architecture, app_version, device_token_hash,
                token_hint, created_at, updated_at, last_seen)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                device_id, name, hostname, os_name, architecture, app_version,
                hash_token(device_token), device_token[-4:], now, now, now,
            ),
        )
        updated = conn.execute(
            "UPDATE device_registration_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL",
            (now, token_row["id"]),
        )
        if updated.rowcount != 1:
            raise ValueError("Ключ подключения уже использован")
        row = conn.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
        return dict(row)


def get_all_devices() -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM devices ORDER BY created_at DESC").fetchall()
        return [dict(row) for row in rows]


def get_device_by_id(device_id: str) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
        return dict(row) if row else None


def update_device_name(device_id: str, name: str) -> dict[str, Any] | None:
    with get_db() as conn:
        updated = conn.execute(
            "UPDATE devices SET name = ?, updated_at = ? WHERE id = ? AND revoked_at IS NULL",
            (name, now_iso(), device_id),
        )
        if updated.rowcount != 1:
            return None
        row = conn.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
        return dict(row) if row else None


def revoke_device(device_id: str) -> dict[str, Any] | None:
    now = now_iso()
    with get_db() as conn:
        conn.execute(
            """UPDATE devices SET revoked_at = ?, updated_at = ?, device_token_hash = NULL
               WHERE id = ? AND revoked_at IS NULL""",
            (now, now, device_id),
        )
        row = conn.execute("SELECT * FROM devices WHERE id = ?", (device_id,)).fetchone()
        return dict(row) if row else None


def authenticate_device(device_id: str, token: str) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute(
            "SELECT * FROM devices WHERE id = ? AND revoked_at IS NULL",
            (device_id,),
        ).fetchone()
        if not row or not row["device_token_hash"]:
            return None
        expected = str(row["device_token_hash"])
        actual = hash_token(token)
        # compare_digest avoids leaking partial token comparisons.
        import hmac
        if not hmac.compare_digest(expected, actual):
            return None
        return dict(row)


def record_heartbeat(device_id: str, app_version: str) -> bool:
    now = now_iso()
    with get_db() as conn:
        result = conn.execute(
            """UPDATE devices SET last_seen = ?, updated_at = ?, app_version = ?
               WHERE id = ? AND revoked_at IS NULL""",
            (now, now, app_version, device_id),
        )
        return result.rowcount == 1
