"""Regression tests for Vercel Serverless, Neon -pooler, PoW/Turnstile, and refresh hardening."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

from fastapi import HTTPException
from fastapi.testclient import TestClient
import pytest

from backend.app.config import Settings, is_serverless_runtime
from backend.app.db import Database, _normalize_postgres_url
from backend.app.main import create_app
from backend.app.middleware import ChallengeService
from backend.app.routers.auth import _is_https_request
from backend.app.schemas import AuditLogItem
from backend.app.security import (
    clear_session_caches,
    create_session,
    hash_password,
    rotate_refresh_session,
)


def test_vercel_fail_fast_requires_strong_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    """When VERCEL=1, Settings must fail fast if JWT_SECRET or QR_HMAC_SECRET are missing/weak."""
    monkeypatch.setenv("VERCEL", "1")
    assert is_serverless_runtime() is True

    with pytest.raises(ValueError, match="JWT_SECRET"):
        Settings(
            environment="dev",
            jwt_secret="",
            qr_hmac_secret="q" * 48,
        )

    with pytest.raises(ValueError, match="QR_HMAC_SECRET"):
        Settings(
            environment="dev",
            jwt_secret="j" * 48,
            qr_hmac_secret="short",
        )

    cfg = Settings(
        environment="prod",
        jwt_secret="j" * 48,
        qr_hmac_secret="q" * 48,
        require_otp_on_register=False,
        otp_provider="dev",
    )
    assert cfg.is_prod is True
    assert cfg.require_otp_on_register is False


def test_neon_pooler_url_omits_statement_timeout_and_enforces_sslmode() -> None:
    """Neon -pooler URLs must enforce sslmode=require without unsupported statement_timeout option."""
    raw = "postgres://user:pass@ep-demo-pooler.us-east-2.aws.neon.tech/envision"
    normalized = _normalize_postgres_url(raw)
    assert normalized.startswith("postgresql://")
    assert "sslmode=require" in normalized
    assert "statement_timeout" not in normalized


def test_structured_pow_error_codes_and_cross_instance_hmac_mismatch(monkeypatch: pytest.MonkeyPatch) -> None:
    """ChallengeService emits distinct POW_* codes and detects cross-instance secret mismatch."""
    cfg_a = Settings(
        environment="test",
        jwt_secret="instance-a-secret-with-at-least-32-chars",
        qr_hmac_secret="q" * 48,
        pow_difficulty=6,
        disable_challenge_for_tests=False,
    )
    cfg_b = Settings(
        environment="test",
        jwt_secret="instance-b-different-secret-32-plus-chars",
        qr_hmac_secret="q" * 48,
        pow_difficulty=6,
        disable_challenge_for_tests=False,
    )
    svc_a = ChallengeService(settings=cfg_a)
    svc_b = ChallengeService(settings=cfg_b)

    # POW_MISSING
    with pytest.raises(HTTPException) as exc_missing:
        svc_a.verify_turnstile_or_pow(raise_on_failure=True)
    assert exc_missing.value.status_code == 403
    assert exc_missing.value.detail["code"] == "POW_MISSING"

    ch = svc_a.issue_pow_challenge(ttl_seconds=120)
    nonce = svc_a.solve_pow_challenge(ch["prefix"], ch["difficulty"])

    # POW_INVALID_NONCE
    with pytest.raises(HTTPException) as exc_nonce:
        svc_a.verify_turnstile_or_pow(
            challenge_token=ch["challenge_token"],
            pow_nonce="not-a-valid-solution-nonce",
            raise_on_failure=True,
        )
    assert exc_nonce.value.detail["code"] == "POW_INVALID_NONCE"

    # Cross-instance HMAC mismatch -> POW_BAD_SIGNATURE
    with pytest.raises(HTTPException) as exc_sig:
        svc_b.verify_turnstile_or_pow(
            challenge_token=ch["challenge_token"],
            pow_nonce=nonce,
            raise_on_failure=True,
        )
    assert exc_sig.value.detail["code"] == "POW_BAD_SIGNATURE"

    # Valid once, then POW_REPLAYED on reuse
    assert svc_a.verify_turnstile_or_pow(
        challenge_token=ch["challenge_token"],
        pow_nonce=nonce,
        raise_on_failure=True,
    ) is True
    with pytest.raises(HTTPException) as exc_replay:
        svc_a.verify_turnstile_or_pow(
            challenge_token=ch["challenge_token"],
            pow_nonce=nonce,
            raise_on_failure=True,
        )
    assert exc_replay.value.detail["code"] == "POW_REPLAYED"


def test_refresh_reuse_grace_window_prevents_multi_tab_logout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Near-simultaneous tab refresh succeeds within grace window; delayed replay revokes all sessions."""
    clear_session_caches()
    db_path = tmp_path / "grace.db"
    db = Database(f"sqlite:///{db_path.as_posix()}")
    db.init_schema()
    cfg = Settings(
        environment="test",
        database_url=f"sqlite:///{db_path.as_posix()}",
        jwt_secret="j" * 48,
        qr_hmac_secret="q" * 48,
        refresh_reuse_grace_seconds=10,
    )
    try:
        with db.transaction() as conn:
            col_id = conn.insert_and_get_id(
                "INSERT INTO colleges (name, code, cc_code) VALUES (?, ?, ?)",
                ("Grace College", "GRC", "GRC-01"),
            )
            uid = conn.insert_and_get_id(
                """
                INSERT INTO users (email, password_hash, full_name, role, college_id, is_active)
                VALUES (?, ?, ?, 'student', ?, 1)
                """,
                ("tabuser@grace.edu", hash_password("StrongPass123!"), "Tab User", col_id),
            )
            sess = create_session(conn, uid, cfg)

        # Tab 1 rotates first
        rot1 = rotate_refresh_session(db, sess.refresh_token, cfg)
        assert rot1.session_id != sess.session_id

        # Tab 2 races immediately with the just-rotated token -> honored within grace window
        rot2 = rotate_refresh_session(db, sess.refresh_token, cfg)
        assert rot2.user.id == uid
        assert rot2.access_token

        # Outside grace window (0s), replaying old token triggers full revocation
        strict_cfg = Settings(
            environment="test",
            database_url=f"sqlite:///{db_path.as_posix()}",
            jwt_secret="j" * 48,
            qr_hmac_secret="q" * 48,
            refresh_reuse_grace_seconds=0,
        )
        with pytest.raises(HTTPException) as exc:
            rotate_refresh_session(db, sess.refresh_token, strict_cfg)
        assert exc.value.status_code == 401
        assert exc.value.detail["code"] == "SESSION_REVOKED"
    finally:
        db.close()


