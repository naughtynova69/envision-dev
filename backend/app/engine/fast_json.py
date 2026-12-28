"""High-performance JSON serialization, FastJSONResponse, and weak ETag utilities."""

from __future__ import annotations

import hashlib
import json
import time
from typing import Any, Mapping, Optional

from starlette.background import BackgroundTask
from starlette.responses import Response

from .timing import record_phase_ms

try:
    import orjson  # type: ignore[import-not-found]

    HAS_ORJSON: bool = True
except ImportError:  # pragma: no cover - exercised when orjson is absent
    orjson = None  # type: ignore[assignment]
    HAS_ORJSON = False


def dumps_bytes(obj: Any) -> bytes:
    """Serialize *obj* to compact UTF-8 JSON bytes using orjson when available."""
    if HAS_ORJSON:
        return orjson.dumps(obj, default=str)
    return json.dumps(obj, separators=(",", ":"), default=str).encode("utf-8")


def dumps_str(obj: Any) -> str:
    """Serialize *obj* to a compact JSON string."""
    if HAS_ORJSON:
        return orjson.dumps(obj, default=str).decode("utf-8")
    return json.dumps(obj, separators=(",", ":"), default=str)


def loads(data: bytes | bytearray | str) -> Any:
    """Deserialize JSON from bytes, bytearray, or str."""
    if HAS_ORJSON:
        return orjson.loads(data)
    return json.loads(data)


def compute_weak_etag(payload_bytes: bytes) -> str:
    """Compute a stable weak ETag derived from SHA-256 of *payload_bytes*."""
    return f'W/"{hashlib.sha256(payload_bytes).hexdigest()[:16]}"'


class FastJSONResponse(Response):
    """Starlette/FastAPI JSON response using `orjson` with `ser;dur` phase recording."""

    media_type = "application/json"

    def __init__(
        self,
        content: Any,
        status_code: int = 200,
        headers: Optional[Mapping[str, str]] = None,
        media_type: Optional[str] = None,
        background: Optional[BackgroundTask] = None,
    ) -> None:
        super().__init__(content, status_code, headers, media_type, background)

    def render(self, content: Any) -> bytes:
        t0 = time.perf_counter()
        raw = dumps_bytes(content)
        record_phase_ms("ser", (time.perf_counter() - t0) * 1000.0)
        return raw


__all__ = [
    "HAS_ORJSON",
    "FastJSONResponse",
    "dumps_bytes",
    "dumps_str",
    "loads",
    "compute_weak_etag",
]
