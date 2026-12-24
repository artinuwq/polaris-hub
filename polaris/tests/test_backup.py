"""Экспорт и восстановление экземпляра Polaris Hub (polaris.backup)."""
from __future__ import annotations

import hashlib
import io
import json
import shutil
import sqlite3
import tarfile
from dataclasses import dataclass
from pathlib import Path

import pytest

from polaris.backup import (
    ArchiveFormatError,
    BackupError,
    IncompatibleVersionError,
    IntegrityError,
    RestoreError,
    UnsafeArchiveError,
    export_archive,
    inspect_archive,
    restore_archive,
    rollback_restore,
)
from polaris.backup import restore as restore_module
from polaris.backup.archive import FORMAT_VERSION
from polaris.cli.commands.backup import main as cli_main
from polaris.storage.access_keys import AccessKeyStore, MasterKey
from polaris.storage.database import StorageDatabase

REPO_ROOT = Path(__file__).resolve().parents[1]
TOKEN = "123456:SECRET-BOT-TOKEN-VALUE"
PASSPHRASE = "correct horse battery staple"


@dataclass
class Instance:
    root: Path
    writer: sqlite3.Connection  # открытое соединение: данные polaris.db остаются в WAL
    key_text: str

    @property
    def data(self) -> Path:
        return self.root / "database" / "data"


def _rows(db: Path, query: str = "SELECT title FROM tasks ORDER BY id") -> list[str]:
    conn = sqlite3.connect(str(db))
    try:
        return [r[0] for r in conn.execute(query)]
    finally:
        conn.close()


def make_instance(base: Path, name: str = "hub") -> Instance:
    root = base / name
    data = root / "database" / "data"
    data.mkdir(parents=True)
    shutil.copytree(REPO_ROOT / "database" / "migrations", root / "database" / "migrations")
    (root / ".env").write_text(f"TELEGRAM_BOT_TOKEN={TOKEN}\nSTORAGE_ENABLED=true\n", encoding="utf-8")

    writer = sqlite3.connect(str(data / "polaris.db"))
    writer.execute("PRAGMA journal_mode=WAL")
    writer.execute("PRAGMA wal_autocheckpoint=0")  # всё остаётся в polaris.db-wal
    writer.execute("CREATE TABLE tasks (id INTEGER PRIMARY KEY, title TEXT)")
    writer.executemany("INSERT INTO tasks (title) VALUES (?)", [("alpha",), ("beta",), ("gamma",)])
    writer.commit()

    key = MasterKey.load(data / "storage_master.key")
    sdb = StorageDatabase(data / "storage.db")
    sdb.migrate()
    AccessKeyStore(sdb, key).create("backup-test", "", ["ListBucket", "ReadObject"], None)
    sdb.close()
    return Instance(root, writer, (data / "storage_master.key").read_text(encoding="ascii").strip())


@pytest.fixture()
def hub(tmp_path):
    inst = make_instance(tmp_path)
    yield inst
    inst.writer.close()


def do_export(inst: Instance, out: Path, **kw) -> Path:
    return export_archive(inst.root, out, use_process_env=False, **kw).path


# ─── перепаковка архива для негативных сценариев ───

def read_members(path: Path) -> tuple[dict, dict[str, bytes]]:
    with tarfile.open(path, "r:gz") as tar:
        manifest = json.loads(tar.extractfile("manifest.json").read())
        files = {m.name[len("payload/"):]: tar.extractfile(m).read() for m in tar if m.name.startswith("payload/")}
    return manifest, files


def write_members(dst: Path, manifest: dict, files: dict[str, bytes], raw_extra: list | None = None) -> Path:
    def add(tar, name, data, **fields):
        ti = tarfile.TarInfo(name)
        ti.size = len(data)
        for k, v in fields.items():
            setattr(ti, k, v)
        tar.addfile(ti, io.BytesIO(data))

    with tarfile.open(dst, "w:gz") as tar:
        add(tar, "manifest.json", json.dumps(manifest).encode())
        for rel, data in files.items():
            add(tar, "payload/" + rel, data)
        for name, data, fields in raw_extra or []:
            add(tar, name, data, **fields)
    return dst


