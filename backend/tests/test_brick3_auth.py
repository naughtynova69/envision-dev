"""Brick 3 Gate Tests: OTP providers, OTPService ACID burn/lockout, Auth Router, Sessions, and TOTP."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import base64
import hashlib
import hmac
import io
import json
from pathlib import Path
import smtplib
import time
from typing import Any
from urllib.error import URLError

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
import pytest

from backend.app.config import Settings
from backend.app.db import Database
from backend.app.middleware import ChallengeService, EdgeShieldMiddleware, install_error_handlers
from backend.app.otp import (
    DevConsoleOTPProvider,
    MultiSMTPPoolProvider,
    OTPDeliveryError,
    OTPProviderNotConfiguredError,
    OTPService,
    OTPVerificationError,
    TelegramOTPProvider,
)
from backend.app.rate_limit import APIRateLimitMiddleware, BoundedTokenBucketShield, limiter
from backend.app.routers import auth as auth_router_module
from backend.app.security import (
    AuthenticatedUser,
    clear_session_caches,
    decode_access_token,
    generate_totp_code,
    generate_totp_secret,
    hash_password,
    require_admin,
    require_student,
    require_volunteer,
    totp_uri,
    verify_totp,
)
from backend.app.seed import seed_defaults


def _build_brick3_app(
    tmp_path: Path,
    *,
    disable_challenge: bool = True,
    pow_difficulty: int = 8,
    auth_requests: int = 50,
    enable_slowapi: bool = False,
) -> tuple[TestClient, FastAPI, Database, Settings, OTPService]:
    clear_session_caches()
    db_file = tmp_path / f"brick3_{time.time_ns()}.db"
    cfg = Settings(
        environment="test",
        database_url=f"sqlite:///{db_file}",
        jwt_secret="brick3-test-jwt-secret-key-at-least-32-chars",
        qr_hmac_secret="brick3-test-qr-hmac-secret-at-least-32-chars",
        pow_difficulty=pow_difficulty,
        disable_challenge_for_tests=disable_challenge,
        otp_provider="dev",
        rate_limit_requests=500,
    )
    db = Database(cfg.database_url)
    db.init_schema()
    seed_defaults(db, settings=cfg, seed_demo_users=True)

    app = FastAPI()
    shield = BoundedTokenBucketShield(
        max_keys=1000,
        max_target_keys=1000,
        global_requests=5000,
        general_requests=500,
        auth_requests=auth_requests,
        auth_window_seconds=60.0,
        ban_strike_threshold=10,
    )
    otp_svc = OTPService(db=db, settings=cfg)
    challenge_svc = ChallengeService(settings=cfg)

    app.state.settings = cfg
    app.state.db = db
    app.state.shield = shield
    app.state.otp_service = otp_svc
    app.state.challenge_service = challenge_svc

    limiter.reset()
    limiter.enabled = enable_slowapi
    app.state.limiter = limiter
    install_error_handlers(app)
    if enable_slowapi:
        app.add_middleware(APIRateLimitMiddleware)

    app.include_router(auth_router_module.router)

    @app.get("/api/probe/student")
    def probe_student(user: AuthenticatedUser = Depends(require_student)) -> dict[str, Any]:
        return {"ok": True, "role": user.role, "id": user.id}

    @app.get("/api/probe/volunteer")
    def probe_volunteer(user: AuthenticatedUser = Depends(require_volunteer)) -> dict[str, Any]:
        return {"ok": True, "role": user.role, "id": user.id}

    @app.get("/api/probe/admin")
    def probe_admin(user: AuthenticatedUser = Depends(require_admin)) -> dict[str, Any]:
        return {"ok": True, "role": user.role, "id": user.id}

    wrapped = EdgeShieldMiddleware(app, settings=cfg, shield=shield)
    client = TestClient(wrapped, raise_server_exceptions=False)
    return client, app, db, cfg, otp_svc


# ---------------------------------------------------------------------------
# 1. VerificationProvider Tests (Telegram, MultiSMTPPool, DevConsole)
# ---------------------------------------------------------------------------
def test_telegram_otp_provider_success_and_error_handling() -> None:
    captured_requests: list[tuple[str, dict[str, Any]]] = []

    class _Resp:
        def __init__(self, payload: dict[str, Any]) -> None:
            self._buf = io.BytesIO(json.dumps(payload).encode("utf-8"))

        def __enter__(self) -> "_Resp":
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def read(self) -> bytes:
            return self._buf.read()

    def _fake_urlopen(req: Any, timeout: float = 5.0) -> _Resp:
        captured_requests.append((req.full_url, json.loads(req.data.decode("utf-8"))))
        return _Resp({"ok": True, "result": {"message_id": 42}})

    provider = TelegramOTPProvider("12345:TEST_TOKEN", urlopen_fn=_fake_urlopen)
    assert provider.send_otp("987654321", "482910", purpose="register", expires_in_s=300) is True
    assert len(captured_requests) == 1
    assert captured_requests[0][0] == "https://api.telegram.org/bot12345:TEST_TOKEN/sendMessage"
    assert captured_requests[0][1]["chat_id"] == "987654321"
    assert "482910" in captured_requests[0][1]["text"]

    # Network failure raises OTPDeliveryError
    def _failing_urlopen(req: Any, timeout: float = 5.0) -> None:
        raise URLError("network down")

    bad_provider = TelegramOTPProvider("12345:TEST_TOKEN", urlopen_fn=_failing_urlopen)
    with pytest.raises(OTPDeliveryError):
        bad_provider.send_otp("987654321", "111222", purpose="login")

    # Missing token raises OTPProviderNotConfiguredError
    unconfigured = TelegramOTPProvider("")
    with pytest.raises(OTPProviderNotConfiguredError):
        unconfigured.send_otp("987654321", "111222", purpose="login")


def test_multi_smtp_pool_round_robin_daily_quota_and_circuit_breaker() -> None:
    now_clock = [1000.0]
    day_str = ["2026-12-25"]
    sent_log: list[tuple[str, str]] = []
    failing_hosts: set[str] = set()

    class _FakeSMTP:
        def __init__(self, host: str) -> None:
            self.host = host

        def __enter__(self) -> "_FakeSMTP":
            if self.host in failing_hosts:
                raise smtplib.SMTPConnectError(421, b"Service unavailable")
            return self

        def __exit__(self, *args: Any) -> None:
            return None

        def login(self, username: str, password: str) -> None:
            return None

        def send_message(self, msg: Any) -> None:
            sent_log.append((self.host, str(msg["To"])))

    pool = MultiSMTPPoolProvider(
        [
            {"name": "p1", "host": "smtp1.example.test", "port": 587, "daily_quota": 2},
            {"name": "p2", "host": "smtp2.example.test", "port": 587, "daily_quota": 3},
        ],
        failure_threshold=2,
        backoff_base_seconds=30.0,
        smtp_factory=lambda cfg, _t: _FakeSMTP(cfg.host),
        clock_fn=lambda: now_clock[0],
        date_fn=lambda: day_str[0],
    )

    # Round-robin alternates p1 -> p2 -> p1 -> p2 -> p2 (since p1 quota=2 is hit)
    for i in range(5):
        assert pool.send_otp(f"u{i}@ait.edu", "123456", purpose="register") is True
    assert [host for host, _ in sent_log] == [
        "smtp1.example.test",
        "smtp2.example.test",
        "smtp1.example.test",
        "smtp2.example.test",
        "smtp2.example.test",
    ]

    # Daily quotas (2 and 3) are now exhausted
    with pytest.raises(OTPDeliveryError):
        pool.send_otp("u5@ait.edu", "123456", purpose="register")

    # Advancing UTC date resets daily quotas
    day_str[0] = "2026-12-26"
    failing_hosts.add("smtp1.example.test")

    # Two failures on smtp1 (across round-robin turns) trip its circuit breaker while falling back to smtp2
    assert pool.send_otp("a@ait.edu", "123456", purpose="register") is True
    assert pool.send_otp("b@ait.edu", "123456", purpose="register") is True
    assert pool.send_otp("c@ait.edu", "123456", purpose="register") is True
    stats = {s["name"]: s for s in pool.provider_stats()}
    assert stats["p1"]["circuit_open"] is True
    assert stats["p2"]["sent_today"] == 3

    # Recover smtp1 and advance clock past backoff -> circuit closes and succeeds
    failing_hosts.clear()
    now_clock[0] += 35.0
    assert pool.send_otp("c@ait.edu", "123456", purpose="register") is True


def test_dev_console_provider_bounded_and_blocked_in_prod(caplog: pytest.LogCaptureFixture) -> None:
    prod_dev = DevConsoleOTPProvider(is_prod=True)
    with caplog.at_level("INFO"):
        with pytest.raises(OTPProviderNotConfiguredError):
            prod_dev.send_otp("user@ait.edu", "999888", purpose="register")
    assert "999888" not in caplog.text

    dev = DevConsoleOTPProvider(is_prod=False, max_captured=3)
    for i in range(5):
        dev.send_otp(f"u{i}@ait.edu", f"00000{i}", purpose="register")
    recent = dev.list_recent()
    assert len(recent) == 3
    assert [r.target for r in recent] == ["u2@ait.edu", "u3@ait.edu", "u4@ait.edu"]


# ---------------------------------------------------------------------------
# 2. OTPService: Expiry, 5-Attempt Lockout, Atomic Single-Use Burn
# ---------------------------------------------------------------------------
def test_otp_expiry_5_attempt_lockout_and_atomic_burn(temp_db: Database, test_settings: Settings) -> None:
    current_time = [datetime(2026, 12, 25, 10, 0, 0, tzinfo=timezone.utc)]
    otp_svc = OTPService(
        db=temp_db,
        settings=test_settings,
        ttl_seconds=300,
        max_attempts=5,
        clock_fn=lambda: current_time[0],
    )

    # A. Expiry after 300s
    otp_svc.request_otp("expiring@ait.edu", "dev", "register")
    captured = otp_svc.dev_provider.get_latest("expiring@ait.edu", "register")  # type: ignore[union-attr]
    assert captured is not None and len(captured.code) == 6 and captured.code.isdigit()

    # Check salted SHA-256 hash stored (never plaintext code)
    with temp_db.connection() as conn:
        row = conn.fetchone(
            "SELECT otp_hash, salt, attempts, max_attempts FROM otp_challenges WHERE target = ?",
            ("expiring@ait.edu",),
        )
        assert row is not None
        assert captured.code not in str(row["otp_hash"])
        assert len(str(row["salt"])) == 32

    current_time[0] += timedelta(seconds=301)
    with pytest.raises(OTPVerificationError) as exc_exp:
        otp_svc.verify_otp("expiring@ait.edu", "register", captured.code)
    assert exc_exp.value.code == "OTP_EXPIRED"

    # B. 5-attempt lockout: 5 wrong attempts invalidate challenge even for real code afterward
    otp_svc.request_otp("lockout@ait.edu", "dev", "register")
    cap_lock = otp_svc.dev_provider.get_latest("lockout@ait.edu", "register")  # type: ignore[union-attr]
    assert cap_lock is not None
    wrong_code = "000000" if cap_lock.code != "000000" else "999999"

    for attempt in range(4):
        with pytest.raises(OTPVerificationError) as exc_bad:
            otp_svc.verify_otp("lockout@ait.edu", "register", wrong_code)
        assert exc_bad.value.code == "OTP_INVALID"
        assert exc_bad.value.status_code == 400

    # 5th wrong attempt triggers atomic invalidation + 429 OTP_MAX_ATTEMPTS
    with pytest.raises(OTPVerificationError) as exc_lock:
        otp_svc.verify_otp("lockout@ait.edu", "register", wrong_code)
    assert exc_lock.value.code == "OTP_MAX_ATTEMPTS"
    assert exc_lock.value.status_code == 429

    # Subsequent attempt with the REAL code must fail
    with pytest.raises(OTPVerificationError) as exc_after:
        otp_svc.verify_otp("lockout@ait.edu", "register", cap_lock.code)
    assert exc_after.value.code in {"OTP_INVALID", "OTP_MAX_ATTEMPTS"}

    # C. Atomic single-use burn under concurrency
    otp_svc.request_otp("race@ait.edu", "dev", "register")
    cap_race = otp_svc.dev_provider.get_latest("race@ait.edu", "register")  # type: ignore[union-attr]
    assert cap_race is not None

    def _try_verify(_: int) -> str:
        try:
            return otp_svc.verify_otp("race@ait.edu", "register", cap_race.code)
        except OTPVerificationError as exc:
            return f"ERR:{exc.code}"

    with ThreadPoolExecutor(max_workers=6) as pool:
        outcomes = list(pool.map(_try_verify, range(6)))

    success_tokens = [o for o in outcomes if not o.startswith("ERR:")]
    failures = [o for o in outcomes if o.startswith("ERR:")]
    assert len(success_tokens) == 1
    assert len(failures) == 5

    # D. Verification token is signed and strictly single-use in DB
    vtok = success_tokens[0]
    with temp_db.transaction() as conn:
        payload = otp_svc.verify_and_consume_verification_token(
            vtok,
            expected_target="race@ait.edu",
            expected_purpose="register",
            conn=conn,
        )
        assert payload["t"] == "race@ait.edu"

    # Replaying the same verification token must fail
    with temp_db.transaction() as conn:
        with pytest.raises(OTPVerificationError) as exc_replay:
            otp_svc.verify_and_consume_verification_token(
                vtok,
                expected_target="race@ait.edu",
                expected_purpose="register",
                conn=conn,
            )
        assert exc_replay.value.code == "OTP_TOKEN_ALREADY_USED"


# ---------------------------------------------------------------------------
# 3. End-to-End Auth Router: Challenge/PoW, Cooldowns, OTP Register, "Other" College/CC
# ---------------------------------------------------------------------------
def test_pow_challenge_otp_cooldown_and_other_college_registration(tmp_path: Path) -> None:
    client, _app, db, _cfg, otp_svc = _build_brick3_app(
        tmp_path,
        disable_challenge=False,
        pow_difficulty=6,
        auth_requests=50,
    )
    try:
        # Colleges + active CC codes endpoint works on both /api/auth and /api/v1/auth
        c1 = client.get("/api/auth/colleges")
        c2 = client.get("/api/v1/auth/colleges")
        assert c1.status_code == 200 and c2.status_code == 200
        c1_body = c1.json()
        assert len(c1_body["colleges"]) >= 3
        assert any(cc["code"] == "AIT-CC01" and cc["is_active"] for cc in c1_body["cc_codes"])

        # Requesting OTP without solving PoW returns structured 403 POW_MISSING
        no_pow = client.post(
            "/api/auth/request-otp",
            json={"target": "newstudent@custom.edu", "channel": "dev", "purpose": "register"},
            headers={"X-Request-Id": "req_nopow_1"},
        )
        assert no_pow.status_code == 403
        assert no_pow.json() == {
            "error": {
                "code": "POW_MISSING",
                "message": "Security challenge or Proof-of-Work solution is missing",
                "requestId": "req_nopow_1",
            }
        }

        # Solve PoW challenge for request-otp
        ch1 = client.get("/api/auth/challenge").json()
        nonce1 = ChallengeService.solve_pow_challenge(ch1["prefix"], ch1["difficulty"])
        otp_req = client.post(
            "/api/auth/request-otp",
            json={
                "target": "newstudent@custom.edu",
                "channel": "dev",
                "purpose": "register",
                "challenge_token": ch1["challenge_token"],
                "pow_nonce": nonce1,
            },
        )
        assert otp_req.status_code == 202
        assert otp_req.json() == {"sent": True, "channel": "dev", "expires_in_s": 300}

        # Immediate second request-otp for same target triggers 60s target cooldown (429)
        ch2 = client.get("/api/auth/challenge").json()
        nonce2 = ChallengeService.solve_pow_challenge(ch2["prefix"], ch2["difficulty"])
        otp_cd = client.post(
            "/api/auth/request-otp",
            json={
                "target": "newstudent@custom.edu",
                "channel": "dev",
                "purpose": "register",
                "challenge_token": ch2["challenge_token"],
                "pow_nonce": nonce2,
            },
        )
        assert otp_cd.status_code == 429
        assert int(otp_cd.headers["retry-after"]) >= 1
        assert otp_cd.json()["error"]["code"] == "RATE_LIMITED"

        # Verify OTP and obtain single-use verification_token
        captured = otp_svc.dev_provider.get_latest("newstudent@custom.edu", "register")  # type: ignore[union-attr]
        assert captured is not None
        ver = client.post(
            "/api/auth/verify-otp",
            json={"target": "newstudent@custom.edu", "purpose": "register", "code": captured.code},
        )
        assert ver.status_code == 200
        vtok = ver.json()["verification_token"]

        # Register with "Other" custom_college_name + custom_cc_name + otp_verification_token
        ch3 = client.get("/api/auth/challenge").json()
        nonce3 = ChallengeService.solve_pow_challenge(ch3["prefix"], ch3["difficulty"])
        reg1 = client.post(
            "/api/auth/register",
            json={
                "full_name": "Meera Kulkarni",
                "email": "newstudent@custom.edu",
                "password": "StrongPassword!123",
                "custom_college_name": "  Sahyadri   College  of Engineering ",
                "custom_cc_name": "SAHYADRI-CC99",
                "otp_verification_token": vtok,
                "challenge_token": ch3["challenge_token"],
                "pow_nonce": nonce3,
                "role": "admin",  # Attempted RBAC escalation must be ignored/rejected
            },
        )
        assert reg1.status_code == 201, reg1.text
        reg1_data = reg1.json()
        assert reg1_data["user"]["role"] == "student"
        assert reg1_data["user"]["college_name"] == "Sahyadri College of Engineering"
        assert reg1_data["user"]["custom_college_name"] == "Sahyadri College of Engineering"
        assert reg1_data["user"]["cc_code"] == "SAHYADRI-CC99"
        assert reg1_data["user"]["college_id"] is not None
        assert "envision_refresh" in reg1.cookies

        # Second student registering same "Other" college with different case/whitespace links same college_id
        ch4 = client.get("/api/auth/challenge").json()
        nonce4 = ChallengeService.solve_pow_challenge(ch4["prefix"], ch4["difficulty"])
        reg2 = client.post(
            "/api/v1/auth/register",
            json={
                "full_name": "Rohan Joshi",
                "email": "rohan.joshi@custom.edu",
                "password": "StrongPassword!123",
                "custom_college_name": "sahyadri college of engineering",
                "cc_code": "AIT-CC01",
                "challenge_token": ch4["challenge_token"],
                "pow_nonce": nonce4,
            },
        )
        assert reg2.status_code == 201, reg2.text
        assert reg2.json()["user"]["college_id"] == reg1_data["user"]["college_id"]

        # Replaying already-consumed otp_verification_token for the same email must fail
        ch5 = client.get("/api/auth/challenge").json()
        nonce5 = ChallengeService.solve_pow_challenge(ch5["prefix"], ch5["difficulty"])
        reg_replay = client.post(
            "/api/auth/register",
            json={
                "full_name": "Replay Attempt",
                "email": "newstudent@custom.edu",
                "password": "StrongPassword!123",
                "college_id": 1,
                "otp_verification_token": vtok,
                "challenge_token": ch5["challenge_token"],
                "pow_nonce": nonce5,
            },
        )
        assert reg_replay.status_code == 400
        assert reg_replay.json()["error"]["code"] == "OTP_TOKEN_ALREADY_USED"

        # Using token bound to another email fails target mismatch check
        ch6 = client.get("/api/auth/challenge").json()
        nonce6 = ChallengeService.solve_pow_challenge(ch6["prefix"], ch6["difficulty"])
        reg_mismatch = client.post(
            "/api/auth/register",
            json={
                "full_name": "Mismatch Attempt",
                "email": "other.email@custom.edu",
                "password": "StrongPassword!123",
                "college_id": 1,
                "otp_verification_token": vtok,
                "challenge_token": ch6["challenge_token"],
                "pow_nonce": nonce6,
            },
        )
        assert reg_mismatch.status_code == 400
        assert reg_mismatch.json()["error"]["code"] == "INVALID_OTP_TOKEN"

        # Verify custom college now appears in GET /api/auth/colleges and USER_REGISTERED logged
        colleges_after = client.get("/api/auth/colleges").json()["colleges"]
        custom_matches = [c for c in colleges_after if c["name"] == "Sahyadri College of Engineering"]
        assert len(custom_matches) == 1
        assert custom_matches[0]["is_custom"] is True

        with db.connection() as conn:
            audit_rows = conn.fetchall(
                "SELECT action, actor_role FROM audit_logs WHERE action = 'USER_REGISTERED'"
            )
            assert len(audit_rows) == 2
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 4. RBAC Escalation Rejection, Logout Session Revocation & Refresh Rotation
# ---------------------------------------------------------------------------
def test_rbac_escalation_logout_revocation_and_refresh_rotation(tmp_path: Path) -> None:
    client, _app, db, cfg, _otp = _build_brick3_app(tmp_path, disable_challenge=True)
    try:
        # 1. Student cannot escalate via register or call volunteer/admin routes
        reg = client.post(
            "/api/auth/register",
            json={
                "full_name": "Student One",
                "email": "student.rbac@ait.edu",
                "password": "Password123!",
                "college_id": 1,
                "role": "admin",
            },
        )
        assert reg.status_code == 201
        student_jwt = reg.json()["access_token"]
        assert decode_access_token(student_jwt, cfg)["role"] == "student"

        student_headers = {"Authorization": f"Bearer {student_jwt}"}
        assert client.get("/api/probe/student", headers=student_headers).status_code == 200
        vol_denied = client.get("/api/probe/volunteer", headers=student_headers)
        adm_denied = client.get("/api/probe/admin", headers=student_headers)
        assert vol_denied.status_code == 403 and vol_denied.json()["error"]["code"] == "FORBIDDEN"
        assert adm_denied.status_code == 403 and adm_denied.json()["error"]["code"] == "FORBIDDEN"

        # 2. Volunteer cannot access admin route
        vol_login = client.post(
            "/api/auth/login",
            json={"email": "volunteer1@envision.edu", "password": "Envision@2026"},
        )
        assert vol_login.status_code == 200
        vol_headers = {"Authorization": f"Bearer {vol_login.json()['access_token']}"}
        assert client.get("/api/probe/volunteer", headers=vol_headers).status_code == 200
        assert client.get("/api/probe/admin", headers=vol_headers).status_code == 403

        # 3. Forged alg=none JWT rejected
        header_none = base64.urlsafe_b64encode(b'{"alg":"none","typ":"JWT"}').rstrip(b"=").decode("ascii")
        payload_admin = (
            base64.urlsafe_b64encode(b'{"sub":"1","role":"admin","sid":"fake","jti":"fake","iat":1,"exp":9999999999}')
            .rstrip(b"=")
            .decode("ascii")
        )
        forged_jwt = f"{header_none}.{payload_admin}.sig"
        assert client.get("/api/probe/admin", headers={"Authorization": f"Bearer {forged_jwt}"}).status_code == 401

        # 4. Refresh rotation works and revokes old refresh token; replay revokes all sessions
        login_res = client.post(
            "/api/auth/login",
            json={"email": "aarav@ait.edu", "password": "Envision@2026"},
        )
        assert login_res.status_code == 200
        jwt_1 = login_res.json()["access_token"]
        refresh_1 = login_res.cookies.get("envision_refresh")
        assert refresh_1

        # Access /api/auth/me with jwt_1 succeeds
        assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {jwt_1}"}).status_code == 200

        # Refresh session -> rotates refresh cookie and issues fresh JWT
        refresh_res = client.post(
            "/api/auth/refresh",
            headers={"Cookie": f"envision_refresh={refresh_1}"},
        )
        assert refresh_res.status_code == 200
        jwt_2 = refresh_res.json()["access_token"]
        refresh_2 = refresh_res.cookies.get("envision_refresh")
        assert refresh_2 and refresh_2 != refresh_1

        # Previous JWT from rotated-out session is now rejected immediately
        old_me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {jwt_1}"})
        assert old_me.status_code == 401
        assert old_me.json()["error"]["code"] == "SESSION_REVOKED"

        # New JWT works
        assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {jwt_2}"}).status_code == 200

        # Logout revokes jwt_2 immediately, clears cookie, and writes SIGN_OUT audit log
        logout_res = client.post(
            "/api/v1/auth/logout",
            headers={
                "Authorization": f"Bearer {jwt_2}",
                "Cookie": f"envision_refresh={refresh_2}",
            },
        )
        assert logout_res.status_code == 200
        assert logout_res.json() == {"signed_out": True}

        after_logout = client.get("/api/auth/me", headers={"Authorization": f"Bearer {jwt_2}"})
        assert after_logout.status_code == 401
        assert after_logout.json()["error"]["code"] == "SESSION_REVOKED"

        # Replaying revoked refresh_2 fails with SESSION_REVOKED
        replay_refresh = client.post(
            "/api/auth/refresh",
            headers={"Cookie": f"envision_refresh={refresh_2}"},
        )
        assert replay_refresh.status_code == 401
        assert replay_refresh.json()["error"]["code"] == "SESSION_REVOKED"

        with db.connection() as conn:
            sign_out_logs = conn.fetchall("SELECT action FROM audit_logs WHERE action = 'SIGN_OUT'")
            assert len(sign_out_logs) >= 1
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 5. RFC 6238 TOTP Verification & Admin Login Gate
# ---------------------------------------------------------------------------
def test_rfc6238_totp_verification_and_login_gate(tmp_path: Path) -> None:
    # Verify RFC 6238 known test vector (SHA1, secret = "12345678901234567890", t = 59 -> 287082 mod 10^6 = 287082)
    rfc_secret = base64.b32encode(b"12345678901234567890").decode("ascii").rstrip("=")
    assert generate_totp_code(rfc_secret, for_time=59) == "287082"
    assert verify_totp(rfc_secret, "287082", for_time=59, window=1) is True
    assert verify_totp(rfc_secret, "287082", for_time=89, window=1) is True  # +1 step skew
    assert verify_totp(rfc_secret, "287082", for_time=150, window=1) is False  # expired outside window

    client, _app, db, _cfg, _otp = _build_brick3_app(tmp_path, disable_challenge=True)
    try:
        secret = generate_totp_secret()
        uri = totp_uri(secret, "admin@envision.edu")
        assert uri.startswith("otpauth://totp/")
        assert secret in uri

        with db.transaction() as conn:
            conn.execute(
                "UPDATE users SET totp_secret = ? WHERE email = ?",
                (secret, "admin@envision.edu"),
            )

        # Login without totp_code fails with 401 TOTP_REQUIRED
        no_totp = client.post(
            "/api/auth/login",
            json={"email": "admin@envision.edu", "password": "Envision@2026"},
        )
        assert no_totp.status_code == 401
        assert no_totp.json()["error"]["code"] == "TOTP_REQUIRED"

        # Login with wrong totp_code fails with 401 INVALID_TOTP
        bad_totp = client.post(
            "/api/auth/login",
            json={"email": "admin@envision.edu", "password": "Envision@2026", "totp_code": "000000"},
        )
        assert bad_totp.status_code == 401
        assert bad_totp.json()["error"]["code"] == "INVALID_TOTP"

        # Login with valid current RFC 6238 TOTP succeeds
        valid_code = generate_totp_code(secret)
        ok_totp = client.post(
            "/api/auth/login",
            json={"email": "admin@envision.edu", "password": "Envision@2026", "totp_code": valid_code},
        )
        assert ok_totp.status_code == 200
        body = ok_totp.json()
        assert body["user"]["role"] == "admin"
        assert body["user"]["has_totp"] is True

        admin_headers = {"Authorization": f"Bearer {body['access_token']}"}
        assert client.get("/api/probe/admin", headers=admin_headers).status_code == 200
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 6. Argon2id Rehash on Login & Audit Mode Read-Only Freeze
# ---------------------------------------------------------------------------
def test_argon2_rehash_on_login_and_audit_mode_freeze(tmp_path: Path) -> None:
    from argon2 import PasswordHasher, Type

    client, _app, db, _cfg, _otp = _build_brick3_app(tmp_path, disable_challenge=True)
    try:
        # Downgrade aarav's hash to lower-cost Argon2id so check_needs_rehash triggers on login
        low_cost_ph = PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1, type=Type.ID)
        old_hash = low_cost_ph.hash("Envision@2026")
        with db.transaction() as conn:
            conn.execute("UPDATE users SET password_hash = ? WHERE email = ?", (old_hash, "aarav@ait.edu"))

        res = client.post(
            "/api/auth/login",
            json={"email": "aarav@ait.edu", "password": "Envision@2026"},
        )
        assert res.status_code == 200
        with db.connection() as conn:
            row = conn.fetchone("SELECT password_hash FROM users WHERE email = ?", ("aarav@ait.edu",))
            assert row is not None and row["password_hash"] != old_hash

        # Enable audit mode read_only_freeze -> non-admin registration returns 423 AUDIT_MODE_ACTIVE
        with db.transaction() as conn:
            conn.execute(
                "UPDATE system_state SET value_json = ? WHERE key = ?",
                (json.dumps({"enabled": True, "read_only_freeze": True}), "audit_mode"),
            )

        frozen_reg = client.post(
            "/api/auth/register",
            json={
                "full_name": "Frozen User",
                "email": "frozen@ait.edu",
                "password": "Password123!",
                "college_id": 1,
            },
        )
        assert frozen_reg.status_code == 423
        assert frozen_reg.json()["error"]["code"] == "AUDIT_MODE_ACTIVE"

        # Admin login still succeeds during audit mode
        adm = client.post(
            "/api/auth/login",
            json={"email": "admin@envision.edu", "password": "Envision@2026"},
        )
        assert adm.status_code == 200
    finally:
        db.close()
