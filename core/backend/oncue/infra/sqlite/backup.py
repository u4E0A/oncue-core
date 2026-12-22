"""SQLite WAL-safe online hot backup helper."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from oncue.domain.errors import NotFoundError
from oncue.domain.i18n import t


def create_sqlite_backup(source_db: Path, dest_path: Path) -> int:
    """Create a transactionally consistent hot snapshot of source_db into dest_path."""
    if not source_db.exists():
        raise NotFoundError(t("admin.backup_file_missing"))
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    src = sqlite3.connect(str(source_db), timeout=5.0)
    dst = sqlite3.connect(str(dest_path))
    try:
        src.execute("PRAGMA busy_timeout = 5000;")
        src.backup(dst)
        dst.commit()
    finally:
        dst.close()
        src.close()
    return dest_path.stat().st_size
