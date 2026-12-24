"""Ошибки системы экспорта/восстановления."""

from __future__ import annotations


class BackupError(Exception):
    """Любая ожидаемая проблема с архивом или состоянием экземпляра (сообщение безопасно показывать в консоли)."""


class ArchiveFormatError(BackupError):
    """Архив не является архивом Polaris Hub, повреждён или имеет неподдерживаемый формат."""


class IntegrityError(BackupError):
    """Не совпала контрольная сумма, база SQLite повреждена или ключ не подходит к данным."""


class UnsafeArchiveError(BackupError):
    """Архив пытается выйти за пределы целевого каталога или содержит запрещённые типы записей."""


class RestoreError(BackupError):
    """Восстановление не удалось; если данные уже переключались, выполнен откат."""


class IncompatibleVersionError(BackupError):
    """Архив создан более новой версией Polaris (формат или схема БД), чем установленная."""
