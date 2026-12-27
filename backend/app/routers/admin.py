"""Admin endpoints — college rankings, scores, individual audit records, and winner/tie logic."""

import re
import secrets
from fastapi import APIRouter, Depends, HTTPException, Request, status

from ..cache import CacheService
from ..db import Database, DuplicateRecordError
from ..rate_limit import limiter
from ..schemas import (
    AdminCCCodeCreateRequest,
    AdminCCCodeUpdateRequest,
    AdminCreateUserRequest,
    AdminCreateUserResponse,
    AdminDashboardSummary,
    AdminGameCreateRequest,
    AdminGameItem,
    AdminGameUpdateRequest,
    AdminIndividualRecordsResponse,
    AdminResetResponse,
    AdminStudentDetailItem,
    AdminStudentUpdateRequest,
    AdminVolunteerDetailItem,
    AdminVolunteerUpdateRequest,
    AssignedGameItem,
    AuditLogItem,
    CCCodeOption,
    CollegeLeaderboardResponse,
    CollegeScoreItem,
    IndividualParticipationRecord,
    ParticipationCorrectionRequest,
    WinnerDeterminationResponse,
)
from ..security import (
    AuthenticatedUser,
    get_db,
    hash_password,
    invalidate_user_cache,
    require_admin,
    validate_cc_code,
    validate_college_email,
)
from ..services import (
    _write_audit_log,
    compute_college_leaderboard,
    correct_participation,
    determine_winner,
    get_admin_dashboard,
    get_admin_individual_records,
    get_audit_logs,
)

router = APIRouter(prefix="/api/v1/admin", tags=["Admin"])


def get_cache(request: Request) -> CacheService:
    return request.app.state.cache


