"""Thread-safe and asyncio-friendly Live Graph aggregator with debounced DB refresh and bounded SSE fanout."""

from __future__ import annotations

import asyncio
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
import secrets
import threading
import time
from typing import Any, Optional
import weakref

from ..cache import CacheService
from ..db import DBConnection, Database
from ..engine.telemetry_engine import (
    SingleFlightGroup,
    build_optimized_live_graph_snapshot,
    compute_etag,
    dumps_json_bytes,
)
from ..schemas import (
    CollegeScoreItem,
    GameTurnoutItem,
    LiveGraphSnapshot,
    StatusBreakdown,
    StrictSchema,
    VelocityPoint,
)
from .admin_service import get_winner_status

logger = logging.getLogger("envision.live_graph")

LIVE_GRAPH_CACHE_KEY = "envision:live:graph_snapshot"
LIVE_GRAPH_GEN_KEY = "envision:live:gen"


class LiveGraphSummaryKPIs(StrictSchema):
    """Aggregate KPI counters included in Live Graph snapshots."""

    total_participating_colleges: int
    total_registered_students: int
    total_games: int
    total_participation_records: int
    total_points_distributed: int
    active_subscribers: int = 0


class LiveGraphSnapshotPayload(LiveGraphSnapshot):
    """Full Live Graph snapshot payload including summary KPIs."""

    summary_kpis: LiveGraphSummaryKPIs


class SubscriberCapacityError(Exception):
    """Raised when the bounded SSE subscriber registry reaches `max_subscribers`."""


class UserSubscriberCapacityError(SubscriberCapacityError):
    """Raised when a single user exceeds `max_subscribers_per_user` concurrent SSE streams."""


@dataclass
class LiveGraphSubscriber:
    """Bounded per-client SSE subscription state."""

    subscriber_id: str
    user_id: int
    role: str
    session_id: str
    queue: asyncio.Queue[Optional[dict[str, Any]]]
    loop: asyncio.AbstractEventLoop
    connected_at: float
    dropped_frames: int = 0
    closed: bool = False


def _log_live_event(level: int, event: str, request_id: str = "", **fields: Any) -> None:
    """Emit structured JSON log for live graph operations."""
    payload = {"event": event, "request_id": request_id, **fields}
    logger.log(level, json.dumps(payload, default=str))


def _true_literal(conn_or_db: Any) -> str:
    is_pg = (
        conn_or_db.backend == "postgres"
        if isinstance(conn_or_db, DBConnection)
        else bool(conn_or_db.is_postgres)
    )
    return "TRUE" if is_pg else "1"


def _false_literal(conn_or_db: Any) -> str:
    is_pg = (
        conn_or_db.backend == "postgres"
        if isinstance(conn_or_db, DBConnection)
        else bool(conn_or_db.is_postgres)
    )
    return "FALSE" if is_pg else "0"


def _parse_utc_timestamp(value: Any) -> Optional[datetime]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc) if value.tzinfo else value.replace(tzinfo=timezone.utc)
    raw = str(value).strip()
    if not raw:
        return None
    normalized = raw.replace("Z", "+00:00")
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def build_live_graph_snapshot(
    db: Database,
    *,
    active_subscribers: int = 0,
    velocity_bucket_minutes: int = 5,
    max_velocity_buckets: int = 60,
) -> LiveGraphSnapshotPayload:
    """Build a complete, consistent Live Graph snapshot using a single pooled DB connection."""
    return build_optimized_live_graph_snapshot(
        db,
        active_subscribers=active_subscribers,
        velocity_bucket_minutes=velocity_bucket_minutes,
        max_velocity_buckets=max_velocity_buckets,
        snapshot_cls=LiveGraphSnapshotPayload,
        kpis_cls=LiveGraphSummaryKPIs,
        college_item_cls=CollegeScoreItem,
        turnout_item_cls=GameTurnoutItem,
        status_cls=StatusBreakdown,
        velocity_cls=VelocityPoint,
        get_winner_status_fn=get_winner_status,
    )


