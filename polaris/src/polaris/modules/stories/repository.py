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


def list_stories(*, published_only: bool) -> list[dict[str, Any]]:
    where = "WHERE published = 1" if published_only else ""
    with get_db() as conn:
        rows = conn.execute(
            f"SELECT id, title, published, created_at, updated_at FROM stories "
            f"{where} ORDER BY updated_at DESC, id"
        ).fetchall()
    return [dict(row) for row in rows]


def get_story(story_id: str) -> dict[str, Any] | None:
    with get_db() as conn:
        row = conn.execute(
            "SELECT id, title, body, owner_id, published, created_at, updated_at FROM stories WHERE id = ?",
            (story_id,),
        ).fetchone()
    return dict(row) if row else None


def create_story(title: str, body: str, published: bool, owner_id: int) -> dict[str, Any]:
    story_id = _new_id()
    now = _now()
    with get_db() as conn:
        conn.execute(
            """INSERT INTO stories (id, title, body, owner_id, published, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (story_id, title, body, owner_id, int(published), now, now),
        )
    story = get_story(story_id)
    assert story is not None
    return story


def update_story(
    story_id: str,
    *,
    title: str | None = None,
    body: str | None = None,
    published: bool | None = None,
) -> dict[str, Any] | None:
    current = get_story(story_id)
    if current is None:
        return None
    values = {
        "title": title if title is not None else current["title"],
        "body": body if body is not None else current["body"],
        "published": int(published if published is not None else current["published"]),
    }
    with get_db() as conn:
        conn.execute(
            """UPDATE stories SET title = ?, body = ?, published = ?, updated_at = ? WHERE id = ?""",
            (values["title"], values["body"], values["published"], _now(), story_id),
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
