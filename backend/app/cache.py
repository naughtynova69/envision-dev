"""Bounded in-memory LRU+TTL cache and optional Redis cache with circuit breaker."""

from __future__ import annotations

from collections import OrderedDict
import json
import logging
import os
import threading
import time
from typing import Any, Optional

logger = logging.getLogger("envision.cache")


def _is_vercel_runtime() -> bool:
    raw = os.getenv("VERCEL", "").strip().lower()
    return raw in {"1", "true", "yes", "on"} or bool(os.getenv("VERCEL_ENV", "").strip())

COMPETITION_CACHE_KEYS = (
    "envision:admin:college_leaderboard",
    "envision:admin:college_scores",
    "envision:admin:event_stats",
    "envision:admin:winner",
    "envision:admin:dashboard",
    "envision:live:graph_snapshot",
)

PUBLIC_COLLEGES_CACHE_KEY = "envision:public:colleges"
AUDIT_MODE_CACHE_KEY = "envision:sys:audit_mode"


def _log_cache_event(level: int, event: str, **fields: Any) -> None:
    payload = {"event": event, **fields}
    logger.log(level, json.dumps(payload, default=str))


class BoundedTTLCache:
    """Thread-safe O(1) LRU + TTL bounded cache backed by OrderedDict."""

    def __init__(self, max_entries: int = 10000, default_ttl: float = 60.0) -> None:
        if max_entries < 1:
            raise ValueError("max_entries must be >= 1")
        if default_ttl < 0:
            raise ValueError("default_ttl must be >= 0")
        self.max_entries = int(max_entries)
        self.default_ttl = float(default_ttl)
        self._lock = threading.RLock()
        self._store: OrderedDict[str, tuple[Any, float]] = OrderedDict()

    def get(self, key: str, default: Any = None) -> Any:
        now = time.monotonic()
        with self._lock:
            entry = self._store.get(key)
            if entry is None:
                return default
            value, expires_at = entry
            if now >= expires_at:
                self._store.pop(key, None)
                return default
            self._store.move_to_end(key)
            return value

    def set(self, key: str, value: Any, ttl_seconds: Optional[float] = None) -> None:
        ttl = self.default_ttl if ttl_seconds is None else float(ttl_seconds)
        with self._lock:
            if ttl <= 0:
                self._store.pop(key, None)
                return
            expires_at = time.monotonic() + ttl
            if key in self._store:
                self._store[key] = (value, expires_at)
                self._store.move_to_end(key)
                return
            while len(self._store) >= self.max_entries:
                self._store.popitem(last=False)
            self._store[key] = (value, expires_at)

    def delete(self, *keys: str) -> int:
        if not keys:
            return 0
        removed = 0
        with self._lock:
            for key in keys:
                if self._store.pop(key, None) is not None:
                    removed += 1
        return removed

    def clear(self) -> None:
        with self._lock:
            self._store.clear()

    def purge_expired(self) -> int:
        now = time.monotonic()
        removed = 0
        with self._lock:
            expired_keys = [k for k, (_, exp) in self._store.items() if now >= exp]
            for key in expired_keys:
                self._store.pop(key, None)
                removed += 1
        return removed

    def __len__(self) -> int:
        with self._lock:
            return len(self._store)

    def __contains__(self, key: str) -> bool:
        sentinel = object()
        return self.get(key, sentinel) is not sentinel


