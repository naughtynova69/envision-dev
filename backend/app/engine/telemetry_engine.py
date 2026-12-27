"""Optimized Live Graph telemetry engine: single-flight coalescing, SQL-pushed bucketing, and ETags."""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import json
import threading
from typing import Any, Callable, Optional, TypeVar

from ..db import DBConnection, Database

try:
    from .fast_json import (
        compute_weak_etag as _fast_compute_weak_etag,
        dumps_bytes as _fast_dumps_bytes,
    )
except ImportError:  # pragma: no cover - standalone fallback when fast_json is absent
    _fast_compute_weak_etag = None
    _fast_dumps_bytes = None

T = TypeVar("T")


@dataclass
class _Flight:
    """In-flight single-flight execution state shared by concurrent callers."""

    event: threading.Event = field(default_factory=threading.Event)
    has_value: bool = False
    value: Any = None
    error: Optional[BaseException] = None


class SingleFlightGroup:
    """Thread-safe request coalescer executing at most one build per active key."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._inflight: dict[str, _Flight] = {}

    def do(self, key: str, fn: Callable[[], T]) -> T:
        """Execute `fn` once for concurrent callers sharing `key` and share its result or error."""
        with self._lock:
            existing = self._inflight.get(key)
            if existing is None:
                flight = _Flight()
                self._inflight[key] = flight
                is_leader = True
            else:
                flight = existing
                is_leader = False

        if not is_leader:
            flight.event.wait()
            if flight.error is not None:
                raise flight.error
            return flight.value  # type: ignore[return-value]

        try:
            result = fn()
            flight.value = result
            flight.has_value = True
            return result
        except BaseException as exc:
            flight.error = exc
            raise
        finally:
            with self._lock:
                if self._inflight.get(key) is flight:
                    del self._inflight[key]
            flight.event.set()


def dumps_json_bytes(obj: Any) -> bytes:
    """Serialize JSON payload bytes via `fast_json.dumps_bytes` with stdlib fallback."""
    if _fast_dumps_bytes is not None:
        return _fast_dumps_bytes(obj)
    return json.dumps(obj, separators=(",", ":"), default=str).encode("utf-8")


def compute_etag(payload_bytes: bytes) -> str:
    """Compute a deterministic weak ETag for UTF-8 JSON payload bytes."""
    if _fast_compute_weak_etag is not None:
        return _fast_compute_weak_etag(payload_bytes)
    return f'W/"{hashlib.sha256(payload_bytes).hexdigest()[:16]}"'


def _strip_weak_prefix(tag: str) -> str:
    token = tag.strip()
    if token.startswith("W/"):
        return token[2:]
    return token


def matches_if_none_match(header_value: Optional[str], etag: str) -> bool:
    """Return True if an `If-None-Match` header weakly matches `etag` (RFC 9110)."""
    if not header_value or not etag:
        return False
    target = _strip_weak_prefix(etag)
    for raw_candidate in header_value.split(","):
        candidate = raw_candidate.strip()
        if not candidate:
            continue
        if candidate == "*":
            return True
        if _strip_weak_prefix(candidate) == target:
            return True
    return False


def _is_postgres(conn_or_db: Any) -> bool:
    return (
        conn_or_db.backend == "postgres"
        if isinstance(conn_or_db, DBConnection)
        else bool(conn_or_db.is_postgres)
    )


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


def _bucket_velocity_python(
    conn: DBConnection,
    *,
    valid_lit: str,
    bucket_mins: int,
    max_buckets: int,
    velocity_cls: type[Any],
) -> list[Any]:
    """Fallback O(N) Python velocity bucketing for legacy/unparseable timestamp rows."""
    rows = conn.fetchall(
        f"""
        SELECT created_at, points
        FROM participations
        WHERE is_valid = {valid_lit}
        ORDER BY created_at ASC, id ASC
        """
    )
    bucket_totals: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for r in rows:
        dt = _parse_utc_timestamp(r.get("created_at"))
        if dt is None:
            continue
        floored_min = (dt.minute // bucket_mins) * bucket_mins
        bucket_dt = dt.replace(minute=floored_min, second=0, microsecond=0)
        bucket_key = bucket_dt.strftime("%Y-%m-%dT%H:%M:00Z")
        entry = bucket_totals[bucket_key]
        entry[0] += 1
        entry[1] += int(r.get("points") or 0)

    sorted_buckets = sorted(bucket_totals.items(), key=lambda kv: kv[0])[-max_buckets:]
    return [
        velocity_cls(bucket=b, count=vals[0], points=vals[1])
        for b, vals in sorted_buckets
    ]


def _query_velocity_points(
    conn: DBConnection,
    *,
    is_pg: bool,
    valid_lit: str,
    bucket_mins: int,
    max_buckets: int,
    velocity_cls: type[Any],
) -> list[Any]:
    """Compute bounded ascending UTC velocity buckets in SQL, falling back safely on NULL epochs."""
    bucket_seconds = bucket_mins * 60
    if is_pg:
        sql = """
            SELECT (FLOOR(EXTRACT(EPOCH FROM created_at) / %s) * %s)::bigint AS bucket_epoch,
                   COUNT(*) AS entry_count,
                   COALESCE(SUM(points), 0) AS total_points
            FROM participations
            WHERE is_valid = TRUE AND created_at IS NOT NULL
            GROUP BY 1 ORDER BY 1 DESC LIMIT %s
        """
    else:
        sql = """
            SELECT (CAST(strftime('%s', created_at) AS INTEGER) / ?) * ? AS bucket_epoch,
                   COUNT(*) AS entry_count,
                   COALESCE(SUM(points), 0) AS total_points
            FROM participations
            WHERE is_valid = 1 AND created_at IS NOT NULL
            GROUP BY 1 ORDER BY 1 DESC LIMIT ?
        """

    velocity_rows = conn.fetchall(sql, (bucket_seconds, bucket_seconds, max_buckets))
    if not velocity_rows:
        return []

    parsed_points: list[Any] = []
    for row in reversed(velocity_rows):
        raw_epoch = row.get("bucket_epoch")
        if raw_epoch is None:
            return _bucket_velocity_python(
                conn,
                valid_lit=valid_lit,
                bucket_mins=bucket_mins,
                max_buckets=max_buckets,
                velocity_cls=velocity_cls,
            )
        try:
            epoch_val = int(raw_epoch)
        except (TypeError, ValueError):
            return _bucket_velocity_python(
                conn,
                valid_lit=valid_lit,
                bucket_mins=bucket_mins,
                max_buckets=max_buckets,
                velocity_cls=velocity_cls,
            )
        bucket_iso = datetime.fromtimestamp(epoch_val, tz=timezone.utc).strftime(
            "%Y-%m-%dT%H:%M:00Z"
        )
        parsed_points.append(
            velocity_cls(
                bucket=bucket_iso,
                count=int(row.get("entry_count") or 0),
                points=int(row.get("total_points") or 0),
            )
        )
    return parsed_points


def build_optimized_live_graph_snapshot(
    db: Database,
    *,
    active_subscribers: int = 0,
    velocity_bucket_minutes: int = 5,
    max_velocity_buckets: int = 60,
    snapshot_cls: type[Any],
    kpis_cls: type[Any],
    college_item_cls: type[Any],
    turnout_item_cls: type[Any],
    status_cls: type[Any],
    velocity_cls: type[Any],
    get_winner_status_fn: Callable[[list[Any]], Any],
) -> Any:
    """Build a complete Live Graph snapshot using 3 pooled SQL queries instead of 5."""
    is_pg = _is_postgres(db)
    valid_lit = "TRUE" if is_pg else "1"
    false_lit = "FALSE" if is_pg else "0"
    bucket_mins = max(1, int(velocity_bucket_minutes))
    max_buckets = max(1, int(max_velocity_buckets))

    with db.connection() as conn:
        # Query 1: Combined summary KPIs + participation status breakdown (single participations scan).
        kpi_status_row = conn.fetchone(
            f"""
            SELECT
                (SELECT COUNT(*) FROM colleges) AS total_colleges,
                (SELECT COUNT(*) FROM users WHERE role = 'student') AS total_students,
                (SELECT COUNT(*) FROM games) AS total_games,
                COUNT(CASE WHEN is_valid = {valid_lit} THEN 1 END) AS valid_count,
                COUNT(CASE WHEN is_valid = {false_lit} THEN 1 END) AS reversed_count,
                COUNT(CASE WHEN is_valid = {valid_lit} AND result = 'winner' THEN 1 END) AS winner_count,
                COUNT(CASE WHEN is_valid = {valid_lit} AND result = 'participant' THEN 1 END) AS participant_count,
                COALESCE(SUM(CASE WHEN is_valid = {valid_lit} THEN points ELSE 0 END), 0) AS total_points
            FROM participations
            """
        )

        # Query 2: Combined college leaderboard + game turnout rows in one round-trip.
        combined_rows = conn.fetchall(
            f"""
            SELECT
                'college' AS row_kind,
                c.id AS entity_id,
                c.name AS entity_name,
                c.code AS college_code,
                COALESCE(c.cc_code, '') AS cc_code,
                COALESCE(SUM(CASE WHEN p.is_valid = {valid_lit} THEN p.points ELSE 0 END), 0) AS m1,
                COUNT(DISTINCT CASE WHEN p.is_valid = {valid_lit} THEN p.student_id END) AS m2,
                COUNT(CASE WHEN p.is_valid = {valid_lit} THEN p.id END) AS m3
            FROM colleges c
            LEFT JOIN users u ON u.college_id = c.id AND u.role = 'student'
            LEFT JOIN participations p ON p.student_id = u.id
            GROUP BY c.id, c.name, c.code, c.cc_code
            UNION ALL
            SELECT
                'game' AS row_kind,
                g.id AS entity_id,
                g.name AS entity_name,
                '' AS college_code,
                '' AS cc_code,
                COUNT(CASE WHEN p.is_valid = {valid_lit} THEN p.id END) AS m1,
                COUNT(CASE WHEN p.is_valid = {valid_lit} AND p.result = 'winner' THEN 1 END) AS m2,
                COUNT(CASE WHEN p.is_valid = {valid_lit} AND p.result = 'participant' THEN 1 END) AS m3
            FROM games g
            LEFT JOIN participations p ON p.game_id = g.id
            GROUP BY g.id, g.name
            """
        )

        # Query 3: SQL-pushed bounded velocity buckets (falls back to Python only on NULL/bad epochs).
        participation_velocity = _query_velocity_points(
            conn,
            is_pg=is_pg,
            valid_lit=valid_lit,
            bucket_mins=bucket_mins,
            max_buckets=max_buckets,
            velocity_cls=velocity_cls,
        )

    leaderboard_rows: list[dict[str, Any]] = []
    turnout_rows: list[dict[str, Any]] = []
    for row in combined_rows:
        if row.get("row_kind") == "college":
            leaderboard_rows.append(row)
        else:
            turnout_rows.append(row)

    leaderboard_rows.sort(
        key=lambda r: (-int(r["m1"]), -int(r["m3"]), str(r["entity_name"]))
    )
    turnout_rows.sort(
        key=lambda r: (-int(r["m1"]), str(r["entity_name"]))
    )

    college_leaderboard: list[Any] = []
    prev_points: Optional[int] = None
    current_rank = 0
    for idx, row in enumerate(leaderboard_rows, start=1):
        pts = int(row["m1"])
        if prev_points is None or pts != prev_points:
            current_rank = idx
            prev_points = pts
        raw_cc_code = row.get("cc_code")
        college_leaderboard.append(
            college_item_cls(
                college_id=int(row["entity_id"]),
                college_name=str(row["entity_name"]),
                college_code=str(row["college_code"]),
                cc_code=str(raw_cc_code) if raw_cc_code else None,
                total_points=pts,
                total_participating_students=int(row["m2"]),
                total_game_participations=int(row["m3"]),
                rank=current_rank,
            )
        )

    winner_status = get_winner_status_fn(college_leaderboard)

    game_turnout = [
        turnout_item_cls(
            game_id=int(r["entity_id"]),
            game_name=str(r["entity_name"]),
            total_count=int(r["m1"]),
            winner_count=int(r["m2"]),
            participant_count=int(r["m3"]),
        )
        for r in turnout_rows
    ]

    valid_count = int(kpi_status_row["valid_count"]) if kpi_status_row else 0
    status_breakdown = status_cls(
        valid_count=valid_count,
        reversed_count=int(kpi_status_row["reversed_count"]) if kpi_status_row else 0,
        winner_count=int(kpi_status_row["winner_count"]) if kpi_status_row else 0,
        participant_count=int(kpi_status_row["participant_count"]) if kpi_status_row else 0,
    )

    summary_kpis = kpis_cls(
        total_participating_colleges=int(kpi_status_row["total_colleges"]) if kpi_status_row else 0,
        total_registered_students=int(kpi_status_row["total_students"]) if kpi_status_row else 0,
        total_games=int(kpi_status_row["total_games"]) if kpi_status_row else 0,
        total_participation_records=valid_count,
        total_points_distributed=int(kpi_status_row["total_points"]) if kpi_status_row else 0,
        active_subscribers=max(0, int(active_subscribers)),
    )

    return snapshot_cls(
        generated_at=datetime.now(timezone.utc).isoformat(),
        summary_kpis=summary_kpis,
        winner_status=winner_status,
        college_leaderboard=college_leaderboard,
        participation_velocity=participation_velocity,
        game_turnout=game_turnout,
        status_breakdown=status_breakdown,
    )
