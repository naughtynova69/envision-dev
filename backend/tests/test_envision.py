"""Comprehensive automated tests for Envision competition and scoring requirements."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def _login(client, email: str, password: str = "Envision@2026") -> dict[str, str]:
    resp = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_student_cannot_access_other_students_scores(app_client):
    client, _ = app_client
    vol_headers = _login(client, "volunteer1@envision.edu")
    # Record participation for student 2 (Diya Patel, ENV-AIT-1002)
    r = client.post(
        "/api/v1/participation",
        headers=vol_headers,
        json={
            "qr_token": "ENV-AIT-1002",
            "game_id": 1,
            "result": "winner",
            "idempotency_key": "test-other-1",
        },
    )
    assert r.status_code == 200

    # Student 1 (Aarav Sharma) logs in and checks own endpoints
    s1_headers = _login(client, "aarav@ait.edu")
    me_part = client.get("/api/v1/students/me/participation", headers=s1_headers)
    assert me_part.status_code == 200
    data = me_part.json()
    assert data["student_name"] == "Aarav Sharma"
    assert data["participations"] == []
    # Ensure no cumulative score or ranking fields exist on student dashboard response
    assert "total_points" not in data
    assert "rank" not in data
    assert "leaderboard" not in data

    # Attempting to access another student's ID via URL parameter or admin student records fails
    assert client.get("/api/v1/students/2", headers=s1_headers).status_code in (403, 404)
    assert client.get("/api/v1/admin/leaderboard/students", headers=s1_headers).status_code == 403


def test_student_cannot_access_college_leaderboard(app_client):
    client, _ = app_client
    s1_headers = _login(client, "aarav@ait.edu")
    assert client.get("/api/v1/admin/leaderboard/colleges", headers=s1_headers).status_code == 403
    assert client.get("/api/v1/admin/colleges/scores", headers=s1_headers).status_code == 403
    assert client.get("/api/v1/admin/winner", headers=s1_headers).status_code == 403
    assert client.get("/api/v1/admin/dashboard", headers=s1_headers).status_code == 403


def test_volunteer_cannot_access_admin_endpoints(app_client):
    client, _ = app_client
    vol_headers = _login(client, "volunteer1@envision.edu")
    assert client.get("/api/v1/admin/dashboard", headers=vol_headers).status_code == 403
    assert client.get("/api/v1/admin/leaderboard/colleges", headers=vol_headers).status_code == 403
    assert client.get("/api/v1/admin/leaderboard/students", headers=vol_headers).status_code == 403
    assert client.get("/api/v1/admin/winner", headers=vol_headers).status_code == 403
    assert client.get("/api/v1/admin/colleges/scores", headers=vol_headers).status_code == 403


def test_volunteer_cannot_award_points_to_unassigned_games(app_client):
    client, _ = app_client
    # volunteer1 is assigned to games 1 (Football) and 2 (Quiz Competition), NOT 3 (Code Sprint)
    vol1_headers = _login(client, "volunteer1@envision.edu")
    verify_resp = client.post(
        "/api/v1/qr/verify",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 3},
    )
    assert verify_resp.status_code == 403

    submit_resp = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={
            "qr_token": "ENV-AIT-1001",
            "game_id": 3,
            "result": "winner",
            "idempotency_key": "unassigned-game-attempt",
        },
    )
    assert submit_resp.status_code == 403


def test_admin_can_view_college_rankings_and_points_added_to_college(app_client):
    client, _ = app_client
    vol1_headers = _login(client, "volunteer1@envision.edu")
    admin_headers = _login(client, "admin@envision.edu")

    # College A (AIT): Aarav wins Football (10) + Diya participates in Football (5) => 15
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "key-1"},
    ).status_code == 200
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1002", "game_id": 1, "result": "participant", "idempotency_key": "key-2"},
    ).status_code == 200

    # College B (BEC): Kabir participates in Quiz (5) => 5
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-BEC-2001", "game_id": 2, "result": "participant", "idempotency_key": "key-3"},
    ).status_code == 200

    lb_resp = client.get("/api/v1/admin/leaderboard/colleges", headers=admin_headers)
    assert lb_resp.status_code == 200
    colleges = lb_resp.json()["colleges"]
    assert colleges[0]["college_code"] == "AIT"
    assert colleges[0]["total_points"] == 15
    assert colleges[0]["rank"] == 1
    assert colleges[0]["total_participating_students"] == 2
    assert colleges[0]["total_game_participations"] == 2

    assert colleges[1]["college_code"] == "BEC"
    assert colleges[1]["total_points"] == 5
    assert colleges[1]["rank"] == 2


def test_duplicate_participation_does_not_award_duplicate_points(app_client):
    client, _ = app_client
    vol1_headers = _login(client, "volunteer1@envision.edu")
    admin_headers = _login(client, "admin@envision.edu")

    first = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "dup-1"},
    )
    assert first.status_code == 200

    # Same student + same game with a different idempotency key must be rejected (409)
    second = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "dup-2"},
    )
    assert second.status_code == 409

    # Same idempotency key replays cleanly without adding points
    replay = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "dup-1"},
    )
    assert replay.status_code == 200
    assert replay.json()["idempotent_replay"] is True

    scores = client.get("/api/v1/admin/colleges/scores", headers=admin_headers).json()
    ait = next(c for c in scores if c["college_code"] == "AIT")
    assert ait["total_points"] == 10


def test_concurrent_submissions_cannot_produce_duplicate_scores(app_client):
    client, _ = app_client
    vol1_headers = _login(client, "volunteer1@envision.edu")
    admin_headers = _login(client, "admin@envision.edu")

    def submit_attempt(idx: int):
        return client.post(
            "/api/v1/participation",
            headers=vol1_headers,
            json={
                "qr_token": "ENV-CRU-3001",
                "game_id": 1,
                "result": "winner",
                "idempotency_key": f"concurrent-{idx}",
            },
        )

    with ThreadPoolExecutor(max_workers=6) as pool:
        responses = list(pool.map(submit_attempt, range(6)))

    successes = [r for r in responses if r.status_code == 200]
    conflicts = [r for r in responses if r.status_code == 409]
    assert len(successes) == 1
    assert len(conflicts) == 5

    scores = client.get("/api/v1/admin/colleges/scores", headers=admin_headers).json()
    cru = next(c for c in scores if c["college_code"] == "CRU")
    assert cru["total_points"] == 10


def test_college_rankings_and_tie_handling(app_client):
    client, _ = app_client
    vol1_headers = _login(client, "volunteer1@envision.edu")
    admin_headers = _login(client, "admin@envision.edu")

    # AIT gets 10 points, BEC gets 10 points -> Tie!
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "tie-1"},
    ).status_code == 200
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-BEC-2001", "game_id": 2, "result": "winner", "idempotency_key": "tie-2"},
    ).status_code == 200

    winner_resp = client.get("/api/v1/admin/winner", headers=admin_headers)
    assert winner_resp.status_code == 200
    w = winner_resp.json()
    assert w["status"] == "tie"
    assert w["is_tie"] is True
    assert w["winning_college"] is None
    assert len(w["tied_colleges"]) == 2
    assert {c["college_code"] for c in w["tied_colleges"]} == {"AIT", "BEC"}

    lb = client.get("/api/v1/admin/leaderboard/colleges", headers=admin_headers).json()["colleges"]
    assert lb[0]["rank"] == 1
    assert lb[1]["rank"] == 1
    assert lb[2]["rank"] == 3


def test_corrected_or_reversed_scores_reflected_in_college_totals(app_client):
    client, _ = app_client
    vol1_headers = _login(client, "volunteer1@envision.edu")
    admin_headers = _login(client, "admin@envision.edu")

    sub = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "rev-1"},
    )
    assert sub.status_code == 200
    pid = sub.json()["participation_id"]

    # Prime cache
    scores1 = client.get("/api/v1/admin/colleges/scores", headers=admin_headers).json()
    assert next(c for c in scores1 if c["college_code"] == "AIT")["total_points"] == 10

    # Admin corrects winner (10) -> participant (5)
    patch1 = client.patch(
        f"/api/v1/admin/participation/{pid}",
        headers=admin_headers,
        json={"result": "participant", "notes": "Corrected to participant"},
    )
    assert patch1.status_code == 200
    assert patch1.json()["points"] == 5

    scores2 = client.get("/api/v1/admin/colleges/scores", headers=admin_headers).json()
    assert next(c for c in scores2 if c["college_code"] == "AIT")["total_points"] == 5

    # Admin reverses the record completely (is_valid = False)
    patch2 = client.patch(
        f"/api/v1/admin/participation/{pid}",
        headers=admin_headers,
        json={"is_valid": False, "notes": "Disqualified"},
    )
    assert patch2.status_code == 200
    assert patch2.json()["is_valid"] is False

    scores3 = client.get("/api/v1/admin/colleges/scores", headers=admin_headers).json()
    assert next(c for c in scores3 if c["college_code"] == "AIT")["total_points"] == 0


def test_qr_verification_workflow_and_pages(app_client):
    client, _ = app_client
    vol1_headers = _login(client, "volunteer1@envision.edu")

    # 1. Invalid QR token
    bad = client.post(
        "/api/v1/qr/verify",
        headers=vol1_headers,
        json={"qr_token": "ENV-INVALID-9999", "game_id": 1},
    )
    assert bad.status_code == 200
    assert bad.json()["valid"] is False
    assert bad.json()["eligible"] is False

    # 2. Valid eligible student
    ok = client.post(
        "/api/v1/qr/verify",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1},
    )
    assert ok.status_code == 200
    assert ok.json()["valid"] is True
    assert ok.json()["eligible"] is True
    assert ok.json()["student_name"] == "Aarav Sharma"

    # 3. Record participation and verify subsequent scan reports already_participated
    sub = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "participant", "idempotency_key": "qr-wf-1"},
    )
    assert sub.status_code == 200

    again = client.post(
        "/api/v1/qr/verify",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1},
    )
    assert again.status_code == 200
    assert again.json()["valid"] is True
    assert again.json()["eligible"] is False
    assert again.json()["already_participated"] is True

    # 4. Personal email student registration works and generates QR pass
    reg = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Priya Nair",
            "email": "priya.nair@gmail.com",
            "phone": "+91 98765-43210",
            "cc_code": "cc-101",
            "password": "Password123!",
            "confirm_password": "Password123!",
            "college_id": 1,
        },
    )
    assert reg.status_code == 201
    reg_body = reg.json()
    assert reg_body["user"]["phone"] == "+919876543210"
    assert reg_body["user"]["cc_code"] == "CC-101"
    reg_headers = {"Authorization": f"Bearer {reg_body['access_token']}"}
    profile_res = client.get("/api/v1/students/me", headers=reg_headers)
    assert profile_res.status_code == 200
    assert profile_res.json()["phone"] == "+919876543210"
    assert profile_res.json()["cc_code"] == "CC-101"
    qr_res = client.get("/api/v1/students/me/qr", headers=reg_headers)
    assert qr_res.status_code == 200
    assert qr_res.json()["qr_token"].startswith("ENV-AIT-")
    assert "phone" not in qr_res.json()
    assert "cc_code" not in qr_res.json()

    # 5. Frontend pages load cleanly
    for route in ("/", "/signup", "/student", "/volunteer", "/admin"):
        assert client.get(route).status_code == 200


def test_student_registration_validates_phone_cc_code_and_confirm_password(app_client):
    client, _ = app_client

    # Password mismatch rejected
    mismatch = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Test Student",
            "email": "mismatch@gmail.com",
            "phone": "9876500001",
            "cc_code": "CC-201",
            "password": "Password123!",
            "confirm_password": "Password999!",
            "college_id": 1,
        },
    )
    assert mismatch.status_code == 400
    assert "match" in mismatch.json()["detail"].lower()

    # Invalid phone rejected
    bad_phone = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Test Student",
            "email": "badphone@gmail.com",
            "phone": "12345",
            "cc_code": "CC-201",
            "password": "Password123!",
            "confirm_password": "Password123!",
            "college_id": 1,
        },
    )
    assert bad_phone.status_code == 400

    # Invalid CC code rejected
    bad_cc = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Test Student",
            "email": "badcc@gmail.com",
            "phone": "9876500002",
            "cc_code": "!!!",
            "password": "Password123!",
            "confirm_password": "Password123!",
            "college_id": 1,
        },
    )
    assert bad_cc.status_code == 400

    # First valid registration succeeds
    ok = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "First Student",
            "email": "first@gmail.com",
            "phone": "98765 00003",
            "cc_code": "cc-202",
            "password": "Password123!",
            "confirm_password": "Password123!",
            "college_id": 1,
        },
    )
    assert ok.status_code == 201

    # Duplicate normalized phone rejected
    dup_phone = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Second Student",
            "email": "second@gmail.com",
            "phone": "9876500003",
            "cc_code": "CC-203",
            "password": "Password123!",
            "confirm_password": "Password123!",
            "college_id": 1,
        },
    )
    assert dup_phone.status_code == 409
    assert "phone" in dup_phone.json()["detail"].lower()


def test_volunteer_history_is_scoped_to_own_scans(app_client):
    client, _ = app_client
    vol1_headers = _login(client, "volunteer1@envision.edu")
    vol2_headers = _login(client, "volunteer2@envision.edu")
    s1_headers = _login(client, "aarav@ait.edu")

    # Students cannot access volunteer history
    assert client.get("/api/v1/volunteers/me/history", headers=s1_headers).status_code == 403

    # volunteer1 records Football (game 1) for Aarav
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "vh-1"},
    ).status_code == 200

    # volunteer2 records Code Sprint (game 3) for Diya
    assert client.post(
        "/api/v1/participation",
        headers=vol2_headers,
        json={"qr_token": "ENV-AIT-1002", "game_id": 3, "result": "participant", "idempotency_key": "vh-2"},
    ).status_code == 200

    h1 = client.get("/api/v1/volunteers/me/history", headers=vol1_headers)
    assert h1.status_code == 200
    r1 = h1.json()["records"]
    assert len(r1) == 1
    assert r1[0]["student_name"] == "Aarav Sharma"
    assert r1[0]["game_name"] == "Football"
    assert r1[0]["result"] == "Winner"
    assert r1[0]["points_awarded"] == 10

    h2 = client.get("/api/v1/volunteers/me/history", headers=vol2_headers)
    assert h2.status_code == 200
    r2 = h2.json()["records"]
    assert len(r2) == 1
    assert r2[0]["student_name"] == "Diya Patel"
    assert r2[0]["game_name"] == "Code Sprint"


def test_admin_cc_code_crud_student_reassign_and_rbac(app_client):
    client, _ = app_client
    s1_headers = _login(client, "aarav@ait.edu")
    vol_headers = _login(client, "volunteer1@envision.edu")
    admin_headers = _login(client, "admin@envision.edu")

    # Students and volunteers are forbidden from admin CC code & student endpoints
    for hdrs in (s1_headers, vol_headers):
        assert client.get("/api/v1/admin/cc-codes", headers=hdrs).status_code == 403
        assert client.post("/api/v1/admin/cc-codes", headers=hdrs, json={"name": "Hack CC"}).status_code == 403
        assert client.get("/api/v1/admin/students", headers=hdrs).status_code == 403

    # Admin creates a CC code
    created = client.post(
        "/api/v1/admin/cc-codes",
        headers=admin_headers,
        json={"name": "Nova Contingent", "code": "CC-NOVA"},
    )
    assert created.status_code == 201, created.text
    cc_id = created.json()["id"]
    assert created.json()["code"] == "CC-NOVA"

    # Admin assigns a student to CC-NOVA
    students = client.get("/api/v1/admin/students", headers=admin_headers).json()
    aarav = next(s for s in students if s["email"] == "aarav@ait.edu")
    reassigned = client.patch(
        f"/api/v1/admin/students/{aarav['id']}",
        headers=admin_headers,
        json={"cc_code": "CC-NOVA"},
    )
    assert reassigned.status_code == 200
    assert reassigned.json()["cc_code"] == "CC-NOVA"

    # Deleting while in use fails with 409
    assert client.delete(f"/api/v1/admin/cc-codes/{cc_id}", headers=admin_headers).status_code == 409

    # Updating CC code cascades to assigned student
    updated = client.patch(
        f"/api/v1/admin/cc-codes/{cc_id}",
        headers=admin_headers,
        json={"name": "Nova Core Contingent", "code": "CC-NOV2"},
    )
    assert updated.status_code == 200
    assert updated.json()["student_count"] == 1
    students_after = client.get("/api/v1/admin/students", headers=admin_headers).json()
    assert next(s for s in students_after if s["id"] == aarav["id"])["cc_code"] == "CC-NOV2"

    # Reassign student away and delete unused CC code succeeds
    assert client.patch(
        f"/api/v1/admin/students/{aarav['id']}",
        headers=admin_headers,
        json={"cc_code": ""},
    ).status_code == 200
    assert client.delete(f"/api/v1/admin/cc-codes/{cc_id}", headers=admin_headers).status_code == 200


def test_admin_volunteer_management_and_rbac(app_client):
    client, _ = app_client
    admin_headers = _login(client, "admin@envision.edu")
    vol_headers = _login(client, "volunteer1@envision.edu")

    # Volunteer cannot list or edit volunteer accounts
    assert client.get("/api/v1/admin/volunteers", headers=vol_headers).status_code == 403
    assert client.patch(
        "/api/v1/admin/volunteers/1",
        headers=vol_headers,
        json={"full_name": "Self Edit"},
    ).status_code == 403

    # Record a scan so scan counts populate
    assert client.post(
        "/api/v1/participation",
        headers=vol_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "vol-mgmt-1"},
    ).status_code == 200

    # Admin creates a volunteer
    created = client.post(
        "/api/v1/admin/users",
        headers=admin_headers,
        json={
            "full_name": "Kabir Mehta",
            "email": "kabir.vol@envision.edu",
            "password": "TempPass123!",
            "role": "volunteer",
            "game_ids": [1],
        },
    )
    assert created.status_code == 201, created.text
    vid = created.json()["id"]

    vols = client.get("/api/v1/admin/volunteers", headers=admin_headers).json()
    v1 = next(v for v in vols if v["email"] == "volunteer1@envision.edu")
    assert v1["total_scans"] == 1
    assert v1["valid_scans"] == 1

    # Admin edits new volunteer's name, password, and games
    edited = client.patch(
        f"/api/v1/admin/volunteers/{vid}",
        headers=admin_headers,
        json={"full_name": "Kabir M.", "password": "NewPass456!", "game_ids": [2, 3]},
    )
    assert edited.status_code == 200
    assert edited.json()["full_name"] == "Kabir M."
    assert set(edited.json()["assigned_game_ids"]) == {2, 3}

    # Edited volunteer can log in with the new password
    new_login = client.post(
        "/api/v1/auth/login",
        json={"email": "kabir.vol@envision.edu", "password": "NewPass456!"},
    )
    assert new_login.status_code == 200
    assert new_login.json()["user"]["full_name"] == "Kabir M."


def test_admin_reset_clears_scores_and_logs_and_blocks_non_admin(app_client):
    client, _ = app_client
    s1_headers = _login(client, "aarav@ait.edu")
    vol_headers = _login(client, "volunteer1@envision.edu")
    admin_headers = _login(client, "admin@envision.edu")

    assert client.post("/api/v1/admin/reset", headers=s1_headers).status_code == 403
    assert client.post("/api/v1/admin/reset", headers=vol_headers).status_code == 403

    assert client.post(
        "/api/v1/participation",
        headers=vol_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "rst-1"},
    ).status_code == 200

    res = client.post("/api/v1/admin/reset", headers=admin_headers)
    assert res.status_code == 200
    body = res.json()
    assert body["participations_cleared"] == 1
    assert body["audit_logs_cleared"] >= 1

    dash = client.get("/api/v1/admin/dashboard", headers=admin_headers).json()
    assert dash["total_participation_records"] == 0
    assert dash["total_points_distributed"] == 0
    # Accounts remain intact
    assert dash["total_registered_students"] >= 1
    assert len(client.get("/api/v1/admin/volunteers", headers=admin_headers).json()) >= 1

    logs = client.get("/api/v1/admin/audit-logs", headers=admin_headers).json()
    assert len(logs) == 1
    assert logs[0]["action"] == "EVENT_RESET"


def test_admin_games_crud_and_rbac(app_client):
    client, _ = app_client
    s1_headers = _login(client, "aarav@ait.edu")
    vol_headers = _login(client, "volunteer1@envision.edu")
    admin_headers = _login(client, "admin@envision.edu")

    # Non-admins cannot read, create, edit/update, or delete games
    for hdrs in (s1_headers, vol_headers):
        assert client.get("/api/v1/admin/games", headers=hdrs).status_code == 403
        assert client.post("/api/v1/admin/games", headers=hdrs, json={"name": "Hack Game", "category": "Tech"}).status_code == 403
        assert client.patch("/api/v1/admin/games/1", headers=hdrs, json={"name": "Renamed"}).status_code == 403
        assert client.delete("/api/v1/admin/games/1", headers=hdrs).status_code == 403

    # Create
    created = client.post(
        "/api/v1/admin/games",
        headers=admin_headers,
        json={"name": "Chess Championship", "category": "Board Games", "description": "Knockout rounds"},
    )
    assert created.status_code == 201, created.text
    gid = created.json()["game_id"]
    assert created.json()["game_name"] == "Chess Championship"
    assert created.json()["volunteer_count"] == 0
    assert created.json()["participation_count"] == 0

    # Duplicate rejected
    dup = client.post(
        "/api/v1/admin/games",
        headers=admin_headers,
        json={"name": "Chess Championship", "category": "Other"},
    )
    assert dup.status_code == 409

    # Read
    games = client.get("/api/v1/admin/games", headers=admin_headers).json()
    assert any(g["game_id"] == gid and g["game_name"] == "Chess Championship" for g in games)

    # Edit / Update
    updated = client.patch(
        f"/api/v1/admin/games/{gid}",
        headers=admin_headers,
        json={"name": "Rapid Chess", "category": "Strategy", "description": "10 min clock"},
    )
    assert updated.status_code == 200
    assert updated.json()["game_name"] == "Rapid Chess"
    assert updated.json()["category"] == "Strategy"
    assert updated.json()["description"] == "10 min clock"

    # Delete unused game succeeds even if a volunteer is assigned
    vol_list = client.get("/api/v1/admin/volunteers", headers=admin_headers).json()
    v1 = next(v for v in vol_list if v["email"] == "volunteer1@envision.edu")
    orig_games = list(v1["assigned_game_ids"])
    assert client.patch(
        f"/api/v1/admin/volunteers/{v1['id']}",
        headers=admin_headers,
        json={"game_ids": orig_games + [gid]},
    ).status_code == 200
    assert client.delete(f"/api/v1/admin/games/{gid}", headers=admin_headers).status_code == 200

    # Deleting a game with participation records is blocked (409)
    assert client.post(
        "/api/v1/participation",
        headers=vol_headers,
        json={"qr_token": "ENV-AIT-1001", "game_id": 1, "result": "winner", "idempotency_key": "game-del-guard"},
    ).status_code == 200
    assert client.delete("/api/v1/admin/games/1", headers=admin_headers).status_code == 409


def test_rate_limit_blocks_repeated_login_attempts(app_client):
    client, _ = app_client
    statuses = [
        client.post(
            "/api/v1/auth/login",
            json={"email": "nobody@ait.edu", "password": "wrong-password"},
        ).status_code
        for _ in range(6)
    ]
    assert statuses[:5] == [401] * 5, statuses
    assert statuses[5] == 429, statuses


def test_health_reports_database_and_cache(app_client):
    client, _ = app_client
    resp = client.get("/api/v1/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["database_active"] is True
    assert "redis_active" in body


def test_security_headers_present(app_client):
    client, _ = app_client
    for route in ("/", "/api/v1/health"):
        headers = client.get(route).headers
        assert headers["X-Content-Type-Options"] == "nosniff"
        assert headers["X-Frame-Options"] == "DENY"
        assert headers["Referrer-Policy"] == "strict-origin-when-cross-origin"


def test_no_legacy_name_references_in_repo():
    root = Path(__file__).resolve().parents[2]
    legacy_spaced = "hack" + " " + "vision"
    legacy_joined = "hack" + "vision"
    for path in root.rglob("*"):
        if path.resolve() == Path(__file__).resolve():
            continue
        if path.is_file() and path.suffix in {".py", ".html", ".js", ".css", ".md", ".sql", ".yml"}:
            text = path.read_text(encoding="utf-8", errors="ignore").lower()
            assert legacy_spaced not in text, f"Found forbidden reference in {path}"
            assert legacy_joined not in text, f"Found forbidden reference in {path}"
