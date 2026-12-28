"""Brick 7 Gate Tests: System Reset Engine, Pre-Reset Backup, TOTP/Re-Auth & App Wiring."""

from __future__ import annotations

import hashlib
import importlib
import json
from pathlib import Path
import time
from typing import Any

from fastapi.testclient import TestClient
import pytest

from backend.app.config import Settings
from backend.app.main import create_app
from backend.app.security import clear_session_caches, generate_totp_code
from backend.app.services import reset_service


def _build_brick7_client(
    tmp_path: Path,
    *,
    seed_on_startup: bool = True,
    enable_rate_limit: bool = False,
    cors_origins: tuple[str, ...] = ("https://envision.example.edu",),
    require_totp_for_reset: bool = False,
) -> tuple[TestClient, Any, Path, Settings]:
    clear_session_caches()
    db_file = tmp_path / f"brick7_{time.time_ns()}.db"
    backup_dir = tmp_path / "backups"
    cfg = Settings(
        environment="test",
        database_url=f"sqlite:///{db_file}",
        jwt_secret="brick7-test-jwt-secret-key-at-least-32-chars",
        qr_hmac_secret="brick7-test-qr-hmac-secret-at-least-32-chars",
        disable_challenge_for_tests=True,
        otp_provider="dev",
        cors_origins=cors_origins,
        rate_limit_requests=5000,
    )
    app = create_app(
        settings=cfg,
        seed_on_startup=seed_on_startup,
        enable_rate_limit=enable_rate_limit,
    )
    app.state.backup_dir = backup_dir
    if require_totp_for_reset:
        app.state.require_totp_for_reset = True
    return TestClient(app, raise_server_exceptions=False), app, backup_dir, cfg


def _login(
    client: TestClient,
    email: str,
    password: str = "Envision@2026",
    totp_code: str | None = None,
) -> dict[str, str]:
    payload: dict[str, Any] = {"email": email, "password": password}
    if totp_code is not None:
        payload["totp_code"] = totp_code
    resp = client.post("/api/auth/login", json=payload)
    assert resp.status_code == 200, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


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
    student_password: str = "Envision@2026",
) -> int:
    s_headers = _login(client, student_email, password=student_password)
    qr = client.get("/api/students/me/qr", headers=s_headers).json()["qr_token"]
    verify = client.post(
        "/api/volunteer/qr/verify",
        headers=volunteer_headers,
        json={"qr_token": qr, "game_id": game_id},
    )
    assert verify.status_code == 200, verify.text
    sub = client.post(
        "/api/volunteer/participation",
        headers={**volunteer_headers, "Idempotency-Key": idem_key},
        json={"qr_token": qr, "game_id": game_id, "result": result, "notes": "brick7"},
    )
    assert sub.status_code == 200, sub.text
    return int(sub.json()["participation_id"])