def tamper(src: Path, dst: Path, *, replace: dict[str, bytes] | None = None, drop: list[str] | None = None,
           consistent: bool = True, patch_manifest=None) -> Path:
    """Копия архива с изменениями; consistent=True — манифест пересчитывается (размер и SHA-256)."""
    manifest, files = read_members(src)
    for rel, data in (replace or {}).items():
        files[rel] = data
        if consistent:
            for f in manifest["files"]:
                if f["path"] == rel:
                    f["size"], f["sha256"] = len(data), hashlib.sha256(data).hexdigest()
    for rel in drop or []:
        files.pop(rel)
        if consistent:
            manifest["files"] = [f for f in manifest["files"] if f["path"] != rel]
            manifest["components"]["included"] = [c for c in manifest["components"]["included"]
                                                  if c["name"] != _component_of(src, rel)]
    if patch_manifest:
        patch_manifest(manifest)
    return write_members(dst, manifest, files)


def _component_of(src: Path, rel: str) -> str:
    manifest, _ = read_members(src)
    return next(f["component"] for f in manifest["files"] if f["path"] == rel)


@pytest.fixture()
def archive(hub, tmp_path):
    return do_export(hub, tmp_path / "out" / "backup.tar.gz")


# ─── экспорт ───

def test_full_export_contents_and_manifest(hub, archive):
    manifest, files = read_members(archive)
    assert manifest["format"] == "polaris-backup" and manifest["format_version"] == FORMAT_VERSION
    assert manifest["confidential"] is True and manifest["created_at"].endswith("Z")
    assert set(files) == {"database/polaris.db", "database/storage.db", "database/storage_master.key", "config/.env"}
    for entry in manifest["files"]:
        assert entry["size"] == len(files[entry["path"]])
        assert entry["sha256"] == hashlib.sha256(files[entry["path"]]).hexdigest()
    assert manifest["schemas"]["storage_db"]["schema_version"] >= 3
    assert [m["name"] for m in manifest["schemas"]["polaris_db"]["migrations"]][0].startswith("001_")
    assert any(e["name"] == ".venv / venv" for e in manifest["components"]["excluded"])
    assert manifest["external"]["telegram_storage"]["enabled"] is True
    assert manifest["master_key"]["source"] == "file" and len(manifest["master_key"]["fingerprint"]) == 16
    result = inspect_archive(archive, root=hub.root)
    assert result.files_verified == 4 and not result.incompatible


def test_manifest_has_no_secrets(hub, archive):
    raw = json.dumps(read_members(archive)[0])
    assert TOKEN not in raw and hub.key_text not in raw and "SECRET" not in raw


def test_export_captures_wal_and_leaves_originals_untouched(hub, tmp_path):
    db, wal = hub.data / "polaris.db", hub.data / "polaris.db-wal"
    assert wal.exists() and wal.stat().st_size > 0  # данные действительно только в WAL
    before = (db.read_bytes(), wal.read_bytes(), (hub.data / "storage.db").read_bytes(), (hub.root / ".env").read_bytes())
    out = do_export(hub, tmp_path / "o" / "a.tar.gz")
    after = (db.read_bytes(), wal.read_bytes(), (hub.data / "storage.db").read_bytes(), (hub.root / ".env").read_bytes())
    assert before == after
    _, files = read_members(out)
    snap = tmp_path / "snap.db"
    snap.write_bytes(files["database/polaris.db"])
    assert _rows(snap) == ["alpha", "beta", "gamma"]


def test_export_refuses_to_overwrite_and_needs_core_files(hub, tmp_path):
    out = tmp_path / "x.tar.gz"
    do_export(hub, out)
    with pytest.raises(BackupError):
        do_export(hub, out)
    (hub.root / ".env").unlink()
    with pytest.raises(BackupError, match="env"):
        do_export(hub, tmp_path / "y.tar.gz")


def test_export_skips_logs_and_includes_extra_data(hub, tmp_path):
    (hub.data / "notes.bin").write_bytes(b"user-local-data")
    (hub.data / "app.log").write_text("log")
    (hub.data / ".gitkeep").write_text("")
    _, files = read_members(do_export(hub, tmp_path / "e.tar.gz"))
    assert files["data/notes.bin"] == b"user-local-data"
    assert not any(p.endswith((".log", ".gitkeep", "-wal", "-shm")) for p in files)


