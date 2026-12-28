"""Request-scoped Server-Timing phase ledger backed by contextvars."""

from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar, Token
from dataclasses import dataclass, field
import time
from typing import Iterator, Optional

# Ordered canonical phases emitted in Server-Timing (durations only, zero secrets/SQL).
_CANONICAL_PHASE_ORDER = ("db", "redis", "pw", "ts", "ser")

# Budget thresholds (ms) for structured slow-path diagnostics.
PHASE_BUDGET_MS: dict[str, float] = {
    "db": 50.0,
    "redis": 25.0,
    "pw": 35.0,
    "ts": 300.0,
    "ser": 10.0,
    "app": 250.0,
}

_CACHE_TIER_PRIORITY: dict[str, int] = {
    "BYPASS": 0,
    "MISS": 1,
    "NEG": 2,
    "REDIS": 3,
    "L1": 4,
    "SWR": 5,
}


@dataclass
class TimingLedger:
    """Mutable per-request accumulator for phase durations, op counts, and cache tier."""

    phases_ms: dict[str, float] = field(default_factory=dict)
    counts: dict[str, int] = field(default_factory=dict)
    cache_status: str = ""

    def record_ms(self, phase: str, elapsed_ms: float, *, count_delta: int = 1) -> None:
        if elapsed_ms < 0.0:
            elapsed_ms = 0.0
        self.phases_ms[phase] = self.phases_ms.get(phase, 0.0) + elapsed_ms
        if count_delta:
            self.counts[phase] = self.counts.get(phase, 0) + count_delta

    def set_cache_status(self, status: str) -> None:
        clean = str(status or "").strip().upper()
        if not clean:
            return
        cur = self.cache_status
        if not cur or _CACHE_TIER_PRIORITY.get(clean, 0) >= _CACHE_TIER_PRIORITY.get(cur, 0):
            self.cache_status = clean

    def format_server_timing(self, app_ms: float) -> str:
        parts: list[str] = []
        emitted: set[str] = set()
        for name in _CANONICAL_PHASE_ORDER:
            if name in self.phases_ms:
                dur = self.phases_ms[name]
                cnt = self.counts.get(name, 0)
                if name == "db" and cnt > 0:
                    parts.append(f'db;dur={dur:.2f};desc="{cnt}q"')
                elif name == "redis" and cnt > 0:
                    parts.append(f'redis;dur={dur:.2f};desc="{cnt}op"')
                else:
                    parts.append(f"{name};dur={dur:.2f}")
                emitted.add(name)
        for name, dur in self.phases_ms.items():
            if name not in emitted:
                parts.append(f"{name};dur={dur:.2f}")
        if self.cache_status:
            parts.append(f'cache;desc="{self.cache_status}"')
        parts.append(f"app;dur={max(0.0, app_ms):.2f}")
        return ",".join(parts)

    def exceeded_budgets(self, app_ms: float) -> dict[str, float]:
        over: dict[str, float] = {}
        for name, dur in self.phases_ms.items():
            budget = PHASE_BUDGET_MS.get(name)
            if budget is not None and dur >= budget:
                over[name] = round(dur, 2)
        if app_ms >= PHASE_BUDGET_MS["app"]:
            over["app"] = round(app_ms, 2)
        return over

    def to_dict(self, app_ms: float) -> dict[str, object]:
        return {
            "app_ms": round(max(0.0, app_ms), 2),
            "phases_ms": {k: round(v, 2) for k, v in self.phases_ms.items()},
            "counts": dict(self.counts),
            "cache": self.cache_status or None,
        }


_CURRENT_LEDGER: ContextVar[Optional[TimingLedger]] = ContextVar(
    "envision_timing_ledger", default=None
)


def start_request_ledger() -> tuple[TimingLedger, Token[Optional[TimingLedger]]]:
    """Attach a fresh `TimingLedger` to the current request context."""
    ledger = TimingLedger()
    token = _CURRENT_LEDGER.set(ledger)
    return ledger, token


def reset_request_ledger(token: Token[Optional[TimingLedger]]) -> None:
    """Restore the previous `TimingLedger` context."""
    _CURRENT_LEDGER.reset(token)


def get_current_ledger() -> Optional[TimingLedger]:
    """Return the active request's `TimingLedger`, or `None` outside a request."""
    return _CURRENT_LEDGER.get()


def record_phase_ms(phase: str, elapsed_ms: float, *, count_delta: int = 1) -> None:
    """Record a duration in ms on the active ledger (fast no-op when unset)."""
    ledger = _CURRENT_LEDGER.get()
    if ledger is not None:
        ledger.record_ms(phase, elapsed_ms, count_delta=count_delta)


def record_cache_status(status: str) -> None:
    """Record the effective cache tier (`L1`, `SWR`, `REDIS`, `NEG`, `MISS`, `BYPASS`)."""
    ledger = _CURRENT_LEDGER.get()
    if ledger is not None:
        ledger.set_cache_status(status)


@contextmanager
def time_phase(phase: str, *, count_delta: int = 1) -> Iterator[None]:
    """Measure a synchronous block into the active request's `TimingLedger`."""
    ledger = _CURRENT_LEDGER.get()
    if ledger is None:
        yield
        return
    t0 = time.perf_counter()
    try:
        yield
    finally:
        ledger.record_ms(phase, (time.perf_counter() - t0) * 1000.0, count_delta=count_delta)


__all__ = [
    "PHASE_BUDGET_MS",
    "TimingLedger",
    "get_current_ledger",
    "record_cache_status",
    "record_phase_ms",
    "reset_request_ledger",
    "start_request_ledger",
    "time_phase",
]
