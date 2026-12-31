from __future__ import annotations

import logging
import sqlite3
import uuid
from typing import Any, Callable

from polaris.modules.stories import repository
from polaris.storage.errors import ObjectNotFound, StorageError

logger = logging.getLogger(__name__)

BUCKET = "polaris-story"
DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000001"
THEMES = {"protocol_alpha", "architect"}
MAX_PROJECT_NAME = 80


class StoryServiceError(Exception):
    def __init__(self, status: int, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.detail = detail


class StoryService:
    def __init__(self, get_core: Callable | None = None) -> None:
        self._get_core = get_core

    def _core(self):
        try:
            if self._get_core is not None:
                return self._get_core()
            from polaris.storage import get_storage_service

            storage = get_storage_service()
            if storage is None:
                raise StoryServiceError(503, "Polaris Storage не запущен")
            return storage.get_core()
        except StoryServiceError:
            raise
        except StorageError as exc:
            logger.warning("Story: Storage недоступен (%s)", type(exc).__name__)
            raise StoryServiceError(503, "Polaris Storage недоступен или выключен") from None

    @staticmethod
    def _storage_failure(exc: StorageError) -> StoryServiceError:
        logger.warning("Story: ошибка Storage (%s)", type(exc).__name__)
        return StoryServiceError(503, "Не удалось выполнить операцию в Polaris Storage")

    def _ensure_folder(self, core, project: dict[str, Any]) -> None:
        marker = f"{project['folder_key']}/"
        try:
            core.get_metadata_by_key(BUCKET, marker)
        except ObjectNotFound:
            try:
                core.put_object(
                    BUCKET,
                    marker,
                    b"",
                    filename=project["name"],
                    mime_type="application/x-directory",
                    metadata={"story_project_id": project["id"]},
                )
            except StorageError as exc:
                raise self._storage_failure(exc) from None
        except StorageError as exc:
            raise self._storage_failure(exc) from None

    def _ensure_storage(self):
        core = self._core()
        try:
            core.ensure_bucket(BUCKET)
            default_project = repository.get_project(DEFAULT_PROJECT_ID)
            if default_project is not None:
                self._ensure_folder(core, default_project)
        except StoryServiceError:
            raise
        except StorageError as exc:
            raise self._storage_failure(exc) from None
        return core

    @staticmethod
    def _content_key(project: dict[str, Any], story_id: str) -> str:
        return f"{project['folder_key']}/{story_id}/{uuid.uuid4().hex}.md"

    def _put_content(self, core, project: dict[str, Any], story_id: str, title: str, body: str) -> str:
        markdown = f"# {title.strip()}\n\n{body.rstrip()}\n"
        try:
            obj = core.put_object(
                BUCKET,
                self._content_key(project, story_id),
                markdown.encode("utf-8"),
                filename=f"{title.strip()}.md",
                mime_type="text/markdown; charset=utf-8",
                metadata={"story_id": story_id, "story_project_id": project["id"]},
            )
            return obj.id
        except StorageError as exc:
            raise self._storage_failure(exc) from None

    def _read_content(self, core, story: dict[str, Any]) -> str:
        try:
            raw = b"".join(core.stream(story["storage_object_id"]))
            content = raw.decode("utf-8")
            heading = f"# {story['title']}\n\n"
            return content[len(heading):].rstrip("\n") if content.startswith(heading) else content
        except ObjectNotFound:
            raise StoryServiceError(404, "Текст истории не найден в Polaris Storage") from None
        except UnicodeDecodeError:
            logger.error("Story: объект %s содержит некорректный UTF-8", story["storage_object_id"])
            raise StoryServiceError(502, "Текст истории повреждён") from None
        except StorageError as exc:
            logger.warning("Story: чтение Storage не удалось (%s)", type(exc).__name__)
            raise StoryServiceError(503, "Не удалось прочитать историю из Polaris Storage") from None

    @staticmethod
    def _cleanup_uploaded(core, object_id: str) -> None:
        try:
            if not core.delete_object(object_id):
                logger.warning("Story: объект %s ожидает очистки после ошибки сохранения", object_id)
        except ObjectNotFound:
            return
        except StorageError:
            logger.exception("Story: не удалось убрать объект %s после ошибки сохранения", object_id)

    def _remove_old_content(self, core, object_id: str) -> str:
        try:
            if core.delete_object(object_id):
                return ""
        except ObjectNotFound:
            return ""
        except StorageError as exc:
            logger.warning("Story: старый объект %s ожидает очистки (%s)", object_id, type(exc).__name__)
            return "Новая версия сохранена, но старый файл ожидает очистки Storage."
        logger.warning("Story: старый объект %s поставлен в очередь очистки Storage", object_id)
        return "Новая версия сохранена, старый файл поставлен в очередь очистки Storage."

    def list_projects(self, *, published_only: bool) -> list[dict[str, Any]]:
        self._ensure_storage()
        return repository.list_projects(published_only=published_only)

    def list_stories(self, *, published_only: bool, project_id: str | None = None) -> list[dict[str, Any]]:
        return repository.list_stories(published_only=published_only, project_id=project_id)

    def create_project(self, name: str, theme: str, parent_id: str | None = None) -> dict[str, Any]:
        project_name = str(name or "").strip()
        if (
            not project_name
            or len(project_name) > MAX_PROJECT_NAME
            or any(char in project_name for char in ("/", "\\", "\x00"))
            or any(ord(char) < 32 for char in project_name)
        ):
            raise StoryServiceError(422, f"Название папки должно быть от 1 до {MAX_PROJECT_NAME} символов без слэшей")
        if theme not in THEMES:
            raise StoryServiceError(422, "Выберите одну из доступных тем оформления")

        if parent_id and repository.get_project(parent_id) is None:
            raise StoryServiceError(404, "Родительская папка не найдена")

        core = self._ensure_storage()
        project_id = str(uuid.uuid4())
        try:
            project = repository.create_project(
                project_id,
                project_name,
                theme,
                f"projects/{project_name}--{project_id[:8]}",
                parent_id,
            )
        except sqlite3.IntegrityError:
            raise StoryServiceError(409, "Папка с таким названием уже существует") from None
        try:
            self._ensure_folder(core, project)
        except StoryServiceError:
            repository.delete_project(project_id)
            raise
        return project

    def create_story(
        self,
        title: str,
        body: str,
        project_id: str,
        published: bool,
        owner_id: int,
    ) -> dict[str, Any]:
        core = self._ensure_storage()
        project = repository.get_project(project_id)
        if project is None:
            raise StoryServiceError(404, "Папка проекта не найдена")
        story_id = repository.new_id()
        object_id = self._put_content(core, project, story_id, title, body)
        try:
            story = repository.insert_story(
                story_id, title, project_id, object_id, published, owner_id
            )
        except Exception:
            self._cleanup_uploaded(core, object_id)
            raise
        return story

    def get_story(self, story_id: str, *, published_only: bool = False) -> dict[str, Any] | None:
        story = repository.get_story(story_id)
        if story is None or (published_only and not story["published"]):
            return None
        core = self._core()
        story["body"] = self._read_content(core, story)
        return story

    def update_story(
        self,
        story_id: str,
        *,
        title: str | None = None,
        body: str | None = None,
        project_id: str | None = None,
        published: bool | None = None,
    ) -> dict[str, Any] | None:
        current = repository.get_story(story_id)
        if current is None:
            return None
        target_project_id = project_id or current["project_id"]
        target_project = repository.get_project(target_project_id)
        if target_project is None:
            raise StoryServiceError(404, "Папка проекта не найдена")
        needs_new_object = body is not None or title is not None or target_project_id != current["project_id"]
        new_object_id = None
        core = None
        if needs_new_object:
            core = self._ensure_storage()
            content = body if body is not None else self._read_content(core, current)
            new_object_id = self._put_content(core, target_project, story_id, title or current["title"], content)
        try:
            story = repository.update_story(
                story_id,
                title=title,
                project_id=target_project_id,
                storage_object_id=new_object_id,
                published=published,
            )
        except Exception:
            if new_object_id is not None and core is not None:
                self._cleanup_uploaded(core, new_object_id)
            raise
        if story is None:
            if new_object_id is not None and core is not None:
                self._cleanup_uploaded(core, new_object_id)
            return None
        if new_object_id is not None and core is not None:
            warning = self._remove_old_content(core, current["storage_object_id"])
            if warning:
                story["storage_warning"] = warning
        return story

    def delete_story(self, story_id: str) -> dict[str, Any] | None:
        story = repository.get_story(story_id)
        if story is None:
            return None
        core = self._core()
        if not repository.delete_story(story_id):
            return None
        warning = self._remove_old_content(core, story["storage_object_id"])
        result = {"deleted": story_id}
        if warning:
            result["storage_warning"] = warning
        return result


_service: StoryService | None = None


def get_story_service() -> StoryService:
    global _service
    if _service is None:
        _service = StoryService()
    return _service
