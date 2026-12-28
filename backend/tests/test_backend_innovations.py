"""Tests for the 24-innovation connected backend engine upgrades."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import threading
import time
from typing import Any, Optional

from fastapi.testclient import TestClient

from backend.app.cache import CacheService
from backend.app.config import Settings
from backend.app.engine.fast_json import FastJSONResponse
from backend.app.engine.metrics import EngineMetrics
from backend.app.engine.session_store import (
    DistributedSessionStore,
    REVOKED_KEY_PREFIX,
    SESSION_KEY_PREFIX,
    USER_EPOCH_KEY_PREFIX,
)
from backend.app.engine.timing import (
    TimingLedger,
    record_cache_status,
    record_phase_ms,
    reset_request_ledger,
    start_request_ledger,
)
from backend.app.main import create_app
from backend.app.middleware import ChallengeService
from backend.app.seed import seed_demo_data


class _FakePipelineCache:
    """In-memory Redis-like fake counting MGET and atomic INCR pipeline calls."""

    def __init__(self) -> None:
        self.is_redis_active = True
        self._data: dict[str, str] = {}
        self.mget_calls = 0
        self.get_calls = 0
        self.incr_calls = 0

    def mget_raw(self, keys: Any) -> list[Optional[str]]:
        self.mget_calls += 1
        return [self._data.get(k) for k in keys]

    def get_json(self, key: str, **_kwargs: Any) -> Any:
        self.get_calls += 1
        import json

        raw = self._data.get(key)
        return json.loads(raw) if raw is not None else None

    def set_json(self, key: str, val: Any, **_kwargs: Any) -> None:
        import json

        self._data[key] = json.dumps(val)

    def get_str(self, key: str, **_kwargs: Any) -> Optional[str]:
        self.get_calls += 1
        return self._data.get(key)

    def set_str(self, key: str, val: str, **_kwargs: Any) -> None:
        self._data[key] = str(val)

    def delete(self, *keys: str) -> None:
        for k in keys:
            self._data.pop(k, None)

    def incr_with_ttl(self, key: str, _ttl: int) -> int:
        self.incr_calls += 1
        cur = int(self._data.get(key, "0")) + 1
        self._data[key] = str(cur)
        return cur


def test_session_store_uses_single_mget_and_atomic_incr() -> None:
    fake = _FakePipelineCache()
    store = DistributedSessionStore(cache=fake)
    store.cache_session("sid-1", 42, {"id": 42, "role": "student"}, user_epoch=0)
    fake.get_calls = 0
    fake.mget_calls = 0

    res = store.get_cached_session("sid-1", 42)
    assert isinstance(res, dict) and res["id"] == 42
    assert fake.mget_calls == 1
    assert fake.get_calls == 0

    # Atomic INCR invalidates prior epoch in 1 call
    store.bump_user_epoch(42)
    assert fake.incr_calls == 1
    assert store.get_cached_session("sid-1", 42) is None

    # Revoked tombstone returned via same single MGET
    store.mark_session_revoked("sid-2")
    assert store.get_cached_session("sid-2", 42) == "REVOKED"
    assert REVOKED_KEY_PREFIX + "sid-2" in fake._data
    assert SESSION_KEY_PREFIX + "sid-1" in fake._data
    assert USER_EPOCH_KEY_PREFIX + "42" in fake._data


def test_cache_service_singleflight_coalesces_stampede() -> None:
    cache = CacheService(redis_url="")
    calls = 0
    lock = threading.Lock()

    def _loader() -> str:
        nonlocal calls
        with lock:
            calls += 1
        time.sleep(0.05)
        return '{"ok":true}'

    with ThreadPoolExecutor(max_workers=20) as ex:
        results = list(
            ex.map(
                lambda _: cache.get_or_load_str(
                    "stampede:key", _loader, ttl_seconds=30, l1_ttl_seconds=10, swr_seconds=10
                ),
                range(20),
            )
        )
    assert all(r == '{"ok":true}' for r in results)
    assert calls == 1
    cache.close()


def test_cache_service_swr_serves_stale_immediately() -> None:
    cache = CacheService(redis_url="")
    cache.set_str("swr:key", "v1", ttl_seconds=1, l1_ttl_seconds=1, swr_seconds=5)
    # Manually push soft expiry into past while hard expiry stays future
    with cache._local._lock:
        val, _soft, hard = cache._local._store["swr:key"]
        cache._local._store["swr:key"] = (val, time.monotonic() - 1.0, hard)

    assert cache.get_str("swr:key", l1_ttl_seconds=1, swr_seconds=5) == "v1"
    assert cache.stats()["swr_hits"] == 1
    cache.close()


def test_engine_metrics_v2_percentiles_and_slow_ring() -> None:
    m = EngineMetrics()
    for i in range(1, 101):
        m.observe_route("GET /api/test", 200 if i < 100 else 500, float(i), phases_ms={"db": 2.5})
    for i in range(60):
        m.record_slow_request("GET /api/slow", 200, {"app_ms": 300 + i})
    snap = m.snapshot()
    r = snap["routes"]["GET /api/test"]
    assert r["p50_ms"] == 50.0
    assert r["p95_ms"] == 95.0
    assert r["p99_ms"] == 99.0
    assert snap["timings"]["phase.db_ms"]["count"] == 100
    assert snap["error_rate_60s_pct"] == 1.0
    assert snap["slow_requests_count"] == 50


def test_timing_ledger_format_is_secret_free() -> None:
    ledger, tok = start_request_ledger()
    try:
        record_phase_ms("db", 3.45)
        record_phase_ms("db", 1.55)
        record_phase_ms("redis", 0.9)
        record_phase_ms("pw", 5.2)
        record_phase_ms("ts", 14.1)
        record_phase_ms("ser", 0.04)
        record_cache_status("L1")
        hdr = ledger.format_server_timing(25.5)
    finally:
        reset_request_ledger(tok)
    assert 'db;dur=5.00;desc="2q"' in hdr
    assert 'redis;dur=0.90;desc="1op"' in hdr
    assert "pw;dur=5.20" in hdr
    assert "ts;dur=14.10" in hdr
    assert "ser;dur=0.04" in hdr
    assert 'cache;desc="L1"' in hdr
    assert "app;dur=25.50" in hdr
    assert "SELECT" not in hdr


def test_fast_json_response_renders_compact_json() -> None:
    resp = FastJSONResponse({"hello": "world", "n": 42})
    assert resp.body == b'{"hello":"world","n":42}'
    assert resp.media_type == "application/json"


def test_challenge_service_reuses_persistent_httpx_client() -> None:
    cfg = Settings(
        database_url="sqlite:///:memory:",
        environment="dev",
        disable_challenge_for_tests=True,
    )
    svc = ChallengeService(settings=cfg)
    c1 = svc._get_turnstile_client()
    c2 = svc._get_turnstile_client()
    assert c1 is not None and c1 is c2
    svc.close()


def test_live_endpoints_emit_server_timing_phases_and_warm_ok(tmp_path: Path) -> None:
    db_path = tmp_path / "innov.sqlite"
    cfg = Settings(
        database_url=f"sqlite:///{db_path.as_posix()}",
        environment="dev",
        disable_challenge_for_tests=True,
        password_pepper="p" * 40,
        jwt_secret="j" * 48,
        qr_hmac_secret="q" * 48,
    )
    app = create_app(settings=cfg, seed_on_startup=True, enable_rate_limit=False)
    with TestClient(app) as client:
        seed_demo_data(app.state.db, settings=cfg, seed_demo_users=True)

        warm = client.get("/api/warm")
        assert warm.status_code == 200
        assert warm.json()["ok"] is True
        assert "app;dur=" in warm.headers.get("server-timing", "")

        health = client.get("/api/health")
        assert health.status_code == 200
        snap = health.json()["engine"]["metrics"]
        assert "routes" in snap and "rps_60s" in snap

        # Login emits pw;dur + db;dur + ser;dur + app;dur
        login = client.post(
            "/api/auth/login",
            json={"email": "aarav@ait.edu", "password": "Envision@2026"},
        )
        assert login.status_code == 200
        st = login.headers.get("server-timing", "")
        assert "pw;dur=" in st
        assert "db;dur=" in st
        assert "ser;dur=" in st
        assert "app;dur=" in st
        assert "Envision@2026" not in st
        assert "SELECT" not in st

        # Refresh rotates and flushes low-risk TOKEN_REFRESHED audit via BackgroundTasks
        ref = client.post("/api/auth/refresh")
        assert ref.status_code == 200
        with app.state.db.connection() as conn:
            row = conn.fetchone(
                "SELECT action FROM audit_logs WHERE action = 'TOKEN_REFRESHED' ORDER BY id DESC LIMIT 1"
            )
            assert row is not None
