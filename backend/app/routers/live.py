"""Real-time Live Graph HTTP snapshot and SSE streaming endpoints."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
import os
import threading
import time
from typing import AsyncIterator, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from ..config import Settings, get_settings

try:
    from ..config import is_serverless_runtime as _config_is_serverless_runtime
except ImportError:  # pragma: no cover - fallback when config helper is absent
    _config_is_serverless_runtime = None
from ..db import Database
from ..engine.telemetry_engine import matches_if_none_match
from ..security import (
    AuthenticatedUser,
    authenticate_bearer_token,
)
from ..services.audit_service import resolve_request_id
from ..services.live_graph import (
    LiveGraphAggregator,
    LiveGraphSnapshotPayload,
    SubscriberCapacityError,
)

router = APIRouter(tags=["Live Graph"])
_v2_router = APIRouter(prefix="/api/live", tags=["Live Graph"])
_v1_router = APIRouter(prefix="/api/v1/live", tags=["Live Graph"])

_optional_bearer = HTTPBearer(auto_error=False)
_APP_STATE_LOCK = threading.Lock()
_SESSION_RECHECK_INTERVAL_SECONDS = 30.0


def is_serverless_runtime(settings: Optional[Settings] = None) -> bool:
    """Return True when running inside a serverless runtime (e.g., Vercel)."""
    if _config_is_serverless_runtime is not None:
        return bool(_config_is_serverless_runtime(settings))
    if settings is not None and bool(getattr(settings, "is_vercel", False)):
        return True
    raw_vercel = os.getenv("VERCEL", "").strip().lower()
    if raw_vercel in {"1", "true", "yes", "on"}:
        return True
    return bool(os.getenv("VERCEL_ENV", "").strip())


async def get_live_graph_aggregator(request: Request) -> LiveGraphAggregator:
    """Return the app-scoped `LiveGraphAggregator`, lazily attaching it to `app.state`."""
    existing = getattr(request.app.state, "live_graph", None)
    if isinstance(existing, LiveGraphAggregator):
        return existing
    db: Database = request.app.state.db
    with _APP_STATE_LOCK:
        existing = getattr(request.app.state, "live_graph", None)
        if isinstance(existing, LiveGraphAggregator):
            return existing
        settings: Settings = getattr(request.app.state, "settings", get_settings())
        configured_cap = getattr(settings, "live_sse_max_per_user", None)
        if isinstance(configured_cap, int) and configured_cap > 0:
            max_per_user: Optional[int] = configured_cap
        elif getattr(settings, "environment", "") != "test":
            max_per_user = 5
        else:
            max_per_user = None
        cache = getattr(request.app.state, "cache", None)
        aggregator = LiveGraphAggregator(
            db=db,
            cache=cache,
            max_subscribers_per_user=max_per_user,
        )
        request.app.state.live_graph = aggregator
        return aggregator


async def _get_authenticated_live_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_optional_bearer),
) -> AuthenticatedUser:
    """Authenticate `GET /api/live/graph-snapshot` off the event loop (DB + Redis I/O)."""
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "UNAUTHORIZED", "message": "Authentication required"},
        )
    db: Database = request.app.state.db
    settings: Settings = getattr(request.app.state, "settings", get_settings())
    if db.is_postgres:
        return await asyncio.to_thread(
            authenticate_bearer_token, credentials.credentials.strip(), db, settings, request=request
        )
    return authenticate_bearer_token(credentials.credentials.strip(), db, settings, request=request)


def _extract_sse_token(
    credentials: Optional[HTTPAuthorizationCredentials],
    token: Optional[str],
    access_token: Optional[str],
) -> str:
    if credentials is not None and credentials.scheme.lower() == "bearer" and credentials.credentials:
        return credentials.credentials.strip()
    if token is not None and token.strip():
        return token.strip()
    if access_token is not None and access_token.strip():
        return access_token.strip()
    return ""


def _authenticate_sse_client(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials],
    token: Optional[str],
    access_token: Optional[str],
    db: Database,
    settings: Settings,
) -> AuthenticatedUser:
    """Authenticate SSE request via `Authorization: Bearer` header or query token fallback."""
    raw_token = _extract_sse_token(credentials, token, access_token)
    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={"code": "UNAUTHORIZED", "message": "Authentication required"},
        )
    return authenticate_bearer_token(raw_token, db, settings, request=request)


@_v2_router.get("/graph-snapshot", response_model=LiveGraphSnapshotPayload)
@_v1_router.get("/graph-snapshot", response_model=LiveGraphSnapshotPayload)
async def get_graph_snapshot(
    request: Request,
    _: AuthenticatedUser = Depends(_get_authenticated_live_user),
    live_graph: LiveGraphAggregator = Depends(get_live_graph_aggregator),
) -> Response:
    """Return cached pre-aggregated Live Graph snapshot for `/home` and `/admin`."""
    request_id = resolve_request_id(request)
    payload_bytes, etag = await live_graph.get_snapshot_json_bytes_and_etag(request_id=request_id)
    headers = {
        "ETag": etag,
        "Cache-Control": "private, max-age=0, must-revalidate",
    }
    if matches_if_none_match(request.headers.get("if-none-match"), etag):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(content=payload_bytes, media_type="application/json", headers=headers)


@_v2_router.get("/graph-stream")
@_v1_router.get("/graph-stream")
async def stream_live_graph(
    request: Request,
    token: Optional[str] = Query(default=None, max_length=4096),
    access_token: Optional[str] = Query(default=None, max_length=4096),
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_optional_bearer),
    live_graph: LiveGraphAggregator = Depends(get_live_graph_aggregator),
) -> StreamingResponse:
    """Stream debounced `graph_update` SSE events and `15s` heartbeats."""
    request_id = resolve_request_id(request)
    db: Database = request.app.state.db
    settings: Settings = getattr(request.app.state, "settings", get_settings())
    raw_token = _extract_sse_token(credentials, token, access_token)
    user = await asyncio.to_thread(
        _authenticate_sse_client, request, credentials, token, access_token, db, settings
    )

    if is_serverless_runtime(settings):
        initial_snapshot, initial_version = await live_graph.get_snapshot_with_version(
            request_id=request_id
        )
        initial_sse = (
            f"id: {initial_version}\n"
            f"event: graph_update\n"
            f"data: {initial_snapshot.model_dump_json()}\n\n"
        ).encode("utf-8")
        polling_sse = (
            "event: serverless_polling\n"
            'data: {"serverless_polling":true,"poll_interval_ms":10000,"snapshot_url":"/api/live/graph-snapshot"}\n\n'
        ).encode("utf-8")

        async def _serverless_event_stream() -> AsyncIterator[bytes]:
            yield initial_sse
            yield polling_sse

        return StreamingResponse(
            _serverless_event_stream(),
            media_type="text/event-stream",
            headers={
                "X-Serverless-Polling": "true",
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
            },
        )

    try:
        sub = await live_graph.subscribe(
            user_id=user.id,
            role=user.role,
            session_id=user.session_id,
            request_id=request_id,
        )
    except SubscriberCapacityError as exc:
        if type(exc).__name__ == "UserSubscriberCapacityError":
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail={"code": "TOO_MANY_LIVE_STREAMS", "message": str(exc)},
                headers={"Retry-After": "5"},
            ) from exc
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"code": "LIVE_STREAM_AT_CAPACITY", "message": str(exc)},
            headers={"Retry-After": "5"},
        ) from exc

    try:
        initial_snapshot, initial_version = await live_graph.get_snapshot_with_version(
            request_id=request_id
        )
        initial_sse = (
            f"id: {initial_version}\n"
            f"event: graph_update\n"
            f"data: {initial_snapshot.model_dump_json()}\n\n"
        ).encode("utf-8")
    except Exception:
        live_graph.unsubscribe(sub.subscriber_id, request_id=request_id)
        raise

    async def _is_session_still_valid() -> bool:
        try:
            await asyncio.to_thread(authenticate_bearer_token, raw_token, db, settings)
            return True
        except HTTPException:
            return False
        except Exception:
            return True

    async def _event_stream() -> AsyncIterator[bytes]:
        last_sent_version = initial_version
        last_session_check = time.monotonic()
        try:
            yield initial_sse
            while True:
                try:
                    frame = await asyncio.wait_for(
                        sub.queue.get(),
                        timeout=live_graph.heartbeat_seconds,
                    )
                except asyncio.TimeoutError:
                    if await request.is_disconnected():
                        break
                    now = time.monotonic()
                    if (now - last_session_check) >= _SESSION_RECHECK_INTERVAL_SECONDS:
                        last_session_check = now
                        if not await _is_session_still_valid():
                            break
                    hb_payload = json.dumps(
                        {"ts": datetime.now(timezone.utc).isoformat()},
                        separators=(",", ":"),
                    )
                    yield f"event: heartbeat\ndata: {hb_payload}\n\n".encode("utf-8")
                    continue

                if frame is None:
                    break

                now = time.monotonic()
                if (now - last_session_check) >= _SESSION_RECHECK_INTERVAL_SECONDS:
                    last_session_check = now
                    if not await _is_session_still_valid():
                        break

                frame_version = int(frame.get("version") or 0)
                if frame_version <= last_sent_version:
                    continue
                last_sent_version = frame_version
                yield frame["sse_bytes"]
        except (asyncio.CancelledError, GeneratorExit):
            raise
        finally:
            live_graph.unsubscribe(sub.subscriber_id, request_id=request_id)

    return StreamingResponse(
        _event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


router.include_router(_v2_router)
router.include_router(_v1_router)
