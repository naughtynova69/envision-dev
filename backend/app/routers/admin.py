"""Thin admin control plane router exposing `/api/admin/*` and `/api/v1/admin/*` aliases."""

from __future__ import annotations

import json
from typing import Any, Callable, Optional, Union

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import Field

from ..cache import CacheService
from ..config import Settings
from ..db import Database
from ..rate_limit import get_client_ip, limiter
from ..schemas import (
    AdminCCCodeCreateRequest,
    AdminCCCodeUpdateRequest,
    AdminCollegeCreateRequest,
    AdminCollegeUpdateRequest,
    AdminCreateUserRequest,
    AdminCreateUserResponse,
    AdminDashboardSummary,
    AdminIndividualRecordsResponse,
    AdminUpdateUserRequest,
    AdminUserDirectoryItem,
    AdminUsersListResponse,
    AssignedGameItem,
    AuditLogsResponse,
    AuditModeResponse,
    AuditModeUpdateRequest,
    CCCodeOption,
    CollegeLeaderboardResponse,
    CollegeScoreItem,
    CSVImportResponse,
    IndividualParticipationRecord,
    ParticipationAdjustRequest,
    ParticipationCorrectionRequest,
    StrictSchema,
    TOTPConfirmRequest,
    TOTPConfirmResponse,
    TOTPSetupResponse,
    WinnerDeterminationResponse,
)
from ..security import AuthenticatedUser, get_app_settings, get_db, require_admin
from ..services.admin_service import (
    AdminCollegeItem,
    AdminCollegeMergeResult,
    adjust_participation,
    confirm_admin_totp,
    correct_participation,
    create_or_toggle_cc_code,
    create_or_update_college,
    create_user,
    get_audit_mode,
    get_college_leaderboard,
    get_dashboard_summary,
    get_winner_status,
    import_users_csv,
    list_audit_logs,
    list_cc_codes,
    list_colleges,
    list_participations,
    list_users,
    set_audit_mode,
    setup_admin_totp,
    update_user,
)
from ..services.audit_service import hash_ip, resolve_request_id

router = APIRouter(tags=["Admin"])
_v2_router = APIRouter(prefix="/api/admin", tags=["Admin"])
_v1_router = APIRouter(prefix="/api/v1/admin", tags=["Admin"])


class AdminCollegeMergeRequest(StrictSchema):
    target_college_id: int = Field(..., gt=0)


def get_cache(request: Request) -> Optional[CacheService]:
    return getattr(request.app.state, "cache", None)


def _get_live_graph_hook(request: Request) -> Optional[Callable[[dict[str, Any]], None]]:
    live_graph = getattr(request.app.state, "live_graph", None)
    if live_graph is None:
        return None
    if callable(live_graph):
        return live_graph
    for attr in ("on_participation_recorded", "notify", "publish_event"):
        fn = getattr(live_graph, attr, None)
        if callable(fn):
            return fn
    return None


def _ctx(request: Request, settings: Settings) -> tuple[str, str]:
    request_id = resolve_request_id(request)
    client_ip = get_client_ip(request, trusted_proxies=settings.trusted_proxies)
    return request_id, hash_ip(client_ip)


# ---------------------------------------------------------------------------
# Dashboard, Leaderboard & Winner/Tie Status
# ---------------------------------------------------------------------------
@_v2_router.get("/dashboard", response_model=AdminDashboardSummary)
@_v1_router.get("/dashboard", response_model=AdminDashboardSummary)
def get_dashboard(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
) -> AdminDashboardSummary:
    return get_dashboard_summary(db, cache)


@_v2_router.get("/colleges/scores", response_model=list[CollegeScoreItem])
@_v1_router.get("/colleges/scores", response_model=list[CollegeScoreItem])
def get_college_scores(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
) -> list[CollegeScoreItem]:
    leaderboard, _ = get_college_leaderboard(db, cache)
    return leaderboard


@_v2_router.get("/leaderboard/colleges", response_model=CollegeLeaderboardResponse)
@_v1_router.get("/leaderboard/colleges", response_model=CollegeLeaderboardResponse)
def get_colleges_leaderboard(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
) -> CollegeLeaderboardResponse:
    leaderboard, cached = get_college_leaderboard(db, cache)
    return CollegeLeaderboardResponse(colleges=leaderboard, cached=cached)


@_v2_router.get("/winner", response_model=WinnerDeterminationResponse)
@_v1_router.get("/winner", response_model=WinnerDeterminationResponse)
def get_winner(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
) -> WinnerDeterminationResponse:
    leaderboard, _ = get_college_leaderboard(db, cache)
    return get_winner_status(leaderboard)


