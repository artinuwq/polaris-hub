"""Экспорт и восстановление Polaris Hub: export | inspect | restore | rollback (см. docs/backup.md).

    python scripts/backup.py export --encrypt
    python scripts/backup.py inspect backups/polaris-backup-....tar.gz.enc
    python scripts/backup.py restore backups/polaris-backup-....tar.gz --overwrite
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from polaris.cli.commands.backup import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main())
