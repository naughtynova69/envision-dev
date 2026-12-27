"""Thread-safe in-process engine telemetry counters and timing histograms."""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field
import math
import threading
from typing import Any

_MAX_SAMPLES = 256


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
                "p95_ms": 0.0,
            }
        ordered = sorted(self.samples)
        p95_idx = min(len(ordered) - 1, max(0, math.ceil(0.95 * len(ordered)) - 1))
        return {
            "count": self.count,
            "total_ms": round(self.total_ms, 3),
            "avg_ms": round(self.total_ms / self.count, 3),
            "min_ms": round(self.min_ms, 3),
            "max_ms": round(self.max_ms, 3),
            "last_ms": round(self.last_ms, 3),
            "p95_ms": round(ordered[p95_idx], 3),
        }


class EngineMetrics:
    """Thread-safe metrics registry for HTTP, compression, and engine timings."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._counters: dict[str, int] = {}
        self._timings: dict[str, _TimingBucket] = {}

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

    def snapshot(self) -> dict[str, Any]:
        """Return a JSON-serializable copy of all counters and timing summaries."""
        with self._lock:
            return {
                "counters": dict(self._counters),
                "timings": {name: bucket.to_dict() for name, bucket in self._timings.items()},
            }

    def reset(self) -> None:
        """Clear all recorded counters and timing observations."""
        with self._lock:
            self._counters.clear()
            self._timings.clear()


ENGINE_METRICS = EngineMetrics()

__all__ = ["EngineMetrics", "ENGINE_METRICS"]
