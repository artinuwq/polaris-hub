from __future__ import annotations

import pytest
from fastapi import HTTPException

from polaris.infra import database, migrations
from polaris.modules.attention import api as attention_api
from polaris.modules.attention.models import AttentionFeed
from polaris.modules.devices.api import device_navigation, require_device
from polaris.modules.devices import repository as repo, service
from polaris.modules.stories.api import require_story_commenter
from polaris.shared import auth as shared_auth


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


def test_navigation_catalog_has_unique_routes_and_expected_spaces():
    catalog = service.navigation_catalog()
    spaces = catalog["spaces"]
    routes = [section["route"] for space in spaces for section in space["sections"]]

    assert catalog["version"] == 1
    assert {"infrastructure", "files", "time"} <= {space["id"] for space in spaces}
    assert "servers" in routes
    assert len(routes) == len(set(routes))


def test_navigation_endpoint_requires_device_auth_and_returns_catalog(db_file):
    with pytest.raises(HTTPException) as error:
        require_device(None, None)
    assert error.value.status_code == 401

    registration_token, _expires_at = repo.create_registration_token(900)
    device_token = repo.generate_token("plr_device")
    device = repo.register_device(
        registration_token,
        name="Forge",
        hostname="Forge",
        os_name="windows",
        architecture="amd64",
        app_version="dev",
        device_token=device_token,
    )
    authenticated_device = require_device(device["id"], f"Bearer {device_token}")
    response = device_navigation(authenticated_device)

    assert response["success"] is True
    assert response["data"]["version"] == 1


def test_active_device_token_grants_admin_access_and_revocation_removes_it(db_file, monkeypatch):
    from polaris.api.app import _require_admin as api_require_admin
    from polaris.api.app import settings as api_settings

    monkeypatch.setattr(shared_auth.settings, "debug", False)
    monkeypatch.setattr(shared_auth.settings, "telegram_bot_token", "")
    monkeypatch.setattr(shared_auth.settings, "update_api_token", "")
    monkeypatch.setattr(api_settings, "debug", False)
    monkeypatch.setattr(api_settings, "telegram_bot_token", "")
    monkeypatch.setattr(api_settings, "update_api_token", "")
    registration_token, _expires_at = repo.create_registration_token(900)
    device_token = repo.generate_token("plr_device")
    device = repo.register_device(
        registration_token,
        name="Forge",
        hostname="Forge",
        os_name="windows",
        architecture="amd64",
        app_version="dev",
        device_token=device_token,
    )

    credentials = f"Bearer {device_token}"
    device_user = shared_auth.require_admin(None, None, device["id"], credentials)
    assert device_user is not None
    assert device_user.username == f"forge-device-{device['id'][:8]}"
    assert api_require_admin(None, None, device["id"], credentials).id == device_user.id
    commenter = require_story_commenter(None, None, device["id"], credentials)
    assert commenter.display_name == "Forge"
    requested_user_ids = []
    monkeypatch.setattr(
        attention_api.service,
        "get_attention_feed",
        lambda user_id: requested_user_ids.append(user_id) or AttentionFeed(),
    )
    attention = attention_api.attention_feed(device_user)
    assert attention["success"] is True
    assert requested_user_ids == [str(device_user.id)]

    repo.revoke_device(device["id"])
    with pytest.raises(HTTPException) as error:
        shared_auth.require_admin(None, None, device["id"], credentials)
    assert error.value.status_code == 401
    with pytest.raises(HTTPException) as error:
        api_require_admin(None, None, device["id"], credentials)
    assert error.value.status_code == 401
