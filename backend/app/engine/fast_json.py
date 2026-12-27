"""High-performance JSON serialization and weak ETag utilities."""

from __future__ import annotations

import hashlib
import json
from typing import Any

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


__all__ = [
    "HAS_ORJSON",
    "dumps_bytes",
    "dumps_str",
    "loads",
    "compute_weak_etag",
]