# ---------------------------------------------------------------------------
# All The Details & Score Adjustments Ledger
# ---------------------------------------------------------------------------
@_v2_router.get("/participations", response_model=AdminIndividualRecordsResponse)
@_v1_router.get("/participations", response_model=AdminIndividualRecordsResponse)
@_v1_router.get("/leaderboard/students", response_model=AdminIndividualRecordsResponse)
def get_participations_list(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    college_id: Optional[int] = Query(default=None, gt=0),
    game_id: Optional[int] = Query(default=None, gt=0),
    status_param: Optional[str] = Query(default=None, alias="status"),
    search: Optional[str] = Query(default=None, max_length=200),
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> AdminIndividualRecordsResponse:
    return list_participations(
        db,
        page=page,
        page_size=page_size,
        college_id=college_id,
        game_id=game_id,
        status_filter=status_param,
        search=search,
    )


@_v2_router.post("/participations/{participation_id}/adjust", response_model=IndividualParticipationRecord)
@_v1_router.post("/participations/{participation_id}/adjust", response_model=IndividualParticipationRecord)
@limiter.limit("60/minute")
def adjust_participation_record(
    request: Request,
    participation_id: int,
    payload: ParticipationAdjustRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> IndividualParticipationRecord:
    request_id, ip_hash = _ctx(request, settings)
    idem_key = request.headers.get("idempotency-key")
    return adjust_participation(
        db=db,
        cache=cache,
        admin_id=admin.id,
        participation_id=participation_id,
        action=payload.action,
        result=payload.result,
        reason=payload.reason,
        request_id=request_id,
        ip_hash=ip_hash,
        idempotency_key=idem_key,
        endpoint=f"/api/admin/participations/{participation_id}/adjust",
        live_graph_hook=_get_live_graph_hook(request),
    )


@_v2_router.patch("/participations/{participation_id}", response_model=IndividualParticipationRecord)
@_v2_router.patch("/participation/{participation_id}", response_model=IndividualParticipationRecord)
@_v1_router.patch("/participations/{participation_id}", response_model=IndividualParticipationRecord)
@_v1_router.patch("/participation/{participation_id}", response_model=IndividualParticipationRecord)
@limiter.limit("60/minute")
def patch_participation_record(
    request: Request,
    participation_id: int,
    payload: ParticipationCorrectionRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> IndividualParticipationRecord:
    request_id, ip_hash = _ctx(request, settings)
    return correct_participation(
        idempotency_key=request.headers.get("idempotency-key"),
        endpoint=f"/api/admin/participations/{participation_id}",
        db=db,
        cache=cache,
        admin_id=admin.id,
        participation_id=participation_id,
        is_valid=payload.is_valid,
        result=payload.result,
        notes=payload.notes,
        reason=payload.reason,
        request_id=request_id,
        ip_hash=ip_hash,
        live_graph_hook=_get_live_graph_hook(request),
    )


# ---------------------------------------------------------------------------
# Colleges ("Other" Custom College Approval/Merge) & CC Codes
# ---------------------------------------------------------------------------
@_v2_router.get("/colleges", response_model=list[AdminCollegeItem])
@_v1_router.get("/colleges", response_model=list[AdminCollegeItem])
def get_colleges(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> list[AdminCollegeItem]:
    return list_colleges(db)


@_v2_router.post("/colleges", response_model=AdminCollegeItem, status_code=status.HTTP_201_CREATED)
@_v1_router.post("/colleges", response_model=AdminCollegeItem, status_code=status.HTTP_201_CREATED)
@limiter.limit("30/minute")
def post_college(
    request: Request,
    payload: AdminCollegeCreateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> AdminCollegeItem:
    request_id, ip_hash = _ctx(request, settings)
    res = create_or_update_college(
        db=db,
        cache=cache,
        admin=admin,
        name=payload.name,
        code=payload.code,
        cc_code=payload.cc_code,
        approved=payload.approved,
        request_id=request_id,
        ip_hash=ip_hash,
    )
    assert isinstance(res, AdminCollegeItem)
    return res


@_v2_router.patch("/colleges/{college_id}", response_model=Union[AdminCollegeItem, AdminCollegeMergeResult])
@_v1_router.patch("/colleges/{college_id}", response_model=Union[AdminCollegeItem, AdminCollegeMergeResult])
@limiter.limit("30/minute")
def patch_college(
    request: Request,
    college_id: int,
    payload: AdminCollegeUpdateRequest,
    merge_into_college_id: Optional[int] = Query(default=None, gt=0),
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> Union[AdminCollegeItem, AdminCollegeMergeResult]:
    request_id, ip_hash = _ctx(request, settings)
    return create_or_update_college(
        db=db,
        cache=cache,
        admin=admin,
        college_id=college_id,
        name=payload.name,
        code=payload.code,
        cc_code=payload.cc_code,
        approved=payload.approved,
        merge_into_college_id=merge_into_college_id,
        request_id=request_id,
        ip_hash=ip_hash,
    )


@_v2_router.post("/colleges/{college_id}/merge", response_model=AdminCollegeMergeResult)
@_v1_router.post("/colleges/{college_id}/merge", response_model=AdminCollegeMergeResult)
@limiter.limit("20/minute")
def merge_college(
    request: Request,
    college_id: int,
    payload: AdminCollegeMergeRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> AdminCollegeMergeResult:
    request_id, ip_hash = _ctx(request, settings)
    res = create_or_update_college(
        db=db,
        cache=cache,
        admin=admin,
        college_id=college_id,
        merge_into_college_id=payload.target_college_id,
        request_id=request_id,
        ip_hash=ip_hash,
    )
    assert isinstance(res, AdminCollegeMergeResult)
    return res


@_v2_router.get("/cc-codes", response_model=list[CCCodeOption])
@_v1_router.get("/cc-codes", response_model=list[CCCodeOption])
def get_cc_codes(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> list[CCCodeOption]:
    return list_cc_codes(db)


@_v2_router.post("/cc-codes", response_model=CCCodeOption, status_code=status.HTTP_201_CREATED)
@_v1_router.post("/cc-codes", response_model=CCCodeOption, status_code=status.HTTP_201_CREATED)
@limiter.limit("30/minute")
def post_cc_code(
    request: Request,
    payload: AdminCCCodeCreateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> CCCodeOption:
    request_id, ip_hash = _ctx(request, settings)
    return create_or_toggle_cc_code(
        db=db,
        admin=admin,
        code=payload.code,
        college_name=payload.college_name,
        is_active=payload.is_active,
        request_id=request_id,
        ip_hash=ip_hash,
        cache=cache,
    )


@_v2_router.patch("/cc-codes/{cc_id}", response_model=CCCodeOption)
@_v1_router.patch("/cc-codes/{cc_id}", response_model=CCCodeOption)
@limiter.limit("30/minute")
def patch_cc_code(
    request: Request,
    cc_id: int,
    payload: AdminCCCodeUpdateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> CCCodeOption:
    request_id, ip_hash = _ctx(request, settings)
    return create_or_toggle_cc_code(
        db=db,
        admin=admin,
        cc_id=cc_id,
        college_name=payload.college_name,
        is_active=payload.is_active,
        request_id=request_id,
        ip_hash=ip_hash,
        cache=cache,
    )


# ---------------------------------------------------------------------------
# Games, Users, Volunteer Editing & Bulk CSV Import
# ---------------------------------------------------------------------------
@_v2_router.get("/games", response_model=list[AssignedGameItem])
@_v1_router.get("/games", response_model=list[AssignedGameItem])
def list_all_games(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> list[AssignedGameItem]:
    with db.connection() as conn:
        rows = conn.fetchall(
            """
            SELECT id AS game_id, name AS game_name, category, description,
                   winner_points, participant_points
            FROM games
            ORDER BY name ASC
            """
        )
    return [
        AssignedGameItem(
            game_id=int(r["game_id"]),
            game_name=str(r["game_name"]),
            category=str(r["category"]),
            description=str(r["description"]),
            winner_points=int(r["winner_points"]),
            participant_points=int(r["participant_points"]),
        )
        for r in rows
    ]


@_v2_router.get("/users", response_model=AdminUsersListResponse)
@_v1_router.get("/users", response_model=AdminUsersListResponse)
def get_users_directory(
    role: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None, max_length=200),
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> AdminUsersListResponse:
    return list_users(db, role=role, search=search)


@_v2_router.post("/users", response_model=AdminCreateUserResponse, status_code=status.HTTP_201_CREATED)
@_v1_router.post("/users", response_model=AdminCreateUserResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("30/minute")
def admin_create_user(
    request: Request,
    payload: AdminCreateUserRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> AdminCreateUserResponse:
    request_id, ip_hash = _ctx(request, settings)
    return create_user(
        idempotency_key=request.headers.get("idempotency-key"),
        endpoint="/api/admin/users",
        db=db,
        cache=cache,
        admin=admin,
        payload=payload,
        settings=settings,
        request_id=request_id,
        ip_hash=ip_hash,
    )


@_v2_router.patch("/users/{user_id}", response_model=AdminUserDirectoryItem)
@_v1_router.patch("/users/{user_id}", response_model=AdminUserDirectoryItem)
@limiter.limit("30/minute")
def admin_update_user(
    request: Request,
    user_id: int,
    payload: AdminUpdateUserRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> AdminUserDirectoryItem:
    request_id, ip_hash = _ctx(request, settings)
    return update_user(
        db=db,
        cache=cache,
        admin=admin,
        user_id=user_id,
        payload=payload,
        settings=settings,
        request_id=request_id,
        ip_hash=ip_hash,
    )


async def _extract_csv_text(request: Request) -> str:
    content_type = (request.headers.get("content-type") or "").lower()
    if "application/json" in content_type:
        raw_bytes = await request.body()
        try:
            data = json.loads(raw_bytes.decode("utf-8"))
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"code": "INVALID_JSON", "message": "Invalid JSON body"},
            ) from exc
        if not isinstance(data, dict):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"code": "INVALID_JSON", "message": "JSON body must be an object with 'csv'"},
            )
        csv_val = data.get("csv") if "csv" in data else data.get("csv_text")
        if not isinstance(csv_val, str):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"code": "MISSING_CSV", "message": "Field 'csv' or 'csv_text' is required"},
            )
        return csv_val

    if "multipart/form-data" in content_type:
        form = await request.form()
        upload = form.get("file") or form.get("csv")
        if upload is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail={"code": "MISSING_CSV", "message": "Multipart field 'file' or 'csv' is required"},
            )
        if isinstance(upload, str):
            return upload
        raw_upload = await upload.read()
        return raw_upload.decode("utf-8", errors="replace")

    raw_bytes = await request.body()
    return raw_bytes.decode("utf-8", errors="replace")


@_v2_router.post("/users/import-csv", response_model=CSVImportResponse)
@_v1_router.post("/users/import-csv", response_model=CSVImportResponse)
@limiter.limit("10/minute")
async def admin_import_users_csv(
    request: Request,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> CSVImportResponse:
    request_id, ip_hash = _ctx(request, settings)
    csv_text = await _extract_csv_text(request)
    return import_users_csv(
        db=db,
        cache=cache,
        admin=admin,
        csv_text=csv_text,
        settings=settings,
        request_id=request_id,
        ip_hash=ip_hash,
    )


# ---------------------------------------------------------------------------
# Audit Logs, Audit Mode Freeze & Admin TOTP 2FA
# ---------------------------------------------------------------------------
@_v2_router.get("/audit-logs", response_model=AuditLogsResponse)
@_v1_router.get("/audit-logs", response_model=AuditLogsResponse)
def get_audit_logs(
    cursor: Optional[int] = Query(default=None, gt=0),
    limit: int = Query(default=50, ge=1, le=200),
    actor_id: Optional[int] = Query(default=None, gt=0),
    action: Optional[str] = Query(default=None, max_length=64),
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> AuditLogsResponse:
    return list_audit_logs(
        db,
        cursor=cursor,
        limit=limit,
        actor_id=actor_id,
        action=action,
    )


@_v2_router.get("/system/audit-mode", response_model=AuditModeResponse)
@_v1_router.get("/system/audit-mode", response_model=AuditModeResponse)
def read_audit_mode(
    _: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
) -> AuditModeResponse:
    return get_audit_mode(db)


@_v2_router.post("/system/audit-mode", response_model=AuditModeResponse)
@_v1_router.post("/system/audit-mode", response_model=AuditModeResponse)
@limiter.limit("20/minute")
def update_audit_mode(
    request: Request,
    payload: AuditModeUpdateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    cache: Optional[CacheService] = Depends(get_cache),
    settings: Settings = Depends(get_app_settings),
) -> AuditModeResponse:
    request_id, ip_hash = _ctx(request, settings)
    return set_audit_mode(
        db=db,
        admin=admin,
        enabled=payload.enabled,
        read_only_freeze=payload.read_only_freeze,
        request_id=request_id,
        ip_hash=ip_hash,
        cache=cache,
    )


@_v2_router.get("/totp/setup", response_model=TOTPSetupResponse)
@_v1_router.get("/totp/setup", response_model=TOTPSetupResponse)
def admin_totp_setup(
    request: Request,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> TOTPSetupResponse:
    request_id, ip_hash = _ctx(request, settings)
    return setup_admin_totp(
        db=db,
        admin=admin,
        settings=settings,
        request_id=request_id,
        ip_hash=ip_hash,
    )


@_v2_router.post("/totp/confirm", response_model=TOTPConfirmResponse)
@_v1_router.post("/totp/confirm", response_model=TOTPConfirmResponse)
@limiter.limit("10/minute")
def admin_totp_confirm(
    request: Request,
    payload: TOTPConfirmRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> TOTPConfirmResponse:
    request_id, ip_hash = _ctx(request, settings)
    return confirm_admin_totp(
        db=db,
        admin=admin,
        code=payload.code,
        request_id=request_id,
        ip_hash=ip_hash,
    )


router.include_router(_v2_router)
router.include_router(_v1_router)
