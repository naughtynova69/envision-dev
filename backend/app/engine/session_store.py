"""Distributed Redis-backed session, revocation, user-epoch, and audit-mode store."""

from __future__ import annotations

import logging
import threading
import time
from typing import Any, Optional

logger = logging.getLogger("envision.engine.session_store")

SESSION_KEY_PREFIX = "envision:sess:"
REVOKED_KEY_PREFIX = "envision:revoked:"
USER_EPOCH_KEY_PREFIX = "envision:user_epoch:"
AUDIT_MODE_CACHE_KEY = "envision:sys:audit_mode"

DEFAULT_SESSION_TTL_SECONDS = 30
DEFAULT_REVOKED_TTL_SECONDS = 900
DEFAULT_USER_EPOCH_TTL_SECONDS = 86400
DEFAULT_AUDIT_MODE_TTL_SECONDS = 15


def _parse_epoch(raw: Any) -> int:
    if raw is None or isinstance(raw, bool):
        return 0
    return int(raw)


def _normalize_audit_mode(raw: Any) -> Optional[dict[str, bool]]:
    if not isinstance(raw, dict):
        return None
    return {
        "enabled": bool(raw.get("enabled", False)),
        "read_only_freeze": bool(raw.get("read_only_freeze", False)),
    }


class DistributedSessionStore:
    """Optional Redis-backed session cache that falls back cleanly to Postgres.

    All operations are no-ops (returning ``None`` on reads) unless a cache object
    with ``is_redis_active == True`` is bound or explicitly supplied.
    """

    def __init__(self, cache: Any = None) -> None:
        self._lock = threading.RLock()
        self._cache: Any = cache

    def bind_cache(self, cache: Any) -> None:
        """Bind the application cache service (called during lifespan startup)."""
        with self._lock:
            self._cache = cache

    def clear_cache(self) -> None:
        """Detach the bound cache service (called during lifespan shutdown)."""
        with self._lock:
            self._cache = None

    def _is_cache_redis_active(self, cache: Any) -> bool:
        if cache is None:
            return False
        try:
            return bool(getattr(cache, "is_redis_active", False))
        except Exception:
            return False

    def _get_active_cache(self, cache: Any = None) -> Any:
        target = cache
        if target is None:
            with self._lock:
                target = self._cache
        if not self._is_cache_redis_active(target):
            return None
        return target

    @property
    def is_active(self) -> bool:
        """Return True ONLY when a cache is bound and its Redis backend is active."""
        with self._lock:
            cache = self._cache
        return self._is_cache_redis_active(cache)

    def get_user_epoch(self, user_id: int) -> int:
        """Return the current Redis invalidation epoch for ``user_id`` (0 if absent/inactive)."""
        cache = self._get_active_cache()
        if cache is None:
            return 0
        try:
            raw = cache.get_json(f"{USER_EPOCH_KEY_PREFIX}{int(user_id)}")
            if not self._is_cache_redis_active(cache):
                return 0
            return _parse_epoch(raw)
        except Exception as exc:
            logger.warning("session_store.get_user_epoch failed: %s", exc)
            return 0

    def get_cached_session(self, sid: str, user_id: int) -> dict[str, Any] | str | None:
        """Lookup a session in Redis.

        Returns ``"REVOKED"`` if negatively cached, a session dict if present and
        not superseded by ``user_epoch``, or ``None`` to force a DB lookup.
        """
        if not sid:
            return None
        cache = self._get_active_cache()
        if cache is None:
            return None
        try:
            if cache.get_json(f"{REVOKED_KEY_PREFIX}{sid}"):
                return "REVOKED"
            if not self._is_cache_redis_active(cache):
                return None

            cached = cache.get_json(f"{SESSION_KEY_PREFIX}{sid}")
            if not isinstance(cached, dict):
                return None
            if not self._is_cache_redis_active(cache):
                return None

            current_epoch = _parse_epoch(cache.get_json(f"{USER_EPOCH_KEY_PREFIX}{int(user_id)}"))
            if not self._is_cache_redis_active(cache):
                return None

            cached_epoch = _parse_epoch(cached.get("user_epoch"))
            if current_epoch > cached_epoch:
                return None
            return cached
        except Exception as exc:
            logger.warning("session_store.get_cached_session failed: %s", exc)
            return None

    def cache_session(
        self,
        sid: str,
        user_id: int,
        data: dict[str, Any],
        ttl_seconds: int = DEFAULT_SESSION_TTL_SECONDS,
        *,
        user_epoch: Optional[int] = None,
    ) -> None:
        """Store session payload in Redis alongside the user's invalidation epoch."""
        if not sid:
            return
        ttl = int(ttl_seconds)
        if ttl <= 0:
            return
        cache = self._get_active_cache()
        if cache is None:
            return
        try:
            if user_epoch is None:
                epoch_raw = cache.get_json(f"{USER_EPOCH_KEY_PREFIX}{int(user_id)}")
                if not self._is_cache_redis_active(cache):
                    return
                epoch = _parse_epoch(epoch_raw)
            else:
                epoch = int(user_epoch)
            payload = dict(data)
            payload["user_epoch"] = epoch
            cache.set_json(f"{SESSION_KEY_PREFIX}{sid}", payload, ttl_seconds=ttl)
        except Exception as exc:
            logger.warning("session_store.cache_session failed: %s", exc)

    def mark_session_revoked(
        self,
        sid: str,
        ttl_seconds: int = DEFAULT_REVOKED_TTL_SECONDS,
    ) -> None:
        """Evict ``sid`` from Redis and write a negative-cache revocation tombstone."""
        if not sid:
            return
        cache = self._get_active_cache()
        if cache is None:
            return
        try:
            cache.delete(f"{SESSION_KEY_PREFIX}{sid}")
            ttl = int(ttl_seconds)
            if ttl > 0:
                cache.set_json(f"{REVOKED_KEY_PREFIX}{sid}", True, ttl_seconds=ttl)
        except Exception as exc:
            logger.warning("session_store.mark_session_revoked failed: %s", exc)

    def bump_user_epoch(
        self,
        user_id: int,
        ttl_seconds: int = DEFAULT_USER_EPOCH_TTL_SECONDS,
    ) -> None:
        """Advance ``user_id``'s invalidation epoch so older cached sessions re-check Postgres."""
        ttl = int(ttl_seconds)
        if ttl <= 0:
            return
        cache = self._get_active_cache()
        if cache is None:
            return
        try:
            key = f"{USER_EPOCH_KEY_PREFIX}{int(user_id)}"
            epoch = int(time.time() * 1000)
            prev_raw = cache.get_json(key)
            if not self._is_cache_redis_active(cache):
                return
            if isinstance(prev_raw, (int, float)) and not isinstance(prev_raw, bool):
                prev_epoch = int(prev_raw)
                if prev_epoch >= epoch:
                    epoch = prev_epoch + 1
            cache.set_json(key, epoch, ttl_seconds=ttl)
        except Exception as exc:
            logger.warning("session_store.bump_user_epoch failed: %s", exc)

    def get_audit_mode(self, cache: Any = None) -> dict[str, bool] | None:
        """Return cached ``audit_mode`` flags from Redis, or ``None`` on miss/inactive."""
        target = self._get_active_cache(cache)
        if target is None:
            return None
        try:
            raw = target.get_json(AUDIT_MODE_CACHE_KEY)
            if not self._is_cache_redis_active(target):
                return None
            return _normalize_audit_mode(raw)
        except Exception as exc:
            logger.warning("session_store.get_audit_mode failed: %s", exc)
            return None

    def set_audit_mode(
        self,
        cache: Any,
        state: dict[str, bool],
        ttl_seconds: int = DEFAULT_AUDIT_MODE_TTL_SECONDS,
    ) -> None:
        """Write normalized ``audit_mode`` flags to Redis with a short TTL."""
        target = self._get_active_cache(cache)
        if target is None:
            return
        try:
            ttl = int(ttl_seconds)
            if ttl <= 0:
                target.delete(AUDIT_MODE_CACHE_KEY)
                return
            payload = {
                "enabled": bool(state.get("enabled", False)),
                "read_only_freeze": bool(state.get("read_only_freeze", False)),
            }
            target.set_json(AUDIT_MODE_CACHE_KEY, payload, ttl_seconds=ttl)
        except Exception as exc:
            logger.warning("session_store.set_audit_mode failed: %s", exc)

    def invalidate_audit_mode(self, cache: Any = None) -> None:
        """Delete the cached ``audit_mode`` key from Redis."""
        target = self._get_active_cache(cache)
        if target is None:
            return
        try:
            target.delete(AUDIT_MODE_CACHE_KEY)
        except Exception as exc:
            logger.warning("session_store.invalidate_audit_mode failed: %s", exc)


SESSION_STORE = DistributedSessionStore()

__all__ = [
    "AUDIT_MODE_CACHE_KEY",
    "DistributedSessionStore",
    "REVOKED_KEY_PREFIX",
    "SESSION_KEY_PREFIX",
    "SESSION_STORE",
    "USER_EPOCH_KEY_PREFIX",
]