def test_comma_separated_x_forwarded_proto_sets_https() -> None:
    """_is_https_request must inspect the first proto token in comma-separated X-Forwarded-Proto."""
    req_https = SimpleNamespace(
        url=SimpleNamespace(scheme="http"),
        headers={"x-forwarded-proto": "https, http"},
    )
    req_http = SimpleNamespace(
        url=SimpleNamespace(scheme="http"),
        headers={"x-forwarded-proto": "http, https"},
    )
    assert _is_https_request(req_https) is True
    assert _is_https_request(req_http) is False


def test_serverless_health_and_audit_log_entity_id_and_vercel_json(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Health exposes serverless_polling=true on Vercel, AuditLogItem accepts int|str, and vercel.json is valid."""
    monkeypatch.setenv("VERCEL", "1")
    db_path = tmp_path / "serverless.db"
    cfg = Settings(
        environment="test",
        database_url=f"sqlite:///{db_path.as_posix()}",
        jwt_secret="j" * 48,
        qr_hmac_secret="q" * 48,
        disable_challenge_for_tests=True,
    )
    app = create_app(settings=cfg, seed_on_startup=False, enable_rate_limit=False)
    with TestClient(app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["serverless_polling"] is True

    # AuditLogItem accepts both string and integer entity_id
    item_str = AuditLogItem(
        id=1,
        request_id="req_1",
        actor_role="admin",
        action="SIGN_OUT",
        entity_type="session",
        entity_id="sess_abc123",
        outcome="success",
        created_at="2026-12-26T00:00:00Z",
    )
    item_int = AuditLogItem(
        id=2,
        request_id="req_2",
        actor_role="admin",
        action="VERIFY",
        entity_type="participation",
        entity_id=42,
        outcome="success",
        created_at="2026-12-26T00:00:00Z",
    )
    assert item_str.entity_id == "sess_abc123"
    assert item_int.entity_id == 42

    # vercel.json bundles schema.sql and frontend/** using a Vercel glob string
    vercel_cfg = json.loads(Path("vercel.json").read_text(encoding="utf-8"))
    fn = vercel_cfg["functions"]["backend/app/main.py"]
    assert isinstance(fn["includeFiles"], str)
    assert "database/schema.sql" in fn["includeFiles"]
    assert "frontend/**" in fn["includeFiles"]
