"""Authentication endpoints for Envision."""

import re
import secrets
from fastapi import APIRouter, Depends, HTTPException, Request, status

from ..config import Settings
from ..db import Database, DuplicateRecordError
from ..rate_limit import limiter
from ..schemas import (
    CCCodeOption,
    CollegeOption,
    LoginRequest,
    LoginResponse,
    StudentRegisterRequest,
    UserProfile,
)
from ..security import (
    AuthenticatedUser,
    create_access_token,
    get_app_settings,
    get_current_user,
    get_db,
    hash_password,
    validate_cc_code,
    validate_college_email,
    validate_phone,
    verify_password,
)

router = APIRouter(prefix="/api/v1/auth", tags=["Authentication"])


@router.post("/login", response_model=LoginResponse)
@limiter.limit("5/minute")
def login(
    request: Request,
    payload: LoginRequest,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> LoginResponse:
    email = validate_college_email(payload.email)
    with db.connection() as conn:
        user = conn.fetchone(
            """
            SELECT u.id, u.email, u.full_name, u.password_hash, u.role, u.is_active,
                   u.phone, u.cc_code, c.name AS college_name
            FROM users u
            LEFT JOIN colleges c ON c.id = u.college_id
            WHERE LOWER(u.email) = LOWER(?)
            """,
            (email,),
        )
    if user is None or not bool(user["is_active"]) or not verify_password(payload.password, user["password_hash"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )

    token = create_access_token(
        user_id=int(user["id"]),
        role=user["role"],
        email=user["email"],
        settings=settings,
    )
    return LoginResponse(
        access_token=token,
        user=UserProfile(
            id=int(user["id"]),
            email=user["email"],
            full_name=user["full_name"],
            role=user["role"],
            college_name=user["college_name"],
            phone=user["phone"],
            cc_code=user["cc_code"],
        ),
    )


@router.get("/me", response_model=UserProfile)
def me(user: AuthenticatedUser = Depends(get_current_user)) -> UserProfile:
    return UserProfile(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=user.role,  # type: ignore[arg-type]
        college_name=user.college_name,
        phone=user.phone,
        cc_code=user.cc_code,
    )


@router.get("/colleges", response_model=list[CollegeOption])
def list_colleges(db: Database = Depends(get_db)) -> list[CollegeOption]:
    with db.connection() as conn:
        rows = conn.fetchall("SELECT id, name, code FROM colleges ORDER BY name ASC")
    return [CollegeOption(id=int(r["id"]), name=r["name"], code=r["code"]) for r in rows]


@router.get("/cc-codes", response_model=list[CCCodeOption])
def list_cc_codes(db: Database = Depends(get_db)) -> list[CCCodeOption]:
    with db.connection() as conn:
        rows = conn.fetchall("SELECT id, name, code, created_at FROM cc_codes ORDER BY name ASC")
    return [
        CCCodeOption(id=int(r["id"]), name=r["name"], code=r["code"], created_at=str(r["created_at"]))
        for r in rows
    ]


def _make_short_code(prefix: str, label: str) -> str:
    tokens = [t for t in re.split(r"[^A-Za-z0-9]+", label.upper()) if t]
    if not tokens:
        base = f"{prefix}{secrets.token_hex(2).upper()}"
    elif len(tokens) >= 2:
        base = "".join(t[0] for t in tokens[:4])
        if len(base) < 3:
            base = tokens[0][:4]
    else:
        base = tokens[0][:5]
    return f"{prefix}{base}" if prefix and not base.startswith(prefix) else base


@router.post("/register", response_model=LoginResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("5/minute")
def register_student(
    request: Request,
    payload: StudentRegisterRequest,
    db: Database = Depends(get_db),
    settings: Settings = Depends(get_app_settings),
) -> LoginResponse:
    email = validate_college_email(payload.email)
    phone = validate_phone(payload.phone)
    if payload.password != payload.confirm_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Passwords do not match",
        )

    other_college = (payload.other_college_name or "").strip()
    other_cc = (payload.other_cc_name or "").strip()
    raw_cc = (payload.cc_code or "").strip()

    if not payload.college_id and len(other_college) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please select a college or enter your college name",
        )
    if not raw_cc and len(other_cc) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please select a CC code or enter your CC name",
        )

    with db.transaction() as conn:
        if other_college:
            college = conn.fetchone(
                "SELECT id, name, code FROM colleges WHERE LOWER(name) = LOWER(?)",
                (other_college,),
            )
            if college is None:
                base_code = _make_short_code("", other_college)[:12] or "COL"
                code_candidate = base_code
                while conn.fetchone("SELECT id FROM colleges WHERE UPPER(code) = UPPER(?)", (code_candidate,)):
                    code_candidate = f"{base_code[:8]}-{secrets.token_hex(1).upper()}"
                cid = conn.insert_and_get_id(
                    "INSERT INTO colleges (name, code) VALUES (?, ?)",
                    (other_college, code_candidate),
                )
                college = {"id": cid, "name": other_college, "code": code_candidate}
                request.app.state.cache.invalidate_competition_caches()
        else:
            college = conn.fetchone("SELECT id, name, code FROM colleges WHERE id = ?", (payload.college_id,))
            if college is None:
                raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="College not found")

        if other_cc:
            cc_row = conn.fetchone(
                "SELECT id, name, code FROM cc_codes WHERE LOWER(name) = LOWER(?) OR UPPER(code) = UPPER(?)",
                (other_cc, other_cc),
            )
            if cc_row is None:
                base_cc = _make_short_code("CC-", other_cc)[:24]
                cc_candidate = base_cc
                while conn.fetchone("SELECT id FROM cc_codes WHERE UPPER(code) = UPPER(?)", (cc_candidate,)):
                    cc_candidate = f"{base_cc[:18]}-{secrets.token_hex(1).upper()}"
                conn.insert_and_get_id(
                    "INSERT INTO cc_codes (name, code) VALUES (?, ?)",
                    (other_cc, cc_candidate),
                )
                cc_code = cc_candidate
            else:
                cc_code = cc_row["code"]
        else:
            cc_code = validate_cc_code(raw_cc)

        qr_token = f"ENV-{college['code']}-{secrets.token_hex(3).upper()}"
        pw_hash = hash_password(payload.password)
        try:
            user_id = conn.insert_and_get_id(
                """
                INSERT INTO users (email, full_name, password_hash, role, college_id, phone, cc_code, qr_token)
                VALUES (?, ?, ?, 'student', ?, ?, ?, ?)
                """,
                (email, payload.full_name.strip(), pw_hash, int(college["id"]), phone, cc_code, qr_token),
            )
        except DuplicateRecordError as exc:
            detail = (
                "Phone number is already registered"
                if "phone" in str(exc).lower()
                else "Email is already registered"
            )
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)

    token = create_access_token(user_id=user_id, role="student", email=email, settings=settings)
    return LoginResponse(
        access_token=token,
        user=UserProfile(
            id=user_id,
            email=email,
            full_name=payload.full_name.strip(),
            role="student",
            college_name=college["name"],
            phone=phone,
            cc_code=cc_code,
        ),
    )
