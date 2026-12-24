"""Формат архива, экспорт, чтение и проверка (inspect).

Структура (tar.gz, при шифровании — контейнер из crypto.py):
    manifest.json                    — первым членом архива
    payload/database/polaris.db      — снимок основной БД
    payload/database/storage.db      — снимок БД Storage (если есть)
    payload/database/storage_master.key
    payload/config/.env
    payload/data/<путь>              — прочие файлы каталога данных (если есть)

АРХИВ КОНФИДЕНЦИАЛЕН: внутри токены, ключи и данные. Манифест секретов не содержит.
"""

from __future__ import annotations

import gzip
import hashlib
import io
import json
import logging
import os
import posixpath
import shutil
import subprocess
import tarfile
import tempfile
import zlib
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from dotenv import dotenv_values

from polaris.backup import crypto, sqlite_tools
from polaris.backup.errors import (
    ArchiveFormatError,
    BackupError,
    IncompatibleVersionError,
    IntegrityError,
    UnsafeArchiveError,
)
from polaris.backup.layout import Layout, extra_data_files, resolve_layout
from polaris.storage.access_keys import AccessKeyError, MasterKey
from polaris.storage.database import load_migrations

logger = logging.getLogger(__name__)

FORMAT_NAME = "polaris-backup"
FORMAT_VERSION = 1  # растёт при несовместимых изменениях структуры; читатель отвергает версии новее своей
MIN_SUPPORTED_FORMAT_VERSION = 1
MANIFEST_NAME = "manifest.json"
PAYLOAD_PREFIX = "payload/"
MAX_MANIFEST_BYTES = 8 * 1024 * 1024
COPY_CHUNK = 1024 * 1024

CONFIDENTIAL_NOTICE = (
    "КОНФИДЕНЦИАЛЬНО: архив содержит .env, мастер-ключ хранилища и базы данных. "
    "Храните его как пароль; без шифрования доступ к файлу равен доступу к экземпляру."
)

C_POLARIS_DB, C_STORAGE_DB, C_STORAGE_KEY, C_ENV, C_EXTRA = (
    "polaris_db", "storage_db", "storage_master_key", "env", "data_extra"
)
ALWAYS_REQUIRED = (C_POLARIS_DB, C_ENV)

PATH_POLARIS_DB = "database/polaris.db"
PATH_STORAGE_DB = "database/storage.db"
PATH_STORAGE_KEY = "database/storage_master.key"
PATH_ENV = "config/.env"
PATH_EXTRA_PREFIX = "data/"

EXCLUDED = [
    {"name": ".venv / venv", "reason": "окружение Python, ставится заново (requirements.txt)"},
    {"name": ".git", "reason": "код берётся из репозитория"},
    {"name": "__pycache__ / *.pyc", "reason": "кеши Python"},
    {"name": "logs / *.log", "reason": "журналы не нужны для восстановления"},
    {"name": "временные файлы (*.tmp, *.lock)", "reason": "пересоздаются"},
    {"name": "*.db-wal / *.db-shm", "reason": "их содержимое уже учтено в снимке базы (SQLite Backup API)"},
    {"name": "backups/", "reason": "сами резервные копии"},
    {"name": "src/, frontend/, database/migrations/, agent/", "reason": "код приложения, ставится из репозитория"},
    {"name": "данные Polaris Agent на отслеживаемых серверах",
     "reason": "хранятся на этих серверах (/etc/polaris-agent, /var/lib/polaris-agent); агенты регистрируются заново"},
    {"name": "системные зависимости и бинарные файлы", "reason": "устанавливаются повторно"},
]


# ─── вспомогательное ───

def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(COPY_CHUNK), b""):
            digest.update(block)
    return digest.hexdigest()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def safe_relpath(rel: str) -> tuple[str, ...]:
    """Части относительного POSIX-пути; всё подозрительное (.., абсолютные, обратные слэши, NUL) — UnsafeArchiveError."""
    if not isinstance(rel, str) or not rel or "\x00" in rel or "\\" in rel or rel.startswith("/") or ":" in rel.split("/")[0]:
        raise UnsafeArchiveError(f"небезопасный путь в архиве: {rel!r}")
    parts = tuple(rel.split("/"))
    if any(p in ("", ".", "..") for p in parts) or posixpath.normpath(rel) != rel:
        raise UnsafeArchiveError(f"небезопасный путь в архиве: {rel!r}")
    return parts


