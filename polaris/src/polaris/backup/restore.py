"""Восстановление экземпляра из архива: проверка → резервная копия текущего состояния → переключение → откат при ошибке.

Порядок (ничего живое не трогается, пока не пройдены все проверки):
1. распаковка во временный каталог с проверкой каждого члена по манифесту (path traversal, размеры, SHA-256);
2. обязательные компоненты, целостность SQLite, мастер-ключ, .env, совместимость версий;
3. определение целевых путей по восстановленному .env (STORAGE_DB_PATH / STORAGE_MASTER_KEY_PATH);
4. проверка существующих данных (без --overwrite — отказ) и блокировок БД;
5. копия текущего состояния в `backups/pre-restore-<время>/` + журнал отката;
6. новые файлы готовятся рядом с целевыми (`.<имя>.restore-new`), затем подменяются os.replace;
7. контрольная проверка (SHA-256, integrity_check); при любой ошибке — автоматический откат по журналу.
Приложение само ничего не восстанавливает: функция вызывается только явной командой.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import stat
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import dotenv_values

from polaris.backup import archive, sqlite_tools
from polaris.backup.errors import BackupError, IncompatibleVersionError, IntegrityError, RestoreError
from polaris.backup.layout import Layout, is_within, resolve_layout

logger = logging.getLogger(__name__)

JOURNAL_NAME = "journal.json"
_replace = os.replace  # точка подмены в тестах отката


@dataclass
class _Item:
    component: str
    rel: str
    kind: str
    staged: Path
    dest: Path
    sha256: str


@dataclass
class RestoreReport:
    manifest: dict
    restored: list[str]
    pre_restore_dir: Path | None
    warnings: list[str] = field(default_factory=list)
    dry_run: bool = False


def _plan(layout: Layout, staged: Path, entries: dict[str, archive.FileEntry]) -> list[_Item]:
    items: list[_Item] = []
    for e in sorted(entries.values(), key=lambda e: e.path):
        if e.component == archive.C_POLARIS_DB:
            dest = layout.polaris_db
        elif e.component == archive.C_STORAGE_DB:
            dest = layout.storage_db
        elif e.component == archive.C_STORAGE_KEY:
            dest = layout.storage_key
        elif e.component == archive.C_ENV:
            dest = layout.env_path
        elif e.component == archive.C_EXTRA and e.path.startswith(archive.PATH_EXTRA_PREFIX):
            dest = layout.data_dir.joinpath(*e.path[len(archive.PATH_EXTRA_PREFIX):].split("/"))
        else:
            raise RestoreError(f"неизвестный компонент в архиве: {e.component} ({e.path})")
        items.append(_Item(e.component, e.path, e.kind, staged.joinpath(*e.path.split("/")), dest, e.sha256))
    # .env — последним: пока он не заменён, прежняя конфигурация указывает на прежние данные
    items.sort(key=lambda i: i.component == archive.C_ENV)
    return items


def _sidecars(db: Path) -> list[Path]:
    return [db.with_name(db.name + "-wal"), db.with_name(db.name + "-shm")]


def _fsync_file(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _match_owner(new: Path, dest: Path) -> None:
    """Права и владелец как у заменяемого файла (иначе сервис под другим пользователем потеряет доступ)."""
    ref = dest if dest.exists() else dest.parent
    try:
        st = ref.stat()
        os.chmod(new, stat.S_IMODE(dest.stat().st_mode) if dest.exists() else 0o600)
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            os.chown(new, st.st_uid, st.st_gid)
    except OSError:
        logger.warning("restore: не удалось перенести права на %s", new.name)


def _save_current(item: _Item, pre: Path, index: int) -> str | None:
    if not item.dest.exists():
        return None
    saved = pre / "files" / f"{index}_{item.dest.name}"
    saved.parent.mkdir(parents=True, exist_ok=True)
    if item.kind == "sqlite":
        try:
            sqlite_tools.backup_database(item.dest, saved, verify=False)  # включает содержимое WAL
        except BackupError:
            shutil.copyfile(item.dest, saved)  # повреждённую базу сохраняем как есть
    else:
        shutil.copyfile(item.dest, saved)
    os.chmod(saved, 0o600)
    return f"files/{saved.name}"


def _apply_journal(pre: Path) -> None:
    journal = json.loads((pre / JOURNAL_NAME).read_text(encoding="utf-8"))
    errors: list[str] = []
    for action in journal["actions"]:
        dest = Path(action["dest"])
        try:
            if action["kind"] == "sqlite":
                for side in _sidecars(dest):
                    side.unlink(missing_ok=True)
            if action["saved"] is None:
                dest.unlink(missing_ok=True)
            else:
                tmp = dest.with_name(f".{dest.name}.rollback-new")
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(pre / action["saved"], tmp)
                _match_owner(tmp, dest)
                os.replace(tmp, dest)
        except OSError as exc:
            errors.append(f"{dest}: {exc}")
    if errors:
        raise RestoreError("откат выполнен не полностью: " + "; ".join(errors))


def rollback_restore(pre_restore_dir: Path) -> None:
    """Вернуть состояние, сохранённое перед восстановлением (`backups/pre-restore-*`)."""
    pre = Path(pre_restore_dir)
    if not (pre / JOURNAL_NAME).is_file():
        raise RestoreError(f"в {pre} нет журнала отката ({JOURNAL_NAME})")
    _apply_journal(pre)


def _new_pre_dir(root: Path) -> Path:
    base = root / "backups"
    base.mkdir(parents=True, exist_ok=True)
    stamp = archive.utc_now().strftime("%Y%m%dT%H%M%SZ")
    pre, n = base / f"pre-restore-{stamp}", 0
    while pre.exists():
        n += 1
        pre = base / f"pre-restore-{stamp}-{n}"
    pre.mkdir(mode=0o700)
    return pre


def restore_archive(archive_path: Path, root: Path, *, passphrase: str | None = None, overwrite: bool = False,
                    allow_external_paths: bool = False, dry_run: bool = False) -> RestoreReport:
    """Восстановить экземпляр в `root` (корень каталога `polaris/`). Существующие данные без `overwrite` не трогаются."""
    root = Path(root).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix=".polaris-restore-", dir=root))
    os.chmod(work, 0o700)
    try:
        return _restore(Path(archive_path), root, work, passphrase, overwrite, allow_external_paths, dry_run)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _restore(archive_path: Path, root: Path, work: Path, passphrase: str | None, overwrite: bool,
             allow_external: bool, dry_run: bool) -> RestoreReport:
    staged = work / "staged"
    staged.mkdir()
    info = archive.read_archive(archive_path, passphrase, work=work, extract_to=staged)
    warnings = archive.verify_payload(staged, info.manifest, info.entries)
    problems = archive.check_compatibility(info.manifest, root)
    if problems:
        raise IncompatibleVersionError("архив несовместим с установленной версией: " + "; ".join(problems))

    env = {k: v for k, v in dotenv_values(staged / "config" / ".env").items() if v is not None}
    layout = resolve_layout(root, env, use_process_env=False)
    items = _plan(layout, staged, info.entries)
    for item in items:
        if item.component in (archive.C_STORAGE_DB, archive.C_STORAGE_KEY) and not is_within(item.dest, root) \
                and not allow_external:
            raise RestoreError(
                f"архив указывает путь вне каталога установки ({item.dest}); для восстановления в него нужен --allow-external-paths"
            )

    existing = [i for i in items if i.dest.exists()]
    if existing and not overwrite:
        names = ", ".join(sorted({i.dest.name for i in existing}))
        raise RestoreError(f"в целевом каталоге уже есть данные ({names}); для замены нужен явный --overwrite")
    busy = [i.dest.name for i in existing if i.kind == "sqlite" and not sqlite_tools.can_lock_exclusively(i.dest)]
    if busy:
        raise RestoreError(f"база занята другим процессом ({', '.join(busy)}): остановите сервисы Polaris и повторите")

    if dry_run:
        return RestoreReport(info.manifest, [i.dest.name for i in items], None, warnings, dry_run=True)

    pre = _new_pre_dir(root)
    actions = [{"dest": str(i.dest), "kind": i.kind, "saved": _save_current(i, pre, n)} for n, i in enumerate(items)]
    (pre / JOURNAL_NAME).write_text(json.dumps({"created_at": archive.utc_now().isoformat(), "actions": actions},
                                               ensure_ascii=False, indent=2), encoding="utf-8")
    prepared: list[Path] = []
    try:
        for item in items:  # фаза 1: ничего живого не меняется
            item.dest.parent.mkdir(parents=True, exist_ok=True)
            new = item.dest.with_name(f".{item.dest.name}.restore-new")
            shutil.copyfile(item.staged, new)
            _match_owner(new, item.dest)
            _fsync_file(new)
            prepared.append(new)
        for item, new in zip(items, prepared):  # фаза 2: подмена
            if item.kind == "sqlite":
                for side in _sidecars(item.dest):
                    side.unlink(missing_ok=True)  # чужой WAL испортил бы восстановленную базу
            _replace(new, item.dest)
        for item in items:  # фаза 3: контроль того, что реально лежит на месте
            if archive.sha256_file(item.dest) != item.sha256:
                raise IntegrityError(f"{item.dest.name}: после записи SHA-256 не совпал")
            if item.kind == "sqlite":
                sqlite_tools.integrity_check(item.dest)
    except BaseException as exc:
        for new in prepared:
            new.unlink(missing_ok=True)
        try:
            _apply_journal(pre)
        except Exception as rollback_exc:  # noqa: BLE001
            raise RestoreError(
                f"восстановление не удалось ({exc}), и автоматический откат тоже ({rollback_exc}). "
                f"Прежнее состояние сохранено в {pre}; откатите вручную: backup rollback {pre}"
            ) from exc
        if not isinstance(exc, Exception):
            raise
        raise RestoreError(f"восстановление не удалось, выполнен откат к прежнему состоянию: {exc}") from exc
    return RestoreReport(info.manifest, [i.dest.name for i in items], pre, warnings)
