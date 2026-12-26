"""Brick 6 Gate Tests: Live Graph Aggregator, Debounced DB Refresh, SSE Fanout & 200-Client Scale."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
from pathlib import Path
import time
from typing import Any, Optional

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest

from backend.app.cache import CacheService
from backend.app.config import Settings
from backend.app.db import Database
from backend.app.middleware import ChallengeService, EdgeShieldMiddleware, install_error_handlers
from backend.app.rate_limit import BoundedTokenBucketShield, limiter
from backend.app.routers import admin as admin_router_module
from backend.app.routers import auth as auth_router_module
from backend.app.routers import live as live_router_module
from backend.app.routers import students as students_router_module
from backend.app.routers import volunteers as volunteers_router_module
from backend.app.security import clear_session_caches
from backend.app.seed import seed_defaults
from backend.app.services import live_graph as live_graph_module
from backend.app.services.live_graph import LiveGraphAggregator, SubscriberCapacityError


def _build_brick6_app(
    tmp_path: Path,
    *,
    debounce_seconds: float = 2.0,
    max_subscribers: int = 250,
    subscriber_queue_size: int = 16,
    heartbeat_seconds: float = 15.0,
) -> tuple[TestClient, FastAPI, EdgeShieldMiddleware, Database, Settings, LiveGraphAggregator]:
    clear_session_caches()
    db_file = tmp_path / f"brick6_{time.time_ns()}.db"
    cfg = Settings(
        environment="test",
        database_url=f"sqlite:///{db_file}",
        jwt_secret="brick6-test-jwt-secret-key-at-least-32-chars",
        qr_hmac_secret="brick6-test-qr-hmac-secret-at-least-32-chars",
        disable_challenge_for_tests=True,
        otp_provider="dev",
        rate_limit_requests=10000,
    )
    db = Database(cfg.database_url)
    db.init_schema()
    seed_defaults(db, settings=cfg, seed_demo_users=True)
    cache = CacheService(redis_url="", default_ttl=60)

    aggregator = LiveGraphAggregator(
        db=db,
        debounce_seconds=debounce_seconds,
        max_subscribers=max_subscribers,
        subscriber_queue_size=subscriber_queue_size,
        heartbeat_seconds=heartbeat_seconds,
    )

    app = FastAPI()
    shield = BoundedTokenBucketShield(
        max_keys=5000,
        max_target_keys=5000,
        global_requests=50000,
        general_requests=20000,
        auth_requests=1000,
        auth_window_seconds=60.0,
        ban_strike_threshold=500,
    )

    app.state.settings = cfg
    app.state.db = db
    app.state.cache = cache
    app.state.shield = shield
    app.state.challenge_service = ChallengeService(settings=cfg)
    app.state.live_graph = aggregator

    limiter.reset()
    limiter.enabled = False
    app.state.limiter = limiter
    install_error_handlers(app)

    app.include_router(auth_router_module.router)
    app.include_router(students_router_module.router)
    app.include_router(volunteers_router_module.router)
    app.include_router(admin_router_module.router)
    app.include_router(live_router_module.router)

    wrapped = EdgeShieldMiddleware(app, settings=cfg, shield=shield)
    client = TestClient(wrapped, raise_server_exceptions=False)
    return client, app, wrapped, db, cfg, aggregator


def _login(
    client: TestClient,
    email: str,
    password: str = "Envision@2026",
) -> str:
    resp = client.post("/api/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    return str(resp.json()["access_token"])


def _auth_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _assert_error(resp: Any, expected_status: int, expected_code: str) -> dict[str, Any]:
    assert resp.status_code == expected_status, resp.text
    body = resp.json()
    assert "error" in body, body
    assert body["error"]["code"] == expected_code
    assert body["error"]["message"]
    assert body["error"]["requestId"]
    return body


def _record_participation(
    client: TestClient,
    student_email: str,
    volunteer_headers: dict[str, str],
    game_id: int,
    result: str,
    idem_key: str,
) -> int:
    s_token = _login(client, student_email)
    qr = client.get("/api/students/me/qr", headers=_auth_headers(s_token)).json()["qr_token"]
    sub = client.post(
        "/api/volunteer/participation",
        headers={**volunteer_headers, "Idempotency-Key": idem_key},
        json={"qr_token": qr, "game_id": game_id, "result": result, "notes": "brick6"},
    )
    assert sub.status_code == 200, sub.text
    return int(sub.json()["participation_id"])


async def _read_next_sse_event(
    line_iter: Any,
    *,
    timeout: float = 5.0,
) -> dict[str, str]:
    """Read one complete SSE event block from an async line iterator."""
    event_data: dict[str, str] = {}
    data_lines: list[str] = []

    async def _consume() -> dict[str, str]:
        async for raw_line in line_iter:
            line = raw_line.rstrip("\r\n")
            if line == "":
                if event_data or data_lines:
                    if data_lines:
                        event_data["data"] = "\n".join(data_lines)
                    return event_data
                continue
            if line.startswith(":"):
                continue
            if ":" in line:
                field, val = line.split(":", 1)
                val = val.lstrip(" ")
                if field == "data":
                    data_lines.append(val)
                else:
                    event_data[field] = val
        raise EOFError("SSE stream closed before completing an event")

    return await asyncio.wait_for(_consume(), timeout=timeout)


class _ASGIStreamResponse:
    """Real-time chunked ASGI streaming response handle (unlike httpx.ASGITransport which buffers)."""

    def __init__(
        self,
        status_code: int,
        headers: dict[str, str],
        body_queue: asyncio.Queue[Optional[bytes]],
    ) -> None:
        self.status_code = status_code
        self.headers = headers
        self._body_queue = body_queue

    async def aiter_lines(self):
        buf = ""
        while True:
            chunk = await self._body_queue.get()
            if chunk is None:
                if buf:
                    yield buf
                break
            buf += chunk.decode("utf-8")
            while "\n" in buf:
                line, buf = buf.split("\n", 1)
                yield line


@asynccontextmanager
async def _open_sse_stream(
    asgi_app: Any,
    url_path: str,
    headers: Optional[dict[str, str]] = None,
):
    """Open a true streaming ASGI connection supporting infinite SSE & clean http.disconnect."""
    path, _, query = url_path.partition("?")
    raw_headers = [
        (b"host", b"testserver"),
        (b"accept", b"text/event-stream"),
    ]
    if headers:
        for k, v in headers.items():
            raw_headers.append((k.lower().encode("latin-1"), v.encode("latin-1")))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("latin-1"),
        "query_string": query.encode("latin-1"),
        "root_path": "",
        "headers": raw_headers,
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 80),
    }

    req_sent = False
    disconnect_event = asyncio.Event()
    started_event = asyncio.Event()
    body_queue: asyncio.Queue[Optional[bytes]] = asyncio.Queue()
    status_code = 500
    resp_headers: dict[str, str] = {}

    async def receive() -> dict[str, Any]:
        nonlocal req_sent
        if not req_sent:
            req_sent = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await disconnect_event.wait()
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        nonlocal status_code, resp_headers
        msg_type = message.get("type")
        if msg_type == "http.response.start":
            status_code = int(message["status"])
            resp_headers = {
                bytes(k).decode("latin-1").lower(): bytes(v).decode("latin-1")
                for k, v in (message.get("headers") or ())
            }
            started_event.set()
        elif msg_type == "http.response.body":
            body = message.get("body", b"")
            if body:
                await body_queue.put(body)
            if not message.get("more_body", False):
                await body_queue.put(None)

    app_task = asyncio.create_task(asgi_app(scope, receive, send))
    try:
        await asyncio.wait_for(started_event.wait(), timeout=5.0)
        yield _ASGIStreamResponse(status_code, resp_headers, body_queue)
    finally:
        disconnect_event.set()
        try:
            await asyncio.wait_for(app_task, timeout=2.0)
        except asyncio.TimeoutError:
            app_task.cancel()
            try:
                await app_task
            except asyncio.CancelledError:
                pass


def test_live_graph_snapshot_aggregation_accuracy(tmp_path: Path) -> None:
    client, _app, _wrapped, db, _cfg, aggregator = _build_brick6_app(
        tmp_path, debounce_seconds=0.01
    )
    try:
        admin_token = _login(client, "admin@envision.edu")
        vol1_token = _login(client, "volunteer1@envision.edu")
        vol2_token = _login(client, "volunteer2@envision.edu")
        student_token = _login(client, "aarav@ait.edu")

        # Initial empty snapshot accessible by any authenticated user (/home & /admin)
        init_resp = client.get("/api/live/graph-snapshot", headers=_auth_headers(student_token))
        assert init_resp.status_code == 200, init_resp.text
        init_data = init_resp.json()
        assert init_data["winner_status"]["status"] == "no_scores"
        assert init_data["summary_kpis"]["total_participation_records"] == 0
        assert init_data["summary_kpis"]["total_points_distributed"] == 0
        assert init_data["status_breakdown"] == {
            "valid_count": 0,
            "reversed_count": 0,
            "winner_count": 0,
            "participant_count": 0,
        }

        # Record participations:
        # 1) Aarav (AIT) wins game 1 via volunteer1 (10 pts)
        # 2) Vikram (CRU) wins game 1 via volunteer1 (10 pts) -> tie 10 vs 10
        # 3) Diya (AIT) participates in game 3 via volunteer2 (5 pts) -> AIT leads 15 vs 10
        # 4) Kabir (BEC) participates in game 3 via volunteer2 (5 pts) -> BEC has 5
        p_aarav = _record_participation(
            client, "aarav@ait.edu", _auth_headers(vol1_token), 1, "winner", "b6-p1"
        )
        _record_participation(
            client, "vikram@cru.edu", _auth_headers(vol1_token), 1, "winner", "b6-p2"
        )
        _record_participation(
            client, "diya@ait.edu", _auth_headers(vol2_token), 3, "participant", "b6-p3"
        )
        p_kabir = _record_participation(
            client, "kabir@bec.edu", _auth_headers(vol2_token), 3, "participant", "b6-p4"
        )

        # Wait slightly past 0.01s debounce window so snapshot reflects latest writes
        time.sleep(0.03)
        snap_resp = client.get("/api/live/graph-snapshot", headers=_auth_headers(admin_token))
        assert snap_resp.status_code == 200, snap_resp.text
        snap = snap_resp.json()

        assert snap["summary_kpis"]["total_participation_records"] == 4
        assert snap["summary_kpis"]["total_points_distributed"] == 30
        assert snap["summary_kpis"]["total_participating_colleges"] >= 3
        assert snap["summary_kpis"]["total_registered_students"] >= 4

        assert snap["winner_status"]["status"] == "winner_declared"
        assert snap["winner_status"]["is_tie"] is False
        assert snap["winner_status"]["highest_points"] == 15
        assert snap["winner_status"]["winning_college"]["college_code"] == "AIT"

        by_code = {c["college_code"]: c for c in snap["college_leaderboard"]}
        assert by_code["AIT"]["total_points"] == 15
        assert by_code["AIT"]["total_participating_students"] == 2
        assert by_code["AIT"]["rank"] == 1
        assert by_code["CRU"]["total_points"] == 10
        assert by_code["CRU"]["rank"] == 2
        assert by_code["BEC"]["total_points"] == 5
        assert by_code["BEC"]["rank"] == 3

        turnout_by_id = {g["game_id"]: g for g in snap["game_turnout"]}
        assert turnout_by_id[1]["total_count"] == 2
        assert turnout_by_id[1]["winner_count"] == 2
        assert turnout_by_id[1]["participant_count"] == 0
        assert turnout_by_id[3]["total_count"] == 2
        assert turnout_by_id[3]["winner_count"] == 0
        assert turnout_by_id[3]["participant_count"] == 2

        assert snap["status_breakdown"] == {
            "valid_count": 4,
            "reversed_count": 0,
            "winner_count": 2,
            "participant_count": 2,
        }

        assert len(snap["participation_velocity"]) >= 1
        assert sum(v["count"] for v in snap["participation_velocity"]) == 4
        assert sum(v["points"] for v in snap["participation_velocity"]) == 30

        # Admin reverses Aarav's win (-10) and upgrades Kabir from participant (+5) to winner (+10)
        rev = client.post(
            f"/api/admin/participations/{p_aarav}/adjust",
            headers={**_auth_headers(admin_token), "Idempotency-Key": "b6-adj-1"},
            json={"action": "REVERSE", "reason": "Score review reversal"},
        )
        assert rev.status_code == 200, rev.text

        corr = client.post(
            f"/api/admin/participations/{p_kabir}/adjust",
            headers={**_auth_headers(admin_token), "Idempotency-Key": "b6-adj-2"},
            json={"action": "CORRECT_SCORE", "result": "winner", "reason": "Upgraded to winner"},
        )
        assert corr.status_code == 200, corr.text

        time.sleep(0.03)
        after_resp = client.get("/api/v1/live/graph-snapshot", headers=_auth_headers(student_token))
        assert after_resp.status_code == 200, after_resp.text
        after = after_resp.json()

        # Now: AIT=5, CRU=10, BEC=10 -> tie at 10 between BEC and CRU!
        assert after["winner_status"]["status"] == "tie"
        assert after["winner_status"]["is_tie"] is True
        assert after["winner_status"]["highest_points"] == 10
        tied_codes = sorted(c["college_code"] for c in after["winner_status"]["tied_colleges"])
        assert tied_codes == ["BEC", "CRU"]

        assert after["status_breakdown"] == {
            "valid_count": 3,
            "reversed_count": 1,
            "winner_count": 2,
            "participant_count": 1,
        }
        assert after["summary_kpis"]["total_participation_records"] == 3
        assert after["summary_kpis"]["total_points_distributed"] == 25
    finally:
        aggregator.close()
        db.close()


def test_live_graph_auth_and_session_revocation(tmp_path: Path) -> None:
    client, _app, _wrapped, db, _cfg, aggregator = _build_brick6_app(tmp_path)
    try:
        # Unauthenticated snapshot & stream -> 401 structured JSON
        _assert_error(client.get("/api/live/graph-snapshot"), 401, "UNAUTHORIZED")
        _assert_error(client.get("/api/live/graph-stream"), 401, "UNAUTHORIZED")
        _assert_error(client.get("/api/live/graph-stream?token=bad"), 401, "INVALID_TOKEN")

        student_token = _login(client, "aarav@ait.edu")

        # Query token fallback works for EventSource when Authorization header cannot be set
        with client.stream("GET", f"/api/live/graph-stream?token={student_token}") as resp:
            assert resp.status_code == 200
            assert resp.headers["content-type"].startswith("text/event-stream")
            first_lines = []
            for line in resp.iter_lines():
                first_lines.append(line)
                if line == "" and first_lines:
                    break
            joined = "\n".join(first_lines)
            assert "event: graph_update" in joined
            assert "winner_status" in joined

        # Revoke session via logout -> token must immediately fail on both snapshot and SSE stream!
        logout = client.post("/api/auth/logout", headers=_auth_headers(student_token))
        assert logout.status_code == 200

        _assert_error(
            client.get("/api/live/graph-snapshot", headers=_auth_headers(student_token)),
            401,
            "SESSION_REVOKED",
        )
        _assert_error(
            client.get(f"/api/live/graph-stream?token={student_token}"),
            401,
            "SESSION_REVOKED",
        )
    finally:
        aggregator.close()
        db.close()


def test_debounce_prevents_db_query_storm_and_coalesces_bursts(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db_file = tmp_path / "debounce.db"
    cfg = Settings(
        environment="test",
        database_url=f"sqlite:///{db_file}",
        jwt_secret="brick6-debounce-jwt-secret-key-32-chars",
        qr_hmac_secret="brick6-debounce-qr-secret-key-32-chars",
        disable_challenge_for_tests=True,
    )
    db = Database(cfg.database_url)
    db.init_schema()
    seed_defaults(db, settings=cfg, seed_demo_users=True)

    db_calls = 0
    real_build = live_graph_module.build_live_graph_snapshot

    def counting_build(*args: Any, **kwargs: Any) -> Any:
        nonlocal db_calls
        db_calls += 1
        return real_build(*args, **kwargs)

    monkeypatch.setattr(live_graph_module, "build_live_graph_snapshot", counting_build)

    # Default debounce_seconds=2.0
    aggregator = LiveGraphAggregator(db=db)
    try:
        assert aggregator.debounce_seconds == 2.0
        assert aggregator.max_subscribers == 250
        assert aggregator.subscriber_queue_size == 16
        assert aggregator.heartbeat_seconds == 15.0

        # Cold read builds exactly once
        snap1 = aggregator.get_snapshot_sync()
        assert db_calls == 1
        assert snap1 is not None

        # 50 rapid reads + 25 burst dirty notifications inside 2.0s window -> ZERO extra DB queries immediately!
        for i in range(25):
            aggregator.notify_dirty({"event": "burst", "seq": i})
            aggregator.get_snapshot_sync()
            aggregator.get_snapshot_sync()

        assert db_calls == 1, f"Expected at most 1 DB query during 2.0s debounce window, got {db_calls}"
        assert aggregator.is_dirty is True
    finally:
        aggregator.close()
        db.close()


def test_trailing_debounce_flushes_once_after_window(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    db_file = tmp_path / "trailing.db"
    cfg = Settings(
        environment="test",
        database_url=f"sqlite:///{db_file}",
        jwt_secret="brick6-trailing-jwt-secret-key-32-chars",
        qr_hmac_secret="brick6-trailing-qr-secret-key-32-chars",
        disable_challenge_for_tests=True,
    )
    db = Database(cfg.database_url)
    db.init_schema()
    seed_defaults(db, settings=cfg, seed_demo_users=True)

    db_calls = 0
    real_build = live_graph_module.build_live_graph_snapshot

    def counting_build(*args: Any, **kwargs: Any) -> Any:
        nonlocal db_calls
        db_calls += 1
        return real_build(*args, **kwargs)

    monkeypatch.setattr(live_graph_module, "build_live_graph_snapshot", counting_build)

    aggregator = LiveGraphAggregator(db=db, debounce_seconds=0.12)
    try:
        aggregator.get_snapshot_sync()
        assert db_calls == 1

        # Burst 20 mutations inside 0.12s window
        for idx in range(20):
            aggregator.notify_dirty({"seq": idx})
        assert db_calls == 1

        # Wait for trailing timer to fire once
        time.sleep(0.25)
        assert db_calls == 2
        assert aggregator.is_dirty is False
    finally:
        aggregator.close()
        db.close()


def test_bounded_subscriber_capacity_503_and_slow_queue_drop(tmp_path: Path) -> None:
    async def _run() -> None:
        client, _app, wrapped, db, _cfg, aggregator = _build_brick6_app(
            tmp_path,
            debounce_seconds=0.01,
            max_subscribers=3,
            subscriber_queue_size=16,
            heartbeat_seconds=15.0,
        )
        try:
            token = _login(client, "aarav@ait.edu")

            # Fill all 3 subscriber slots directly on aggregator (simulating 3 active streams)
            subs = [
                await aggregator.subscribe(user_id=1, role="student", session_id=f"s{i}")
                for i in range(3)
            ]
            assert aggregator.subscriber_count == 3

            with pytest.raises(SubscriberCapacityError):
                await aggregator.subscribe(user_id=1, role="student", session_id="overflow")

            # HTTP endpoint rejects overflow cleanly with 503 LIVE_STREAM_AT_CAPACITY
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=wrapped),
                base_url="http://testserver",
            ) as ac:
                overflow_resp = await ac.get(
                    "/api/live/graph-stream",
                    headers=_auth_headers(token),
                )
                _assert_error(overflow_resp, 503, "LIVE_STREAM_AT_CAPACITY")

            # Slow subscriber test: push 30 frames into maxsize=16 queue without reading
            slow_sub = subs[0]
            for v in range(1, 31):
                aggregator._enqueue_for_subscriber(
                    slow_sub,
                    {"event": "graph_update", "version": v, "sse": f"id: {v}\n\n"},
                )
            assert slow_sub.queue.qsize() == 16
            assert slow_sub.dropped_frames == 14
            assert aggregator.dropped_frames_total == 14

            # Verify oldest frames were dropped and latest versions [15..30] remain
            versions = []
            while not slow_sub.queue.empty():
                item = slow_sub.queue.get_nowait()
                assert item is not None
                versions.append(item["version"])
            assert versions == list(range(15, 31))

            # Disconnect cleanup frees slots
            for s in subs:
                aggregator.unsubscribe(s.subscriber_id)
            assert aggregator.subscriber_count == 0
        finally:
            aggregator.close()
            db.close()

    asyncio.run(_run())


def test_sse_heartbeat_and_disconnect_cleanup(tmp_path: Path) -> None:
    async def _run() -> None:
        client, _app, wrapped, db, _cfg, aggregator = _build_brick6_app(
            tmp_path,
            debounce_seconds=0.05,
            heartbeat_seconds=0.08,
        )
        try:
            token = _login(client, "aarav@ait.edu")
            async with _open_sse_stream(
                wrapped,
                f"/api/live/graph-stream?access_token={token}",
            ) as resp:
                assert resp.status_code == 200
                lines = resp.aiter_lines()
                first_ev = await _read_next_sse_event(lines, timeout=2.0)
                assert first_ev["event"] == "graph_update"
                hb_ev = await _read_next_sse_event(lines, timeout=2.0)
                assert hb_ev["event"] == "heartbeat"
                hb_payload = json.loads(hb_ev["data"])
                assert "ts" in hb_payload
                assert aggregator.subscriber_count == 1

            # Give ASGI generator cleanup a tick to run finally block
            await asyncio.sleep(0.05)
            assert aggregator.subscriber_count == 0
        finally:
            aggregator.close()
            db.close()

    asyncio.run(_run())


def test_200_concurrent_subscribers_zero_db_storm_and_sub50ms_latency(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Simulate 200 concurrent SSE subscribers receiving live updates with <=1 DB rebuild per cycle & p95 < 50ms."""
    async def _run() -> None:
        client, _app, wrapped, db, _cfg, aggregator = _build_brick6_app(
            tmp_path,
            debounce_seconds=0.02,
            max_subscribers=250,
            subscriber_queue_size=16,
            heartbeat_seconds=15.0,
        )
        db_build_calls = 0
        real_build = live_graph_module.build_live_graph_snapshot

        def counting_build(*args: Any, **kwargs: Any) -> Any:
            nonlocal db_build_calls
            db_build_calls += 1
            return real_build(*args, **kwargs)

        monkeypatch.setattr(live_graph_module, "build_live_graph_snapshot", counting_build)

        broadcast_started_at: Optional[float] = None
        orig_notify_dirty = aggregator.notify_dirty

        def timed_notify_dirty(event: Optional[dict[str, Any]] = None) -> None:
            nonlocal broadcast_started_at
            broadcast_started_at = time.perf_counter()
            orig_notify_dirty(event)

        monkeypatch.setattr(aggregator, "notify_dirty", timed_notify_dirty)

        try:
            student_token = _login(client, "aarav@ait.edu")
            vol1_token = _login(client, "volunteer1@envision.edu")
            qr_token = client.get(
                "/api/students/me/qr",
                headers=_auth_headers(student_token),
            ).json()["qr_token"]

            num_clients = 200
            ready_events = [asyncio.Event() for _ in range(num_clients)]
            update_latencies_ms: list[float] = []
            update_payloads: list[dict[str, Any]] = []
            stop_event = asyncio.Event()

            async def _subscriber_worker(idx: int) -> None:
                async with _open_sse_stream(
                    wrapped,
                    f"/api/live/graph-stream?token={student_token}",
                ) as resp:
                    assert resp.status_code == 200
                    lines = resp.aiter_lines()
                    initial = await _read_next_sse_event(lines, timeout=5.0)
                    assert initial["event"] == "graph_update"
                    ready_events[idx].set()

                    # Wait for the live broadcast event triggered by participation submit
                    update = await _read_next_sse_event(lines, timeout=5.0)
                    received_at = time.perf_counter()
                    assert update["event"] == "graph_update"
                    assert broadcast_started_at is not None
                    update_latencies_ms.append((received_at - broadcast_started_at) * 1000.0)
                    update_payloads.append(json.loads(update["data"]))
                    await stop_event.wait()

            tasks = [asyncio.create_task(_subscriber_worker(i)) for i in range(num_clients)]

            # Wait until all 200 SSE clients are connected & received initial snapshot
            await asyncio.wait_for(
                asyncio.gather(*(ev.wait() for ev in ready_events)),
                timeout=8.0,
            )
            assert aggregator.subscriber_count == num_clients
            # Initial cold connect storm of 200 clients must have triggered only 1 DB rebuild!
            assert db_build_calls == 1, f"Expected 1 DB build for 200 connects, got {db_build_calls}"

            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=wrapped),
                base_url="http://testserver",
                timeout=10.0,
            ) as ac:
                # Also fire 200 concurrent snapshot HTTP GETs -> still 0 extra DB queries and sub-50ms p95!
                async def _timed_snapshot_get() -> tuple[int, float]:
                    t0 = time.perf_counter()
                    r = await ac.get("/api/live/graph-snapshot", headers=_auth_headers(student_token))
                    return r.status_code, (time.perf_counter() - t0) * 1000.0

                snap_results = await asyncio.gather(*(_timed_snapshot_get() for _ in range(num_clients)))
                assert all(code == 200 for code, _ in snap_results)
                assert db_build_calls == 1
                snap_lats = sorted(lat for _, lat in snap_results)
                snap_p95 = snap_lats[min(len(snap_lats) - 1, int(0.95 * len(snap_lats)))]
                assert snap_p95 < 50.0, f"Snapshot p95 latency {snap_p95:.2f}ms exceeded 50ms budget"

                # Wait past 20ms debounce window so the participation write triggers immediate broadcast
                await asyncio.sleep(0.04)

                # Submit a real participation via API (which invokes live_graph hook on commit)
                sub_resp = await ac.post(
                    "/api/volunteer/participation",
                    headers={**_auth_headers(vol1_token), "Idempotency-Key": "b6-200-sse-test"},
                    json={"qr_token": qr_token, "game_id": 1, "result": "winner", "notes": "200 sse"},
                )
                assert sub_resp.status_code == 200, sub_resp.text

            # Wait for all 200 SSE clients to receive the broadcast update
            deadline = time.perf_counter() + 5.0
            while len(update_payloads) < num_clients and time.perf_counter() < deadline:
                await asyncio.sleep(0.005)

            assert len(update_payloads) == num_clients, (
                f"Expected {num_clients} updates, received {len(update_payloads)}"
            )
            # Zero per-client DB query storm: exactly 2 total DB builds (1 initial + 1 broadcast)!
            assert db_build_calls == 2, f"Expected 2 total DB builds, got {db_build_calls}"

            # Verify all 200 clients received the updated AIT 10-pt score
            for payload in update_payloads:
                assert payload["summary_kpis"]["total_points_distributed"] == 10
                assert payload["winner_status"]["winning_college"]["college_code"] == "AIT"

            # Verify p95 broadcast latency < 50ms
            sorted_lat = sorted(update_latencies_ms)
            p95_idx = min(len(sorted_lat) - 1, int(0.95 * len(sorted_lat)))
            p95_ms = sorted_lat[p95_idx]
            assert p95_ms < 50.0, f"p95 broadcast latency {p95_ms:.2f}ms exceeded 50ms budget"

            stop_event.set()
            await asyncio.wait_for(asyncio.gather(*tasks), timeout=5.0)

            await asyncio.sleep(0.05)
            assert aggregator.subscriber_count == 0
        finally:
            aggregator.close()
            db.close()

    asyncio.run(_run())
