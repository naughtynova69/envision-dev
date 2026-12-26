"""Pytest fixtures for Envision."""

from pathlib import Path
import sys
from typing import Callable, Iterator

import pytest
from fastapi.testclient import TestClient

ROOT_DIR = Path(__file__).resolve().parents[2]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend.app.config import Settings
from backend.app.db import Database
from backend.app.seed import seed_defaults

_TEST_JWT_SECRET = "test-jwt-secret-envision-32bytes-minimum-key"
_TEST_QR_SECRET = "test-qr-hmac-secret-envision-32bytes-min-key"


@pytest.fixture(autouse=True)
def _isolate_test_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Default tests to isolated `test` environment with challenges disabled.

    Individual tests that explicitly verify Turnstile or PoW challenges can
    override `DISABLE_CHALLENGE_FOR_TESTS` via `monkeypatch` or construct a
    custom `Settings(disable_challenge_for_tests=False, ...)`.
    """
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("DISABLE_CHALLENGE_FOR_TESTS", "true")
    monkeypatch.setenv("TURNSTILE_SECRET_KEY", "")
    monkeypatch.setenv("TURNSTILE_SITE_KEY", "")


@pytest.fixture()
def test_settings(tmp_path: Path) -> Settings:
    """Return isolated SQLite WAL test settings with challenges disabled."""
    db_file = tmp_path / "envision_test.db"
    return Settings(
        environment="test",
        database_url=f"sqlite:///{db_file}",
        redis_url="",
        jwt_secret=_TEST_JWT_SECRET,
        qr_hmac_secret=_TEST_QR_SECRET,
        turnstile_secret_key="",
        turnstile_site_key="",
        disable_challenge_for_tests=True,
        otp_provider="dev",
        rate_limit_requests=1000,
    )


@pytest.fixture()
def db_factory(tmp_path: Path) -> Iterator[Callable[[str], Database]]:
    """Create and track temporary SQLite WAL Database instances for cleanup."""
    created: list[Database] = []

    def _make_db(filename: str = "envision_temp.db") -> Database:
        db = Database(f"sqlite:///{tmp_path / filename}")
        created.append(db)
        return db

    try:
        yield _make_db
    finally:
        for db in created:
            db.close()


@pytest.fixture()
def temp_db(test_settings: Settings) -> Iterator[Database]:
    """Provide an initialized SQLite WAL temporary Database (`init_schema` applied)."""
    db = Database(test_settings.database_url)
    db.init_schema()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture()
def seeded_db(temp_db: Database, test_settings: Settings) -> Database:
    """Provide an initialized SQLite WAL DB with deterministic defaults + demo users."""
    seed_defaults(temp_db, settings=test_settings, seed_demo_users=True)
    return temp_db


@pytest.fixture()
def app_client(test_settings: Settings, monkeypatch: pytest.MonkeyPatch):
    """Provide a FastAPI TestClient backed by an isolated seeded SQLite WAL DB."""
    monkeypatch.setenv("DATABASE_URL", test_settings.database_url)
    from backend.app.main import create_app

    app = create_app(settings=test_settings, seed_on_startup=True, enable_rate_limit=True)
    if hasattr(app.state, "limiter") and app.state.limiter is not None:
        app.state.limiter.reset()  # isolate rate-limit counters between tests
    try:
        with TestClient(app) as client:
            yield client, app
    finally:
        db = getattr(app.state, "db", None)
        if db is not None:
            db.close()