class CacheService:
    """Caches aggregates in optional Redis with circuit-breaker fallback to BoundedTTLCache."""

    def __init__(
        self,
        redis_url: str = "",
        default_ttl: int = 60,
        max_entries: int = 10000,
        backoff_base_seconds: float = 5.0,
        backoff_max_seconds: float = 60.0,
    ) -> None:
        self.redis_url = (redis_url or "").strip()
        self.default_ttl = max(1, int(default_ttl))
        self.backoff_base_seconds = max(0.5, float(backoff_base_seconds))
        self.backoff_max_seconds = max(self.backoff_base_seconds, float(backoff_max_seconds))

        self._lock = threading.RLock()
        self._local = BoundedTTLCache(max_entries=max_entries, default_ttl=float(self.default_ttl))
        self._redis_client: Any = None
        self._circuit_open_until: float = 0.0
        self._consecutive_failures: int = 0

        if self.redis_url:
            self._try_connect_redis(ping=not _is_vercel_runtime())

    def _trip_circuit(self, operation: str, exc: Exception) -> None:
        with self._lock:
            self._redis_client = None
            self._consecutive_failures += 1
            exponent = min(self._consecutive_failures - 1, 10)
            delay = min(self.backoff_max_seconds, self.backoff_base_seconds * (2**exponent))
            self._circuit_open_until = time.monotonic() + delay
            failures = self._consecutive_failures
        _log_cache_event(
            logging.WARNING,
            "cache_redis_circuit_open",
            operation=operation,
            failures=failures,
            backoff_seconds=round(delay, 2),
            error_type=type(exc).__name__,
            error=str(exc),
        )

    def _try_connect_redis(self, *, ping: bool = True) -> Any:
        if not self.redis_url:
            return None
        with self._lock:
            now = time.monotonic()
            if self._redis_client is not None:
                return self._redis_client
            if now < self._circuit_open_until:
                return None

        try:
            import redis  # type: ignore

            client = redis.Redis.from_url(
                self.redis_url,
                decode_responses=True,
                socket_connect_timeout=2.0,
                socket_timeout=2.0,
                retry_on_timeout=True,
                health_check_interval=30,
            )
            if ping:
                client.ping()
        except Exception as exc:
            self._trip_circuit("connect", exc)
            return None

        with self._lock:
            was_recovering = self._consecutive_failures > 0
            self._redis_client = client
            self._consecutive_failures = 0
            self._circuit_open_until = 0.0
        if was_recovering:
            _log_cache_event(logging.INFO, "cache_redis_recovered")
        return client

    def _get_redis_client(self) -> Any:
        if not self.redis_url:
            return None
        with self._lock:
            if self._redis_client is not None:
                return self._redis_client
            if time.monotonic() < self._circuit_open_until:
                return None
        return self._try_connect_redis()

    @property
    def is_redis_active(self) -> bool:
        with self._lock:
            return self._redis_client is not None

    def get_json(self, key: str, *, l1_ttl_seconds: float = 0.0) -> Optional[Any]:
        if l1_ttl_seconds > 0:
            raw_l1 = self._local.get(key)
            if raw_l1 is not None:
                try:
                    return json.loads(raw_l1) if isinstance(raw_l1, str) else raw_l1
                except (TypeError, ValueError):
                    self._local.delete(key)

        client = self._get_redis_client()
        if client is not None:
            try:
                raw = client.get(key)
                if raw is not None:
                    if l1_ttl_seconds > 0:
                        self._local.set(key, raw, ttl_seconds=l1_ttl_seconds)
                    return json.loads(raw)
                return None
            except Exception as exc:
                self._trip_circuit("get", exc)

        raw_local = self._local.get(key)
        if raw_local is None:
            return None
        try:
            return json.loads(raw_local) if isinstance(raw_local, str) else raw_local
        except (TypeError, ValueError) as exc:
            _log_cache_event(logging.WARNING, "cache_local_decode_error", key=key, error=str(exc))
            self._local.delete(key)
            return None

    def set_json(
        self,
        key: str,
        value: Any,
        ttl_seconds: Optional[int] = None,
        *,
        l1_ttl_seconds: float = 0.0,
    ) -> None:
        ttl = self.default_ttl if ttl_seconds is None else int(ttl_seconds)
        payload = json.dumps(value, default=str)

        client = self._get_redis_client()
        if client is not None:
            try:
                if ttl <= 0:
                    client.delete(key)
                    self._local.delete(key)
                else:
                    client.setex(key, ttl, payload)
                    if l1_ttl_seconds > 0:
                        self._local.set(key, payload, ttl_seconds=l1_ttl_seconds)
                return
            except Exception as exc:
                self._trip_circuit("set", exc)

        self._local.set(key, payload, ttl_seconds=float(ttl))

    def get_str(self, key: str, *, l1_ttl_seconds: float = 0.0) -> Optional[str]:
        if l1_ttl_seconds > 0:
            raw_l1 = self._local.get(key)
            if raw_l1 is not None:
                return raw_l1 if isinstance(raw_l1, str) else str(raw_l1)

        client = self._get_redis_client()
        if client is not None:
            try:
                raw = client.get(key)
                if raw is None:
                    return None
                decoded = raw.decode("utf-8") if isinstance(raw, (bytes, bytearray)) else (raw if isinstance(raw, str) else str(raw))
                if l1_ttl_seconds > 0:
                    self._local.set(key, decoded, ttl_seconds=l1_ttl_seconds)
                return decoded
            except Exception as exc:
                self._trip_circuit("get", exc)

        raw_local = self._local.get(key)
        if raw_local is None:
            return None
        return raw_local if isinstance(raw_local, str) else str(raw_local)

    def set_str(
        self,
        key: str,
        value: str,
        ttl_seconds: Optional[int] = None,
        *,
        l1_ttl_seconds: float = 0.0,
    ) -> None:
        ttl = self.default_ttl if ttl_seconds is None else int(ttl_seconds)
        payload = value if isinstance(value, str) else str(value)

        client = self._get_redis_client()
        if client is not None:
            try:
                if ttl <= 0:
                    client.delete(key)
                    self._local.delete(key)
                else:
                    client.setex(key, ttl, payload)
                    if l1_ttl_seconds > 0:
                        self._local.set(key, payload, ttl_seconds=l1_ttl_seconds)
                return
            except Exception as exc:
                self._trip_circuit("set", exc)

        self._local.set(key, payload, ttl_seconds=float(ttl))

    def delete(self, *keys: str) -> None:
        if not keys:
            return
        client = self._get_redis_client()
        if client is not None:
            try:
                client.delete(*keys)
            except Exception as exc:
                self._trip_circuit("delete", exc)
        self._local.delete(*keys)

    def invalidate_competition_caches(self) -> None:
        """Invalidate all cached admin competition and live-graph aggregates."""
        self.delete(*COMPETITION_CACHE_KEYS)

    def invalidate_catalog_caches(self) -> None:
        """Invalidate cached public catalog payloads (approved colleges and CC codes)."""
        self.delete(PUBLIC_COLLEGES_CACHE_KEY)

    def stats(self) -> dict[str, Any]:
        with self._lock:
            now = time.monotonic()
            circuit_open = self._redis_client is None and bool(self.redis_url) and now < self._circuit_open_until
            return {
                "backend": "redis" if self._redis_client is not None else "memory",
                "redis_configured": bool(self.redis_url),
                "redis_active": self._redis_client is not None,
                "circuit_open": circuit_open,
                "consecutive_failures": self._consecutive_failures,
                "local_entries": len(self._local),
                "local_max_entries": self._local.max_entries,
            }