def test_export_refuses_when_s3_keys_exist_but_master_key_missing(hub, tmp_path):
    (hub.data / "storage_master.key").unlink()
    with pytest.raises(BackupError, match="мастер-ключ"):
        do_export(hub, tmp_path / "n.tar.gz")


# ─── восстановление ───

def test_restore_into_empty_directory(hub, archive, tmp_path):
    target = tmp_path / "new-server"
    report = restore_archive(archive, target)
    assert not report.dry_run
    data = target / "database" / "data"
    assert _rows(data / "polaris.db") == ["alpha", "beta", "gamma"]
    assert (data / "storage_master.key").read_text(encoding="ascii").strip() == hub.key_text  # тот же ключ, не новый
    assert (target / ".env").read_text(encoding="utf-8") == (hub.root / ".env").read_text(encoding="utf-8")
    sdb = StorageDatabase(data / "storage.db")
    store = AccessKeyStore(sdb, MasterKey.load(data / "storage_master.key"))
    assert [k.master_ok for k in store.list()] == [True]  # секреты ключей по-прежнему выводятся из мастер-ключа
    sdb.close()
    assert not list(target.rglob("*.restore-new")) and not list(target.glob(".polaris-restore-*"))


def test_restore_over_existing_requires_overwrite_then_keeps_previous_state(hub, archive, tmp_path):
    target = make_instance(tmp_path, "old")
    target.writer.execute("INSERT INTO tasks (title) VALUES ('old-only')")
    target.writer.commit()
    old_key = target.key_text
    with pytest.raises(RestoreError, match="--overwrite"):
        restore_archive(archive, target.root)
    assert "old-only" in _rows(target.data / "polaris.db")  # без подтверждения ничего не тронуто
    target.writer.close()

    report = restore_archive(archive, target.root, overwrite=True)
    assert _rows(target.data / "polaris.db") == ["alpha", "beta", "gamma"]
    assert (target.data / "storage_master.key").read_text(encoding="ascii").strip() == hub.key_text != old_key
    assert report.pre_restore_dir and (report.pre_restore_dir / "journal.json").is_file()

    rollback_restore(report.pre_restore_dir)  # ручной откат возвращает прежнее состояние, включая WAL-данные
    assert "old-only" in _rows(target.data / "polaris.db")
    assert (target.data / "storage_master.key").read_text(encoding="ascii").strip() == old_key


def test_dry_run_changes_nothing(archive, tmp_path):
    target = tmp_path / "dry"
    report = restore_archive(archive, target, dry_run=True)
    assert report.dry_run and not (target / ".env").exists() and not (target / "database").exists()


def test_rollback_when_switch_fails_midway(hub, archive, tmp_path, monkeypatch):
    target = make_instance(tmp_path, "victim")
    target.writer.execute("INSERT INTO tasks (title) VALUES ('victim-only')")
    target.writer.commit()
    target.writer.close()
    before = {p.name: p.read_bytes() for p in [target.data / "polaris.db", target.data / "storage.db",
                                                target.data / "storage_master.key", target.root / ".env"]}
    real, calls = restore_module._replace, []

    def flaky(src, dst):
        calls.append(dst)
        if len(calls) == 3:
            raise OSError("disk exploded")
        return real(src, dst)

    monkeypatch.setattr(restore_module, "_replace", flaky)
    with pytest.raises(RestoreError, match="откат"):
        restore_archive(archive, target.root, overwrite=True)
    assert len(calls) == 3  # первые файлы уже были подменены — и возвращены
    after = {p.name: p.read_bytes() for p in [target.data / "polaris.db", target.data / "storage.db",
                                               target.data / "storage_master.key", target.root / ".env"]}
    assert after[".env"] == before[".env"] and after["storage_master.key"] == before["storage_master.key"]
    assert after["storage_master.key"] != hub.key_text.encode() + b"\n"  # остался ключ «жертвы», а не архива
    assert _rows(target.data / "polaris.db") == ["alpha", "beta", "gamma", "victim-only"]
    assert not list(target.root.rglob("*.restore-new"))


