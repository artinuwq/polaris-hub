from __future__ import annotations

import importlib
import sys
import tempfile
import unittest
import uuid
from types import SimpleNamespace
from pathlib import Path
from unittest import mock

from polaris.infra import database, migrations
from polaris.infra.settings import Settings
from polaris.integrations.telegram.auth import TelegramWebAppUser
from polaris.shared.exceptions import AuthorizationError
from polaris.storage.errors import ObjectNotFound
from tests import fastapi_stub


def _load_stories_api():
    names = ("fastapi", "polaris.shared.auth", "polaris.modules.stories.api")
    saved = {name: sys.modules.get(name) for name in names}
    sys.modules["fastapi"] = fastapi_stub._stub_modules()[0]
    for name in names[1:]:
        sys.modules.pop(name, None)
    try:
        auth = importlib.import_module("polaris.shared.auth")
        api = importlib.import_module("polaris.modules.stories.api")
    finally:
        for name, module in saved.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module
    return auth, api


class FakeStoryCore:
    def __init__(self):
        self.buckets = set()
        self.objects = {}
        self.keys = {}

    def ensure_bucket(self, name):
        self.buckets.add(name)

    def get_metadata_by_key(self, bucket, key):
        object_id = self.keys.get((bucket, key))
        if object_id is None:
            raise ObjectNotFound(key)
        return SimpleNamespace(id=object_id)

    def put_object(self, bucket, key, source, **_kwargs):
        object_id = str(uuid.uuid4())
        self.objects[object_id] = bytes(source)
        self.keys[(bucket, key)] = object_id
        return SimpleNamespace(id=object_id)

    def stream(self, object_id):
        if object_id not in self.objects:
            raise ObjectNotFound(object_id)
        yield self.objects[object_id]

    def delete_object(self, object_id):
        if object_id not in self.objects:
            raise ObjectNotFound(object_id)
        del self.objects[object_id]
        for key, value in list(self.keys.items()):
            if value == object_id:
                del self.keys[key]
        return True