def _git_info(root: Path) -> dict:
    def run(*args: str) -> str | None:
        try:
            return subprocess.check_output(["git", *args], cwd=root, stderr=subprocess.DEVNULL, timeout=5).decode().strip()
        except Exception:  # noqa: BLE001 — git может отсутствовать: это не ошибка экспорта
            return None

    commit = run("rev-parse", "HEAD")
    return {"version": commit[:7] if commit else "unknown", "git_commit": commit}


def _migration_list(directory: Path) -> list[dict]:
    if not directory.is_dir():
        return []
    result = []
    for path in sorted(directory.glob("*.sql")):
        text = path.read_text(encoding="utf-8").replace("\r\n", "\n")  # не зависеть от git autocrlf
        result.append({"name": path.name, "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest()})
    return result


def _master_key_info(layout: Layout, key_file: Path | None, *, storage_db: Path | None) -> tuple[dict, list[str]]:
    warnings: list[str] = []
    inline = layout.inline_master_key
    try:
        if inline:
            key, source = MasterKey.load(Path(os.devnull), inline), "env"
        elif key_file is not None:
            key, source = MasterKey.load(key_file), "file"
        else:
            key, source = None, "none"
    except (AccessKeyError, UnicodeDecodeError, OSError) as exc:
        raise BackupError(f"мастер-ключ хранилища непригоден: {exc}") from None
    if key is None:
        if storage_db is not None and sqlite_tools.access_key_count(storage_db) > 0:
            raise BackupError(
                "в storage.db есть S3-ключи, но мастер-ключ не найден (ни STORAGE_MASTER_KEY, ни файла): "
                "без него восстановленные ключи станут непригодными. Экспорт остановлен."
            )
        if storage_db is not None:
            warnings.append("мастер-ключ хранилища не найден; в storage.db нет S3-ключей, поэтому экспорт продолжен")
        return {"source": "none", "fingerprint": None}, warnings
    return {"source": source, "fingerprint": key.fingerprint}, warnings


# ─── манифест ───

@dataclass(frozen=True)
class FileEntry:
    path: str
    size: int
    sha256: str
    component: str
    kind: str  # "sqlite" | "file"

    def as_dict(self) -> dict:
        return {"path": self.path, "size": self.size, "sha256": self.sha256, "component": self.component, "kind": self.kind}


def parse_manifest(raw: bytes) -> tuple[dict, dict[str, FileEntry]]:
    try:
        manifest = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise ArchiveFormatError("manifest.json повреждён или не является JSON") from None
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT_NAME:
        raise ArchiveFormatError("это не архив Polaris Hub (неверный формат манифеста)")
    version = manifest.get("format_version")
    if not isinstance(version, int) or isinstance(version, bool):
        raise ArchiveFormatError("в манифесте не указана версия формата")
    if version > FORMAT_VERSION:
        raise IncompatibleVersionError(
            f"архив создан более новой версией Polaris (формат {version}, поддерживается до {FORMAT_VERSION}); обновите Polaris"
        )
    if version < MIN_SUPPORTED_FORMAT_VERSION:
        raise IncompatibleVersionError(f"формат архива {version} больше не поддерживается")
    raw_files = manifest.get("files")
    if not isinstance(raw_files, list) or not raw_files:
        raise ArchiveFormatError("в манифесте нет перечня файлов")
    entries: dict[str, FileEntry] = {}
    for item in raw_files:
        try:
            entry = FileEntry(str(item["path"]), int(item["size"]), str(item["sha256"]).lower(),
                              str(item["component"]), str(item.get("kind", "file")))
        except (KeyError, TypeError, ValueError):
            raise ArchiveFormatError("в манифесте повреждена запись о файле") from None
        safe_relpath(entry.path)
        if entry.size < 0 or len(entry.sha256) != 64 or any(c not in "0123456789abcdef" for c in entry.sha256):
            raise ArchiveFormatError(f"в манифесте некорректные размер/SHA-256 для {entry.path}")
        if entry.path in entries:
            raise ArchiveFormatError(f"в манифесте дубликат файла {entry.path}")
        entries[entry.path] = entry
    return manifest, entries


def check_required(manifest: dict, entries: dict[str, FileEntry]) -> None:
    present = {e.component for e in entries.values()}
    required = set(ALWAYS_REQUIRED)
    comps = manifest.get("components", {}).get("included", [])
    if isinstance(comps, list):
        required |= {c["name"] for c in comps if isinstance(c, dict) and c.get("required") and "name" in c}
    missing = sorted(required - present)
    if missing:
        raise ArchiveFormatError(f"в архиве нет обязательных компонентов: {', '.join(missing)}")


# ─── экспорт ───

@dataclass
class ExportResult:
    path: Path
    manifest: dict
    encrypted: bool
    warnings: list[str] = field(default_factory=list)


def _default_output(layout: Layout, encrypted: bool) -> Path:
    stamp = utc_now().strftime("%Y%m%dT%H%M%SZ")
    return layout.root / "backups" / f"polaris-backup-{stamp}.tar.gz{'.enc' if encrypted else ''}"


def export_archive(root: Path, output: Path | None = None, *, passphrase: str | None = None,
                   env: dict | None = None, use_process_env: bool = True) -> ExportResult:
    """Создать архив экземпляра. Оригинальные базы и файлы не изменяются и не удаляются."""
    layout = resolve_layout(root, env, use_process_env=use_process_env)
    if not layout.polaris_db.is_file():
        raise BackupError(f"основная база не найдена: {layout.polaris_db}")
    if not layout.env_path.is_file():
        raise BackupError(f"не найден {layout.env_path.name} в {layout.root}")
    encrypted = passphrase is not None
    if encrypted and not passphrase:
        raise BackupError("пароль шифрования не может быть пустым")

    if output is None:
        final = _default_output(layout, encrypted)
    else:
        final = Path(output).expanduser()
        if final.is_dir():
            final = final / _default_output(layout, encrypted).name
        elif encrypted and final.suffix != ".enc":
            final = final.with_name(final.name + ".enc")
    final = final.resolve()
    if final.exists():
        raise BackupError(f"файл уже существует, перезапись запрещена: {final}")
    final.parent.mkdir(parents=True, exist_ok=True)
    if final.parent == layout.root / "backups":
        try:
            os.chmod(final.parent, 0o700)
        except OSError:
            pass

    work = Path(tempfile.mkdtemp(prefix=".polaris-backup-", dir=final.parent))
    os.chmod(work, 0o700)
    try:
        return _export_into(layout, work, final, passphrase)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _export_into(layout: Layout, work: Path, final: Path, passphrase: str | None) -> ExportResult:
    payload = work / "payload"
    entries: list[FileEntry] = []
    warnings: list[str] = []
    included: list[dict] = []
    excluded = list(EXCLUDED)

    def add(component: str, kind: str, src: Path, rel: str) -> Path:
        dst = payload.joinpath(*rel.split("/"))
        dst.parent.mkdir(parents=True, exist_ok=True)
        if kind == "sqlite":
            sqlite_tools.backup_database(src, dst)
        else:
            shutil.copyfile(src, dst)
        os.chmod(dst, 0o600)
        entries.append(FileEntry(rel, dst.stat().st_size, sha256_file(dst), component, kind))
        return dst

    add(C_POLARIS_DB, "sqlite", layout.polaris_db, PATH_POLARIS_DB)
    included.append({"name": C_POLARIS_DB, "required": True})
    add(C_ENV, "file", layout.env_path, PATH_ENV)
    included.append({"name": C_ENV, "required": True})

    storage_snapshot: Path | None = None
    if layout.storage_db.is_file():
        storage_snapshot = add(C_STORAGE_DB, "sqlite", layout.storage_db, PATH_STORAGE_DB)
        included.append({"name": C_STORAGE_DB, "required": True})
    else:
        excluded.append({"name": "storage.db", "reason": "файла нет (Storage не использовался)"})
        if layout.storage_enabled:
            warnings.append(f"STORAGE_ENABLED=true, но {layout.storage_db} не найден")

    key_file = layout.storage_key if layout.storage_key.is_file() else None
    master, key_warnings = _master_key_info(layout, key_file, storage_db=storage_snapshot)
    warnings += key_warnings
    if key_file is not None:
        add(C_STORAGE_KEY, "file", key_file, PATH_STORAGE_KEY)
        included.append({"name": C_STORAGE_KEY, "required": master["source"] == "file"})

    known = {layout.polaris_db, layout.storage_db, layout.storage_key, layout.env_path}
    extras = extra_data_files(layout, known)
    for path in extras:
        rel = PATH_EXTRA_PREFIX + path.relative_to(layout.data_dir).as_posix()
        add(C_EXTRA, "sqlite" if path.suffix == ".db" else "file", path, rel)
    if extras:
        included.append({"name": C_EXTRA, "required": False})

    created = utc_now()
    manifest = {
        "format": FORMAT_NAME,
        "format_version": FORMAT_VERSION,
        "confidential": True,
        "notice": CONFIDENTIAL_NOTICE,
        "created_at": created.isoformat(timespec="seconds").replace("+00:00", "Z"),
        "polaris": _git_info(layout.root),
        "files": [e.as_dict() for e in sorted(entries, key=lambda e: e.path)],
        "schemas": {
            "polaris_db": {"migrations": _migration_list(layout.migrations_dir)},
            "storage_db": {"schema_version": sqlite_tools.storage_schema_version(storage_snapshot)
                           if storage_snapshot else None},
        },
        "master_key": master,  # только источник и отпечаток (HMAC), сам ключ в манифесте не хранится
        "components": {"included": included, "excluded": excluded},
        "external": {
            "telegram_storage": {
                "enabled": layout.storage_enabled,
                "note": "файлы пользователя лежат чанками в сообщениях Telegram-чата; в архиве только метаданные "
                        "(storage.db). Для чтения нужны тот же бот и доступ к чату, сообщения удалять нельзя",
            },
            "s3_api": {"enabled": layout.s3_enabled,
                       "note": "S3 API отдаёт данные Storage; секреты ключей выводятся из мастер-ключа"},
            "meme": {"note": "мемы лежат в Telegram-канале; индекс и настройки — в polaris.db"},
        },
    }

    tar_path = work / "archive.tar.gz"
    _write_tar(tar_path, manifest, payload, int(created.timestamp()))
    out_tmp = final.with_name(f".{final.name}.partial")
    try:
        if passphrase is not None:
            crypto.encrypt_file(tar_path, out_tmp, passphrase)
        else:
            shutil.copyfile(tar_path, out_tmp)
        os.chmod(out_tmp, 0o600)
        os.replace(out_tmp, final)
    finally:
        out_tmp.unlink(missing_ok=True)
    try:
        inspect_archive(final, passphrase=passphrase, root=layout.root)  # контрольное чтение готового файла
    except BackupError:
        final.unlink(missing_ok=True)
        raise
    return ExportResult(final, manifest, passphrase is not None, warnings)


def _write_tar(tar_path: Path, manifest: dict, payload: Path, mtime: int) -> None:
    raw = json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8")

    def info(name: str, size: int) -> tarfile.TarInfo:
        ti = tarfile.TarInfo(name)
        ti.size, ti.mtime, ti.mode, ti.uid, ti.gid, ti.uname, ti.gname = size, mtime, 0o600, 0, 0, "", ""
        return ti

    with tarfile.open(tar_path, "w:gz", format=tarfile.PAX_FORMAT, compresslevel=6) as tar:
        tar.addfile(info(MANIFEST_NAME, len(raw)), io.BytesIO(raw))
        for item in manifest["files"]:
            src = payload.joinpath(*item["path"].split("/"))
            with open(src, "rb") as fh:
                tar.addfile(info(PAYLOAD_PREFIX + item["path"], item["size"]), fh)


# ─── чтение и проверка ───

@dataclass
class ArchiveInfo:
    manifest: dict
    entries: dict[str, FileEntry]
    encrypted: bool


def read_archive(path: Path, passphrase: str | None, *, work: Path, extract_to: Path) -> ArchiveInfo:
    """Распаковать архив в `extract_to` БЕЗ tar.extractall: каждый член проверяется по манифесту
    (тип, путь, размер, SHA-256), всё лишнее и небезопасное отвергается."""
    path = Path(path)
    if not path.is_file():
        raise BackupError(f"архив не найден: {path}")
    encrypted = crypto.is_encrypted(path)
    plain = path
    if encrypted:
        if not passphrase:
            raise BackupError("архив зашифрован: укажите пароль (--passphrase-file или POLARIS_BACKUP_PASSPHRASE)")
        plain = work / "decrypted.tar.gz"
        crypto.decrypt_file(path, plain, passphrase)
    try:
        return _read_tar(plain, encrypted, extract_to)
    except (tarfile.TarError, EOFError, zlib.error, gzip.BadGzipFile) as exc:
        raise ArchiveFormatError(f"архив повреждён или не является tar.gz ({type(exc).__name__})") from None


def _read_tar(plain: Path, encrypted: bool, extract_to: Path) -> ArchiveInfo:
    with tarfile.open(plain, "r|gz") as tar:
        first = tar.next()
        if first is None or first.name != MANIFEST_NAME or not first.isreg():
            raise ArchiveFormatError("первым в архиве должен быть manifest.json")
        if first.size > MAX_MANIFEST_BYTES:
            raise ArchiveFormatError("manifest.json слишком большой")
        manifest, entries = parse_manifest(tar.extractfile(first).read())
        seen: set[str] = set()
        while (member := tar.next()) is not None:  # не `for member in tar`: он повторно отдал бы manifest.json
            if not member.name.startswith(PAYLOAD_PREFIX):
                raise UnsafeArchiveError(f"неожиданный член архива: {member.name!r}")
            rel = member.name[len(PAYLOAD_PREFIX):]
            parts = safe_relpath(rel)
            if not member.isreg():
                raise UnsafeArchiveError(f"в архиве допустимы только обычные файлы (найдено: {member.name!r})")
            entry = entries.get(rel)
            if entry is None:
                raise ArchiveFormatError(f"файл {rel} не описан в манифесте")
            if rel in seen:
                raise ArchiveFormatError(f"файл {rel} встречается в архиве дважды")
            if member.size != entry.size:
                raise IntegrityError(f"{rel}: размер в архиве ({member.size}) не совпадает с манифестом ({entry.size})")
            dst = extract_to.joinpath(*parts)
            if os.path.commonpath([os.path.abspath(dst), os.path.abspath(extract_to)]) != os.path.abspath(extract_to):
                raise UnsafeArchiveError(f"путь выходит за пределы каталога распаковки: {rel!r}")
            dst.parent.mkdir(parents=True, exist_ok=True)
            digest, left = hashlib.sha256(), entry.size
            src = tar.extractfile(member)
            fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as out:
                while left > 0:
                    block = src.read(min(COPY_CHUNK, left))
                    if not block:
                        raise IntegrityError(f"{rel}: архив обрезан")
                    digest.update(block)
                    out.write(block)
                    left -= len(block)
            if digest.hexdigest() != entry.sha256:
                raise IntegrityError(f"{rel}: SHA-256 не совпадает с манифестом")
            seen.add(rel)
    missing = sorted(set(entries) - seen)
    if missing:
        raise ArchiveFormatError(f"в архиве нет файлов из манифеста: {', '.join(missing)}")
    check_required(manifest, entries)
    return ArchiveInfo(manifest, entries, encrypted)


def check_compatibility(manifest: dict, root: Path) -> list[str]:
    """Причины, по которым архив нельзя восстановить установленной версией (пустой список — совместим)."""
    problems: list[str] = []
    storage_version = (manifest.get("schemas", {}).get("storage_db") or {}).get("schema_version")
    known = load_migrations()
    if isinstance(storage_version, int) and known and storage_version > known[-1].version:
        problems.append(f"схема storage.db ({storage_version}) новее поддерживаемой ({known[-1].version})")
    local = {m["name"] for m in _migration_list(Path(root) / "database" / "migrations")}
    archived = [m.get("name") for m in manifest.get("schemas", {}).get("polaris_db", {}).get("migrations", [])
                if isinstance(m, dict)]
    unknown = [n for n in archived if local and n not in local]
    if unknown:
        problems.append(f"миграции polaris.db отсутствуют в установленной версии: {', '.join(unknown[:5])}")
    return problems


def verify_payload(staged: Path, manifest: dict, entries: dict[str, FileEntry]) -> list[str]:
    """Глубокая проверка распакованного содержимого: SQLite, ключ, конфигурация. Возвращает предупреждения."""
    warnings: list[str] = []
    for entry in entries.values():
        if entry.kind == "sqlite":
            sqlite_tools.integrity_check(staged.joinpath(*entry.path.split("/")))
    if not sqlite_tools.table_names(staged / "database" / "polaris.db"):
        raise IntegrityError("polaris.db: в базе нет ни одной таблицы")

    storage_path = staged / "database" / "storage.db"
    if storage_path.is_file():
        if "schema_migrations" not in sqlite_tools.table_names(storage_path):
            raise IntegrityError("storage.db: нет таблицы schema_migrations — это не база Storage")

    env_path = staged / "config" / ".env"
    try:
        env_text = env_path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        raise IntegrityError(".env: файл не в кодировке UTF-8") from None
    if "\x00" in env_text:
        raise IntegrityError(".env: файл содержит NUL-байты")
    inline = (dotenv_values(stream=io.StringIO(env_text)).get("STORAGE_MASTER_KEY") or "").strip()

    declared = manifest.get("master_key") or {}
    source = declared.get("source", "none")
    key_path = staged / "database" / "storage_master.key"
    try:
        if inline:
            fingerprint = MasterKey.load(Path(os.devnull), inline).fingerprint
        elif key_path.is_file():
            fingerprint = MasterKey.load(key_path).fingerprint
        else:
            fingerprint = None
    except (AccessKeyError, UnicodeDecodeError) as exc:
        raise IntegrityError(f"мастер-ключ хранилища некорректен: {exc}") from None
    if source != "none" and fingerprint is None:
        raise IntegrityError("мастер-ключ хранилища отсутствует в архиве, хотя указан в манифесте")
    if declared.get("fingerprint") and fingerprint != declared["fingerprint"]:
        raise IntegrityError("мастер-ключ в архиве не соответствует манифесту: расшифровать сохранённые данные не удастся")
    if source == "none" and storage_path.is_file():
        warnings.append("в архиве нет мастер-ключа хранилища")
    return warnings


@dataclass
class InspectResult:
    manifest: dict
    encrypted: bool
    files_verified: int
    total_bytes: int
    warnings: list[str]
    incompatible: list[str]


def inspect_archive(path: Path, *, passphrase: str | None = None, root: Path | None = None) -> InspectResult:
    """Полная проверка архива без восстановления: формат, SHA-256 всех файлов, обязательные компоненты,
    целостность SQLite, мастер-ключ, совместимость версий. Ничего не меняет вне временного каталога."""
    root = Path(root).resolve() if root else Path(__file__).resolve().parents[3]
    with tempfile.TemporaryDirectory(prefix="polaris-inspect-") as tmp:
        work = Path(tmp)
        staged = work / "staged"
        staged.mkdir()
        info = read_archive(path, passphrase, work=work, extract_to=staged)
        warnings = verify_payload(staged, info.manifest, info.entries)
        local_commit = _git_info(root)["git_commit"]
        archived = (info.manifest.get("polaris") or {}).get("git_commit")
        if local_commit and archived and local_commit != archived:
            warnings.append("версия кода в архиве отличается от установленной; миграции применятся при запуске")
        return InspectResult(
            manifest=info.manifest,
            encrypted=info.encrypted,
            files_verified=len(info.entries),
            total_bytes=sum(e.size for e in info.entries.values()),
            warnings=warnings,
            incompatible=check_compatibility(info.manifest, root),
        )
