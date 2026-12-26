"""Domain services package for Envision."""

from __future__ import annotations

import json
from typing import Any, Optional

from fastapi import HTTPException, status

from ..cache import CacheService
from ..db import Database
from ..schemas import (
    AdminDashboardSummary,
    AuditLogItem,
    CollegeScoreItem,
    IndividualParticipationRecord,
    WinnerDeterminationResponse,
)
from .audit_service import hash_ip, record_audit_event, resolve_request_id
from .qr_service import (
    QRResolutionResult,
    issue_student_qr,
    record_qr_scan_and_audit,
    resolve_and_verify_qr,
    verify_qr_token_for_scan,
)
from .volunteer_service import (
    POINTS_BY_RESULT,
    RESULT_LABELS,
    clear_live_graph_hooks,
    get_assigned_games,
    get_volunteer_history,
    get_volunteer_profile,
    register_live_graph_hook,
    submit_participation,
    unregister_live_graph_hook,
    verify_qr_for_game,
    verify_volunteer_game_assignment,
)

TIE_BREAKING_RULE = (
    "Tie detected at highest cumulative points. Administrators must apply the official "
    "Envision tie-breaking policy (e.g., total game wins, head-to-head review, or announce "
    "joint college winners)."
)


def compute_college_leaderboard(
    db: Database,
    cache: CacheService,
) -> tuple[list[CollegeScoreItem], bool]:
    """Compute college leaderboard (legacy compatibility export for admin router)."""
    cache_key = "envision:admin:college_leaderboard"
    cached_data = cache.get_json(cache_key)
    if cached_data is not None:
        return [CollegeScoreItem(**item) for item in cached_data], True

    valid_literal = "TRUE" if db.is_postgres else "1"
    with db.connection() as conn:
        rows = conn.fetchall(
            f"""
            SELECT
                c.id AS college_id,
                c.name AS college_name,
                c.code AS college_code,
                c.cc_code AS cc_code,
                COALESCE(SUM(CASE WHEN p.is_valid = {valid_literal} THEN p.points ELSE 0 END), 0) AS total_points,
                COUNT(DISTINCT CASE WHEN p.is_valid = {valid_literal} THEN p.student_id END) AS total_participating_students,
                COUNT(CASE WHEN p.is_valid = {valid_literal} THEN p.id END) AS total_game_participations
            FROM colleges c
            LEFT JOIN users u ON u.college_id = c.id AND u.role = 'student'
            LEFT JOIN participations p ON p.student_id = u.id
            GROUP BY c.id, c.name, c.code, c.cc_code
            ORDER BY total_points DESC, total_game_participations DESC, c.name ASC
            """
        )

    leaderboard: list[CollegeScoreItem] = []
    prev_points: Optional[int] = None
    current_rank = 0
    for idx, row in enumerate(rows, start=1):
        pts = int(row["total_points"])
        if prev_points is None or pts != prev_points:
            current_rank = idx
            prev_points = pts
        leaderboard.append(
            CollegeScoreItem(
                college_id=int(row["college_id"]),
                college_name=str(row["college_name"]),
                college_code=str(row["college_code"]),
                cc_code=str(row["cc_code"]) if row.get("cc_code") else None,
                total_points=pts,
                total_participating_students=int(row["total_participating_students"]),
                total_game_participations=int(row["total_game_participations"]),
                rank=current_rank,
            )
        )

    cache.set_json(cache_key, [item.model_dump() for item in leaderboard])
    return leaderboard, False


def determine_winner(leaderboard: list[CollegeScoreItem]) -> WinnerDeterminationResponse:
    """Determine leading college or tie status from leaderboard."""
    if not leaderboard or max(c.total_points for c in leaderboard) == 0:
        return WinnerDeterminationResponse(
            status="no_scores",
            is_tie=False,
            highest_points=0,
            winning_college=None,
            tied_colleges=[],
            tie_breaking_rule=TIE_BREAKING_RULE,
            message="No valid college scores have been recorded yet.",
        )

    highest = max(c.total_points for c in leaderboard)
    leaders = [c for c in leaderboard if c.total_points == highest]
    if len(leaders) > 1:
        names = ", ".join(c.college_name for c in leaders)
        return WinnerDeterminationResponse(
            status="tie",
            is_tie=True,
            highest_points=highest,
            winning_college=None,
            tied_colleges=leaders,
            tie_breaking_rule=TIE_BREAKING_RULE,
            message=f"Tie at {highest} points between: {names}.",
        )

    winner = leaders[0]
    return WinnerDeterminationResponse(
        status="winner_declared",
        is_tie=False,
        highest_points=highest,
        winning_college=winner,
        tied_colleges=[],
        tie_breaking_rule=TIE_BREAKING_RULE,
        message=f"{winner.college_name} leads with {highest} points.",
    )


