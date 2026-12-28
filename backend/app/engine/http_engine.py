"""Pure-ASGI HTTP performance middleware: multi-phase Server-Timing, static caching, GZip."""

from __future__ import annotations

import gzip
import logging
import time
from typing import Iterable, Optional

import anyio
from starlette.types import ASGIApp, Message, Receive, Scope, Send

try:
    import brotli as _brotli  # type: ignore[import-not-found]
except ImportError:  # pragma: no cover - optional Brotli compression
    _brotli = None  # type: ignore[assignment]

from .fast_json import dumps_str
from .metrics import ENGINE_METRICS
from .timing import TimingLedger, reset_request_ledger, start_request_ledger

logger = logging.getLogger("envision.http_engine")

GZIP_MIN_BYTES = 1024
GZIP_COMPRESS_LEVEL = 4
ASYNC_COMPRESS_THRESHOLD_BYTES = 8192
STATIC_CACHE_CONTROL = b"public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800"

_EXACT_COMPRESSIBLE_TYPES = frozenset(
    {
        b"application/json",
        b"application/javascript",
        b"image/svg+xml",
    }
)


def _normalize_route_key(method: str, scope: Scope, path: str) -> str:
    route = scope.get("route")
    template = getattr(route, "path", None) if route is not None else None
    label = str(template) if template else path
    return f"{method} {label}"


def _parse_encoding_q(val: bytes, encoding: bytes) -> float:
    best_q = 0.0
    for part in val.split(b","):
        item = part.strip()
        if not item:
            continue
        segments = [seg.strip() for seg in item.split(b";")]
        if segments[0] != encoding:
            continue
        q_val = 1.0
        for param in segments[1:]:
            if param.startswith(b"q="):
                try:
                    q_val = float(param[2:].strip())
                except ValueError:
                    q_val = 0.0
        if q_val > best_q:
            best_q = q_val
    return best_q


def _negotiate_encoding(headers: Iterable[tuple[bytes, bytes]]) -> Optional[bytes]:
    br_q = 0.0
    gzip_q = 0.0
    for raw_k, raw_v in headers:
        if raw_k.lower() != b"accept-encoding":
            continue
        val = raw_v.lower()
        if _brotli is not None and b"br" in val:
            br_q = max(br_q, _parse_encoding_q(val, b"br"))
        if b"gzip" in val:
            gzip_q = max(gzip_q, _parse_encoding_q(val, b"gzip"))
    if _brotli is not None and br_q > 0.0 and br_q >= gzip_q:
        return b"br"
    if gzip_q > 0.0:
        return b"gzip"
    return None


def _compress_gzip(raw_body: bytes, compresslevel: int) -> bytes:
    return gzip.compress(raw_body, compresslevel=compresslevel)


def _compress_brotli(raw_body: bytes, quality: int) -> bytes:
    try:
        return _brotli.compress(raw_body, quality=quality)
    except TypeError:
        return _brotli.compress(raw_body)


def _is_compressible_content_type(content_type: bytes) -> bool:
    if not content_type:
        return False
    media_type = content_type.split(b";", 1)[0].strip().lower()
    if media_type == b"text/event-stream":
        return False
    if media_type.startswith(b"text/"):
        return True
    return media_type in _EXACT_COMPRESSIBLE_TYPES


def _ensure_vary_accept_encoding(
    headers: list[tuple[bytes, bytes]],
) -> list[tuple[bytes, bytes]]:
    existing_tokens: list[str] = []
    has_vary = False
    for k, v in headers:
        if k.lower() == b"vary":
            has_vary = True
            for part in v.decode("latin-1").split(","):
                tok = part.strip()
                if tok:
                    existing_tokens.append(tok)
    if not has_vary:
        headers.append((b"vary", b"Accept-Encoding"))
        return headers
    lowered = {tok.lower() for tok in existing_tokens}
    if "*" in lowered or "accept-encoding" in lowered:
        return headers
    existing_tokens.append("Accept-Encoding")
    merged = [(k, v) for k, v in headers if k.lower() != b"vary"]
    merged.append((b"vary", ", ".join(existing_tokens).encode("latin-1")))
    return merged