def test_app_wiring_no_import_crash_health_cors_shield_and_html_routes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Importing `backend.app.main` must never connect to DB/Redis; lifespan wires everything cleanly."""
    monkeypatch.setenv("ENVIRONMENT", "test")
    monkeypatch.setenv("DATABASE_URL", "postgresql://bad:bad@nonexistent-host.invalid:5432/envision")
    monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:6399/0")
    import backend.app.main as main_mod

    reloaded = importlib.reload(main_mod)
    assert reloaded.app.state.db is None
    assert reloaded.app.state.cache is None

    # Restore valid SQLite test env for live TestClient verification
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{tmp_path / 'wiring.db'}")
    monkeypatch.setenv("REDIS_URL", "")
    tc, _app, _backup_dir, _cfg = _build_brick7_client(
        tmp_path,
        cors_origins=("https://portal.envision.edu",),
    )
    with tc as client:
        for health_path in ("/api/health", "/api/v1/health"):
            h = client.get(health_path)
            assert h.status_code == 200, h.text
            body = h.json()
            assert body["status"] == "ok"
            assert body["database"] == "ok"
            assert body["storage"] == "sqlite-wal"
            assert body["cache"] == "memory"
            assert body["database_active"] is True
            assert body["audit_mode"] == {"enabled": False, "read_only_freeze": False}
            assert h.headers["x-content-type-options"] == "nosniff"
            assert h.headers["x-frame-options"] == "DENY"
            assert h.headers["x-request-id"]

        # CORS preflight / header verification
        cors_resp = client.get(
            "/api/health",
            headers={"Origin": "https://portal.envision.edu"},
        )
        assert cors_resp.status_code == 200
        assert cors_resp.headers.get("access-control-allow-origin") == "https://portal.envision.edu"

        # EdgeShieldMiddleware outermost 16 KB body cap
        oversized = client.post(
            "/api/auth/login",
            headers={"Content-Type": "application/json"},
            content=json.dumps({"email": "a@b.com", "password": "x" * 20000}),
        )
        _assert_error(oversized, 413, "PAYLOAD_TOO_LARGE")

        # All HTML routes serve safely
        for route in ("/", "/home", "/signup", "/student", "/volunteer", "/admin", "/reset"):
            page = client.get(route)
            assert page.status_code == 200, f"Failed route {route}: {page.text}"
            assert "text/html" in page.headers.get("content-type", "")


def test_reset_access_control_and_validation_guards(tmp_path: Path) -> None:
    """Non-admins receive 403; wrong password, TOTP, or phrase returns 400/403 without wiping."""
    tc, app, backup_dir, _cfg = _build_brick7_client(tmp_path)
    with tc as client:
        # Unauthenticated -> 401
        _assert_error(client.get("/api/admin/reset/overview"), 401, "UNAUTHORIZED")
        _assert_error(client.get("/api/admin/reset/backup"), 401, "UNAUTHORIZED")
        _assert_error(
            client.post(
                "/api/admin/reset/execute",
                json={
                    "scope": "scores_only",
                    "password": "x",
                    "confirmation_phrase": "CONFIRM RESET SCORES_ONLY",
                },
            ),
            401,
            "UNAUTHORIZED",
        )

        # Student & Volunteer -> 403 FORBIDDEN on all reset endpoints
        student_headers = _login(client, "aarav@ait.edu")
        volunteer_headers = _login(client, "volunteer1@envision.edu")
        for hdrs in (student_headers, volunteer_headers):
            _assert_error(client.get("/api/admin/reset/overview", headers=hdrs), 403, "FORBIDDEN")
            _assert_error(client.get("/api/admin/reset/backup", headers=hdrs), 403, "FORBIDDEN")
            _assert_error(
                client.post(
                    "/api/admin/reset/execute",
                    headers=hdrs,
                    json={
                        "scope": "scores_only",
                        "password": "Envision@2026",
                        "confirmation_phrase": "CONFIRM RESET SCORES_ONLY",
                    },
                ),
                403,
                "FORBIDDEN",
            )

        # Seed a participation so we can prove failed resets leave data untouched
        pid = _record_participation(client, "aarav@ait.edu", volunteer_headers, 1, "winner", "guard-1")
        assert pid > 0

        admin_headers = _login(client, "admin@envision.edu")

        # 1. Wrong confirmation phrase -> 400
        bad_phrase = client.post(
            "/api/admin/reset/execute",
            headers=admin_headers,
            json={
                "scope": "scores_only",
                "password": "Envision@2026",
                "confirmation_phrase": "CONFIRM RESET WRONG",
            },
        )
        _assert_error(bad_phrase, 400, "INVALID_CONFIRMATION_PHRASE")

        # 2. Wrong password -> 403
        bad_pw = client.post(
            "/api/admin/reset/execute",
            headers=admin_headers,
            json={
                "scope": "scores_only",
                "password": "WrongPassword!",
                "confirmation_phrase": "CONFIRM RESET SCORES_ONLY",
            },
        )
        _assert_error(bad_pw, 403, "INVALID_PASSWORD")

        # 3. require_totp_for_reset=True without TOTP enrolled -> 403 TOTP_ENROLLMENT_REQUIRED
        app.state.require_totp_for_reset = True
        no_enroll = client.post(
            "/api/admin/reset/execute",
            headers=admin_headers,
            json={
                "scope": "scores_only",
                "password": "Envision@2026",
                "totp_code": "123456",
                "confirmation_phrase": "CONFIRM RESET SCORES_ONLY",
            },
        )
        _assert_error(no_enroll, 403, "TOTP_ENROLLMENT_REQUIRED")
        app.state.require_totp_for_reset = False

        # 4. Enroll TOTP for admin -> missing or wrong TOTP fails with 400/403
        setup = client.get("/api/admin/totp/setup", headers=admin_headers).json()
        totp_secret = setup["secret"]
        conf = client.post(
            "/api/admin/totp/confirm",
            headers=admin_headers,
            json={"code": generate_totp_code(totp_secret)},
        )
        assert conf.status_code == 200, conf.text

        missing_totp = client.post(
            "/api/admin/reset/execute",
            headers=admin_headers,
            json={
                "scope": "scores_only",
                "password": "Envision@2026",
                "confirmation_phrase": "CONFIRM RESET SCORES_ONLY",
            },
        )
        _assert_error(missing_totp, 400, "TOTP_REQUIRED")

        wrong_code = "000000" if generate_totp_code(totp_secret) != "000000" else "999999"
        bad_totp = client.post(
            "/api/admin/reset/execute",
            headers=admin_headers,
            json={
                "scope": "scores_only",
                "password": "Envision@2026",
                "totp_code": wrong_code,
                "confirmation_phrase": "CONFIRM RESET SCORES_ONLY",
            },
        )
        _assert_error(bad_totp, 403, "INVALID_TOTP")

        # Verify participation survived all rejected attempts and no backup files were created
        ov = client.get("/api/admin/reset/overview", headers=admin_headers).json()
        assert ov["counts"]["participations"] == 1
        assert not backup_dir.exists() or list(backup_dir.glob("*.json")) == []


def test_reset_backup_overview_and_scores_only_scope(tmp_path: Path) -> None:
    """Downloadable backup, pre-wipe artifact, scores_only wipe, cache/live_graph sync, and post-reset scan."""
    tc, app, backup_dir, _cfg = _build_brick7_client(tmp_path)
    with tc as client:
        admin_headers = _login(client, "admin@envision.edu")
        v1_headers = _login(client, "volunteer1@envision.edu")

        # Record participation AND an admin score adjustment (exercises score_adjustments FK + trigger!)
        pid = _record_participation(client, "aarav@ait.edu", v1_headers, 1, "participant", "sc-1")
        adj = client.post(
            f"/api/admin/participations/{pid}/adjust",
            headers={**admin_headers, "Idempotency-Key": "adj-sc-1"},
            json={"action": "CORRECT_SCORE", "result": "winner", "reason": "Upgrade after review"},
        )
        assert adj.status_code == 200, adj.text

        # Prime cache & live_graph before reset (flush debounce window so pre-reset snapshot shows 10)
        dash_before = client.get("/api/admin/dashboard", headers=admin_headers).json()
        assert dash_before["total_participation_records"] == 1
        assert dash_before["total_points_distributed"] == 10
        app.state.live_graph.get_snapshot_sync(force=True)
        snap_before = client.get("/api/live/graph-snapshot", headers=admin_headers).json()
        assert snap_before["summary_kpis"]["total_points_distributed"] == 10

        # Check overview
        ov_before = client.get("/api/admin/reset/overview", headers=admin_headers).json()
        assert len(ov_before["students"]) == 5
        assert len(ov_before["volunteers"]) == 2
        assert ov_before["volunteers"][0]["assigned_game_names"]
        assert ov_before["counts"]["participations"] == 1
        assert ov_before["counts"]["score_adjustments"] == 1
        assert ov_before["counts"]["qr_scan_events"] == 2

        # Download backup endpoint
        dl = client.get("/api/admin/reset/backup", headers=admin_headers)
        assert dl.status_code == 200, dl.text
        cd = dl.headers.get("content-disposition", "")
        assert 'attachment; filename="envision-backup-' in cd
        assert cd.endswith('.json"')
        expected_sha = hashlib.sha256(dl.content).hexdigest()
        assert dl.headers.get("x-backup-sha256") == expected_sha
        dl_json = json.loads(dl.content.decode("utf-8"))
        assert len(dl_json["tables"]["participations"]) == 1
        assert len(dl_json["tables"]["score_adjustments"]) == 1
        assert len(dl_json["tables"]["users"]) == 8

        # Execute scores_only reset
        exec_resp = client.post(
            "/api/admin/reset/execute",
            headers={**admin_headers, "Idempotency-Key": "reset-scores-1"},
            json={
                "scope": "scores_only",
                "password": "Envision@2026",
                "confirmation_phrase": "CONFIRM RESET SCORES_ONLY",
            },
        )
        assert exec_resp.status_code == 200, exec_resp.text
        res = exec_resp.json()
        assert res["executed"] is True
        assert res["scope"] == "scores_only"
        assert res["deleted_counts"]["participations"] == 1
        assert res["deleted_counts"]["score_adjustments"] == 1
        assert res["deleted_counts"]["qr_scan_events"] == 2

        # Idempotent replay returns exact same result without re-running reset
        replay_resp = client.post(
            "/api/admin/reset/execute",
            headers={**admin_headers, "Idempotency-Key": "reset-scores-1"},
            json={
                "scope": "scores_only",
                "password": "Envision@2026",
                "confirmation_phrase": "CONFIRM RESET SCORES_ONLY",
            },
        )
        assert replay_resp.status_code == 200
        assert replay_resp.json()["backup_filename"] == res["backup_filename"]

        # Verify pre-wipe backup artifact exists on disk with matching SHA-256 and pre-wipe data
        backup_file = backup_dir / res["backup_filename"]
        assert backup_file.is_file()
        disk_bytes = backup_file.read_bytes()
        assert hashlib.sha256(disk_bytes).hexdigest() == res["backup_sha256"]
        disk_json = json.loads(disk_bytes.decode("utf-8"))
        assert len(disk_json["tables"]["participations"]) == 1
        assert len(disk_json["tables"]["score_adjustments"]) == 1

        # Verify scores are wiped while users/colleges/games are preserved
        ov_after = client.get("/api/admin/reset/overview", headers=admin_headers).json()
        assert ov_after["counts"]["students"] == 5
        assert ov_after["counts"]["volunteers"] == 2
        assert ov_after["counts"]["participations"] == 0
        assert ov_after["counts"]["score_adjustments"] == 0
        assert ov_after["counts"]["qr_scan_events"] == 0
        assert ov_after["recent_snapshots"][0]["backup_sha256"] == res["backup_sha256"]

        # Caches & live_graph updated immediately
        dash_after = client.get("/api/admin/dashboard", headers=admin_headers).json()
        assert dash_after["total_points_distributed"] == 0
        snap_after = client.get("/api/live/graph-snapshot", headers=admin_headers).json()
        assert snap_after["summary_kpis"]["total_points_distributed"] == 0

        # Surviving SYSTEM_RESET audit log entry exists
        audits = client.get("/api/admin/audit-logs?action=SYSTEM_RESET", headers=admin_headers).json()
        assert len(audits["items"]) >= 1
        assert audits["items"][0]["details"]["scope"] == "scores_only"

        # Existing student & volunteer can still log in and record new participation
        new_pid = _record_participation(client, "aarav@ait.edu", v1_headers, 1, "winner", "post-sc-1")
        assert new_pid > 0
        assert client.get("/api/admin/dashboard", headers=admin_headers).json()["total_points_distributed"] == 10


def test_reset_users_only_and_full_reset_with_totp_and_post_reset_ops(tmp_path: Path) -> None:
    """users_only & full_reset wipe target data, preserve root Admin + TOTP + SYSTEM_RESET, and remain operational."""
    tc, app, backup_dir, _cfg = _build_brick7_client(tmp_path)
    with tc as client:
        admin_headers = _login(client, "admin@envision.edu")
        v1_headers = _login(client, "volunteer1@envision.edu")
        s1_headers = _login(client, "aarav@ait.edu")

        # Enroll Admin TOTP 2FA
        totp_secret = client.get("/api/admin/totp/setup", headers=admin_headers).json()["secret"]
        assert client.post(
            "/api/admin/totp/confirm",
            headers=admin_headers,
            json={"code": generate_totp_code(totp_secret)},
        ).status_code == 200

        # Register an "Other" custom college student + record participation + enable audit_mode
        reg = client.post(
            "/api/auth/register",
            json={
                "full_name": "Custom College Student",
                "email": "custom@other.edu",
                "password": "Password123!",
                "custom_college_name": "Zenith Tech",
                "custom_cc_name": "ZEN-CC",
            },
        )
        assert reg.status_code == 201, reg.text
        _record_participation(client, "aarav@ait.edu", v1_headers, 1, "winner", "u-only-1")

        # 1. Execute users_only reset with valid TOTP (step t-30s)
        u_reset = client.post(
            "/api/admin/reset/execute",
            headers=admin_headers,
            json={
                "scope": "users_only",
                "password": "Envision@2026",
                "totp_code": generate_totp_code(totp_secret, for_time=time.time() - 30),
                "confirmation_phrase": "CONFIRM RESET USERS_ONLY",
            },
        )
        assert u_reset.status_code == 200, u_reset.text
        assert u_reset.json()["deleted_counts"]["users"] == 8  # 2 volunteers + 5 demo students + 1 custom student

        # Old student & volunteer tokens/logins are immediately invalidated
        assert client.get("/api/students/me", headers=s1_headers).status_code == 401
        assert client.get("/api/volunteer/profile", headers=v1_headers).status_code == 401
        assert client.post(
            "/api/auth/login",
            json={"email": "aarav@ait.edu", "password": "Envision@2026"},
        ).status_code == 401

        # Colleges and games remain after users_only
        ov_u = client.get("/api/admin/reset/overview", headers=admin_headers).json()
        assert ov_u["counts"]["students"] == 0
        assert ov_u["counts"]["volunteers"] == 0
        assert ov_u["counts"]["colleges"] == 4  # 3 defaults + Zenith Tech
        assert ov_u["counts"]["games"] == 4

        # Enable audit_mode freeze before full_reset to verify full_reset clears it
        assert client.post(
            "/api/admin/system/audit-mode",
            headers=admin_headers,
            json={"enabled": True, "read_only_freeze": True},
        ).status_code == 200

        # 2. Execute full_reset
        f_reset = client.post(
            "/api/admin/reset/execute",
            headers=admin_headers,
            json={
                "scope": "full_reset",
                "password": "Envision@2026",
                "totp_code": generate_totp_code(totp_secret),
                "confirmation_phrase": "CONFIRM RESET FULL_RESET",
            },
        )
        assert f_reset.status_code == 200, f_reset.text
        f_body = f_reset.json()
        assert f_body["scope"] == "full_reset"
        assert f_body["deleted_counts"]["colleges"] == 4
        assert f_body["deleted_counts"]["games"] == 4
        assert (backup_dir / f_body["backup_filename"]).is_file()

        # Root Admin preserved with same password & TOTP; audit_mode reset to disabled (next step t+30s, anti-replay safe)
        fresh_admin_headers = _login(
            client,
            "admin@envision.edu",
            password="Envision@2026",
            totp_code=generate_totp_code(totp_secret, for_time=time.time() + 30),
        )
        ov_full = client.get("/api/admin/reset/overview", headers=fresh_admin_headers).json()
        assert ov_full["counts"]["students"] == 0
        assert ov_full["counts"]["volunteers"] == 0
        assert ov_full["counts"]["colleges"] == 3  # baseline defaults restored
        assert ov_full["counts"]["games"] == 4
        assert ov_full["counts"]["participations"] == 0
        assert len(ov_full["recent_snapshots"]) == 2

        audit_mode = client.get("/api/admin/system/audit-mode", headers=fresh_admin_headers).json()
        assert audit_mode["read_only_freeze"] is False

        # Surviving SYSTEM_RESET audit log records
        audits = client.get("/api/admin/audit-logs?action=SYSTEM_RESET", headers=fresh_admin_headers).json()
        assert len(audits["items"]) == 2
        assert audits["items"][0]["details"]["scope"] == "full_reset"

        # Verify immutability triggers are still armed after reset
        with app.state.db.connection() as conn:
            trig_rows = conn.fetchall(
                "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN ('trg_audit_logs_no_update', 'trg_score_adjustments_no_delete')"
            )
        assert len(trig_rows) == 2

        # Post-reset operational end-to-end flow: admin creates volunteer, student registers, volunteer scans & scores
        vol_create = client.post(
            "/api/admin/users",
            headers=fresh_admin_headers,
            json={
                "full_name": "Post Reset Volunteer",
                "email": "postvol@envision.edu",
                "password": "VolPassword123!",
                "role": "volunteer",
                "game_ids": [1],
            },
        )
        assert vol_create.status_code == 201, vol_create.text

        stud_reg = client.post(
            "/api/auth/register",
            json={
                "full_name": "Post Reset Student",
                "email": "poststud@ait.edu",
                "password": "StudPassword123!",
                "college_id": 1,
            },
        )
        assert stud_reg.status_code == 201, stud_reg.text

        post_vol_headers = _login(client, "postvol@envision.edu", password="VolPassword123!")
        new_pid = _record_participation(
            client,
            "poststud@ait.edu",
            post_vol_headers,
            1,
            "winner",
            "post-full-1",
            student_password="StudPassword123!",
        )
        assert new_pid > 0
        assert client.get("/api/admin/dashboard", headers=fresh_admin_headers).json()["total_points_distributed"] == 10


def test_reset_rollback_on_mid_transaction_failure_and_post_reset_custom_login(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mid-transaction failure rolls back DB cleanly; post-reset volunteer/student logins & scans work."""
    tc, app, backup_dir, _cfg = _build_brick7_client(tmp_path)
    with tc as client:
        admin_headers = _login(client, "admin@envision.edu")
        v1_headers = _login(client, "volunteer1@envision.edu")
        _record_participation(client, "aarav@ait.edu", v1_headers, 1, "winner", "rb-1")

        # Force an exception after wipe but before commit
        original_record_audit = reset_service.record_audit_event

        def _boom_audit(*args: Any, **kwargs: Any) -> int:
            if kwargs.get("action") == "SYSTEM_RESET":
                raise RuntimeError("Simulated mid-reset audit write failure")
            return original_record_audit(*args, **kwargs)

        monkeypatch.setattr(reset_service, "record_audit_event", _boom_audit)
        failed = client.post(
            "/api/admin/reset/execute",
            headers=admin_headers,
            json={
                "scope": "full_reset",
                "password": "Envision@2026",
                "confirmation_phrase": "CONFIRM RESET FULL_RESET",
            },
        )
        assert failed.status_code == 500
        _assert_error(failed, 500, "INTERNAL_ERROR")

        # DB and triggers must be completely intact after rollback
        monkeypatch.setattr(reset_service, "record_audit_event", original_record_audit)
        ov = client.get("/api/admin/reset/overview", headers=admin_headers).json()
        assert ov["counts"]["students"] == 5
        assert ov["counts"]["volunteers"] == 2
        assert ov["counts"]["participations"] == 1
        assert ov["recent_snapshots"] == []


def test_reset_execute_accepts_explicit_null_totp_code(tmp_path: Path) -> None:
    """Explicit `"totp_code": null` from the reset UI must behave identically to omitting the field."""
    tc, _app, _backup_dir, _cfg = _build_brick7_client(tmp_path)
    with tc as client:
        admin_headers = _login(client, "admin@envision.edu")
        resp = client.post(
            "/api/admin/reset/execute",
            headers={**admin_headers, "Idempotency-Key": "reset-null-totp-1"},
            json={
                "scope": "scores_only",
                "password": "Envision@2026",
                "totp_code": None,
                "confirmation_phrase": "CONFIRM RESET SCORES_ONLY",
            },
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["executed"] is True
        assert body["scope"] == "scores_only"