def get_admin_dashboard(db: Database, cache: CacheService) -> AdminDashboardSummary:
    """Return admin dashboard summary (legacy compatibility export for admin router)."""
    leaderboard, lb_cached = compute_college_leaderboard(db, cache)
    winner = determine_winner(leaderboard)

    stats_key = "envision:admin:event_stats"
    stats = cache.get_json(stats_key)
    stats_cached = stats is not None

    if stats is None:
        valid_literal = "TRUE" if db.is_postgres else "1"
        with db.connection() as conn:
            row = conn.fetchone(
                f"""
                SELECT
                    (SELECT COUNT(*) FROM colleges) AS total_colleges,
                    (SELECT COUNT(*) FROM users WHERE role = 'student') AS total_students,
                    (SELECT COUNT(*) FROM games) AS total_games,
                    (SELECT COUNT(*) FROM participations WHERE is_valid = {valid_literal}) AS total_participations,
                    (SELECT COALESCE(SUM(points), 0) FROM participations WHERE is_valid = {valid_literal}) AS total_points
                """
            )
        stats = {
            "total_colleges": int(row["total_colleges"]),  # type: ignore[index]
            "total_students": int(row["total_students"]),  # type: ignore[index]
            "total_games": int(row["total_games"]),  # type: ignore[index]
            "total_participations": int(row["total_participations"]),  # type: ignore[index]
            "total_points": int(row["total_points"]),  # type: ignore[index]
        }
        cache.set_json(stats_key, stats)

    leading_colleges = (
        winner.tied_colleges
        if winner.is_tie
        else ([winner.winning_college] if winner.winning_college is not None else [])
    )

    return AdminDashboardSummary(
        total_participating_colleges=stats["total_colleges"],
        total_registered_students=stats["total_students"],
        total_games=stats["total_games"],
        total_participation_records=stats["total_participations"],
        total_points_distributed=stats["total_points"],
        current_leading_colleges=leading_colleges,
        is_tie=winner.is_tie,
        winner_status=winner,
        college_leaderboard=leaderboard,
        cached=lb_cached and stats_cached,
    )


def get_admin_individual_records(db: Database) -> list[IndividualParticipationRecord]:
    """Return all participation records (legacy compatibility export for admin router)."""
    with db.connection() as conn:
        rows = conn.fetchall(
            """
            SELECT
                p.id AS participation_id,
                s.id AS student_id,
                s.full_name AS student_name,
                s.email AS student_email,
                COALESCE(c.name, s.custom_college_name, '') AS college_name,
                g.id AS game_id,
                g.name AS game_name,
                p.result,
                p.points,
                p.is_valid,
                v.full_name AS volunteer_name,
                p.notes,
                p.created_at,
                p.updated_at
            FROM participations p
            JOIN users s ON s.id = p.student_id
            LEFT JOIN colleges c ON c.id = s.college_id
            JOIN games g ON g.id = p.game_id
            JOIN users v ON v.id = p.volunteer_id
            ORDER BY p.created_at DESC, p.id DESC
            """
        )
    return [
        IndividualParticipationRecord(
            participation_id=int(r["participation_id"]),
            student_id=int(r["student_id"]),
            student_name=str(r["student_name"]),
            student_email=str(r["student_email"]),
            college_name=str(r["college_name"]),
            game_id=int(r["game_id"]),
            game_name=str(r["game_name"]),
            result=str(r["result"]),  # type: ignore[arg-type]
            points=int(r["points"]),
            is_valid=bool(r["is_valid"]),
            volunteer_name=str(r["volunteer_name"]),
            notes=str(r["notes"]),
            created_at=str(r["created_at"]),
            updated_at=str(r["updated_at"]),
        )
        for r in rows
    ]