def test_failed_restore_into_empty_dir_leaves_it_empty(archive, tmp_path, monkeypatch):
    real, calls = restore_module._replace, []

    def flaky(src, dst):
        calls.append(dst)
        if len(calls) == 2:
            raise OSError("boom")
        return real(src, dst)

    monkeypatch.setattr(restore_module, "_replace", flaky)
    target = tmp_path / "empty"
    with pytest.raises(RestoreError):
        restore_archive(archive, target)
    assert not (target / ".env").exists() and not (target / "database" / "data" / "polaris.db").exists()


# ─── повреждённые и недопустимые архивы ───

def test_garbage_and_truncated_archives(archive, tmp_path):
    junk = tmp_path / "junk.tar.gz"
    junk.write_bytes(b"this is not an archive at all" * 10)
    with pytest.raises(ArchiveFormatError):
        inspect_archive(junk)
    truncated = tmp_path / "cut.tar.gz"
    truncated.write_bytes(archive.read_bytes()[: archive.stat().st_size // 2])
    with pytest.raises(BackupError):
        inspect_archive(truncated)
    with pytest.raises(BackupError):
        restore_archive(truncated, tmp_path / "t1")
    assert not (tmp_path / "t1" / ".env").exists()
    with pytest.raises(BackupError, match="не найден"):
        inspect_archive(tmp_path / "missing.tar.gz")


def test_plain_tar_without_manifest_is_rejected(tmp_path):
    bad = tmp_path / "nomanifest.tar.gz"
    with tarfile.open(bad, "w:gz") as tar:
        ti = tarfile.TarInfo("hello.txt")
        ti.size = 2
        tar.addfile(ti, io.BytesIO(b"hi"))
    with pytest.raises(ArchiveFormatError, match="manifest"):
        inspect_archive(bad)


def test_sha256_mismatch(archive, tmp_path):
    bad = tamper(archive, tmp_path / "bad.tar.gz", replace={"config/.env": b"TELEGRAM_BOT_TOKEN=evil\n"}, consistent=False)
    with pytest.raises(IntegrityError, match="размер|SHA-256"):
        inspect_archive(bad)
    same_size = (read_members(archive)[1]["config/.env"]).replace(b"1", b"2", 1)
    bad2 = tamper(archive, tmp_path / "bad2.tar.gz", replace={"config/.env": same_size}, consistent=False)
    with pytest.raises(IntegrityError, match="SHA-256"):
        restore_archive(bad2, tmp_path / "t2")
    assert not (tmp_path / "t2" / ".env").exists()


def test_missing_required_files(archive, tmp_path):
    consistent = tamper(archive, tmp_path / "nodb.tar.gz", drop=["database/polaris.db"])
    with pytest.raises(ArchiveFormatError, match="polaris_db"):
        inspect_archive(consistent)
    with pytest.raises(ArchiveFormatError, match="polaris_db"):
        restore_archive(consistent, tmp_path / "t3")
    no_env = tamper(archive, tmp_path / "noenv.tar.gz", drop=["config/.env"])
    with pytest.raises(ArchiveFormatError, match="env"):
        inspect_archive(no_env)
    no_key = tamper(archive, tmp_path / "nokey.tar.gz", drop=["database/storage_master.key"])
    with pytest.raises(BackupError):
        inspect_archive(no_key)  # ключ обязателен, если источник — файл
    stripped = tamper(archive, tmp_path / "stripped.tar.gz", drop=["database/storage.db"], consistent=False)
    with pytest.raises(ArchiveFormatError, match="нет файлов"):
        inspect_archive(stripped)


def test_corrupted_sqlite(archive, tmp_path):
    for rel in ("database/polaris.db", "database/storage.db"):
        bad = tamper(archive, tmp_path / f"{Path(rel).name}.bad.tar.gz", replace={rel: b"definitely not sqlite" * 50})
        with pytest.raises(IntegrityError, match="SQLite|повреждена"):
            inspect_archive(bad)
    _, files = read_members(archive)
    real = files["database/polaris.db"]
    broken = real[:4096] + b"\xff" * (len(real) - 4096)  # заголовок SQLite цел, остальные страницы — мусор
    bad = tamper(archive, tmp_path / "pages.tar.gz", replace={"database/polaris.db": broken})
    with pytest.raises(IntegrityError):
        inspect_archive(bad)


def test_invalid_master_key(archive, tmp_path):
    short = tamper(archive, tmp_path / "short.tar.gz", replace={"database/storage_master.key": b"AAAA\n"})
    with pytest.raises(IntegrityError, match="мастер-ключ"):
        inspect_archive(short)
    MasterKey.load(tmp_path / "fresh.key")  # создаёт другой, но валидный ключ
    other = tamper(archive, tmp_path / "other.tar.gz",
                   replace={"database/storage_master.key": (tmp_path / "fresh.key").read_bytes()})
    with pytest.raises(IntegrityError, match="не соответствует манифесту"):
        restore_archive(other, tmp_path / "t4")
    assert not (tmp_path / "t4" / ".env").exists()


@pytest.mark.parametrize("name,fields", [
    ("payload/../evil.txt", {}),
    ("payload/database/../../evil.txt", {}),
    ("/etc/evil.txt", {}),
    ("payload//abs.txt", {}),
    ("payload/link", {"type": tarfile.SYMTYPE, "linkname": "/etc/passwd"}),
    ("payload/hard", {"type": tarfile.LNKTYPE, "linkname": "database/polaris.db"}),
    ("payload/dev", {"type": tarfile.CHRTYPE}),
])
def test_path_traversal_and_special_members(archive, tmp_path, name, fields):
    manifest, files = read_members(archive)
    evil = write_members(tmp_path / "evil.tar.gz", manifest, files, raw_extra=[(name, b"" if fields else b"pwned", fields)])
    target = tmp_path / "target"
    with pytest.raises(UnsafeArchiveError):
        restore_archive(evil, target)
    assert not (tmp_path / "evil.txt").exists() and not (target / ".env").exists()
    assert not list(tmp_path.rglob("evil.txt"))


def test_path_traversal_in_manifest_entries(archive, tmp_path):
    def patch(m):
        m["files"][0]["path"] = "../../escaped.db"
    evil = tamper(archive, tmp_path / "evil2.tar.gz", patch_manifest=patch, consistent=False)
    with pytest.raises(UnsafeArchiveError):
        restore_archive(evil, tmp_path / "target2")
    assert not (tmp_path / "escaped.db").exists()


def test_storage_path_outside_install_dir_requires_flag(archive, tmp_path):
    outside = tmp_path / "elsewhere" / "storage.db"
    env = f"TELEGRAM_BOT_TOKEN={TOKEN}\nSTORAGE_ENABLED=true\nSTORAGE_DB_PATH={outside}\n".encode()
    evil = tamper(archive, tmp_path / "ext.tar.gz", replace={"config/.env": env})
    with pytest.raises(RestoreError, match="allow-external-paths"):
        restore_archive(evil, tmp_path / "t5")
    assert not outside.exists()
    restore_archive(evil, tmp_path / "t5", allow_external_paths=True)
    assert outside.is_file()


# ─── версии формата ───

def test_format_version_compatibility(archive, tmp_path):
    newer = tamper(archive, tmp_path / "v2.tar.gz", patch_manifest=lambda m: m.update(format_version=FORMAT_VERSION + 1))
    with pytest.raises(IncompatibleVersionError, match="новее|новой"):
        inspect_archive(newer)
    with pytest.raises(IncompatibleVersionError):
        restore_archive(newer, tmp_path / "t6")
    foreign = tamper(archive, tmp_path / "foreign.tar.gz", patch_manifest=lambda m: m.update(format="something-else"))
    with pytest.raises(ArchiveFormatError):
        inspect_archive(foreign)
    nover = tamper(archive, tmp_path / "nover.tar.gz", patch_manifest=lambda m: m.pop("format_version"))
    with pytest.raises(ArchiveFormatError):
        inspect_archive(nover)
    assert inspect_archive(archive).manifest["format_version"] == FORMAT_VERSION  # текущий формат читается


def test_newer_storage_schema_is_refused_on_restore(archive, tmp_path):
    newer = tamper(archive, tmp_path / "schema.tar.gz",
                   patch_manifest=lambda m: m["schemas"]["storage_db"].update(schema_version=999))
    assert inspect_archive(newer).incompatible  # inspect сообщает, но не падает
    with pytest.raises(IncompatibleVersionError, match="storage.db"):
        restore_archive(newer, tmp_path / "t7")


# ─── шифрование и CLI ───

def test_encrypted_roundtrip_and_wrong_password(hub, tmp_path):
    out = do_export(hub, tmp_path / "enc" / "b.tar.gz", passphrase=PASSPHRASE)
    assert out.name.endswith(".enc") and out.stat().st_mode & 0o077 == 0
    blob = out.read_bytes()
    assert TOKEN.encode() not in blob and hub.key_text.encode() not in blob and b"polaris-backup" not in blob
    assert inspect_archive(out, passphrase=PASSPHRASE).encrypted
    with pytest.raises(IntegrityError, match="пароль"):
        inspect_archive(out, passphrase="wrong")
    with pytest.raises(BackupError, match="зашифрован"):
        inspect_archive(out)
    flipped = bytearray(blob)
    flipped[len(flipped) // 2] ^= 0x01
    (tmp_path / "flip.enc").write_bytes(bytes(flipped))
    with pytest.raises(IntegrityError):
        inspect_archive(tmp_path / "flip.enc", passphrase=PASSPHRASE)
    (tmp_path / "cut.enc").write_bytes(blob[:-40])
    with pytest.raises(BackupError):
        inspect_archive(tmp_path / "cut.enc", passphrase=PASSPHRASE)
    restore_archive(out, tmp_path / "from-enc", passphrase=PASSPHRASE)
    assert _rows(tmp_path / "from-enc" / "database" / "data" / "polaris.db") == ["alpha", "beta", "gamma"]


def test_cli_export_inspect_restore(hub, tmp_path, monkeypatch, capsys):
    monkeypatch.delenv("POLARIS_BACKUP_PASSPHRASE", raising=False)
    pw = tmp_path / "pw.txt"
    pw.write_text(PASSPHRASE + "\n", encoding="utf-8")
    out = tmp_path / "cli" / "c.tar.gz"
    assert cli_main(["export", "--root", str(hub.root), "-o", str(out), "--passphrase-file", str(pw)]) == 0
    printed = capsys.readouterr()
    enc = out.with_name(out.name + ".enc")
    assert enc.is_file() and "КОНФИДЕНЦИАЛЬНО" in printed.err
    assert TOKEN not in printed.out + printed.err and hub.key_text not in printed.out + printed.err
    assert cli_main(["inspect", str(enc), "--root", str(hub.root), "--passphrase-file", str(pw), "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["ok"] is True
    target = tmp_path / "cli-target"
    assert cli_main(["restore", str(enc), "--root", str(target), "--passphrase-file", str(pw)]) == 0
    assert cli_main(["restore", str(enc), "--root", str(target), "--passphrase-file", str(pw)]) == 1  # без --overwrite
    assert "--overwrite" in capsys.readouterr().err


def test_restore_refuses_when_database_is_busy(hub, archive, tmp_path):
    target = make_instance(tmp_path, "busy")
    target.writer.execute("BEGIN IMMEDIATE")  # «сервис» держит блокировку записи
    with pytest.raises(RestoreError, match="занята"):
        restore_archive(archive, target.root, overwrite=True)
    target.writer.rollback()
    target.writer.close()


def test_crypto_multichunk_roundtrip_and_truncation(tmp_path):
    import os
    from polaris.backup import crypto

    for size in (0, 1, crypto.CHUNK_SIZE, 2 * crypto.CHUNK_SIZE + 123):
        src, enc, dec = tmp_path / f"s{size}", tmp_path / f"e{size}", tmp_path / f"d{size}"
        src.write_bytes(os.urandom(size))
        crypto.encrypt_file(src, enc, PASSPHRASE)
        crypto.decrypt_file(enc, dec, PASSPHRASE)
        assert dec.read_bytes() == src.read_bytes()
    big_enc = tmp_path / f"e{2 * crypto.CHUNK_SIZE + 123}"
    cut = tmp_path / "cut"
    data = big_enc.read_bytes()
    first_chunk_end = 35 + 4 + crypto.CHUNK_SIZE + 16
    cut.write_bytes(data[:first_chunk_end])  # отрезаны целые чанки: обнаруживается по флагу «последний»
    with pytest.raises(IntegrityError):
        crypto.decrypt_file(cut, tmp_path / "cut.out", PASSPHRASE)
