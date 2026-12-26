"""Atomic audit logging and structured correlation helpers for Envision."""

from __future__ import annotations

import hashlib
import json
import logging
import re
import secrets
from typing import Any, Optional

from fastapi import Request

from ..db import DBConnection

logger = logging.getLogger("envision.audit")

_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


def hash_ip(ip: str) -> str:
    """Return a non-reversible truncated SHA-256 hash of a client IP address."""
    if not ip:
        return ""
    return hashlib.sha256(ip.encode("utf-8", errors="ignore")).hexdigest()[:16]


def resolve_request_id(request: Optional[Request] = None) -> str:
    """Resolve the correlation request ID from request state, header, or generate a new one."""
    if request is not None:
        state_id = getattr(request.state, "request_id", None)
        if state_id:
            return str(state_id)
        hdr = request.headers.get("x-request-id", "").strip()
        if hdr and _REQUEST_ID_RE.match(hdr):
            request.state.request_id = hdr
            return hdr
        generated = f"req_{secrets.token_hex(8)}"
        request.state.request_id = generated
        return generated
    return f"req_{secrets.token_hex(8)}"


def record_audit_event(
    conn: DBConnection,
    *,
    request_id: str,
    actor_id: Optional[int],
    actor_role: str,
    action: str,
    entity_type: str,
    entity_id: Optional[Any],
    outcome: str,
    reason_code: Optional[str] = None,
    ip_hash: Optional[str] = None,
    details: Optional[dict[str, Any]] = None,
) -> int:
    """Atomically insert an immutable `audit_logs` record inside the active transaction."""
    clean_request_id = str(request_id or "")[:64]
    clean_actor_id = int(actor_id) if actor_id is not None else None
    clean_role = str(actor_role or "anonymous")[:32]
    clean_action = str(action)[:64]
    clean_entity_type = str(entity_type)[:64]
    clean_entity_id = str(entity_id) if entity_id is not None else None
    clean_outcome = str(outcome or "success")[:32]
    clean_reason_code = str(reason_code or "")[:64]
    clean_ip_hash = str(ip_hash or "")[:128]
    details_payload = details if isinstance(details, dict) else {}
    details_json = json.dumps(details_payload, separators=(",", ":"), default=str)

    audit_id = conn.insert_and_get_id(
        """
        INSERT INTO audit_logs (
            request_id, actor_id, actor_role, action, entity_type, entity_id,
            outcome, reason_code, ip_hash, details_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            clean_request_id,
            clean_actor_id,
            clean_role,
            clean_action,
            clean_entity_type,
            clean_entity_id,
            clean_outcome,
            clean_reason_code,
            clean_ip_hash,
            details_json,
        ),
    )

    logger.info(
        json.dumps(
            {
                "event": "audit_event",
                "audit_id": audit_id,
                "request_id": clean_request_id,
                "actor_id": clean_actor_id,
                "actor_role": clean_role,
                "action": clean_action,
                "entity_type": clean_entity_type,
                "entity_id": clean_entity_id,
                "outcome": clean_outcome,
                "reason_code": clean_reason_code,
            },
            default=str,
        )
    )
    return audit_id
