"""Где на самом деле лежат данные экземпляра (а не «всё в database/data»).

Источники правды в коде Polaris:
- polaris.db: путь жёстко задан в infra/database.py (`<root>/database/data/polaris.db`; DATABASE_URL не используется);
- storage.db и storage_master.key: StorageConfig.from_settings — STORAGE_DB_PATH / STORAGE_MASTER_KEY_PATH
  (относительные пути — от корня `polaris/`), по умолчанию `<root>/database/data/`;
- STORAGE_MASTER_KEY (в .env) заменяет файл ключа;
- `.env` читается из `<root>/.env`;
- файлы пользователя во внешних хранилищах (Telegram) локально не лежат — здесь только метаданные в storage.db.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

from dotenv import dotenv_values

DATA_SUBDIR = Path("database") / "data"
MIGRATIONS_SUBDIR = Path("database") / "migrations"
BACKUPS_SUBDIR = Path("backups")

# Что не попадает в «прочие файлы каталога данных»
EXTRA_SKIP_NAMES = {".gitkeep", ".DS_Store"}
EXTRA_SKIP_SUFFIXES = (".log", ".tmp", ".temp", ".pyc", ".lock", ".swp", "-wal", "-shm", "-journal")
EXTRA_SKIP_DIRS = {"__pycache__", ".git", ".venv", "venv", "tmp", "logs", "cache"}


@dataclass(frozen=True)
class Layout:
    root: Path
    env_path: Path
    data_dir: Path
    polaris_db: Path
    storage_db: Path
    storage_key: Path
    migrations_dir: Path
    env: Mapping[str, str]

    @property
    def inline_master_key(self) -> str:
        return (self.env.get("STORAGE_MASTER_KEY") or "").strip()

    @property
    def storage_enabled(self) -> bool:
        return (self.env.get("STORAGE_ENABLED") or "").strip().lower() in {"1", "true", "yes"}

    @property
    def s3_enabled(self) -> bool:
        return (self.env.get("S3_ENABLED") or "").strip().lower() in {"1", "true", "yes"}


def _resolve(root: Path, raw: str, default: Path) -> Path:
    raw = (raw or "").strip()
    path = Path(raw).expanduser() if raw else default
    return path if path.is_absolute() else root / path


def resolve_layout(root: Path, env: Mapping[str, str] | None = None, *, use_process_env: bool = True) -> Layout:
    """Раскладка экземпляра. `env` — готовое окружение; иначе `.env` корня, поверх которого (как у
    load_dotenv без override) стоят переменные процесса, если use_process_env."""
    root = Path(root).resolve()
    env_path = root / ".env"
    if env is None:
        merged: dict[str, str] = {}
        if env_path.is_file():
            merged.update({k: v for k, v in dotenv_values(env_path).items() if v is not None})
        if use_process_env:
            merged.update({k: v for k, v in os.environ.items() if k.startswith(("STORAGE_", "S3_", "CLOUD_"))})
        env = merged
    data_dir = root / DATA_SUBDIR
    return Layout(
        root=root,
        env_path=env_path,
        data_dir=data_dir,
        polaris_db=data_dir / "polaris.db",
        storage_db=_resolve(root, env.get("STORAGE_DB_PATH", ""), data_dir / "storage.db"),
        storage_key=_resolve(root, env.get("STORAGE_MASTER_KEY_PATH", ""), data_dir / "storage_master.key"),
        migrations_dir=root / MIGRATIONS_SUBDIR,
        env=dict(env),
    )


def is_within(path: Path, parent: Path) -> bool:
    try:
        Path(os.path.abspath(path)).relative_to(Path(os.path.abspath(parent)))
        return True
    except ValueError:
        return False


def extra_data_files(layout: Layout, known: set[Path]) -> list[Path]:
    """Прочие обычные файлы в каталоге данных (будущие модули), без временного мусора и симлинков."""
    result: list[Path] = []
    if not layout.data_dir.is_dir():
        return result
    known_resolved = {Path(os.path.abspath(p)) for p in known}
    for dirpath, dirnames, filenames in os.walk(layout.data_dir):
        dirnames[:] = sorted(d for d in dirnames if d not in EXTRA_SKIP_DIRS and not (Path(dirpath) / d).is_symlink())
        for name in sorted(filenames):
            path = Path(dirpath) / name
            if name in EXTRA_SKIP_NAMES or name.endswith(EXTRA_SKIP_SUFFIXES):
                continue
            if path.is_symlink() or not path.is_file() or Path(os.path.abspath(path)) in known_resolved:
                continue
            result.append(path)
    return result
