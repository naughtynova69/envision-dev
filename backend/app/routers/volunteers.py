"""Volunteer endpoints — assigned games, QR verification, and participation submission."""

from fastapi import APIRouter, Depends, Request

from ..cache import CacheService
from ..db import Database
from ..rate_limit import limiter
from ..schemas import (
    AssignedGameItem,
    ParticipationSubmitRequest,
    ParticipationSubmitResponse,
    QRVerifyRequest,
    QRVerifyResponse,
    VolunteerHistoryItem,
    VolunteerHistoryResponse,
)
from ..security import AuthenticatedUser, get_db, require_volunteer
from ..services import RESULT_LABELS, submit_participation, verify_qr_for_game

router = APIRouter(prefix="/api/v1", tags=["Volunteers"])


def get_cache(request: Request) -> CacheService:
    return request.app.state.cache


@router.get("/volunteers/me/games", response_model=list[AssignedGameItem])
def get_assigned_games(
    user: AuthenticatedUser = Depends(require_volunteer),
    db: Database = Depends(get_db),
) -> list[AssignedGameItem]:
    active_literal = "TRUE" if db.is_postgres else "1"
    with db.connection() as conn:
        rows = conn.fetchall(
            f"""
            SELECT g.id AS game_id, g.name AS game_name, g.category, g.description
            FROM volunteer_game_assignments vga
            JOIN games g ON g.id = vga.game_id
            WHERE vga.volunteer_id = ? AND g.is_active = {active_literal}
            ORDER BY g.name ASC
            """,
            (user.id,),
        )
    return [
        AssignedGameItem(
            game_id=int(r["game_id"]),
            game_name=r["game_name"],
            category=r["category"],
            description=r["description"],
        )
        for r in rows
    ]


@router.get("/volunteers/me/history", response_model=VolunteerHistoryResponse)
def get_volunteer_history(
    user: AuthenticatedUser = Depends(require_volunteer),
    db: Database = Depends(get_db),
) -> VolunteerHistoryResponse:
    with db.connection() as conn:
        rows = conn.fetchall(
            """
            SELECT
                p.id AS participation_id,
                s.full_name AS student_name,
                c.name AS college_name,
                g.name AS game_name,
                p.result,
                p.points,
                p.is_valid,
                p.notes,
                p.created_at
            FROM participations p
            JOIN users s ON s.id = p.student_id
            JOIN colleges c ON c.id = s.college_id
            JOIN games g ON g.id = p.game_id
            WHERE p.volunteer_id = ?
            ORDER BY p.created_at DESC, p.id DESC
            """,
            (user.id,),
        )
    records = [
        VolunteerHistoryItem(
            participation_id=int(r["participation_id"]),
            student_name=r["student_name"],
            college_name=r["college_name"],
            game_name=r["game_name"],
            result=RESULT_LABELS[r["result"]],  # type: ignore[arg-type]
            points_awarded=int(r["points"]),
            is_valid=bool(r["is_valid"]),
            notes=r["notes"],
            recorded_at=str(r["created_at"]),
        )
        for r in rows
    ]
    return VolunteerHistoryResponse(volunteer_name=user.full_name, records=records)


@router.post("/qr/verify", response_model=QRVerifyResponse)
@limiter.limit("30/minute")
def verify_qr(
    request: Request,
    payload: QRVerifyRequest,
    user: AuthenticatedUser = Depends(require_volunteer),
    db: Database = Depends(get_db),
) -> QRVerifyResponse:
    return verify_qr_for_game(
        db=db,
        volunteer_id=user.id,
        qr_token=payload.qr_token,
        game_id=payload.game_id,
    )


@router.post("/participation", response_model=ParticipationSubmitResponse)
@limiter.limit("60/minute")
def record_participation(
    request: Request,
    payload: ParticipationSubmitRequest,
    user: AuthenticatedUser = Depends(require_volunteer),
    db: Database = Depends(get_db),
    cache: CacheService = Depends(get_cache),
) -> ParticipationSubmitResponse:
    return submit_participation(
        db=db,
        cache=cache,
        volunteer_id=user.id,
        qr_token=payload.qr_token,
        game_id=payload.game_id,
        result=payload.result,
        idempotency_key=payload.idempotency_key,
        notes=payload.notes,
    )