class LiveGraphAggregator:
    """Debounced in-memory Live Graph aggregator and bounded SSE fanout hub."""

    def __init__(
        self,
        db: Database,
        *,
        cache: Optional[Any] = None,
        redis_snapshot_ttl_seconds: int = 10,
        debounce_seconds: float = 2.0,
        max_subscribers: int = 250,
        max_subscribers_per_user: Optional[int] = None,
        subscriber_queue_size: int = 16,
        heartbeat_seconds: float = 15.0,
        velocity_bucket_minutes: int = 5,
        max_velocity_buckets: int = 60,
    ) -> None:
        if debounce_seconds < 0:
            raise ValueError("debounce_seconds must be >= 0")
        if max_subscribers < 1:
            raise ValueError("max_subscribers must be >= 1")
        if subscriber_queue_size < 1:
            raise ValueError("subscriber_queue_size must be >= 1")
        if heartbeat_seconds <= 0:
            raise ValueError("heartbeat_seconds must be > 0")

        self._db = db
        self._cache = cache
        self.redis_snapshot_ttl_seconds = max(1, int(redis_snapshot_ttl_seconds))
        self.debounce_seconds = float(debounce_seconds)
        self.max_subscribers = int(max_subscribers)
        self.max_subscribers_per_user = (
            max(1, int(max_subscribers_per_user)) if max_subscribers_per_user is not None else None
        )
        self.subscriber_queue_size = int(subscriber_queue_size)
        self.heartbeat_seconds = float(heartbeat_seconds)
        self.velocity_bucket_minutes = int(velocity_bucket_minutes)
        self.max_velocity_buckets = int(max_velocity_buckets)

        self._state_lock = threading.RLock()
        self._single_flight = SingleFlightGroup()
        self._loop_locks: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = (
            weakref.WeakKeyDictionary()
        )

        self._snapshot: Optional[LiveGraphSnapshotPayload] = None
        self._snapshot_json_bytes: Optional[bytes] = None
        self._snapshot_etag: Optional[str] = None
        self._dirty: bool = True
        self._dirty_seq: int = 0
        self._last_refresh: float = 0.0
        self._version: int = 0
        self._remote_gen: int = 0
        self._refresh_count: int = 0
        self._last_refresh_duration_ms: float = 0.0
        self._dropped_frames_total: int = 0
        self._closed: bool = False

        self._subscribers: dict[str, LiveGraphSubscriber] = {}
        self._debounce_timer: Optional[threading.Timer] = None

    @property
    def subscriber_count(self) -> int:
        with self._state_lock:
            return len(self._subscribers)

    @property
    def refresh_count(self) -> int:
        with self._state_lock:
            return self._refresh_count

    @property
    def dropped_frames_total(self) -> int:
        with self._state_lock:
            return self._dropped_frames_total

    @property
    def is_dirty(self) -> bool:
        with self._state_lock:
            return self._dirty

    @property
    def version(self) -> int:
        with self._state_lock:
            return self._version

    @property
    def last_refresh_duration_ms(self) -> float:
        with self._state_lock:
            return self._last_refresh_duration_ms

    def _get_loop_lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        with self._state_lock:
            lock = self._loop_locks.get(loop)
            if lock is None:
                lock = asyncio.Lock()
                self._loop_locks[loop] = lock
            return lock

    def _arm_debounce_timer_locked(self, delay_seconds: Optional[float] = None) -> None:
        """Schedule a single trailing-edge debounce timer (caller must hold `_state_lock`)."""
        if self._closed or self._debounce_timer is not None:
            return
        if delay_seconds is None:
            elapsed = max(0.0, time.monotonic() - self._last_refresh)
            delay_seconds = max(0.01, self.debounce_seconds - elapsed)
        timer = threading.Timer(max(0.01, float(delay_seconds)), self._on_debounce_timer)
        timer.daemon = True
        self._debounce_timer = timer
        timer.start()

    def _on_debounce_timer(self) -> None:
        with self._state_lock:
            self._debounce_timer = None
            if self._closed or not self._dirty:
                return
        try:
            self._refresh_and_broadcast(reason="debounce_trailing_edge", force=True)
        except Exception as exc:
            _log_live_event(
                logging.ERROR,
                "live_graph_debounce_refresh_failed",
                error_type=type(exc).__name__,
                error=str(exc),
            )

    def _enqueue_for_subscriber(self, sub: LiveGraphSubscriber, frame: Optional[dict[str, Any]]) -> None:
        if sub.closed and frame is not None:
            return
        if frame is None:
            # Shutdown sentinel: clear queued frames so disconnect sentinel fits immediately
            while not sub.queue.empty():
                try:
                    sub.queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
            try:
                sub.queue.put_nowait(None)
            except asyncio.QueueFull:
                pass
            return

        if sub.queue.full():
            try:
                sub.queue.get_nowait()
                with self._state_lock:
                    sub.dropped_frames += 1
                    self._dropped_frames_total += 1
            except asyncio.QueueEmpty:
                pass
        try:
            sub.queue.put_nowait(frame)
        except asyncio.QueueFull:
            with self._state_lock:
                sub.dropped_frames += 1
                self._dropped_frames_total += 1

    def _enqueue_batch(
        self,
        subscribers: list[LiveGraphSubscriber],
        frame: Optional[dict[str, Any]],
    ) -> None:
        for sub in subscribers:
            self._enqueue_for_subscriber(sub, frame)

    def _broadcast_frame(
        self,
        subscribers: list[LiveGraphSubscriber],
        *,
        event: str,
        version: int,
        payload_json: str,
        request_id: str = "",
    ) -> None:
        sse_chunk = f"id: {version}\nevent: {event}\ndata: {payload_json}\n\n"
        frame = {
            "event": event,
            "version": version,
            "sse": sse_chunk,
            "sse_bytes": sse_chunk.encode("utf-8"),
        }
        by_loop: dict[asyncio.AbstractEventLoop, list[LiveGraphSubscriber]] = defaultdict(list)
        for sub in subscribers:
            if not sub.closed:
                by_loop[sub.loop].append(sub)

        for loop, loop_subs in by_loop.items():
            try:
                loop.call_soon_threadsafe(self._enqueue_batch, loop_subs, frame)
            except RuntimeError:
                for sub in loop_subs:
                    sub.closed = True
                    self.unsubscribe(sub.subscriber_id, request_id=request_id)

    def _refresh_and_broadcast(
        self,
        *,
        reason: str = "refresh",
        request_id: str = "",
        force: bool = False,
    ) -> tuple[LiveGraphSnapshotPayload, int]:
        def _do_refresh() -> tuple[LiveGraphSnapshotPayload, int]:
            with self._state_lock:
                now = time.monotonic()
                if not force and self._snapshot is not None:
                    if not self._dirty or (now - self._last_refresh) < self.debounce_seconds:
                        return self._snapshot, self._version
                seen_dirty_seq = self._dirty_seq
                sub_count = len(self._subscribers)

            started = time.monotonic()
            new_snapshot = build_live_graph_snapshot(
                self._db,
                active_subscribers=sub_count,
                velocity_bucket_minutes=self.velocity_bucket_minutes,
                max_velocity_buckets=self.max_velocity_buckets,
            )
            duration_ms = round((time.monotonic() - started) * 1000.0, 3)

            snapshot_dict = new_snapshot.model_dump(mode="json")
            payload_bytes = dumps_json_bytes(snapshot_dict)
            payload_json = payload_bytes.decode("utf-8")
            payload_etag = compute_etag(payload_bytes)

            with self._state_lock:
                self._snapshot = new_snapshot
                self._snapshot_json_bytes = payload_bytes
                self._snapshot_etag = payload_etag
                self._last_refresh = time.monotonic()
                self._refresh_count += 1
                self._last_refresh_duration_ms = duration_ms
                self._version += 1
                frame_version = self._version
                refresh_count = self._refresh_count
                subs_to_notify = list(self._subscribers.values())

                if self._debounce_timer is not None:
                    self._debounce_timer.cancel()
                    self._debounce_timer = None

                if self._dirty_seq == seen_dirty_seq:
                    self._dirty = False
                else:
                    # A new mutation occurred while querying DB; preserve dirty flag and schedule trailing refresh
                    self._dirty = True
                    self._arm_debounce_timer_locked(self.debounce_seconds)

            if subs_to_notify:
                self._broadcast_frame(
                    subs_to_notify,
                    event="graph_update",
                    version=frame_version,
                    payload_json=payload_json,
                    request_id=request_id,
                )

            if self._cache is not None and getattr(self._cache, "is_redis_active", False):
                try:
                    if isinstance(self._cache, CacheService):
                        self._cache.set_json(
                            LIVE_GRAPH_CACHE_KEY,
                            snapshot_dict,
                            ttl_seconds=self.redis_snapshot_ttl_seconds,
                            l1_ttl_seconds=2.0,
                        )
                    else:
                        self._cache.set_json(
                            LIVE_GRAPH_CACHE_KEY,
                            snapshot_dict,
                            ttl_seconds=self.redis_snapshot_ttl_seconds,
                        )
                except Exception:
                    pass

            _log_live_event(
                logging.INFO,
                "live_graph_snapshot_refreshed",
                request_id=request_id,
                reason=reason,
                version=frame_version,
                refresh_count=refresh_count,
                duration_ms=duration_ms,
                subscriber_count=len(subs_to_notify),
            )
            return new_snapshot, frame_version

        return self._single_flight.do("live_graph_snapshot", _do_refresh)

    def notify_dirty(self, event: Optional[dict[str, Any]] = None) -> None:
        """Mark the cached snapshot dirty and trigger a debounced refresh + SSE fanout."""
        req_id = str(event.get("request_id") or "") if isinstance(event, dict) else ""
        with self._state_lock:
            if self._closed:
                return
            self._dirty_seq += 1
            self._dirty = True
            now = time.monotonic()
            elapsed = now - self._last_refresh
            should_refresh_now = self._snapshot is None or elapsed >= self.debounce_seconds
            if should_refresh_now:
                if self._debounce_timer is not None:
                    self._debounce_timer.cancel()
                    self._debounce_timer = None
            else:
                self._arm_debounce_timer_locked(max(0.01, self.debounce_seconds - elapsed))

        if self._cache is not None:
            try:
                if hasattr(self._cache, "incr_with_ttl") and getattr(self._cache, "is_redis_active", False):
                    self._remote_gen = int(self._cache.incr_with_ttl(LIVE_GRAPH_GEN_KEY, 86400))
                self._cache.delete(LIVE_GRAPH_CACHE_KEY)
            except Exception:
                pass

        if should_refresh_now:
            self._refresh_and_broadcast(reason="dirty_leading_edge", request_id=req_id, force=True)

    # Hook aliases expected by `routers/volunteers.py` and `routers/admin.py`
    def on_participation_recorded(self, event: Optional[dict[str, Any]] = None) -> None:
        self.notify_dirty(event)

    def notify(self, event: Optional[dict[str, Any]] = None) -> None:
        self.notify_dirty(event)

    def publish_event(self, event: Optional[dict[str, Any]] = None) -> None:
        self.notify_dirty(event)

    def __call__(self, event: Optional[dict[str, Any]] = None) -> None:
        self.notify_dirty(event)

    def _sync_remote_gen(self) -> None:
        """Check Redis `LIVE_GRAPH_GEN_KEY` and invalidate stale local snapshot if another worker updated it."""
        if self._cache is None or not getattr(self._cache, "is_redis_active", False):
            return
        if not hasattr(self._cache, "get_str"):
            return
        try:
            remote_gen_raw = (
                self._cache.get_str(LIVE_GRAPH_GEN_KEY, l1_ttl_seconds=1.5)
                if isinstance(self._cache, CacheService)
                else self._cache.get_str(LIVE_GRAPH_GEN_KEY)
            )
        except Exception:
            return
        if remote_gen_raw is None:
            return
        try:
            remote_gen = int(remote_gen_raw)
        except (TypeError, ValueError):
            return
        with self._state_lock:
            if remote_gen != self._remote_gen:
                self._remote_gen = remote_gen
                self._dirty = True
                self._snapshot = None
                self._snapshot_json_bytes = None
                self._snapshot_etag = None

    def _check_remote_snapshot_cache(self) -> Optional[tuple[bytes, str]]:
        """Check Redis `LIVE_GRAPH_GEN_KEY` and `LIVE_GRAPH_CACHE_KEY` before returning local cached bytes."""
        self._sync_remote_gen()
        with self._state_lock:
            now = time.monotonic()
            if (
                self._snapshot_json_bytes is not None
                and (not self._dirty or (now - self._last_refresh) < self.debounce_seconds)
            ):
                etag = self._snapshot_etag or compute_etag(self._snapshot_json_bytes)
                return self._snapshot_json_bytes, etag

        if self._cache is not None and getattr(self._cache, "is_redis_active", False):
            try:
                cached = (
                    self._cache.get_json(LIVE_GRAPH_CACHE_KEY, l1_ttl_seconds=2.0, swr_seconds=3.0)
                    if isinstance(self._cache, CacheService)
                    else self._cache.get_json(LIVE_GRAPH_CACHE_KEY)
                )
                if isinstance(cached, dict):
                    cached_bytes = dumps_json_bytes(cached)
                    return cached_bytes, compute_etag(cached_bytes)
            except Exception:
                pass
        return None

    def get_snapshot_sync(
        self,
        *,
        force: bool = False,
        request_id: str = "",
    ) -> LiveGraphSnapshotPayload:
        """Return cached snapshot synchronously, rebuilding at most once per debounce window."""
        snapshot, _ = self.get_snapshot_with_version_sync(force=force, request_id=request_id)
        return snapshot

    def get_snapshot_with_version_sync(
        self,
        *,
        force: bool = False,
        request_id: str = "",
    ) -> tuple[LiveGraphSnapshotPayload, int]:
        """Return `(snapshot, version)` synchronously, respecting debounce window."""
        if not force:
            self._sync_remote_gen()
        with self._state_lock:
            now = time.monotonic()
            if not force and self._snapshot is not None:
                if not self._dirty or (now - self._last_refresh) < self.debounce_seconds:
                    return self._snapshot, self._version
        return self._refresh_and_broadcast(reason="get_snapshot_sync", request_id=request_id, force=force)

    async def get_snapshot(
        self,
        *,
        force: bool = False,
        request_id: str = "",
    ) -> LiveGraphSnapshotPayload:
        """Return cached snapshot asynchronously without blocking on cached hits."""
        snapshot, _ = await self.get_snapshot_with_version(force=force, request_id=request_id)
        return snapshot

    async def get_snapshot_json_bytes_and_etag(
        self,
        request_id: str = "",
        *,
        force: bool = False,
    ) -> tuple[bytes, str]:
        """Return pre-serialized UTF-8 JSON bytes and weak ETag for snapshot responses."""
        if not force and self._cache is not None and getattr(self._cache, "is_redis_active", False):
            remote_hit = await asyncio.to_thread(self._check_remote_snapshot_cache)
            if remote_hit is not None:
                return remote_hit
        elif not force:
            with self._state_lock:
                now = time.monotonic()
                if (
                    self._snapshot_json_bytes is not None
                    and (not self._dirty or (now - self._last_refresh) < self.debounce_seconds)
                ):
                    etag = self._snapshot_etag or compute_etag(self._snapshot_json_bytes)
                    return self._snapshot_json_bytes, etag

        await self.get_snapshot_with_version(force=force, request_id=request_id)
        with self._state_lock:
            if self._snapshot_json_bytes is not None:
                etag = self._snapshot_etag or compute_etag(self._snapshot_json_bytes)
                return self._snapshot_json_bytes, etag
            assert self._snapshot is not None
            payload_bytes = dumps_json_bytes(self._snapshot.model_dump(mode="json"))
            etag = compute_etag(payload_bytes)
            self._snapshot_json_bytes = payload_bytes
            self._snapshot_etag = etag
            return payload_bytes, etag

    async def get_snapshot_json_bytes(
        self,
        *,
        force: bool = False,
        request_id: str = "",
    ) -> bytes:
        """Return pre-serialized UTF-8 JSON bytes for zero-copy HTTP snapshot responses."""
        payload_bytes, _ = await self.get_snapshot_json_bytes_and_etag(
            request_id=request_id,
            force=force,
        )
        return payload_bytes

    async def get_snapshot_with_version(
        self,
        *,
        force: bool = False,
        request_id: str = "",
    ) -> tuple[LiveGraphSnapshotPayload, int]:
        """Return `(snapshot, version)` asynchronously; serializes concurrent cold/stale refreshes."""
        if not force and self._cache is not None and getattr(self._cache, "is_redis_active", False):
            await asyncio.to_thread(self._sync_remote_gen)

        with self._state_lock:
            now = time.monotonic()
            if not force and self._snapshot is not None:
                if not self._dirty or (now - self._last_refresh) < self.debounce_seconds:
                    return self._snapshot, self._version

        loop_lock = self._get_loop_lock()
        async with loop_lock:
            if not force and self._cache is not None and getattr(self._cache, "is_redis_active", False):
                await asyncio.to_thread(self._sync_remote_gen)
            with self._state_lock:
                now = time.monotonic()
                if not force and self._snapshot is not None:
                    if not self._dirty or (now - self._last_refresh) < self.debounce_seconds:
                        return self._snapshot, self._version
            return await asyncio.to_thread(
                self._refresh_and_broadcast,
                reason="get_snapshot_async",
                request_id=request_id,
                force=force,
            )

    async def subscribe(
        self,
        *,
        user_id: int,
        role: str,
        session_id: str = "",
        request_id: str = "",
    ) -> LiveGraphSubscriber:
        """Register a bounded SSE subscriber or raise `SubscriberCapacityError` at capacity."""
        loop = asyncio.get_running_loop()
        sub_id = f"sub_{secrets.token_hex(8)}"
        sub = LiveGraphSubscriber(
            subscriber_id=sub_id,
            user_id=int(user_id),
            role=str(role),
            session_id=str(session_id),
            queue=asyncio.Queue(maxsize=self.subscriber_queue_size),
            loop=loop,
            connected_at=time.monotonic(),
        )
        with self._state_lock:
            if self._closed:
                raise SubscriberCapacityError("Live graph stream is shutting down")
            if len(self._subscribers) >= self.max_subscribers:
                _log_live_event(
                    logging.WARNING,
                    "live_graph_subscriber_rejected",
                    request_id=request_id,
                    user_id=int(user_id),
                    role=str(role),
                    active_subscribers=len(self._subscribers),
                    max_subscribers=self.max_subscribers,
                )
                raise SubscriberCapacityError(
                    f"Live graph stream is at maximum subscriber capacity ({self.max_subscribers})"
                )
            user_active = sum(1 for existing in self._subscribers.values() if existing.user_id == int(user_id))
            if self.max_subscribers_per_user is not None and sum(1 for existing in self._subscribers.values() if existing.user_id == int(user_id)) >= self.max_subscribers_per_user:
                _log_live_event(
                    logging.WARNING,
                    "live_graph_user_subscriber_limit",
                    request_id=request_id,
                    user_id=int(user_id),
                    role=str(role),
                    user_active_subscribers=user_active,
                    max_subscribers_per_user=self.max_subscribers_per_user,
                )
                raise UserSubscriberCapacityError(
                    f"Maximum concurrent live streams per user ({self.max_subscribers_per_user}) exceeded"
                )
            self._subscribers[sub_id] = sub
            count = len(self._subscribers)

        _log_live_event(
            logging.INFO,
            "live_graph_subscriber_connected",
            request_id=request_id,
            subscriber_id=sub_id,
            user_id=int(user_id),
            role=str(role),
            active_subscribers=count,
        )
        return sub

    def unsubscribe(self, subscriber_id: str, *, request_id: str = "") -> None:
        """Remove a subscriber and release queued frame references cleanly."""
        with self._state_lock:
            sub = self._subscribers.pop(subscriber_id, None)
            count = len(self._subscribers)
        if sub is None:
            return
        sub.closed = True
        while not sub.queue.empty():
            try:
                sub.queue.get_nowait()
            except asyncio.QueueEmpty:
                break
        _log_live_event(
            logging.INFO,
            "live_graph_subscriber_disconnected",
            request_id=request_id,
            subscriber_id=subscriber_id,
            user_id=sub.user_id,
            role=sub.role,
            dropped_frames=sub.dropped_frames,
            active_subscribers=count,
        )

    def close(self) -> None:
        """Cancel pending timers and signal all active SSE subscribers to terminate cleanly."""
        with self._state_lock:
            self._closed = True
            if self._debounce_timer is not None:
                self._debounce_timer.cancel()
                self._debounce_timer = None
            subs = list(self._subscribers.values())
            self._subscribers.clear()

        for sub in subs:
            sub.closed = True
            try:
                sub.loop.call_soon_threadsafe(self._enqueue_for_subscriber, sub, None)
            except RuntimeError:
                pass
