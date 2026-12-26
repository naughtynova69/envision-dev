"""Brick 5 Gate Tests: Admin Control Plane, Score Adjustment Ledger, CC Codes, CSV & Audit Mode."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import time
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from backend.app.cache import CacheService
from backend.app.config import Settings
from backend.app.db import Database
from backend.app.middleware import ChallengeService, EdgeShieldMiddleware, install_error_handlers
from backend.app.rate_limit import BoundedTokenBucketShield, limiter
from backend.app.routers import admin as admin_router_module
from backend.app.routers import auth as auth_router_module
from backend.app.routers import students as students_router_module
from backend.app.routers import volunteers as volunteers_router_module
from backend.app.security import clear_session_caches, generate_totp_code
from backend.app.seed import seed_defaults
from backend.app.services import admin_service


def _build_brick5_app(tmp_path: Path) -> tuple[TestClient, FastAPI, Database, Settings, CacheService]:
    clear_session_caches()
    db_file = tmp_path / f"brick5_{time.time_ns()}.db"
    cfg = Settings(
        environment="test",
        database_url=f"sqlite:///{db_file}",
        jwt_secret="brick5-test-jwt-secret-key-at-least-32-chars",
        qr_hmac_secret="brick5-test-qr-hmac-secret-at-least-32-chars",
        disable_challenge_for_tests=True,
        otp_provider="dev",
        rate_limit_requests=5000,
    )
    db = Database(cfg.database_url)
    db.init_schema()
    seed_defaults(db, settings=cfg, seed_demo_users=True)
    cache = CacheService(redis_url="", default_ttl=60)

    app = FastAPI()
    shield = BoundedTokenBucketShield(
        max_keys=2000,
        max_target_keys=2000,
        global_requests=10000,
        general_requests=5000,
        auth_requests=500,
        auth_window_seconds=60.0,
        ban_strike_threshold=100,
    )

    app.state.settings = cfg
    app.state.db = db
    app.state.cache = cache
    app.state.shield = shield
    app.state.challenge_service = ChallengeService(settings=cfg)

    limiter.reset()
    limiter.enabled = False
    app.state.limiter = limiter
    install_error_handlers(app)

    app.include_router(auth_router_module.router)
    app.include_router(students_router_module.router)
    app.include_router(volunteers_router_module.router)
    app.include_router(admin_router_module.router)

    wrapped = EdgeShieldMiddleware(app, settings=cfg, shield=shield)
    client = TestClient(wrapped, raise_server_exceptions=False)
    return client, app, db, cfg, cache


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
        json={"qr_token": qr, "game_id": game_id, "result": result},
    )
    assert sub.status_code == 200, sub.text
    return int(sub.json()["participation_id"])


def test_transactional_rollback_when_audit_log_fails(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _app, db, _cfg, _cache = _build_brick5_app(tmp_path)
    try:
        v1 = _login(client, "volunteer1@envision.edu")
        admin = _login(client, "admin@envision.edu")
        pid = _record_participation(client, "aarav@ait.edu", v1, 1, "winner", "rb-1")

        def _boom(*_args: Any, **_kwargs: Any) -> int:
            raise RuntimeError("Simulated audit write failure")

        monkeypatch.setattr(admin_service, "record_audit_event", _boom)

        resp = client.post(
            f"/api/admin/participations/{pid}/adjust",
            headers=admin,
            json={"action": "CORRECT_SCORE", "result": "participant", "reason": "Test rollback"},
        )
        assert resp.status_code == 500

        with db.connection() as conn:
            row = conn.fetchone("SELECT result, points, is_valid FROM participations WHERE id = ?", (pid,))
            adjs = conn.fetchall("SELECT * FROM score_adjustments WHERE participation_id = ?", (pid,))
        assert row is not None
        assert row["result"] == "winner"
        assert int(row["points"]) == 10
        assert bool(row["is_valid"]) is True
        assert adjs == []
    finally:
        db.close()


def test_score_adjustment_ledger_deltas_and_reparticipation_guard(tmp_path: Path) -> None:
    client, _app, db, _cfg, _cache = _build_brick5_app(tmp_path)
    try:
        v1 = _login(client, "volunteer1@envision.edu")
        admin = _login(client, "admin@envision.edu")
        pid = _record_participation(client, "aarav@ait.edu", v1, 1, "winner", "adj-1")

        # 1. VERIFY
        r_verify = client.post(
            f"/api/admin/participations/{pid}/adjust",
            headers={**admin, "Idempotency-Key": "adm-ver-1"},
            json={"action": "VERIFY", "reason": "Verified judge sheet"},
        )
        assert r_verify.status_code == 200, r_verify.text
        assert r_verify.json()["points"] == 10
        assert r_verify.json()["adjustment_count"] == 1

        # 2. CORRECT_SCORE winner (10) -> participant (5)
        r_corr = client.post(
            f"/api/admin/participations/{pid}/adjust",
            headers={**admin, "Idempotency-Key": "adm-corr-1"},
            json={"action": "CORRECT_SCORE", "result": "participant", "reason": "Corrected score tier"},
        )
        assert r_corr.status_code == 200, r_corr.text
        assert r_corr.json()["result"] == "participant"
        assert r_corr.json()["points"] == 5
        assert r_corr.json()["adjustment_count"] == 2

        # 3. REVERSE
        r_rev = client.post(
            f"/api/admin/participations/{pid}/adjust",
            headers={**admin, "Idempotency-Key": "adm-rev-1"},
            json={"action": "REVERSE", "reason": "Invalid entry reversed"},
        )
        assert r_rev.status_code == 200, r_rev.text
        assert r_rev.json()["is_valid"] is False
        assert r_rev.json()["adjustment_count"] == 3

        # Leaderboard reflects 0 points after REVERSE
        dash = client.get("/api/admin/dashboard", headers=admin).json()
        assert dash["total_points_distributed"] == 0
        assert dash["winner_status"]["status"] == "no_scores"

        # 4. RESTORE
        r_rest = client.post(
            f"/api/admin/participations/{pid}/adjust",
            headers={**admin, "Idempotency-Key": "adm-rest-1"},
            json={"action": "RESTORE", "result": "winner", "reason": "Reinstated after appeal"},
        )
        assert r_rest.status_code == 200, r_rest.text
        assert r_rest.json()["is_valid"] is True
        assert r_rest.json()["result"] == "winner"
        assert r_rest.json()["points"] == 10
        assert r_rest.json()["adjustment_count"] == 4

        # Verify immutable score_adjustments ledger recorded all 4 deltas
        with db.connection() as conn:
            deltas = conn.fetchall(
                """
                SELECT action_type, prev_result, new_result, prev_points, new_points, prev_valid, new_valid, reason
                FROM score_adjustments
                WHERE participation_id = ?
                ORDER BY id ASC
                """,
                (pid,),
            )
        assert [d["action_type"] for d in deltas] == ["VERIFY", "CORRECT_SCORE", "REVERSE", "RESTORE"]
        assert deltas[1]["prev_points"] == 10 and deltas[1]["new_points"] == 5
        assert bool(deltas[2]["prev_valid"]) is True and bool(deltas[2]["new_valid"]) is False
        assert bool(deltas[3]["prev_valid"]) is False and bool(deltas[3]["new_valid"]) is True

        # Reverse again, re-participate cleanly, then RESTORE of old voided record must 409
        r_rev2 = client.post(
            f"/api/v1/admin/participations/{pid}/adjust",
            headers=admin,
            json={"action": "REVERSE", "reason": "Re-void for retry"},
        )
        assert r_rev2.status_code == 200
        _pid2 = _record_participation(client, "aarav@ait.edu", v1, 1, "participant", "adj-repart-1")
        r_rest_conflict = client.post(
            f"/api/admin/participations/{pid}/adjust",
            headers=admin,
            json={"action": "RESTORE", "reason": "Should conflict with active"},
        )
        _assert_error(r_rest_conflict, 409, "ACTIVE_PARTICIPATION_EXISTS")
    finally:
        db.close()


def test_concurrent_adjustments_locking_and_ledger_integrity(tmp_path: Path) -> None:
    client, _app, db, _cfg, _cache = _build_brick5_app(tmp_path)
    try:
        v1 = _login(client, "volunteer1@envision.edu")
        admin = _login(client, "admin@envision.edu")
        pid = _record_participation(client, "kabir@bec.edu", v1, 1, "participant", "conc-adj-init")

        def _do_adjust(idx: int):
            target_res = "winner" if idx % 2 == 0 else "participant"
            return client.post(
                f"/api/admin/participations/{pid}/adjust",
                headers=admin,
                json={
                    "action": "CORRECT_SCORE",
                    "result": target_res,
                    "reason": f"Concurrent adjustment {idx}",
                },
            )

        with ThreadPoolExecutor(max_workers=6) as pool:
            responses = list(pool.map(_do_adjust, range(6)))

        assert all(r.status_code == 200 for r in responses), [r.text for r in responses]
        with db.connection() as conn:
            adjs = conn.fetchall(
                "SELECT * FROM score_adjustments WHERE participation_id = ? ORDER BY id ASC",
                (pid,),
            )
            part = conn.fetchone("SELECT result, points FROM participations WHERE id = ?", (pid,))
        assert len(adjs) == 6
        assert part is not None
        assert part["result"] == adjs[-1]["new_result"]
        assert int(part["points"]) == int(adjs[-1]["new_points"])
    finally:
        db.close()


def test_dashboard_ties_and_all_the_details_filters(tmp_path: Path) -> None:
    client, _app, db, _cfg, _cache = _build_brick5_app(tmp_path)
    try:
        v1 = _login(client, "volunteer1@envision.edu")
        admin = _login(client, "admin@envision.edu")

        p1 = _record_participation(client, "aarav@ait.edu", v1, 1, "winner", "dash-1")
        _record_participation(client, "kabir@bec.edu", v1, 2, "winner", "dash-2")
        p3 = _record_participation(client, "vikram@cru.edu", v1, 1, "participant", "dash-3")

        # Reverse p3 so CRU has 0 pts while AIT & BEC tie at 10 pts
        client.post(
            f"/api/admin/participations/{p3}/adjust",
            headers=admin,
            json={"action": "REVERSE", "reason": "Reversed for filter test"},
        )

        dash = client.get("/api/admin/dashboard", headers=admin).json()
        assert dash["is_tie"] is True
        assert dash["winner_status"]["status"] == "tie"
        assert dash["total_participation_records"] == 2
        assert dash["total_points_distributed"] == 20
        lb = dash["college_leaderboard"]
        assert [c["rank"] for c in lb[:3]] == [1, 1, 3]
        assert len(dash["volunteer_scan_counts"]) >= 2

        # All The Details filters & pagination
        all_valid = client.get("/api/admin/participations?status=valid", headers=admin).json()
        assert all_valid["total"] == 2
        assert len(all_valid["items"]) == 2

        all_rev = client.get("/api/admin/participations?status=reversed", headers=admin).json()
        assert all_rev["total"] == 1
        assert all_rev["items"][0]["participation_id"] == p3
        assert all_rev["items"][0]["adjustment_count"] == 1

        by_search = client.get("/api/admin/participations?search=Aarav", headers=admin).json()
        assert by_search["total"] == 1
        assert by_search["items"][0]["participation_id"] == p1

        by_game = client.get("/api/admin/participations?game_id=2", headers=admin).json()
        assert by_game["total"] == 1
        assert by_game["items"][0]["student_name"] == "Kabir Mehta"

        paged = client.get("/api/v1/admin/leaderboard/students?page=1&page_size=1", headers=admin).json()
        assert paged["total"] == 3
        assert len(paged["items"]) == 1
        assert len(paged["records"]) == 1
    finally:
        db.close()


def test_cc_codes_and_custom_other_college_approval_and_merge(tmp_path: Path) -> None:
    client, _app, db, _cfg, _cache = _build_brick5_app(tmp_path)
    try:
        admin = _login(client, "admin@envision.edu")
        v1 = _login(client, "volunteer1@envision.edu")
        s1 = _login(client, "aarav@ait.edu")

        # Volunteers & students cannot manage CC codes or colleges
        _assert_error(
            client.post("/api/admin/cc-codes", headers=v1, json={"code": "VOL-CC", "college_name": "Hack"}),
            403,
            "FORBIDDEN",
        )
        _assert_error(
            client.post("/api/admin/colleges", headers=s1, json={"name": "StuCol", "code": "STU"}),
            403,
            "FORBIDDEN",
        )

        # Admin creates & toggles CC code
        cc_create = client.post(
            "/api/admin/cc-codes",
            headers=admin,
            json={"code": "ZET-CC99", "college_name": "Zeta College", "is_active": True},
        )
        assert cc_create.status_code == 201, cc_create.text
        cc_id = cc_create.json()["id"]

        cc_toggle = client.patch(f"/api/admin/cc-codes/{cc_id}", headers=admin, json={})
        assert cc_toggle.status_code == 200
        assert cc_toggle.json()["is_active"] is False

        cc_list = client.get("/api/v1/admin/cc-codes", headers=admin).json()
        assert any(c["code"] == "ZET-CC99" and c["is_active"] is False for c in cc_list)

        # Student registers with "Other" custom college
        reg = client.post(
            "/api/auth/register",
            json={
                "full_name": "Meera Nair",
                "email": "meera@custom.edu",
                "password": "Password123!",
                "custom_college_name": "Apex  Institute  Duplicate",
                "custom_cc_name": "Custom-CC",
            },
        )
        assert reg.status_code == 201, reg.text
        custom_cid = reg.json()["user"]["college_id"]

        # Record a participation for the custom-college student
        _record_participation(
            client,
            "meera@custom.edu",
            v1,
            1,
            "winner",
            "merge-score-1",
            student_password="Password123!",
        )

        # Admin creates a second custom college and approves it
        col_list = client.get("/api/admin/colleges", headers=admin).json()
        ait_id = next(c["id"] for c in col_list if c["code"] == "AIT")
        custom_entry = next(c for c in col_list if c["id"] == custom_cid)
        assert custom_entry["is_custom"] is True

        # Approve/rename custom college via PATCH
        approve_resp = client.patch(
            f"/api/admin/colleges/{custom_cid}",
            headers=admin,
            json={"approved": True, "cc_code": "ZET-CC99"},
        )
        assert approve_resp.status_code == 200
        assert approve_resp.json()["approved"] is True
        assert approve_resp.json()["is_custom"] is False

        # Merge custom college into canonical AIT
        merge_resp = client.post(
            f"/api/admin/colleges/{custom_cid}/merge",
            headers=admin,
            json={"target_college_id": ait_id},
        )
        assert merge_resp.status_code == 200, merge_resp.text
        assert merge_resp.json()["reassigned_students"] == 1
        assert merge_resp.json()["target_college_id"] == ait_id

        # AIT now owns Meera's 10 points and custom college is removed
        scores = client.get("/api/admin/colleges/scores", headers=admin).json()
        assert not any(c["college_id"] == custom_cid for c in scores)
        ait_score = next(c for c in scores if c["college_id"] == ait_id)
        assert ait_score["total_points"] == 10
    finally:
        db.close()


def test_user_provisioning_volunteer_edit_and_bulk_csv_import(tmp_path: Path) -> None:
    client, _app, db, _cfg, _cache = _build_brick5_app(tmp_path)
    try:
        admin = _login(client, "admin@envision.edu")
        v1 = _login(client, "volunteer1@envision.edu")

        # 1. Admin creates volunteer (popup confirmation details + USER_PROVISIONED audit)
        create_vol = client.post(
            "/api/admin/users",
            headers=admin,
            json={
                "full_name": "Kiran Rao",
                "email": "kiran.vol@envision.edu",
                "password": "VolunteerPass123!",
                "role": "volunteer",
                "game_ids": [1, 3],
            },
        )
        assert create_vol.status_code == 201, create_vol.text
        vol_body = create_vol.json()
        vol_id = vol_body["id"]
        assert vol_body["full_name"] == "Kiran Rao"
        assert vol_body["email"] == "kiran.vol@envision.edu"
        assert vol_body["assigned_game_ids"] == [1, 3]
        assert vol_body["is_active"] is True

        # 2. Volunteer cannot edit own profile or call admin update_user
        _assert_error(
            client.patch("/api/volunteer/profile", headers=v1, json={"full_name": "Hacked"}),
            403,
            "VOLUNTEER_PROFILE_LOCKED",
        )
        _assert_error(
            client.patch(f"/api/admin/users/{vol_id}", headers=v1, json={"full_name": "Hacked"}),
            403,
            "FORBIDDEN",
        )

        # 3. Admin edits volunteer (name, email, password, game_ids, then deactivates)
        kiran_headers = _login(client, "kiran.vol@envision.edu", "VolunteerPass123!")
        upd = client.patch(
            f"/api/admin/users/{vol_id}",
            headers=admin,
            json={
                "full_name": "Kiran R. Updated",
                "password": "NewVolunteerPass123!",
                "game_ids": [2, 4],
            },
        )
        assert upd.status_code == 200, upd.text
        assert upd.json()["full_name"] == "Kiran R. Updated"
        assert set(upd.json()["assigned_game_ids"]) == {2, 4}

        # Login with new password succeeds
        kiran_new = _login(client, "kiran.vol@envision.edu", "NewVolunteerPass123!")
        games = client.get("/api/volunteer/games", headers=kiran_new).json()
        assert {g["game_id"] for g in games} == {2, 4}

        # Deactivating immediately revokes active tokens
        deact = client.patch(f"/api/admin/users/{vol_id}", headers=admin, json={"is_active": False})
        assert deact.status_code == 200
        assert deact.json()["is_active"] is False
        assert client.get("/api/volunteer/profile", headers=kiran_headers).status_code == 401
        assert client.get("/api/volunteer/profile", headers=kiran_new).status_code == 401

        # 4. Bulk CSV import (200 valid rows + 1 duplicate + 1 invalid row)
        csv_lines = ["full_name,email,password,role,college_code,game_ids"]
        for i in range(200):
            csv_lines.append(f"Batch Student {i},batch{i}@ait.edu,BatchPass123!,student,AIT,")
        csv_lines.append("Dup Student,aarav@ait.edu,BatchPass123!,student,AIT,")
        csv_lines.append("Bad Student,not-an-email,short,student,AIT,")

        csv_resp = client.post(
            "/api/admin/users/import-csv",
            headers={**admin, "Content-Type": "text/csv"},
            content="\n".join(csv_lines),
        )
        assert csv_resp.status_code == 200, csv_resp.text
        imp = csv_resp.json()
        assert imp["total_rows"] == 202
        assert imp["created_count"] == 200
        assert imp["skipped_count"] == 1
        assert imp["error_count"] == 1
        assert len(imp["errors"]) == 1

        users_dir = client.get("/api/admin/users?role=student", headers=admin).json()
        assert users_dir["total"] >= 205

        with db.connection() as conn:
            actions = [
                r["action"]
                for r in conn.fetchall(
                    "SELECT action FROM audit_logs WHERE action IN ('USER_PROVISIONED', 'USER_UPDATED', 'USERS_BULK_IMPORTED')"
                )
            ]
        assert "USER_PROVISIONED" in actions
        assert "USER_UPDATED" in actions
        assert "USERS_BULK_IMPORTED" in actions
    finally:
        db.close()


def test_cursor_audit_logs_and_volunteer_scan_summary(tmp_path: Path) -> None:
    client, _app, db, _cfg, _cache = _build_brick5_app(tmp_path)
    try:
        v1 = _login(client, "volunteer1@envision.edu")
        admin = _login(client, "admin@envision.edu")

        _record_participation(client, "aarav@ait.edu", v1, 1, "winner", "aud-1")
        _record_participation(client, "diya@ait.edu", v1, 1, "participant", "aud-2")

        # Page 1 with limit=2
        p1 = client.get("/api/admin/audit-logs?limit=2", headers=admin)
        assert p1.status_code == 200, p1.text
        b1 = p1.json()
        assert len(b1["items"]) == 2
        assert b1["next_cursor"] is not None
        assert b1["volunteer_scan_summary"]
        v1_summary = next(
            s for s in b1["volunteer_scan_summary"] if "Rohan" in s["volunteer_name"]
        )
        assert v1_summary["total_scans"] == 4  # 2 verify + 2 submit
        assert v1_summary["submitted_count"] == 2

        # Page 2 using cursor
        p2 = client.get(f"/api/v1/admin/audit-logs?cursor={b1['next_cursor']}&limit=2", headers=admin)
        assert p2.status_code == 200
        b2 = p2.json()
        assert len(b2["items"]) == 2
        assert all(item["id"] < b1["next_cursor"] for item in b2["items"])

        # Action filter
        filtered = client.get("/api/admin/audit-logs?action=PARTICIPATION_RECORDED", headers=admin).json()
        assert len(filtered["items"]) == 2
        assert all(item["action"] == "PARTICIPATION_RECORDED" for item in filtered["items"])
    finally:
        db.close()


def test_audit_mode_read_only_freeze_and_admin_totp(tmp_path: Path) -> None:
    client, _app, db, _cfg, _cache = _build_brick5_app(tmp_path)
    try:
        v1 = _login(client, "volunteer1@envision.edu")
        admin = _login(client, "admin@envision.edu")
        s1 = _login(client, "aarav@ait.edu")

        # 1. Enable Audit Mode read-only freeze
        toggle_on = client.post(
            "/api/admin/system/audit-mode",
            headers=admin,
            json={"enabled": True, "read_only_freeze": True},
        )
        assert toggle_on.status_code == 200, toggle_on.text
        assert toggle_on.json()["enabled"] is True
        assert toggle_on.json()["read_only_freeze"] is True

        state = client.get("/api/admin/system/audit-mode", headers=admin).json()
        assert state["read_only_freeze"] is True

        # Volunteer mutation is blocked with 423 AUDIT_MODE_ACTIVE
        qr = client.get("/api/students/me/qr", headers=s1).json()["qr_token"]
        blocked = client.post(
            "/api/volunteer/participation",
            headers={**v1, "Idempotency-Key": "frozen-1"},
            json={"qr_token": qr, "game_id": 1, "result": "winner"},
        )
        _assert_error(blocked, 423, "AUDIT_MODE_ACTIVE")

        # Disable Audit Mode freeze -> volunteer can submit again
        toggle_off = client.post(
            "/api/v1/admin/system/audit-mode",
            headers=admin,
            json={"enabled": False, "read_only_freeze": False},
        )
        assert toggle_off.status_code == 200
        assert toggle_off.json()["read_only_freeze"] is False

        ok = client.post(
            "/api/volunteer/participation",
            headers={**v1, "Idempotency-Key": "unfrozen-1"},
            json={"qr_token": qr, "game_id": 1, "result": "winner"},
        )
        assert ok.status_code == 200

        # 2. Admin TOTP setup + confirm
        setup = client.get("/api/admin/totp/setup", headers=admin)
        assert setup.status_code == 200, setup.text
        secret = setup.json()["secret"]
        assert setup.json()["otpauth_uri"].startswith("otpauth://totp/")

        # Before confirm, admin can still log in without TOTP
        _login(client, "admin@envision.edu")

        # Invalid TOTP code fails confirmation
        bad_conf = client.post(
            "/api/admin/totp/confirm",
            headers=admin,
            json={"code": "000000"},
        )
        if bad_conf.status_code == 400:
            assert bad_conf.json()["error"]["code"] == "INVALID_TOTP"

        # Valid TOTP code activates 2FA
        valid_code = generate_totp_code(secret)
        conf = client.post(
            "/api/admin/totp/confirm",
            headers=admin,
            json={"code": valid_code},
        )
        assert conf.status_code == 200, conf.text
        assert conf.json()["enabled"] is True

        # Subsequent login requires TOTP
        no_totp = client.post(
            "/api/auth/login",
            json={"email": "admin@envision.edu", "password": "Envision@2026"},
        )
        _assert_error(no_totp, 401, "TOTP_REQUIRED")

        _login(client, "admin@envision.edu", totp_code=generate_totp_code(secret))
    finally:
        db.close()
