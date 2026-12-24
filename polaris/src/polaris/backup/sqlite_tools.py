"""Безопасная работа с SQLite: снимок через Backup API, проверка целостности, сведения о схеме."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from urllib.parse import quote

from polaris.backup.errors import IntegrityError

SQLITE_HEADER = b"SQLite format 3\x00"
_TIMEOUT = 30.0


def _open_readonly(path: Path) -> sqlite3.Connection:
    uri = f"file:{quote(str(Path(path).resolve()))}?mode=ro"
    try:
        return sqlite3.connect(uri, uri=True, timeout=_TIMEOUT)
    except sqlite3.OperationalError:
        # WAL без -shm в каталоге только для чтения: обычное открытие тоже ничего не пишет в данные
        return sqlite3.connect(str(path), timeout=_TIMEOUT)


def integrity_check(path: Path) -> None:
    """`PRAGMA integrity_check`; любое отклонение (в том числе «не база данных») — IntegrityError."""
    try:
        with open(path, "rb") as fh:
            if fh.read(len(SQLITE_HEADER)) != SQLITE_HEADER:
                raise IntegrityError(f"{Path(path).name}: файл не является базой SQLite")
        conn = _open_readonly(path)
        try:
            rows = [r[0] for r in conn.execute("PRAGMA integrity_check")]
        finally:
            conn.close()
    except sqlite3.DatabaseError as exc:
        raise IntegrityError(f"{Path(path).name}: база повреждена ({exc})") from None
    if rows != ["ok"]:
        raise IntegrityError(f"{Path(path).name}: integrity_check нашёл ошибки: {'; '.join(map(str, rows[:3]))}")


def backup_database(src: Path, dst: Path, *, verify: bool = True) -> None:
    """Согласованный снимок базы (включая незафиксированный в основной файл WAL) без изменения оригинала.

    Снимок переводится в journal_mode=DELETE: это один самодостаточный файл без -wal/-shm.
    """
    src_conn = _open_readonly(src)
    try:
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.exists():
            dst.unlink()
        dst_conn = sqlite3.connect(str(dst))
        try:
            src_conn.backup(dst_conn)
            dst_conn.execute("PRAGMA journal_mode=DELETE")
            dst_conn.commit()
        finally:
            dst_conn.close()
    except sqlite3.DatabaseError as exc:
        raise IntegrityError(f"{Path(src).name}: не удалось создать снимок ({exc})") from None
    finally:
        src_conn.close()
    if verify:
        integrity_check(dst)


def table_names(path: Path) -> set[str]:
    conn = _open_readonly(path)
    try:
        return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    except sqlite3.DatabaseError as exc:
        raise IntegrityError(f"{Path(path).name}: не удалось прочитать схему ({exc})") from None
    finally:
        conn.close()


def storage_schema_version(path: Path) -> int:
    """Версия схемы storage.db (MAX(version) из schema_migrations), 0 — таблицы нет."""
    conn = _open_readonly(path)
    try:
        if "schema_migrations" not in {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}:
            return 0
        return int(conn.execute("SELECT MAX(version) FROM schema_migrations").fetchone()[0] or 0)
    except sqlite3.DatabaseError as exc:
        raise IntegrityError(f"{Path(path).name}: не удалось прочитать версию схемы ({exc})") from None
    finally:
        conn.close()


def access_key_count(path: Path) -> int:
    conn = _open_readonly(path)
    try:
        if "storage_access_keys" not in {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}:
            return 0
        return int(conn.execute("SELECT COUNT(*) FROM storage_access_keys").fetchone()[0])
    except sqlite3.DatabaseError:
        return 0
    finally:
        conn.close()


def can_lock_exclusively(path: Path) -> bool:
    """Best effort: проверка, что никто не пишет в базу (сервисы остановлены). Данные не меняются."""
    conn = None
    try:
        conn = sqlite3.connect(str(path), timeout=0.5, isolation_level=None)
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("ROLLBACK")
        return True
    except sqlite3.OperationalError:
        return False
    finally:
        if conn is not None:
            conn.close()