class StoriesAPITests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_patch = mock.patch.object(database, "DB_PATH", Path(self.tmp.name) / "polaris.db")
        self.wal_patch = mock.patch.object(database, "_wal_ready", set())
        self.db_patch.start()
        self.wal_patch.start()
        self.addCleanup(self.db_patch.stop)
        self.addCleanup(self.wal_patch.stop)
        migrations.migrate()

        self.auth, self.api = _load_stories_api()
        settings = Settings(
            telegram_bot_token="123456:TEST",
            telegram_admin_ids=[1, 7],
            update_api_token="admin-token",
            debug=False,
        )
        self.api.settings = settings
        self.auth.settings = settings
        self.api.authenticate_webapp = mock.Mock(
            return_value=TelegramWebAppUser(id=42, first_name="Friend", username="friend")
        )
        def authenticated_user(init_data, *_args, **_kwargs):
            if init_data == "valid-init-data":
                user = TelegramWebAppUser(id=42, first_name="Friend", username="friend")
            elif init_data == "secondary-admin":
                user = TelegramWebAppUser(id=7, first_name="Admin")
            else:
                raise AuthorizationError("Invalid test initData")
            if _kwargs.get("require_admin") and user.id not in settings.telegram_admin_ids:
                raise AuthorizationError("Not an admin")
            return user

        self.auth.authenticate_webapp = mock.Mock(side_effect=authenticated_user)
        from polaris.modules.stories.service import StoryService

        self.storage_core = FakeStoryCore()
        self.story_service = StoryService(get_core=lambda: self.storage_core)
        self.api.get_story_service = lambda: self.story_service
        self.admin_headers = {"X-Polaris-Token": "admin-token"}
        self.friend_headers = {"X-Telegram-Init-Data": "valid-init-data"}

    def call(self, method, path, *, headers=None, body=None):
        return fastapi_stub.call(
            self.api.router,
            method,
            path,
            headers=headers or self.admin_headers,
            body=body,
        )

    def test_friend_can_only_read_published_stories_and_leave_private_comments(self):
        published = self.api.StoryInput(title="Опубликовано", body="Текст", published=True)
        draft = self.api.StoryInput(title="Черновик", body="Секретный текст")
        _, published_result, _ = self.call("POST", "/api/stories", body=published)
        _, draft_result, _ = self.call("POST", "/api/stories", body=draft)
        story_id = published_result["data"]["id"]
        draft_id = draft_result["data"]["id"]
        from polaris.modules.stories import repository

        self.assertEqual(repository.get_story(story_id)["owner_id"], 1)

        status, _, _ = self.call("GET", "/api/stories", headers=self.friend_headers)
        self.assertEqual(status, 403)
        self.assertEqual(
            self.call("POST", "/api/stories", headers=self.friend_headers, body=published)[0],
            403,
        )
        status, _, _ = self.call(
            "POST",
            "/api/stories/access",
            body=self.api.ReaderInput(user_id=42),
        )
        self.assertEqual(status, 200)

        status, result, _ = self.call("GET", "/api/stories", headers=self.friend_headers)
        self.assertEqual(status, 200)
        self.assertEqual([story["id"] for story in result["data"]["stories"]], [story_id])
        self.assertNotIn("body", result["data"]["stories"][0])
        self.assertEqual(self.call("GET", f"/api/stories/{draft_id}", headers=self.friend_headers)[0], 404)
        _, friend_story, _ = self.call("GET", f"/api/stories/{story_id}", headers=self.friend_headers)
        self.assertFalse(friend_story["data"]["can_view_comments"])
        self.assertNotIn("owner_id", friend_story["data"])

        status, result, _ = self.call(
            "POST",
            f"/api/stories/{story_id}/comments",
            headers=self.friend_headers,
            body=self.api.CommentInput(body="Хорошая мысль", quote="Текст"),
        )
        self.assertEqual((status, result["data"]["created"]), (200, True))
        self.assertIn(
            self.call("GET", f"/api/stories/{story_id}/comments", headers=self.friend_headers)[0],
            (401, 403),
        )
        self.assertEqual(
            self.call(
                "GET",
                f"/api/stories/{story_id}/comments",
                headers={"X-Telegram-Init-Data": "secondary-admin"},
            )[0],
            403,
        )
        status, result, _ = self.call("GET", f"/api/stories/{story_id}/comments")
        self.assertEqual((status, result["data"]["comments"][0]["body"]), (200, "Хорошая мысль"))

        self.call("DELETE", "/api/stories/access/42")
        self.assertEqual(self.call("GET", "/api/stories", headers=self.friend_headers)[0], 403)

    def test_projects_use_storage_folders_and_control_reader_theme(self):
        status, result, _ = self.call("GET", "/api/stories/projects")
        self.assertEqual(status, 200)
        self.assertEqual(result["data"]["projects"][0]["theme"], "architect")
        self.assertIn("polaris-story", self.storage_core.buckets)

        status, result, _ = self.call(
            "POST",
            "/api/stories/projects",
            body=self.api.ProjectInput(name="Протокол Альфа", theme="protocol_alpha"),
        )
        self.assertEqual(status, 200)
        project = result["data"]
        self.assertEqual(project["name"], "Протокол Альфа")

        status, result, _ = self.call(
            "POST",
            "/api/stories",
            body=self.api.StoryInput(
                title="Проверка проекта",
                body="Текст хранится в Polaris Storage",
                project_id=project["id"],
                published=True,
            ),
        )
        self.assertEqual(status, 200)
        from polaris.modules.stories import repository

        story = repository.get_story(result["data"]["id"])
        self.assertTrue(story["folder_key"].startswith("projects/Протокол Альфа--"))
        self.assertEqual(
            self.storage_core.objects[story["storage_object_id"]],
            "Текст хранится в Polaris Storage".encode("utf-8"),
        )

        self.call("POST", "/api/stories/access", body=self.api.ReaderInput(user_id=42))
        status, result, _ = self.call(
            "GET",
            f"/api/stories/{story['id']}",
            headers=self.friend_headers,
        )
        self.assertEqual(status, 200)
        self.assertEqual(result["data"]["project_theme"], "protocol_alpha")
        self.assertEqual(result["data"]["body"], "Текст хранится в Polaris Storage")
        old_object_id = story["storage_object_id"]

        from polaris.modules.stories.service import DEFAULT_PROJECT_ID

        status, _, _ = self.call(
            "PATCH",
            f"/api/stories/{story['id']}",
            body=self.api.StoryUpdate(
                body="Перемещённый текст",
                project_id=DEFAULT_PROJECT_ID,
            ),
        )
        self.assertEqual(status, 200)
        self.assertNotIn(old_object_id, self.storage_core.objects)
        _, result, _ = self.call(
            "GET",
            f"/api/stories/{story['id']}",
            headers=self.friend_headers,
        )
        self.assertEqual(result["data"]["project_theme"], "architect")
        self.assertEqual(result["data"]["body"], "Перемещённый текст")


if __name__ == "__main__":
    unittest.main()