def _replace_header(
    headers: list[tuple[bytes, bytes]],
    name_lower: bytes,
    value: bytes,
) -> list[tuple[bytes, bytes]]:
    filtered = [(k, v) for k, v in headers if k.lower() != name_lower]
    filtered.append((name_lower, value))
    return filtered


class HttpPerformanceEngineMiddleware:
    """Pure-ASGI middleware adding multi-phase Server-Timing, static Cache-Control, and GZip.

    Invariants:
    - Never sets ``Cache-Control`` on ``/api/*`` or HTML routes.
    - Never buffers ``text/event-stream``, non-200 responses, non-gzip clients, or
      known tiny payloads (``Content-Length < 1024``).
    - Emits ``Vary: Accept-Encoding`` on compressible responses and updates
      ``Content-Length`` accurately when compressing.
    - Emits sanitized ``Server-Timing`` phases (``db``, ``redis``, ``pw``, ``ts``,
      ``ser``, ``cache``, ``app``) with zero SQL/secret leakage.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        minimum_size: int = GZIP_MIN_BYTES,
        compresslevel: int = GZIP_COMPRESS_LEVEL,
    ) -> None:
        self.app = app
        self.minimum_size = max(0, int(minimum_size))
        self.compresslevel = int(compresslevel)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        path = str(scope.get("path") or "/")
        method = str(scope.get("method") or "GET").upper()
        is_api = path == "/api" or path.startswith("/api/")
        is_static = path.startswith("/static/")
        started = time.perf_counter() if is_api else 0.0
        target_encoding = None if method == "HEAD" else _negotiate_encoding(scope.get("headers") or ())

        ledger: Optional[TimingLedger] = None
        ledger_token = None
        if is_api:
            ledger, ledger_token = start_request_ledger()

        passthrough = False
        buffering = False
        start_message: Message | None = None
        buffered_headers: list[tuple[bytes, bytes]] = []
        status_code = 200
        body_buffer = bytearray()
        metrics_recorded = False

        def _append_timing_headers(
            headers: list[tuple[bytes, bytes]], elapsed_ms: float
        ) -> list[tuple[bytes, bytes]]:
            if not is_api:
                return headers
            if ledger is not None:
                st_val = ledger.format_server_timing(elapsed_ms).encode("ascii", "ignore")
                headers.append((b"server-timing", st_val))
                if ledger.cache_status:
                    headers.append((b"x-cache-status", ledger.cache_status.encode("ascii", "ignore")))
            else:
                headers.append((b"server-timing", f"app;dur={elapsed_ms:.2f}".encode("ascii")))
            return headers

        def _record_api_metrics(status: int, elapsed_ms: float) -> None:
            nonlocal metrics_recorded
            if not is_api or metrics_recorded:
                return
            metrics_recorded = True
            route_key = _normalize_route_key(method, scope, path)
            ENGINE_METRICS.inc("http.api.requests")
            ENGINE_METRICS.inc(f"http.api.status.{status}")
            ENGINE_METRICS.observe_ms("http.api.duration_ms", elapsed_ms)
            ENGINE_METRICS.observe_route(
                route_key,
                status,
                elapsed_ms,
                phases_ms=ledger.phases_ms if ledger is not None else None,
            )
            if ledger is not None:
                over = ledger.exceeded_budgets(elapsed_ms)
                if over:
                    summary = ledger.to_dict(elapsed_ms)
                    summary["exceeded"] = over
                    ENGINE_METRICS.record_slow_request(route_key, status, summary)
                    logger.warning(
                        dumps_str(
                            {
                                "event": "http_slow_request",
                                "route": route_key,
                                "status": status,
                                **summary,
                            }
                        )
                    )

        def _finalize_headers(
            headers: list[tuple[bytes, bytes]],
            status: int,
            *,
            is_compressible: bool,
            has_cache_control: bool,
        ) -> tuple[list[tuple[bytes, bytes]], float]:
            elapsed_ms = 0.0
            if is_static and 200 <= status < 400 and not has_cache_control:
                headers.append((b"cache-control", STATIC_CACHE_CONTROL))
            if is_compressible:
                headers = _ensure_vary_accept_encoding(headers)
            if is_api:
                elapsed_ms = (time.perf_counter() - started) * 1000.0
                headers = _append_timing_headers(headers, elapsed_ms)
            return headers, elapsed_ms

        async def _wrapped_send(message: Message) -> None:
            nonlocal passthrough, buffering, start_message, buffered_headers, status_code

            if passthrough:
                await send(message)
                return

            msg_type = message.get("type")
            if msg_type == "http.response.start":
                status_code = int(message.get("status", 200))
                headers = [(bytes(k), bytes(v)) for k, v in (message.get("headers") or ())]
                content_type = b""
                has_content_encoding = False
                has_cache_control = False
                known_content_length: int | None = None

                for k, v in headers:
                    low = k.lower()
                    if low == b"content-type":
                        content_type = v
                    elif low == b"content-encoding":
                        has_content_encoding = True
                    elif low == b"cache-control":
                        has_cache_control = True
                    elif low == b"content-length":
                        try:
                            known_content_length = int(v.strip())
                        except ValueError:
                            known_content_length = None

                is_compressible = (
                    status_code == 200
                    and method != "HEAD"
                    and not has_content_encoding
                    and _is_compressible_content_type(content_type)
                )

                should_buffer = (
                    is_compressible
                    and target_encoding is not None
                    and (known_content_length is None or known_content_length >= self.minimum_size)
                )

                if not should_buffer:
                    headers, elapsed_ms = _finalize_headers(
                        headers,
                        status_code,
                        is_compressible=is_compressible,
                        has_cache_control=has_cache_control,
                    )
                    _record_api_metrics(status_code, elapsed_ms)
                    passthrough = True
                    await send({**message, "headers": headers})
                    return

                buffering = True
                start_message = message
                if is_static and 200 <= status_code < 400 and not has_cache_control:
                    headers.append((b"cache-control", STATIC_CACHE_CONTROL))
                buffered_headers = _ensure_vary_accept_encoding(headers)
                return

            if msg_type == "http.response.body" and buffering:
                chunk = message.get("body", b"")
                if chunk:
                    body_buffer.extend(chunk)
                if message.get("more_body", False):
                    return

                raw_body = bytes(body_buffer)
                body_buffer.clear()
                headers = buffered_headers
                out_body = raw_body

                if len(raw_body) >= self.minimum_size and target_encoding is not None:
                    use_thread = len(raw_body) > ASYNC_COMPRESS_THRESHOLD_BYTES
                    if target_encoding == b"br" and _brotli is not None:
                        compressed = (
                            await anyio.to_thread.run_sync(_compress_brotli, raw_body, self.compresslevel)
                            if use_thread
                            else _compress_brotli(raw_body, self.compresslevel)
                        )
                    else:
                        compressed = (
                            await anyio.to_thread.run_sync(_compress_gzip, raw_body, self.compresslevel)
                            if use_thread
                            else _compress_gzip(raw_body, self.compresslevel)
                        )
                    if len(compressed) < len(raw_body):
                        out_body = compressed
                        headers = _replace_header(headers, b"content-encoding", target_encoding)
                        headers = _replace_header(
                            headers,
                            b"content-length",
                            str(len(out_body)).encode("ascii"),
                        )
                        metric_enc = "br" if target_encoding == b"br" else "gzip"
                        ENGINE_METRICS.inc(f"http.{metric_enc}.compressed")
                        ENGINE_METRICS.inc(f"http.{metric_enc}.bytes_saved", len(raw_body) - len(out_body))

                elapsed_ms = 0.0
                if is_api:
                    elapsed_ms = (time.perf_counter() - started) * 1000.0
                    headers = _append_timing_headers(headers, elapsed_ms)
                _record_api_metrics(status_code, elapsed_ms)

                passthrough = True
                buffering = False
                assert start_message is not None
                await send({**start_message, "headers": headers})
                await send({"type": "http.response.body", "body": out_body, "more_body": False})
                return

            await send(message)

        try:
            await self.app(scope, receive, _wrapped_send)
        except Exception:
            if is_api and not metrics_recorded:
                elapsed_ms = (time.perf_counter() - started) * 1000.0
                _record_api_metrics(500, elapsed_ms)
                ENGINE_METRICS.inc("http.api.errors")
            raise
        finally:
            if ledger_token is not None:
                reset_request_ledger(ledger_token)


__all__ = [
    "GZIP_MIN_BYTES",
    "GZIP_COMPRESS_LEVEL",
    "STATIC_CACHE_CONTROL",
    "HttpPerformanceEngineMiddleware",
]