def correct_participation(
    db: Database,
    cache: CacheService,
    admin_id: int,
    participation_id: int,
    is_valid: Optional[bool],
    result: Optional[str],
    notes: Optional[str],
) -> IndividualParticipationRecord:
    """Update participation record atomically (legacy compatibility export for admin router)."""
    with db.transaction() as conn:
        existing = conn.fetchone_for_update(
            "SELECT * FROM participations WHERE id = ?",
            (participation_id,),
        )
        if existing is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={"code": "PARTICIPATION_NOT_FOUND", "message": "Participation record not found"},
            )

        new_result = result if result is not None else str(existing["result"])
        if new_result not in POINTS_BY_RESULT:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"code": "INVALID_RESULT", "message": "Invalid result value"},
            )
        new_points = POINTS_BY_RESULT[new_result]
        new_is_valid = bool(existing["is_valid"]) if is_valid is None else bool(is_valid)
        new_notes = str(existing["notes"]) if notes is None else notes.strip()

        valid_val = new_is_valid if db.is_postgres else (1 if new_is_valid else 0)
        now_expr = "NOW()" if db.is_postgres else "datetime('now')"

        conn.execute(
            f"""
            UPDATE participations
            SET result = ?, points = ?, is_valid = ?, notes = ?, updated_at = {now_expr}
            WHERE id = ?
            """,
            (new_result, new_points, valid_val, new_notes, participation_id),
        )

        record_audit_event(
            conn,
            request_id="",
            actor_id=admin_id,
            actor_role="admin",
            action="PARTICIPATION_UPDATED",
            entity_type="participation",
            entity_id=str(participation_id),
            outcome="success",
            details={
                "previous_result": existing["result"],
                "previous_points": int(existing["points"]),
                "previous_is_valid": bool(existing["is_valid"]),
                "new_result": new_result,
                "new_points": new_points,
                "new_is_valid": new_is_valid,
                "notes": new_notes,
            },
        )

    cache.invalidate_competition_caches()
    with db.connection() as conn:
        row = conn.fetchone(
            """
            SELECT
                p.id AS participation_id,
                s.id AS student_id,
                s.full_name AS student_name,
                s.email AS student_email,
                COALESCE(c.name, s.custom_college_name, '') AS college_name,
                g.id AS game_id,
                g.name AS game_name,
                p.result,
                p.points,
                p.is_valid,
                v.full_name AS volunteer_name,
                p.notes,
                p.created_at,
                p.updated_at
            FROM participations p
            JOIN users s ON s.id = p.student_id
            LEFT JOIN colleges c ON c.id = s.college_id
            JOIN games g ON g.id = p.game_id
            JOIN users v ON v.id = p.volunteer_id
            WHERE p.id = ?
            """,
            (participation_id,),
        )
    assert row is not None
    return IndividualParticipationRecord(
        participation_id=int(row["participation_id"]),
        student_id=int(row["student_id"]),
        student_name=str(row["student_name"]),
        student_email=str(row["student_email"]),
        college_name=str(row["college_name"]),
        game_id=int(row["game_id"]),
        game_name=str(row["game_name"]),
        result=str(row["result"]),  # type: ignore[arg-type]
        points=int(row["points"]),
        is_valid=bool(row["is_valid"]),
        volunteer_name=str(row["volunteer_name"]),
        notes=str(row["notes"]),
        created_at=str(row["created_at"]),
        updated_at=str(row["updated_at"]),
    )


def get_audit_logs(db: Database, limit: int = 100) -> list[AuditLogItem]:
    """Return audit logs (legacy compatibility export for admin router)."""
    with db.connection() as conn:
        rows = conn.fetchall(
            """
            SELECT
                a.id,
                a.request_id,
                a.actor_id,
                u.full_name AS actor_name,
                a.actor_role,
                a.action,
                a.entity_type,
                a.entity_id,
                a.outcome,
                a.reason_code,
                a.details_json,
                a.created_at
            FROM audit_logs a
            LEFT JOIN users u ON u.id = a.actor_id
            ORDER BY a.id DESC
            LIMIT ?
            """,
            (limit,),
        )
    items: list[AuditLogItem] = []
    for r in rows:
        raw_details = r["details_json"]
        parsed = raw_details if isinstance(raw_details, dict) else json.loads(raw_details or "{}")
        items.append(
            AuditLogItem(
                id=int(r["id"]),
                request_id=str(r["request_id"]),
                actor_id=int(r["actor_id"]) if r.get("actor_id") is not None else None,
                actor_name=str(r["actor_name"]) if r.get("actor_name") else None,
                actor_role=str(r["actor_role"]),
                action=str(r["action"]),
                entity_type=str(r["entity_type"]),
                entity_id=str(r["entity_id"]) if r.get("entity_id") is not None else None,
                outcome=str(r["outcome"]),
                reason_code=str(r["reason_code"]),
                details=parsed,
                created_at=str(r["created_at"]),
            )
        )
    return items


__all__ = [
    "POINTS_BY_RESULT",
    "QRResolutionResult",
    "RESULT_LABELS",
    "TIE_BREAKING_RULE",
    "clear_live_graph_hooks",
    "compute_college_leaderboard",
    "correct_participation",
    "determine_winner",
    "get_admin_dashboard",
    "get_admin_individual_records",
    "get_assigned_games",
    "get_audit_logs",
    "get_volunteer_history",
    "get_volunteer_profile",
    "hash_ip",
    "issue_student_qr",
    "record_audit_event",
    "record_qr_scan_and_audit",
    "register_live_graph_hook",
    "resolve_and_verify_qr",
    "resolve_request_id",
    "submit_participation",
    "unregister_live_graph_hook",
    "verify_qr_for_game",
    "verify_qr_token_for_scan",
    "verify_volunteer_game_assignment",
]
