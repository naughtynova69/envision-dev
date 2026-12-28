"""Thread-safe in-process engine telemetry: histograms (p50/p95/p99), routes, RPS, slow ring."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
import math
import threading
import time
from typing import Any, Optional

_MAX_SAMPLES = 256
_MAX_ROUTES = 64
_MAX_SLOW_EVENTS = 50
_RPS_WINDOW_SECONDS = 60.0


@dataclass
class _TimingBucket:
    count: int = 0
    total_ms: float = 0.0
    min_ms: float = math.inf
    max_ms: float = 0.0
    last_ms: float = 0.0
    samples: deque[float] = field(default_factory=lambda: deque(maxlen=_MAX_SAMPLES))

    def observe(self, ms: float) -> None:
        val = max(0.0, float(ms))
        self.count += 1
        self.total_ms += val
        if val < self.min_ms:
            self.min_ms = val
        if val > self.max_ms:
            self.max_ms = val
        self.last_ms = val
        self.samples.append(val)

    def to_dict(self) -> dict[str, Any]:
        if self.count == 0:
            return {
                "count": 0,
                "total_ms": 0.0,
                "avg_ms": 0.0,
                "min_ms": 0.0,
                "max_ms": 0.0,
                "last_ms": 0.0,
                "p50_ms": 0.0,
                "p95_ms": 0.0,
                "p99_ms": 0.0,
            }
        ordered = sorted(self.samples)
        n = len(ordered)

        def _pct(q: float) -> float:
            idx = min(n - 1, max(0, math.ceil(q * n) - 1))
            return round(ordered[idx], 3)

        return {
            "count": self.count,
            "total_ms": round(self.total_ms, 3),
            "avg_ms": round(self.total_ms / self.count, 3),
            "min_ms": round(self.min_ms, 3),
            "max_ms": round(self.max_ms, 3),
            "last_ms": round(self.last_ms, 3),
            "p50_ms": _pct(0.50),
            "p95_ms": _pct(0.95),
            "p99_ms": _pct(0.99),
        }


class EngineMetrics:
    """Thread-safe metrics registry for HTTP, phases, routes, RPS, and slow requests."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._counters: dict[str, int] = {}
        self._timings: dict[str, _TimingBucket] = {}
        self._route_timings: dict[str, _TimingBucket] = {}
        self._req_events: deque[tuple[float, bool]] = deque(maxlen=4096)
        self._slow_requests: deque[dict[str, Any]] = deque(maxlen=_MAX_SLOW_EVENTS)

    def inc(self, name: str, delta: int = 1) -> None:
        """Increment counter *name* by *delta*."""
        with self._lock:
            self._counters[name] = self._counters.get(name, 0) + int(delta)

    def observe_ms(self, name: str, ms: float) -> None:
        """Record a duration observation in milliseconds for *name*."""
        with self._lock:
            bucket = self._timings.get(name)
            if bucket is None:
                bucket = _TimingBucket()
                self._timings[name] = bucket
            bucket.observe(ms)

    def observe_route(
        self,
        route_key: str,
        status_code: int,
        elapsed_ms: float,
        *,
        phases_ms: Optional[dict[str, float]] = None,
    ) -> None:
        """Record per-route timing, rolling RPS/error window, and phase observations."""
        now = time.monotonic()
        is_error = int(status_code) >= 500
        with self._lock:
            bucket = self._route_timings.get(route_key)
            if bucket is None:
                if len(self._route_timings) < _MAX_ROUTES:
                    bucket = _TimingBucket()
                    self._route_timings[route_key] = bucket
            if bucket is not None:
                bucket.observe(elapsed_ms)
            self._req_events.append((now, is_error))
            if phases_ms:
                for p_name, p_ms in phases_ms.items():
                    p_key = f"phase.{p_name}_ms"
                    p_bucket = self._timings.get(p_key)
                    if p_bucket is None:
                        p_bucket = _TimingBucket()
                        self._timings[p_key] = p_bucket
                    p_bucket.observe(p_ms)

    def record_slow_request(
        self,
        route_key: str,
        status_code: int,
        summary: dict[str, Any],
    ) -> None:
        """Append a sanitized slow-request record to the bounded ring buffer."""
        with self._lock:
            self._slow_requests.append(
                {
                    "ts": round(time.time(), 2),
                    "route": route_key,
                    "status": int(status_code),
                    **summary,
                }
            )

    def snapshot(self) -> dict[str, Any]:
        """Return a JSON-serializable copy of all counters, timings, routes, and RPS."""
        now = time.monotonic()
        cutoff = now - _RPS_WINDOW_SECONDS
        with self._lock:
            window_total = 0
            window_errors = 0
            for ts, is_err in reversed(self._req_events):
                if ts < cutoff:
                    break
                window_total += 1
                if is_err:
                    window_errors += 1
            rps = round(window_total / _RPS_WINDOW_SECONDS, 3)
            err_rate = round((window_errors / window_total) * 100.0, 2) if window_total else 0.0
            return {
                "counters": dict(self._counters),
                "timings": {name: bucket.to_dict() for name, bucket in self._timings.items()},
                "routes": {name: bucket.to_dict() for name, bucket in self._route_timings.items()},
                "rps_60s": rps,
                "error_rate_60s_pct": err_rate,
                "slow_requests_count": len(self._slow_requests),
                "slow_requests": list(self._slow_requests)[-10:],
            }

    def reset(self) -> None:
        """Clear all recorded counters, route buckets, RPS window, and slow ring."""
        with self._lock:
            self._counters.clear()
            self._timings.clear()
            self._route_timings.clear()
            self._req_events.clear()
            self._slow_requests.clear()


ENGINE_METRICS = EngineMetrics()

__all__ = ["EngineMetrics", "ENGINE_METRICS"]
