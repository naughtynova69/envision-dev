"""Brick 2 Gate Tests: Pure-ASGI EdgeShieldMiddleware, BoundedTokenBucketShield, PoW, and Idempotency."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
from pydantic import BaseModel
from slowapi.errors import RateLimitExceeded

from backend.app.cache import BoundedTTLCache
from backend.app.config import Settings
from backend.app.db import Database
from backend.app.middleware import (
    CSV_IMPORT_MAX_BODY_BYTES,
    ChallengeService,
    EdgeShieldMiddleware,
    IdempotencyService,
    install_error_handlers,
)
from backend.app.rate_limit import BoundedTokenBucketShield, get_client_ip


class _EchoPayload(BaseModel):
    message: str


def _build_shielded_app(
    *,
    settings: Settings | None = None,
    shield: BoundedTokenBucketShield | None = None,
) -> tuple[FastAPI, EdgeShieldMiddleware]:
    cfg = settings or Settings(
        environment="test",
        disable_challenge_for_tests=True,
        max_json_body_bytes=16384,
    )
    app = FastAPI()
    app.state.settings = cfg
    if shield is not None:
        app.state.shield = shield
    install_error_handlers(app)

    @app.get("/api/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/page")
    async def non_api_page() -> dict[str, str]:
        return {"page": "ok"}

    @app.post("/api/echo")
    async def echo(payload: _EchoPayload) -> dict[str, str]:
        return {"echo": payload.message}

    @app.post("/api/auth/request-otp")
    async def request_otp(request: Request) -> dict[str, Any]:
        _ = await request.body()
        return {"sent": True}

    @app.post("/api/volunteer/scan")
    async def volunteer_scan(request: Request) -> dict[str, Any]:
        _ = await request.body()
        return {"scanned": True}

    @app.post("/api/admin/users/import-csv")
    async def import_csv(request: Request) -> dict[str, int]:
        body = await request.body()
        return {"bytes": len(body)}

    @app.get("/api/boom")
    async def boom() -> None:
        raise RuntimeError("sensitive internal stack details")

    @app.get("/api/rate-limit-exc")
    async def rate_limit_exc() -> None:
        raise RateLimitExceeded.__new__(RateLimitExceeded)

    @app.get("/api/http-exc")
    async def http_exc() -> None:
        raise HTTPException(
            status_code=423,
            detail={"code": "AUDIT_MODE_ACTIVE", "message": "Read-only freeze enabled"},
        )

    wrapped = EdgeShieldMiddleware(app, settings=cfg, shield=shield)
    return app, wrapped


def test_edge_shield_body_size_cap_413_and_csv_exception() -> None:
    """Reject >16 KB payloads with structured 413 envelope while allowing <=16 KB and CSV imports."""
    _, asgi_app = _build_shielded_app()
    client = TestClient(asgi_app, raise_server_exceptions=False)

    # Exact 16,384-byte JSON body must succeed
    prefix = '{"message":"'
    suffix = '"}'
    exact_msg = "a" * (16384 - len(prefix) - len(suffix))
    exact_raw = f"{prefix}{exact_msg}{suffix}".encode("utf-8")
    assert len(exact_raw) == 16384

    ok_resp = client.post(
        "/api/echo",
        content=exact_raw,
        headers={"Content-Type": "application/json", "X-Request-Id": "req_exact_16kb"},
    )
    assert ok_resp.status_code == 200
    assert ok_resp.headers["x-request-id"] == "req_exact_16kb"

    # 16,385-byte JSON body (> 16 KB) must return structured 413 envelope
    over_raw = f'{prefix}{exact_msg}b{suffix}'.encode("utf-8")
    assert len(over_raw) == 16385

    reject_resp = client.post(
        "/api/echo",
        content=over_raw,
        headers={"Content-Type": "application/json", "X-Request-Id": "req_over_16kb"},
    )
    assert reject_resp.status_code == 413
    assert reject_resp.headers["x-request-id"] == "req_over_16kb"
    assert reject_resp.headers["x-content-type-options"] == "nosniff"
    assert reject_resp.headers["cache-control"] == "no-store"

    err_body = reject_resp.json()
    assert err_body == {
        "error": {
            "code": "PAYLOAD_TOO_LARGE",
            "message": "Request body exceeds maximum allowed size (16384 bytes)",
            "requestId": "req_over_16kb",
        }
    }

    # Invalid Content-Length returns structured 400
    bad_cl = client.post(
        "/api/echo",
        content=b"{}",
        headers={"Content-Type": "application/json", "Content-Length": "-5"},
    )
    assert bad_cl.status_code == 400
    assert bad_cl.json()["error"]["code"] == "BAD_REQUEST"

    # CSV import endpoint permits payloads >16 KB up to 1 MB, rejects >1 MB
    csv_ok = client.post(
        "/api/admin/users/import-csv",
        content=b"a" * 32768,
        headers={"Content-Type": "text/csv"},
    )
    assert csv_ok.status_code == 200
    assert csv_ok.json()["bytes"] == 32768

    csv_over = client.post(
        "/api/admin/users/import-csv",
        content=b"a" * (CSV_IMPORT_MAX_BODY_BYTES + 1),
        headers={"Content-Type": "text/csv"},
    )
    assert csv_over.status_code == 413
    assert csv_over.json()["error"]["code"] == "PAYLOAD_TOO_LARGE"


def test_edge_shield_streaming_chunk_body_cap_without_content_length() -> None:
    """Reject streamed/chunked POST bodies exceeding 16 KB even without Content-Length header."""
    _, asgi_app = _build_shielded_app()

    async def _run_raw_stream() -> tuple[int, dict[str, str], dict[str, Any]]:
        chunks = [b"x" * 8192, b"y" * 8192, b"z" * 10]  # 16,394 bytes total
        idx = 0

        async def _receive() -> dict[str, Any]:
            nonlocal idx
            if idx < len(chunks):
                chunk = chunks[idx]
                idx += 1
                return {"type": "http.request", "body": chunk, "more_body": idx < len(chunks)}
            return {"type": "http.disconnect"}

        sent_messages: list[dict[str, Any]] = []

        async def _send(message: dict[str, Any]) -> None:
            sent_messages.append(message)

        scope = {
            "type": "http",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "method": "POST",
            "scheme": "http",
            "path": "/api/volunteer/scan",
            "raw_path": b"/api/volunteer/scan",
            "query_string": b"",
            "headers": [(b"content-type", b"application/json")],
            "client": ("198.51.100.5", 45000),
            "server": ("testserver", 80),
        }
        await asgi_app(scope, _receive, _send)
        start = next(m for m in sent_messages if m["type"] == "http.response.start")
        body = b"".join(m.get("body", b"") for m in sent_messages if m["type"] == "http.response.body")
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in start["headers"]}
        return int(start["status"]), headers, json.loads(body.decode("utf-8"))

    status_code, headers, payload = asyncio.run(_run_raw_stream())
    assert status_code == 413
    assert payload["error"]["code"] == "PAYLOAD_TOO_LARGE"
    assert payload["error"]["requestId"] == headers["x-request-id"]


def test_edge_shield_security_headers_and_structured_error_envelopes() -> None:
    """Verify security headers, HSTS over HTTPS, Cache-Control on /api, and error envelopes."""
    _, asgi_app = _build_shielded_app()
    client = TestClient(asgi_app, raise_server_exceptions=False)

    # Plain HTTP API request
    api_resp = client.get("/api/health")
    assert api_resp.status_code == 200
    assert api_resp.headers["x-content-type-options"] == "nosniff"
    assert api_resp.headers["x-frame-options"] == "DENY"
    assert api_resp.headers["referrer-policy"] == "no-referrer"
    assert "default-src 'self'" in api_resp.headers["content-security-policy"]
    assert api_resp.headers["permissions-policy"] == "camera=(self), microphone=(), geolocation=()"
    assert api_resp.headers["cache-control"] == "no-store"
    assert api_resp.headers["x-request-id"].startswith("req_")
    assert "strict-transport-security" not in api_resp.headers

    # HTTPS via X-Forwarded-Proto adds HSTS; non-API route omits Cache-Control: no-store
    https_page = client.get("/page", headers={"X-Forwarded-Proto": "https"})
    assert https_page.status_code == 200
    assert https_page.headers["strict-transport-security"] == "max-age=31536000; includeSubDomains"
    assert "cache-control" not in https_page.headers

    # Malicious X-Request-Id is sanitized/replaced
    bad_rid = client.get("/api/health", headers={"X-Request-Id": "bad\r\nid/../../"})
    assert bad_rid.headers["x-request-id"].startswith("req_")

    # Validation error -> 422 structured envelope
    val_resp = client.post("/api/echo", json={"wrong": 1}, headers={"X-Request-Id": "req_val_422"})
    assert val_resp.status_code == 422
    val_body = val_resp.json()
    assert val_body["error"]["code"] == "VALIDATION_ERROR"
    assert val_body["error"]["requestId"] == "req_val_422"

    # Custom HTTPException detail -> preserves code/message/requestId
    http_resp = client.get("/api/http-exc", headers={"X-Request-Id": "req_lock_423"})
    assert http_resp.status_code == 423
    assert http_resp.json() == {
        "error": {
            "code": "AUDIT_MODE_ACTIVE",
            "message": "Read-only freeze enabled",
            "requestId": "req_lock_423",
        }
    }

    # Unhandled exception -> 500 structured envelope without leaking internal exception message
    boom_resp = client.get("/api/boom", headers={"X-Request-Id": "req_boom_500"})
    assert boom_resp.status_code == 500
    boom_body = boom_resp.json()
    assert boom_body == {
        "error": {
            "code": "INTERNAL_ERROR",
            "message": "An unexpected internal error occurred.",
            "requestId": "req_boom_500",
        }
    }
    assert "sensitive internal stack details" not in boom_resp.text


def test_edge_shield_429_structured_envelope_retry_after_and_ip_ban() -> None:
    """Verify 429 envelope, Retry-After header, health exemption, and auto temp IP ban lifecycle."""
    shield = BoundedTokenBucketShield(
        max_keys=500,
        global_requests=1000,
        global_window_seconds=10.0,
        general_requests=20,
        general_window_seconds=10.0,
        auth_requests=2,
        auth_window_seconds=60.0,
        ban_strike_threshold=3,
        ban_strike_window_seconds=10.0,
        ban_ttl_seconds=30.0,
    )
    _, asgi_app = _build_shielded_app(shield=shield)
    client = TestClient(asgi_app, raise_server_exceptions=False, client=("198.51.100.10", 50000))

    # First 2 auth requests succeed
    r1 = client.post("/api/auth/request-otp", json={"target": "a@ait.edu"})
    r2 = client.post("/api/auth/request-otp", json={"target": "a@ait.edu"})
    assert r1.status_code == 200
    assert r2.status_code == 200

    # Strikes 1, 2, 3 trigger 429 with structured envelope & Retry-After; 3rd strike auto-bans IP
    for idx in range(3):
        rl = client.post(
            "/api/auth/request-otp",
            json={"target": "a@ait.edu"},
            headers={"X-Request-Id": f"req_429_{idx}"},
        )
        assert rl.status_code == 429
        assert int(rl.headers["retry-after"]) >= 1
        assert rl.headers["x-request-id"] == f"req_429_{idx}"
        assert rl.headers["x-content-type-options"] == "nosniff"
        body = rl.json()
        assert body["error"]["code"] == "RATE_LIMITED"
        assert body["error"]["requestId"] == f"req_429_{idx}"
        assert body["error"]["message"]

    # Subsequent request to a completely different API endpoint is now blocked by ip_temp_ban
    banned_check = shield.is_ip_banned("198.51.100.10")
    assert banned_check[0] is True
    assert banned_check[1] >= 1

    scan_blocked = client.post("/api/volunteer/scan", json={"qr": "x"})
    assert scan_blocked.status_code == 429
    assert "temporarily banned" in scan_blocked.json()["error"]["message"].lower()
    assert int(scan_blocked.headers["retry-after"]) >= 1

    # Health endpoint remains exempt even when client IP is banned
    assert client.get("/api/health").status_code == 200

    # Verify deterministic ban expiration with monotonic timestamp
    t0 = 10_000.0
    unit_shield = BoundedTokenBucketShield(
        max_keys=100,
        global_requests=500,
        general_requests=2,
        general_window_seconds=10.0,
        auth_requests=1,
        auth_window_seconds=60.0,
        ban_strike_threshold=2,
        ban_strike_window_seconds=10.0,
        ban_ttl_seconds=15.0,
    )
    assert unit_shield.check_request("198.51.100.9", "/api/auth/request-otp", "POST", now=t0).allowed
    s1 = unit_shield.check_request("198.51.100.9", "/api/auth/request-otp", "POST", now=t0 + 0.1)
    assert not s1.allowed and not s1.banned
    s2 = unit_shield.check_request("198.51.100.9", "/api/auth/request-otp", "POST", now=t0 + 0.2)
    assert not s2.allowed and s2.banned
    assert unit_shield.is_ip_banned("198.51.100.9", now=t0 + 10.0)[0] is True
    assert unit_shield.is_ip_banned("198.51.100.9", now=t0 + 16.0) == (False, 0)
    assert unit_shield.check_request("198.51.100.9", "/api/volunteer/scan", "POST", now=t0 + 16.0).allowed


def test_bounded_lru_eviction_over_25000_fake_ips() -> None:
    """Pushing >25,000 fake IPs must keep all limiter and cache key tables strictly <= max_keys."""
    max_keys = 20_000
    max_target_keys = 10_000
    shield = BoundedTokenBucketShield(
        max_keys=max_keys,
        max_target_keys=max_target_keys,
        global_requests=1_000_000,
        global_window_seconds=10.0,
        general_requests=1,
        general_window_seconds=60.0,
        auth_requests=1,
        auth_window_seconds=60.0,
        ban_strike_threshold=2,
        ban_strike_window_seconds=60.0,
        ban_ttl_seconds=60.0,
    )

    now = 1_000.0
    total_fake_ips = 26_000
    for i in range(total_fake_ips):
        fake_ip = f"10.{(i >> 16) & 255}.{(i >> 8) & 255}.{i & 255}"
        # Trigger general + auth + strikes + bans across 26,000 unique IPs
        d1 = shield.check_request(fake_ip, "/api/auth/request-otp", "POST", now=now)
        assert d1.allowed is True
        d2 = shield.check_request(fake_ip, "/api/auth/request-otp", "POST", now=now)
        assert d2.allowed is False
        d3 = shield.check_request(fake_ip, "/api/auth/request-otp", "POST", now=now)
        assert d3.allowed is False and d3.banned is True

    for j in range(12_000):
        shield.check_target_cooldown(f"student{j}@college.edu", cooldown_seconds=60.0, now=now)

    stats = shield.stats()
    assert stats["buckets"] <= max_keys
    assert stats["windows"] <= max_keys
    assert stats["strikes"] <= max_keys
    assert stats["banned_ips"] <= max_keys
    assert stats["target_cooldowns"] <= max_target_keys

    # Also verify BoundedTTLCache LRU cap
    ttl_cache = BoundedTTLCache(max_entries=1000, default_ttl=60.0)
    for k in range(2500):
        ttl_cache.set(f"k:{k}", k)
    assert len(ttl_cache) == 1000
    assert ttl_cache.get("k:0") is None
    assert ttl_cache.get("k:2499") == 2499


def test_trusted_proxy_ip_extraction_ignores_untrusted_xff_spoofing() -> None:
    """X-Forwarded-For spoofing must be ignored unless peer IP is in trusted_proxies."""
    spoofed_scope = {
        "type": "http",
        "client": ("203.0.113.99", 51000),
        "headers": [(b"x-forwarded-for", b"198.51.100.1, 10.0.0.2")],
    }
    assert get_client_ip(spoofed_scope, trusted_proxies=()) == "203.0.113.99"
    assert get_client_ip(spoofed_scope, trusted_proxies=("10.0.0.0/8",)) == "203.0.113.99"

    proxied_scope = {
        "type": "http",
        "client": ("10.0.0.5", 51000),
        "headers": [(b"x-forwarded-for", b"198.51.100.1, 203.0.113.77, 10.0.0.5")],
    }
    assert get_client_ip(proxied_scope, trusted_proxies=("10.0.0.0/8",)) == "203.0.113.77"


def test_stateless_sha256_pow_issue_verify_replay_and_rejections(monkeypatch) -> None:
    """ChallengeService must issue, solve, verify, prevent replay, and reject bad/expired PoW."""
    cfg = Settings(
        environment="test",
        jwt_secret="pow-test-secret-with-at-least-32-characters",
        pow_difficulty=10,
        disable_challenge_for_tests=False,
    )
    svc = ChallengeService(settings=cfg)

    challenge = svc.issue_pow_challenge(ttl_seconds=120)
    assert challenge["difficulty"] == 10
    assert challenge["challenge_id"]
    assert challenge["prefix"]
    assert challenge["signature"]
    assert challenge["challenge_token"]

    nonce = svc.solve_pow_challenge(challenge["prefix"], challenge["difficulty"])

    # Valid verification succeeds
    assert (
        svc.verify_turnstile_or_pow(
            challenge_token=challenge["challenge_token"],
            pow_nonce=nonce,
        )
        is True
    )

    # Replay with the same challenge_id is rejected
    assert (
        svc.verify_turnstile_or_pow(
            challenge_token=challenge["challenge_token"],
            pow_nonce=nonce,
        )
        is False
    )

    # Fresh challenge: bad nonce rejected
    ch2 = svc.issue_pow_challenge(ttl_seconds=120)
    assert (
        svc.verify_pow(
            challenge_id=ch2["challenge_id"],
            prefix=ch2["prefix"],
            difficulty=ch2["difficulty"],
            expires_at=ch2["expires_at"],
            signature=ch2["signature"],
            pow_nonce="definitely-wrong-nonce-xyz",
        )
        is False
    )

    # Tampered signature rejected
    valid_nonce2 = svc.solve_pow_challenge(ch2["prefix"], ch2["difficulty"])
    assert (
        svc.verify_pow(
            challenge_id=ch2["challenge_id"],
            prefix=ch2["prefix"],
            difficulty=ch2["difficulty"],
            expires_at=ch2["expires_at"],
            signature="tampered-sig",
            pow_nonce=valid_nonce2,
        )
        is False
    )

    # Downgraded difficulty rejected even if signed with lower difficulty
    assert (
        svc.verify_pow(
            challenge_id=ch2["challenge_id"],
            prefix=ch2["prefix"],
            difficulty=2,
            expires_at=ch2["expires_at"],
            signature=svc._sign_challenge(ch2["challenge_id"], ch2["prefix"], 2, ch2["expires_at"]),
            pow_nonce=valid_nonce2,
        )
        is False
    )

    # Expired challenge rejected
    future_time = float(ch2["expires_at"]) + 5.0
    monkeypatch.setattr("backend.app.middleware.time.time", lambda: future_time)
    assert (
        svc.verify_pow(
            challenge_id=ch2["challenge_id"],
            prefix=ch2["prefix"],
            difficulty=ch2["difficulty"],
            expires_at=ch2["expires_at"],
            signature=ch2["signature"],
            pow_nonce=valid_nonce2,
        )
        is False
    )

    # raise_on_failure=True raises 403 POW_EXPIRED
    try:
        svc.verify_turnstile_or_pow(
            challenge_token=ch2["challenge_token"],
            pow_nonce=valid_nonce2,
            raise_on_failure=True,
        )
        raise AssertionError("Expected HTTPException(403)")
    except HTTPException as exc:
        assert exc.status_code == 403
        assert isinstance(exc.detail, dict)
        assert exc.detail["code"] == "POW_EXPIRED"


def test_idempotency_service_replay_conflict_isolation_and_expiry(temp_db: Database) -> None:
    """IdempotencyService must replay identical payloads, raise 409 on conflict, and isolate actors."""
    idem = IdempotencyService(default_ttl_seconds=300)
    calls = 0

    def _create_handler(conn) -> tuple[int, dict[str, Any]]:
        nonlocal calls
        calls += 1
        return 201, {"participation_id": 100 + calls, "status": "created"}

    payload_a = {"student_id": 7, "game_id": 3, "result": "winner"}
    payload_a_reordered = {"result": "winner", "game_id": 3, "student_id": 7}
    payload_b = {"student_id": 7, "game_id": 3, "result": "participant"}

    # 1. First execution writes record and runs handler once
    st1, body1, replayed1 = idem.execute(
        temp_db,
        actor_key="volunteer:10",
        endpoint="POST:/api/volunteer/participation",
        key="idem-key-001",
        payload=payload_a,
        handler=_create_handler,
    )
    assert st1 == 201
    assert body1 == {"participation_id": 101, "status": "created"}
    assert replayed1 is False
    assert calls == 1

    # 2. Replay with equivalent JSON payload returns cached response without re-running handler
    st2, body2, replayed2 = idem.execute(
        temp_db,
        actor_key="volunteer:10",
        endpoint="POST:/api/volunteer/participation",
        key="idem-key-001",
        payload=payload_a_reordered,
        handler=_create_handler,
    )
    assert st2 == 201
    assert body2 == body1
    assert replayed2 is True
    assert calls == 1

    # 3. Same key with different payload raises 409 IDEMPOTENCY_CONFLICT
    try:
        idem.execute(
            temp_db,
            actor_key="volunteer:10",
            endpoint="POST:/api/volunteer/participation",
            key="idem-key-001",
            payload=payload_b,
            handler=_create_handler,
        )
        raise AssertionError("Expected HTTPException(409)")
    except HTTPException as exc:
        assert exc.status_code == 409
        assert isinstance(exc.detail, dict)
        assert exc.detail["code"] == "IDEMPOTENCY_CONFLICT"
    assert calls == 1

    # 4. Different actor_key with same key does not collide with volunteer:10
    st3, body3, replayed3 = idem.execute(
        temp_db,
        actor_key="volunteer:11",
        endpoint="POST:/api/volunteer/participation",
        key="idem-key-001",
        payload=payload_b,
        handler=_create_handler,
    )
    assert st3 == 201
    assert body3 == {"participation_id": 102, "status": "created"}
    assert replayed3 is False
    assert calls == 2

    # 5. Expired idempotency record is purged and re-executed cleanly
    with temp_db.transaction() as conn:
        conn.execute(
            """
            UPDATE idempotency_keys
            SET expires_at = '2000-01-01T00:00:00+00:00'
            WHERE actor_key = ? AND endpoint = ? AND key = ?
            """,
            ("volunteer:10", "POST:/api/volunteer/participation", "idem-key-001"),
        )

    st4, body4, replayed4 = idem.execute(
        temp_db,
        actor_key="volunteer:10",
        endpoint="POST:/api/volunteer/participation",
        key="idem-key-001",
        payload=payload_b,
        handler=_create_handler,
    )
    assert st4 == 201
    assert body4 == {"participation_id": 103, "status": "created"}
    assert replayed4 is False
    assert calls == 3