@router.get("/colleges/scores", response_model=list[CollegeScoreItem])
def get_college_scores(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> list[CollegeScoreItem]:
    leaderboard, _ = compute_college_leaderboard(db, cache)
    return leaderboard


@router.get("/leaderboard/colleges", response_model=CollegeLeaderboardResponse)
def get_college_leaderboard(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> CollegeLeaderboardResponse:
    leaderboard, cached = compute_college_leaderboard(db, cache)
    return CollegeLeaderboardResponse(colleges=leaderboard, cached=cached)


@router.get("/leaderboard/students", response_model=AdminIndividualRecordsResponse)
def get_individual_student_records(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> AdminIndividualRecordsResponse:
    records = get_admin_individual_records(db)
    return AdminIndividualRecordsResponse(records=records)


@router.get("/winner", response_model=WinnerDeterminationResponse)
def get_winner(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> WinnerDeterminationResponse:
    leaderboard, _ = compute_college_leaderboard(db, cache)
    return determine_winner(leaderboard)


@router.get("/dashboard", response_model=AdminDashboardSummary)
def get_dashboard(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> AdminDashboardSummary:
    return get_admin_dashboard(db, cache)


@router.patch("/participation/{participation_id}", response_model=IndividualParticipationRecord)
@limiter.limit("30/minute")
def update_participation_record(
    request: Request,
    participation_id: int,
    payload: ParticipationCorrectionRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> IndividualParticipationRecord:
    return correct_participation(
        db=db,
        cache=cache,
        admin_id=admin.id,
        participation_id=participation_id,
        is_valid=payload.is_valid,
        result=payload.result,
        notes=payload.notes,
    )


@router.get("/audit-logs", response_model=list[AuditLogItem])
def list_audit_logs(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> list[AuditLogItem]:
    return get_audit_logs(db)


def _fetch_admin_game(conn, game_id: int) -> AdminGameItem:
    row = conn.fetchone(
        """
        SELECT g.id AS game_id, g.name AS game_name, g.category, g.description,
               (SELECT COUNT(*) FROM volunteer_game_assignments vga WHERE vga.game_id = g.id) AS volunteer_count,
               (SELECT COUNT(*) FROM participations p WHERE p.game_id = g.id) AS participation_count
        FROM games g
        WHERE g.id = ?
        """,
        (game_id,),
    )
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Game not found")
    return AdminGameItem(
        game_id=int(row["game_id"]),
        game_name=row["game_name"],
        category=row["category"],
        description=row["description"],
        volunteer_count=int(row["volunteer_count"]),
        participation_count=int(row["participation_count"]),
    )


@router.get("/games", response_model=list[AdminGameItem])
def list_all_games(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> list[AdminGameItem]:
    with db.connection() as conn:
        rows = conn.fetchall(
            """
            SELECT g.id AS game_id, g.name AS game_name, g.category, g.description,
                   (SELECT COUNT(*) FROM volunteer_game_assignments vga WHERE vga.game_id = g.id) AS volunteer_count,
                   (SELECT COUNT(*) FROM participations p WHERE p.game_id = g.id) AS participation_count
            FROM games g
            ORDER BY g.name ASC
            """
        )
    return [
        AdminGameItem(
            game_id=int(r["game_id"]),
            game_name=r["game_name"],
            category=r["category"],
            description=r["description"],
            volunteer_count=int(r["volunteer_count"]),
            participation_count=int(r["participation_count"]),
        )
        for r in rows
    ]


@router.post("/games", response_model=AdminGameItem, status_code=status.HTTP_201_CREATED)
def admin_create_game(
    payload: AdminGameCreateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> AdminGameItem:
    name = payload.name.strip()
    category = payload.category.strip() or "General"
    description = payload.description.strip()
    if len(name) < 2:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Game name must be at least 2 characters")
    with db.transaction() as conn:
        try:
            game_id = conn.insert_and_get_id(
                "INSERT INTO games (name, category, description) VALUES (?, ?, ?)",
                (name, category, description),
            )
        except DuplicateRecordError:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A game with this name already exists")
        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="GAME_CREATED",
            entity_type="game",
            entity_id=game_id,
            details={"name": name, "category": category, "description": description},
        )
        item = _fetch_admin_game(conn, game_id)
    cache.invalidate_competition_caches()
    return item


@router.patch("/games/{game_id}", response_model=AdminGameItem)
def admin_update_game(
    game_id: int,
    payload: AdminGameUpdateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> AdminGameItem:
    with db.transaction() as conn:
        existing = conn.fetchone(
            "SELECT id, name, category, description FROM games WHERE id = ?",
            (game_id,),
        )
        if existing is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Game not found")
        new_name = payload.name.strip() if payload.name is not None else existing["name"]
        new_category = payload.category.strip() if payload.category is not None else existing["category"]
        new_description = payload.description.strip() if payload.description is not None else existing["description"]
        if len(new_name) < 2:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Game name must be at least 2 characters")
        if not new_category:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Category cannot be empty")
        try:
            conn.execute(
                "UPDATE games SET name = ?, category = ?, description = ? WHERE id = ?",
                (new_name, new_category, new_description, game_id),
            )
        except DuplicateRecordError:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="A game with this name already exists")
        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="GAME_UPDATED",
            entity_type="game",
            entity_id=game_id,
            details={
                "old_name": existing["name"],
                "new_name": new_name,
                "old_category": existing["category"],
                "new_category": new_category,
            },
        )
        item = _fetch_admin_game(conn, game_id)
    cache.invalidate_competition_caches()
    return item


@router.delete("/games/{game_id}")
def admin_delete_game(
    game_id: int,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> dict:
    with db.transaction() as conn:
        existing = conn.fetchone("SELECT id, name, category FROM games WHERE id = ?", (game_id,))
        if existing is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Game not found")
        cnt = conn.fetchone("SELECT COUNT(*) AS cnt FROM participations WHERE game_id = ?", (game_id,))
        if cnt and int(cnt["cnt"]) > 0:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot delete game while participation records exist",
            )
        conn.execute("DELETE FROM volunteer_game_assignments WHERE game_id = ?", (game_id,))
        conn.execute("DELETE FROM games WHERE id = ?", (game_id,))
        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="GAME_DELETED",
            entity_type="game",
            entity_id=game_id,
            details={"name": existing["name"], "category": existing["category"]},
        )
    cache.invalidate_competition_caches()
    return {"status": "deleted", "id": game_id}


@router.post("/users", response_model=AdminCreateUserResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("10/minute")
def admin_create_user(
    request: Request,
    payload: AdminCreateUserRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> AdminCreateUserResponse:
    email = validate_college_email(payload.email)
    pw_hash = hash_password(payload.password)

    with db.transaction() as conn:
        college_name = None
        qr_token = None
        if payload.role == "student":
            if payload.college_id is None:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="college_id is required for students")
            college = conn.fetchone("SELECT id, name, code FROM colleges WHERE id = ?", (payload.college_id,))
            if college is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="College not found")
            college_name = college["name"]
            qr_token = f"ENV-{college['code']}-{secrets.token_hex(3).upper()}"

        try:
            user_id = conn.insert_and_get_id(
                """
                INSERT INTO users (email, full_name, password_hash, role, college_id, qr_token)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (email, payload.full_name.strip(), pw_hash, payload.role, payload.college_id if payload.role == "student" else None, qr_token),
            )
        except DuplicateRecordError:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email is already registered")

        assigned_ids: list[int] = []
        if payload.role == "volunteer" and payload.game_ids:
            for gid in payload.game_ids:
                game = conn.fetchone("SELECT id FROM games WHERE id = ?", (gid,))
                if game is None:
                    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Game {gid} not found")
                conn.execute(
                    "INSERT INTO volunteer_game_assignments (volunteer_id, game_id) VALUES (?, ?)",
                    (user_id, gid),
                )
                assigned_ids.append(gid)

        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="USER_CREATED",
            entity_type="user",
            entity_id=user_id,
            details={"email": email, "role": payload.role, "full_name": payload.full_name.strip(), "game_ids": assigned_ids},
        )

    cache.invalidate_competition_caches()
    return AdminCreateUserResponse(
        id=user_id,
        email=email,
        full_name=payload.full_name.strip(),
        role=payload.role,
        college_name=college_name,
        qr_token=qr_token,
        assigned_game_ids=assigned_ids,
    )


# --- Admin-Exclusive CC Code Management ---
def _build_cc_code(label: str) -> str:
    tokens = [t for t in re.split(r"[^A-Za-z0-9]+", label.upper()) if t]
    base = "".join(t[:3] for t in tokens[:2]) if tokens else secrets.token_hex(2).upper()
    return f"CC-{base}" if not base.startswith("CC-") else base


@router.get("/cc-codes", response_model=list[CCCodeOption])
def admin_list_cc_codes(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> list[CCCodeOption]:
    with db.connection() as conn:
        rows = conn.fetchall(
            """
            SELECT cc.id, cc.name, cc.code, cc.created_at,
                   COUNT(u.id) AS student_count
            FROM cc_codes cc
            LEFT JOIN users u ON u.role = 'student' AND UPPER(u.cc_code) = UPPER(cc.code)
            GROUP BY cc.id, cc.name, cc.code, cc.created_at
            ORDER BY cc.name ASC
            """
        )
    return [
        CCCodeOption(
            id=int(r["id"]),
            name=r["name"],
            code=r["code"],
            student_count=int(r["student_count"]),
            created_at=str(r["created_at"]),
        )
        for r in rows
    ]


@router.post("/cc-codes", response_model=CCCodeOption, status_code=status.HTTP_201_CREATED)
def admin_create_cc_code(
    payload: AdminCCCodeCreateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> CCCodeOption:
    name = payload.name.strip()
    code = validate_cc_code(payload.code) if (payload.code and payload.code.strip()) else _build_cc_code(name)
    with db.transaction() as conn:
        try:
            cc_id = conn.insert_and_get_id(
                "INSERT INTO cc_codes (name, code) VALUES (?, ?)",
                (name, code),
            )
        except DuplicateRecordError:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="CC name or code already exists")
        row = conn.fetchone("SELECT id, name, code, created_at FROM cc_codes WHERE id = ?", (cc_id,))
        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="CC_CODE_CREATED",
            entity_type="cc_code",
            entity_id=cc_id,
            details={"name": name, "code": code},
        )
    return CCCodeOption(id=cc_id, name=row["name"], code=row["code"], student_count=0, created_at=str(row["created_at"]))  # type: ignore[index]


@router.patch("/cc-codes/{cc_id}", response_model=CCCodeOption)
def admin_update_cc_code(
    cc_id: int,
    payload: AdminCCCodeUpdateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> CCCodeOption:
    with db.transaction() as conn:
        existing = conn.fetchone("SELECT id, name, code, created_at FROM cc_codes WHERE id = ?", (cc_id,))
        if existing is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="CC code not found")
        new_name = payload.name.strip() if payload.name is not None else existing["name"]
        new_code = validate_cc_code(payload.code) if payload.code is not None else existing["code"]
        try:
            conn.execute(
                "UPDATE cc_codes SET name = ?, code = ? WHERE id = ?",
                (new_name, new_code, cc_id),
            )
        except DuplicateRecordError:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="CC name or code already exists")
        if new_code != existing["code"]:
            conn.execute(
                "UPDATE users SET cc_code = ? WHERE role = 'student' AND UPPER(cc_code) = UPPER(?)",
                (new_code, existing["code"]),
            )
        cnt_row = conn.fetchone(
            "SELECT COUNT(*) AS cnt FROM users WHERE role = 'student' AND UPPER(cc_code) = UPPER(?)",
            (new_code,),
        )
        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="CC_CODE_UPDATED",
            entity_type="cc_code",
            entity_id=cc_id,
            details={"old_name": existing["name"], "new_name": new_name, "old_code": existing["code"], "new_code": new_code},
        )
    return CCCodeOption(
        id=cc_id,
        name=new_name,
        code=new_code,
        student_count=int(cnt_row["cnt"]) if cnt_row else 0,
        created_at=str(existing["created_at"]),
    )


@router.delete("/cc-codes/{cc_id}")
def admin_delete_cc_code(
    cc_id: int,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> dict:
    with db.transaction() as conn:
        existing = conn.fetchone("SELECT id, name, code FROM cc_codes WHERE id = ?", (cc_id,))
        if existing is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="CC code not found")
        cnt = conn.fetchone(
            "SELECT COUNT(*) AS cnt FROM users WHERE role = 'student' AND UPPER(cc_code) = UPPER(?)",
            (existing["code"],),
        )
        if cnt and int(cnt["cnt"]) > 0:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot delete CC code while students are assigned to it",
            )
        conn.execute("DELETE FROM cc_codes WHERE id = ?", (cc_id,))
        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="CC_CODE_DELETED",
            entity_type="cc_code",
            entity_id=cc_id,
            details={"name": existing["name"], "code": existing["code"]},
        )
    return {"status": "deleted", "id": cc_id}


# --- Admin Student Directory & CC Assignment ---
@router.get("/students", response_model=list[AdminStudentDetailItem])
def admin_list_students(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> list[AdminStudentDetailItem]:
    valid_literal = "TRUE" if db.is_postgres else "1"
    with db.connection() as conn:
        rows = conn.fetchall(
            f"""
            SELECT
                u.id, u.full_name, u.email, u.phone, u.college_id,
                c.name AS college_name, u.cc_code, u.qr_token, u.is_active, u.created_at,
                COUNT(CASE WHEN p.is_valid = {valid_literal} THEN p.id END) AS total_participations,
                COALESCE(SUM(CASE WHEN p.is_valid = {valid_literal} THEN p.points ELSE 0 END), 0) AS total_points
            FROM users u
            LEFT JOIN colleges c ON c.id = u.college_id
            LEFT JOIN participations p ON p.student_id = u.id
            WHERE u.role = 'student'
            GROUP BY u.id, u.full_name, u.email, u.phone, u.college_id, c.name, u.cc_code, u.qr_token, u.is_active, u.created_at
            ORDER BY u.id DESC
            """
        )
    return [
        AdminStudentDetailItem(
            id=int(r["id"]),
            full_name=r["full_name"],
            email=r["email"],
            phone=r["phone"],
            college_id=int(r["college_id"]) if r["college_id"] is not None else None,
            college_name=r["college_name"],
            cc_code=r["cc_code"],
            qr_token=r["qr_token"],
            is_active=bool(r["is_active"]),
            total_participations=int(r["total_participations"]),
            total_points=int(r["total_points"]),
            created_at=str(r["created_at"]),
        )
        for r in rows
    ]


@router.patch("/students/{student_id}", response_model=AdminStudentDetailItem)
def admin_update_student(
    student_id: int,
    payload: AdminStudentUpdateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> AdminStudentDetailItem:
    with db.transaction() as conn:
        existing = conn.fetchone(
            "SELECT id, full_name, email, phone, college_id, cc_code, qr_token, is_active, created_at FROM users WHERE id = ? AND role = 'student'",
            (student_id,),
        )
        if existing is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Student not found")
        new_college_id = existing["college_id"]
        if payload.college_id is not None:
            col = conn.fetchone("SELECT id FROM colleges WHERE id = ?", (payload.college_id,))
            if col is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="College not found")
            new_college_id = int(col["id"])
        new_cc_code = existing["cc_code"]
        if payload.cc_code is not None:
            new_cc_code = validate_cc_code(payload.cc_code) if payload.cc_code.strip() else None
        conn.execute(
            "UPDATE users SET college_id = ?, cc_code = ? WHERE id = ?",
            (new_college_id, new_cc_code, student_id),
        )
        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="STUDENT_UPDATED",
            entity_type="user",
            entity_id=student_id,
            details={"college_id": new_college_id, "cc_code": new_cc_code},
        )
    invalidate_user_cache(student_id)
    cache.invalidate_competition_caches()
    return next(s for s in admin_list_students(admin, db) if s.id == student_id)


# --- Admin-Exclusive Volunteer Directory, Scan Counts & Edit ---
@router.get("/volunteers", response_model=list[AdminVolunteerDetailItem])
def admin_list_volunteers(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> list[AdminVolunteerDetailItem]:
    valid_literal = "TRUE" if db.is_postgres else "1"
    invalid_literal = "FALSE" if db.is_postgres else "0"
    with db.connection() as conn:
        vol_rows = conn.fetchall(
            f"""
            SELECT
                u.id, u.full_name, u.email, u.is_active, u.created_at,
                COUNT(p.id) AS total_scans,
                COUNT(CASE WHEN p.is_valid = {valid_literal} THEN p.id END) AS valid_scans,
                COUNT(CASE WHEN p.is_valid = {invalid_literal} THEN p.id END) AS reversed_scans
            FROM users u
            LEFT JOIN participations p ON p.volunteer_id = u.id
            WHERE u.role = 'volunteer'
            GROUP BY u.id, u.full_name, u.email, u.is_active, u.created_at
            ORDER BY u.id DESC
            """
        )
        assign_rows = conn.fetchall(
            """
            SELECT vga.volunteer_id, g.id AS game_id, g.name AS game_name
            FROM volunteer_game_assignments vga
            JOIN games g ON g.id = vga.game_id
            ORDER BY g.name ASC
            """
        )
    by_vol_ids: dict[int, list[int]] = {}
    by_vol_names: dict[int, list[str]] = {}
    for ar in assign_rows:
        vid = int(ar["volunteer_id"])
        by_vol_ids.setdefault(vid, []).append(int(ar["game_id"]))
        by_vol_names.setdefault(vid, []).append(ar["game_name"])
    return [
        AdminVolunteerDetailItem(
            id=int(r["id"]),
            full_name=r["full_name"],
            email=r["email"],
            is_active=bool(r["is_active"]),
            assigned_game_ids=by_vol_ids.get(int(r["id"]), []),
            assigned_game_names=by_vol_names.get(int(r["id"]), []),
            total_scans=int(r["total_scans"]),
            valid_scans=int(r["valid_scans"]),
            reversed_scans=int(r["reversed_scans"]),
            created_at=str(r["created_at"]),
        )
        for r in vol_rows
    ]


@router.patch("/volunteers/{volunteer_id}", response_model=AdminVolunteerDetailItem)
def admin_update_volunteer(
    volunteer_id: int,
    payload: AdminVolunteerUpdateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> AdminVolunteerDetailItem:
    with db.transaction() as conn:
        existing = conn.fetchone(
            "SELECT id, full_name, email, password_hash, is_active FROM users WHERE id = ? AND role = 'volunteer'",
            (volunteer_id,),
        )
        if existing is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Volunteer not found")
        new_name = payload.full_name.strip() if payload.full_name is not None else existing["full_name"]
        new_email = validate_college_email(payload.email) if payload.email is not None else existing["email"]
        new_pw_hash = hash_password(payload.password) if payload.password is not None else existing["password_hash"]
        new_active = bool(existing["is_active"]) if payload.is_active is None else payload.is_active
        active_val = new_active if db.is_postgres else (1 if new_active else 0)
        try:
            conn.execute(
                "UPDATE users SET full_name = ?, email = ?, password_hash = ?, is_active = ? WHERE id = ?",
                (new_name, new_email, new_pw_hash, active_val, volunteer_id),
            )
        except DuplicateRecordError:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email is already registered")
        if payload.game_ids is not None:
            conn.execute("DELETE FROM volunteer_game_assignments WHERE volunteer_id = ?", (volunteer_id,))
            for gid in payload.game_ids:
                game = conn.fetchone("SELECT id FROM games WHERE id = ?", (gid,))
                if game is None:
                    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Game {gid} not found")
                conn.execute(
                    "INSERT INTO volunteer_game_assignments (volunteer_id, game_id) VALUES (?, ?)",
                    (volunteer_id, gid),
                )
        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="VOLUNTEER_UPDATED",
            entity_type="user",
            entity_id=volunteer_id,
            details={"full_name": new_name, "email": new_email, "is_active": new_active, "game_ids": payload.game_ids},
        )
    invalidate_user_cache(volunteer_id)
    cache.invalidate_competition_caches()
    return next(v for v in admin_list_volunteers(admin, db) if v.id == volunteer_id)


# --- Admin Event Reset (Scores, Participations, Audit Logs) ---
@router.post("/reset", response_model=AdminResetResponse)
def admin_reset_event(
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> AdminResetResponse:
    with db.transaction() as conn:
        p_row = conn.fetchone("SELECT COUNT(*) AS cnt FROM participations")
        a_row = conn.fetchone("SELECT COUNT(*) AS cnt FROM audit_logs")
        p_count = int(p_row["cnt"]) if p_row else 0
        a_count = int(a_row["cnt"]) if a_row else 0
        conn.execute("DELETE FROM participations")
        conn.execute("DELETE FROM audit_logs")
        _write_audit_log(
            conn,
            actor_id=admin.id,
            action="EVENT_RESET",
            entity_type="system",
            entity_id=None,
            details={"participations_cleared": p_count, "audit_logs_cleared": a_count},
        )
    cache.invalidate_competition_caches()
    return AdminResetResponse(
        status="ok",
        participations_cleared=p_count,
        audit_logs_cleared=a_count,
        message=f"Reset complete: cleared {p_count} participation records and {a_count} audit log entries.",
    )
