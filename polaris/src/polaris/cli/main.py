import sys


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if argv and argv[0] == "backup":
        from polaris.cli.commands.backup import main as backup_main

        return backup_main(argv[1:])
    print("Polaris CLI")
    print("Команды: backup export | inspect | restore | rollback (см. docs/backup.md)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
