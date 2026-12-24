"""CLI: `polaris backup export|inspect|restore|rollback` (см. docs/backup.md).

Пароль шифрования никогда не принимается аргументом командной строки (попал бы в history/ps):
только файл (--passphrase-file), переменная POLARIS_BACKUP_PASSPHRASE или интерактивный запрос.
Содержимое .env и ключей нигде не печатается.
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
from pathlib import Path

from polaris.backup import (
    BackupError,
    export_archive,
    inspect_archive,
    restore_archive,
    rollback_restore,
)
from polaris.backup.archive import CONFIDENTIAL_NOTICE

DEFAULT_ROOT = Path(__file__).resolve().parents[4]  # корень каталога polaris/
PASSPHRASE_ENV = "POLARIS_BACKUP_PASSPHRASE"


def _human(size: int) -> str:
    value = float(size)
    for unit in ("Б", "КиБ", "МиБ", "ГиБ"):
        if value < 1024 or unit == "ГиБ":
            return f"{value:.0f} {unit}" if unit == "Б" else f"{value:.1f} {unit}"
        value /= 1024
    return str(size)


def _read_passphrase(args: argparse.Namespace, *, confirm: bool = False, required: bool = False) -> str | None:
    if getattr(args, "passphrase_file", None):
        text = Path(args.passphrase_file).read_text(encoding="utf-8").rstrip("\r\n")
        if not text:
            raise BackupError("файл с паролем пуст")
        return text
    if os.environ.get(PASSPHRASE_ENV):
        return os.environ[PASSPHRASE_ENV]
    if getattr(args, "encrypt", False) or required:
        if not sys.stdin.isatty():
            raise BackupError(f"нужен пароль: --passphrase-file или переменная {PASSPHRASE_ENV}")
        first = getpass.getpass("Пароль архива: ")
        if confirm and first != getpass.getpass("Повторите пароль: "):
            raise BackupError("пароли не совпали")
        return first
    return None


def _cmd_export(args: argparse.Namespace) -> int:
    passphrase = _read_passphrase(args, confirm=True)
    result = export_archive(args.root, args.output, passphrase=passphrase)
    print(f"Архив создан: {result.path}")
    print(f"Файлов: {len(result.manifest['files'])}, размер архива: {_human(result.path.stat().st_size)}, "
          f"шифрование: {'да' if result.encrypted else 'НЕТ'}")
    for warning in result.warnings:
        print(f"Предупреждение: {warning}", file=sys.stderr)
    print(CONFIDENTIAL_NOTICE, file=sys.stderr)
    if not result.encrypted:
        print("Совет: добавьте --encrypt (или --passphrase-file), чтобы зашифровать архив.", file=sys.stderr)
    return 0


def _cmd_inspect(args: argparse.Namespace) -> int:
    from polaris.backup.crypto import is_encrypted

    passphrase = _read_passphrase(args, required=is_encrypted(Path(args.archive)))
    res = inspect_archive(args.archive, passphrase=passphrase, root=args.root)
    m = res.manifest
    if args.json:
        print(json.dumps({"ok": not res.incompatible, "encrypted": res.encrypted, "files_verified": res.files_verified,
                          "warnings": res.warnings, "incompatible": res.incompatible, "manifest": m},
                         ensure_ascii=False, indent=2))
        return 0 if not res.incompatible else 1
    print(f"Архив корректен: формат {m['format']} v{m['format_version']}, создан {m['created_at']}")
    print(f"Версия Polaris: {m['polaris']['version']}, шифрование: {'да' if res.encrypted else 'нет'}")
    print(f"Проверено файлов (SHA-256, SQLite integrity_check): {res.files_verified}, {_human(res.total_bytes)}")
    for f in m["files"]:
        print(f"  {f['path']}  {_human(f['size'])}  {f['sha256'][:12]}…")
    for w in res.warnings:
        print(f"Предупреждение: {w}")
    for p in res.incompatible:
        print(f"НЕСОВМЕСТИМО: {p}")
    return 1 if res.incompatible else 0


def _cmd_restore(args: argparse.Namespace) -> int:
    from polaris.backup.crypto import is_encrypted

    passphrase = _read_passphrase(args, required=is_encrypted(Path(args.archive)))
    report = restore_archive(args.archive, args.root, passphrase=passphrase, overwrite=args.overwrite,
                             allow_external_paths=args.allow_external_paths, dry_run=args.dry_run)
    for w in report.warnings:
        print(f"Предупреждение: {w}", file=sys.stderr)
    if report.dry_run:
        print("Проверка пройдена, данные не менялись. Будут записаны: " + ", ".join(report.restored))
        return 0
    print("Восстановлено: " + ", ".join(report.restored))
    if report.pre_restore_dir:
        print(f"Прежнее состояние сохранено: {report.pre_restore_dir}")
        print(f"Откат при необходимости: backup rollback {report.pre_restore_dir}")
    print("Запустите сервисы Polaris вручную: автоматического запуска после восстановления нет.")
    return 0


def _cmd_rollback(args: argparse.Namespace) -> int:
    rollback_restore(args.directory)
    print("Состояние перед восстановлением возвращено. Запустите сервисы Polaris вручную.")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="polaris backup", description="Экспорт и восстановление Polaris Hub. " + CONFIDENTIAL_NOTICE)
    sub = parser.add_subparsers(dest="command", required=True)

    def common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--root", type=Path, default=DEFAULT_ROOT, help="корень каталога polaris/ (по умолчанию — текущая установка)")

    ex = sub.add_parser("export", help="создать архив экземпляра")
    common(ex)
    ex.add_argument("-o", "--output", type=Path, help="файл или каталог для архива (по умолчанию <root>/backups/)")
    ex.add_argument("--encrypt", action="store_true", help="зашифровать паролем (запрос в терминале)")
    ex.add_argument("--passphrase-file", type=Path, help="файл с паролем шифрования (включает шифрование)")
    ex.set_defaults(func=_cmd_export)

    ins = sub.add_parser("inspect", help="проверить архив без восстановления")
    common(ins)
    ins.add_argument("archive", type=Path)
    ins.add_argument("--passphrase-file", type=Path)
    ins.add_argument("--json", action="store_true", help="вывести результат и манифест в JSON")
    ins.set_defaults(func=_cmd_inspect)

    rs = sub.add_parser("restore", help="восстановить экземпляр из архива (остановите сервисы перед запуском)")
    common(rs)
    rs.add_argument("archive", type=Path)
    rs.add_argument("--passphrase-file", type=Path)
    rs.add_argument("--overwrite", action="store_true", help="разрешить замену существующих данных (прежние сохраняются)")
    rs.add_argument("--allow-external-paths", action="store_true",
                    help="разрешить восстановление storage.db/ключа по путям вне каталога установки")
    rs.add_argument("--dry-run", action="store_true", help="выполнить все проверки, ничего не записывая")
    rs.set_defaults(func=_cmd_restore)

    rb = sub.add_parser("rollback", help="вернуть состояние, сохранённое перед восстановлением")
    rb.add_argument("directory", type=Path, help="каталог backups/pre-restore-*")
    rb.set_defaults(func=_cmd_rollback)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        return args.func(args)
    except BackupError as exc:
        print(f"Ошибка: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        print(f"Ошибка ввода-вывода: {exc}", file=sys.stderr)
        return 1
