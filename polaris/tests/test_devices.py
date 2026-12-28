from __future__ import annotations

import pytest

from polaris.infra import database, migrations
from polaris.modules.devices import repository as repo


@pytest.fixture()
def db_file(tmp_path, monkeypatch):
    path = tmp_path / "data" / "polaris.db"
    monkeypatch.setattr(database, "DB_PATH", path)
    monkeypatch.setattr(database, "_wal_ready", set())
    migrations.migrate()
    return path


def test_registration_token_creates_unique_device_and_can_only_be_used_once(db_file):
    raw_token, _expires_at = repo.create_registration_token(900)
    device_token = repo.generate_token("plr_device")

    device = repo.register_device(
        raw_token,
        name="DESKTOP-98CTCP9",
        hostname="DESKTOP-98CTCP9",
        os_name="windows",
        architecture="amd64",
        app_version="dev",
        device_token=device_token,
    )

    assert device["name"] == "DESKTOP-98CTCP9"
    assert device["device_token_hash"] == repo.hash_token(device_token)
    assert device_token not in device["device_token_hash"]
    assert repo.authenticate_device(device["id"], device_token)["id"] == device["id"]

    with pytest.raises(ValueError, match="уже использован"):
        repo.register_device(
            raw_token,
            name="Second device",
            hostname="SECOND",
            os_name="windows",
            architecture="amd64",
            app_version="dev",
            device_token=repo.generate_token("plr_device"),
        )


def test_revoked_device_cannot_authenticate_or_send_heartbeat(db_file):
    raw_token, _expires_at = repo.create_registration_token(900)
    device_token = repo.generate_token("plr_device")
    device = repo.register_device(
        raw_token,
        name="DESKTOP-98CTCP9",
        hostname="DESKTOP-98CTCP9",
        os_name="windows",
        architecture="amd64",
        app_version="dev",
        device_token=device_token,
    )

    assert repo.record_heartbeat(device["id"], "dev") is True
    revoked = repo.revoke_device(device["id"])
    assert revoked and revoked["revoked_at"]
    assert repo.authenticate_device(device["id"], device_token) is None
    assert repo.record_heartbeat(device["id"], "dev") is False


def test_rename_keeps_device_id_stable(db_file):
    raw_token, _expires_at = repo.create_registration_token(900)
    device = repo.register_device(
        raw_token,
        name="DESKTOP-98CTCP9",
        hostname="DESKTOP-98CTCP9",
        os_name="windows",
        architecture="amd64",
        app_version="dev",
        device_token=repo.generate_token("plr_device"),
    )

    updated = repo.update_device_name(device["id"], "Основной ноутбук")
    assert updated and updated["id"] == device["id"]
    assert updated["name"] == "Основной ноутбук"
