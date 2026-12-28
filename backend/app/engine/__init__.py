"""Envision backend performance engine package.

Kept intentionally lightweight at import time so parallel engine modules
(e.g., session_store, telemetry_engine) can be imported independently without
circular imports.
"""

from __future__ import annotations

from .fast_json import (
    HAS_ORJSON,
    FastJSONResponse,
    compute_weak_etag,
    dumps_bytes,
    dumps_str,
    loads,
)
from .http_engine import HttpPerformanceEngineMiddleware
from .metrics import ENGINE_METRICS, EngineMetrics
from .timing import TimingLedger, record_cache_status, record_phase_ms, time_phase

__all__ = [
    "HAS_ORJSON",
    "FastJSONResponse",
    "dumps_bytes",
    "dumps_str",
    "loads",
    "compute_weak_etag",
    "EngineMetrics",
    "ENGINE_METRICS",
    "HttpPerformanceEngineMiddleware",
    "TimingLedger",
    "record_cache_status",
    "record_phase_ms",
    "time_phase",
]
