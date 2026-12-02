"""Shared test fixtures (exclusively inside backend/tests/)."""

from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from oncue.infra.config import SortableIdGenerator
from oncue.infra.security import FernetSecretCipher, ScryptPasswordHasher
from oncue.infra.sqlite.factory import SQLiteStorageBackendFactory


class FixedClock:
    def __init__(self, current: datetime | None = None) -> None:
        self._tz = ZoneInfo("Asia/Shanghai")
        self._current = current or datetime(2026, 12, 3, 10, 0, 0, tzinfo=self._tz)

    def now(self) -> datetime:
        return self._current

    def advance(self, **kwargs: float) -> datetime:
        self._current = self._current + timedelta(**kwargs)
        return self._current


@pytest.fixture(autouse=True)
def _isolate_core_from_installed_commercial_extensions(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep core OSS tests deterministic even when commercial extensions share the .venv."""
    monkeypatch.setenv("ONCUE_COMMERCIAL_EXTENSIONS_ENABLED", "false")


@pytest.fixture
def fixed_clock() -> FixedClock:
    return FixedClock()


@pytest.fixture
def id_gen() -> SortableIdGenerator:
    return SortableIdGenerator()


@pytest.fixture
def hasher() -> ScryptPasswordHasher:
    return ScryptPasswordHasher()


@pytest.fixture
def cipher() -> FernetSecretCipher:
    return FernetSecretCipher("test-only-fernet-secret-key")


@pytest.fixture
def sqlite_uow_factory(tmp_path: Path):
    db_path = tmp_path / "test_oncue.db"
    factory = SQLiteStorageBackendFactory()
    factory.initialize(db_path=db_path)
    return factory.create_uow_factory(db_path=db_path)
