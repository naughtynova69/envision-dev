"""Comprehensive automated tests for Envision competition and scoring requirements."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path


def _login(client, email: str, password: str = "Envision@2026") -> dict[str, str]:
    resp = client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert resp.status_code == 200, resp.text
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _get_student_qr(client, email: str, password: str = "Envision@2026") -> str:
    headers = _login(client, email, password=password)
    resp = client.get("/api/v1/students/me/qr", headers=headers)
    assert resp.status_code == 200, resp.text
    token = resp.json()["qr_token"]
    assert token.startswith("env2."), token
    return token


def test_student_cannot_access_other_students_scores(app_client):
    client, _ = app_client
    vol_headers = _login(client, "volunteer1@envision.edu")
    diya_qr = _get_student_qr(client, "diya@ait.edu")

    # Record participation for student 2 (Diya Patel)
    r = client.post(
        "/api/v1/participation",
        headers=vol_headers,
        json={
            "qr_token": diya_qr,
            "game_id": 1,
            "result": "winner",
            "idempotency_key": "test-other-1",
        },
    )
    assert r.status_code == 200, r.text

    # Student 1 (Aarav Sharma) logs in and checks own endpoints
    s1_headers = _login(client, "aarav@ait.edu")
    me_part = client.get("/api/v1/students/me/participation", headers=s1_headers)
    assert me_part.status_code == 200
    data = me_part.json()
    assert data["student_name"] == "Aarav Sharma"
    assert data["participations"] == []
    assert data["total_points"] == 0
    # Ensure no ranking or leaderboard fields exist on student portal response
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
    # volunteer1 is assigned to games 1 (Code Sprint) and 2 (Robo Maze), NOT 3 (Quiz Bowl)
    vol1_headers = _login(client, "volunteer1@envision.edu")
    aarav_qr = _get_student_qr(client, "aarav@ait.edu")

    verify_resp = client.post(
        "/api/v1/qr/verify",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 3},
    )
    assert verify_resp.status_code == 403

    submit_resp = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={
            "qr_token": aarav_qr,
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

    aarav_qr = _get_student_qr(client, "aarav@ait.edu")
    diya_qr = _get_student_qr(client, "diya@ait.edu")
    kabir_qr = _get_student_qr(client, "kabir@bec.edu")

    # College A (AIT): Aarav wins game 1 (10) + Diya participates in game 1 (5) => 15
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 1, "result": "winner", "idempotency_key": "key-1"},
    ).status_code == 200
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": diya_qr, "game_id": 1, "result": "participant", "idempotency_key": "key-2"},
    ).status_code == 200

    # College B (BEC): Kabir participates in game 2 (5) => 5
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": kabir_qr, "game_id": 2, "result": "participant", "idempotency_key": "key-3"},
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
    aarav_qr = _get_student_qr(client, "aarav@ait.edu")

    first = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 1, "result": "winner", "idempotency_key": "dup-1"},
    )
    assert first.status_code == 200, first.text

    # Same student + same game with a different idempotency key must be rejected (409)
    second = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 1, "result": "winner", "idempotency_key": "dup-2"},
    )
    assert second.status_code == 409

    # Same idempotency key replays cleanly without adding points
    replay = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 1, "result": "winner", "idempotency_key": "dup-1"},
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
    vikram_qr = _get_student_qr(client, "vikram@cru.edu")

    def submit_attempt(idx: int):
        return client.post(
            "/api/v1/participation",
            headers=vol1_headers,
            json={
                "qr_token": vikram_qr,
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
    aarav_qr = _get_student_qr(client, "aarav@ait.edu")
    kabir_qr = _get_student_qr(client, "kabir@bec.edu")

    # AIT gets 10 points, BEC gets 10 points -> Tie!
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 1, "result": "winner", "idempotency_key": "tie-1"},
    ).status_code == 200
    assert client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": kabir_qr, "game_id": 2, "result": "winner", "idempotency_key": "tie-2"},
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
    aarav_qr = _get_student_qr(client, "aarav@ait.edu")

    sub = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 1, "result": "winner", "idempotency_key": "rev-1"},
    )
    assert sub.status_code == 200, sub.text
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
    assert patch1.status_code == 200, patch1.text
    assert patch1.json()["points"] == 5

    scores2 = client.get("/api/v1/admin/colleges/scores", headers=admin_headers).json()
    assert next(c for c in scores2 if c["college_code"] == "AIT")["total_points"] == 5

    # Admin reverses the record completely (is_valid = False)
    patch2 = client.patch(
        f"/api/v1/admin/participation/{pid}",
        headers=admin_headers,
        json={"is_valid": False, "notes": "Disqualified"},
    )
    assert patch2.status_code == 200, patch2.text
    assert patch2.json()["is_valid"] is False

    scores3 = client.get("/api/v1/admin/colleges/scores", headers=admin_headers).json()
    assert next(c for c in scores3 if c["college_code"] == "AIT")["total_points"] == 0


def test_qr_verification_workflow_and_pages(app_client):
    client, _ = app_client
    vol1_headers = _login(client, "volunteer1@envision.edu")
    aarav_qr = _get_student_qr(client, "aarav@ait.edu")

    # 1. Invalid QR token
    bad = client.post(
        "/api/v1/qr/verify",
        headers=vol1_headers,
        json={"qr_token": "ENV-INVALID-9999", "game_id": 1},
    )
    assert bad.status_code == 200
    assert bad.json()["valid"] is False
    assert bad.json()["eligible"] is False

    # 2. Valid eligible student rotating QR pass
    ok = client.post(
        "/api/v1/qr/verify",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 1},
    )
    assert ok.status_code == 200
    assert ok.json()["valid"] is True
    assert ok.json()["eligible"] is True
    assert ok.json()["student_name"] == "Aarav Sharma"

    # 3. Record participation and verify subsequent scan reports already_participated
    sub = client.post(
        "/api/v1/participation",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 1, "result": "participant", "idempotency_key": "qr-wf-1"},
    )
    assert sub.status_code == 200

    again = client.post(
        "/api/v1/qr/verify",
        headers=vol1_headers,
        json={"qr_token": aarav_qr, "game_id": 1},
    )
    assert again.status_code == 200
    assert again.json()["valid"] is True
    assert again.json()["eligible"] is False
    assert again.json()["already_participated"] is True

    # 4. Personal email student registration works and generates rotating HMAC QR pass
    reg = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Priya Nair",
            "email": "priya.nair@gmail.com",
            "password": "Password123!",
            "college_id": 1,
        },
    )
    assert reg.status_code == 201, reg.text
    reg_headers = {"Authorization": f"Bearer {reg.json()['access_token']}"}
    qr_res = client.get("/api/v1/students/me/qr", headers=reg_headers)
    assert qr_res.status_code == 200
    assert qr_res.json()["qr_token"].startswith("env2.")

    # 5. Frontend pages load cleanly
    for route in ("/", "/home", "/signup", "/student", "/volunteer", "/admin", "/reset"):
        resp = client.get(route)
        assert resp.status_code == 200, f"Route {route} failed: {resp.text}"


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
        assert headers["Referrer-Policy"] == "no-referrer"
        assert "default-src 'self'" in headers["Content-Security-Policy"]
        assert headers["X-Request-Id"]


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
