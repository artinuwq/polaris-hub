"""Экспорт и восстановление экземпляра Polaris Hub (см. docs/backup.md).

Публичный API: `export_archive`, `inspect_archive`, `restore_archive`, `rollback_restore`.
Архив ЗАВЕДОМО конфиденциален: внутри `.env`, `storage_master.key` и базы данных.
"""

from polaris.backup.archive import export_archive, inspect_archive
from polaris.backup.errors import (
    ArchiveFormatError,
    BackupError,
    IncompatibleVersionError,
    IntegrityError,
    RestoreError,
    UnsafeArchiveError,
)
from polaris.backup.restore import restore_archive, rollback_restore

__all__ = [
    "ArchiveFormatError",
    "BackupError",
    "IncompatibleVersionError",
    "IntegrityError",
    "RestoreError",
    "UnsafeArchiveError",
    "export_archive",
    "inspect_archive",
    "restore_archive",
    "rollback_restore",
]
