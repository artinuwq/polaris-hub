from __future__ import annotations

import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any

from polaris.infra.database import get_db


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _new_id() -> str:
    return str(uuid.uuid4())


def new_id() -> str:
    return _new_id()


def has_reader_access(user_id: int) -> bool:
    with get_db() as conn:
        return conn.execute(
            "SELECT 1 FROM story_readers WHERE user_id = ?",
            (user_id,),
        ).fetchone() is not None


def list_readers() -> list[dict[str, Any]]:
    with get_db() as conn:
        return [
            dict(row)
            for row in conn.execute(
                "SELECT user_id, created_at FROM story_readers ORDER BY created_at DESC, user_id"
            )
        ]


def add_reader(user_id: int) -> dict[str, Any]:
    created_at = _now()
    with get_db() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO story_readers (user_id, created_at) VALUES (?, ?)",
            (user_id, created_at),
        )
        row = conn.execute(
            "SELECT user_id, created_at FROM story_readers WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    return dict(row)


def remove_reader(user_id: int) -> bool:
    with get_db() as conn:
        return conn.execute(
            "DELETE FROM story_readers WHERE user_id = ?",
            (user_id,),
        ).rowcount > 0


def get_project(project_id: str) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute(
            "SELECT id, name, theme, folder_key, created_at FROM story_projects WHERE id = ?",
            (project_id,),
        ).fetchone()
    return dict(row) if row else None


def create_project(project_id: str, name: str, theme: str, folder_key: str, parent_id: str | None = None) -> dict[str, Any]:
    with get_db() as conn:
        conn.execute(
            "INSERT INTO story_projects (id, name, theme, folder_key, created_at) VALUES (?, ?, ?, ?, ?)",
            (project_id, name, theme, folder_key, _now()),
        )
        if parent_id:
            conn.execute("INSERT INTO story_folder_links (project_id, parent_id) VALUES (?, ?)", (project_id, parent_id))
    project = get_project(project_id)
    assert project is not None
    return project


def delete_project(project_id: str) -> bool:
    with get_db() as conn:
        conn.execute("DELETE FROM story_folder_links WHERE project_id = ?", (project_id,))
        return conn.execute("DELETE FROM story_projects WHERE id = ?", (project_id,)).rowcount > 0


def list_projects(*, published_only: bool) -> list[dict[str, Any]]:
    published_filter = "AND s.published = 1" if published_only else ""
    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT p.id, p.name, p.theme, p.created_at, l.parent_id, COUNT(s.id) AS story_count
                FROM story_projects p LEFT JOIN stories s ON s.project_id = p.id {published_filter}
                LEFT JOIN story_folder_links l ON l.project_id = p.id
                GROUP BY p.id
                ORDER BY p.created_at, p.name"""
        ).fetchall()
    projects = [dict(row) for row in rows]
    if not published_only:
        return projects
    # читателю видны папки с опубликованным и все их родители
    parents = {p["id"]: p["parent_id"] for p in projects}
    visible: set[str] = set()
    for project in projects:
        current = project["id"] if project["story_count"] else None
        while current and current not in visible:
            visible.add(current)
            current = parents.get(current)
    return [p for p in projects if p["id"] in visible]


def list_stories(*, published_only: bool, project_id: str | None = None) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if published_only:
        clauses.append("s.published = 1")
    if project_id:
        clauses.append("s.project_id = ?")
        params.append(project_id)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT s.id, s.title, s.project_id, p.name AS project_name, p.theme AS project_theme,
                       s.published, s.created_at, s.updated_at
                FROM stories s JOIN story_projects p ON p.id = s.project_id
                {where} ORDER BY s.updated_at DESC, s.id""",
            params,
        ).fetchall()
    return [dict(row) for row in rows]


def get_story(story_id: str) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute(
            """SELECT s.id, s.title, s.project_id, s.storage_object_id, s.owner_id, s.published,
                      s.created_at, s.updated_at, p.name AS project_name, p.theme AS project_theme,
                      p.folder_key
               FROM stories s JOIN story_projects p ON p.id = s.project_id WHERE s.id = ?""",
            (story_id,),
        ).fetchone()
    return dict(row) if row else None


def insert_story(
    story_id: str,
    title: str,
    project_id: str,
    storage_object_id: str,
    published: bool,
    owner_id: int,
) -> dict[str, Any]:
    now = _now()
    with get_db() as conn:
        conn.execute(
            """INSERT INTO stories
               (id, title, project_id, storage_object_id, owner_id, published, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (story_id, title, project_id, storage_object_id, owner_id, int(published), now, now),
        )
    story = get_story(story_id)
    assert story is not None
    return story


def update_story(
    story_id: str,
    *,
    title: str | None = None,
    project_id: str | None = None,
    storage_object_id: str | None = None,
    published: bool | None = None,
) -> dict[str, Any] | None:
    current = get_story(story_id)
    if current is None:
        return None
    values = {
        "title": title if title is not None else current["title"],
        "project_id": project_id if project_id is not None else current["project_id"],
        "storage_object_id": storage_object_id if storage_object_id is not None else current["storage_object_id"],
        "published": int(published if published is not None else current["published"]),
    }
    with get_db() as conn:
        conn.execute(
            """UPDATE stories SET title = ?, project_id = ?, storage_object_id = ?,
               published = ?, updated_at = ? WHERE id = ?""",
            (values["title"], values["project_id"], values["storage_object_id"],
             values["published"], _now(), story_id),
        )
    return get_story(story_id)


def delete_story(story_id: str) -> bool:
    with get_db() as conn:
        return conn.execute("DELETE FROM stories WHERE id = ?", (story_id,)).rowcount > 0


def add_comment(
    story_id: str,
    user_id: int,
    author_name: str,
    quote: str,
    quote_prefix: str,
    quote_suffix: str,
    body: str,
) -> dict[str, Any] | None:
    comment_id = _new_id()
    now = _now()
    with get_db() as conn:
        story = conn.execute(
            "SELECT updated_at FROM stories WHERE id = ? AND published = 1",
            (story_id,),
        ).fetchone()
        if story is None:
            return None
        conn.execute(
            """INSERT INTO story_comments
               (id, story_id, user_id, author_name, quote, quote_prefix, quote_suffix, body,
                story_updated_at, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (comment_id, story_id, user_id, author_name, quote, quote_prefix, quote_suffix,
             body, story["updated_at"], now),
        )
        row = conn.execute(
            "SELECT * FROM story_comments WHERE id = ?",
            (comment_id,),
        ).fetchone()
    return dict(row)


def list_comments(story_id: str) -> list[dict[str, Any]]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM story_comments WHERE story_id = ? ORDER BY created_at, id",
            (story_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def list_comment_quotes(story_id: str) -> list[str]:
    with get_db() as conn:
        rows = conn.execute(
            """SELECT DISTINCT c.quote FROM story_comments c
               JOIN stories s ON s.id = c.story_id
               WHERE c.story_id = ? AND c.quote != '' AND c.story_updated_at = s.updated_at""",
            (story_id,),
        ).fetchall()
    return [str(row["quote"]) for row in rows]
