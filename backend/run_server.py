"""Hardened FastAPI server runner for Envision (Uvicorn primary, timeout/cap-hardened h11 fallback)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path
import sys
from typing import Any
from urllib.parse import unquote

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

logger = logging.getLogger("envision.server")

MAX_H11_BODY_BYTES = 65536  # 64 KB hard transport cap on fallback h11 server
H11_READ_TIMEOUT_SECONDS = 10.0
H11_WRITE_TIMEOUT_SECONDS = 10.0
H11_MAX_INCOMPLETE_EVENT_SIZE = 16384


def _env_int(name: str, default: int, minimum: int = 1) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        return max(minimum, int(raw))
    except ValueError:
        return default


def _log_server_event(level: int, event: str, **fields: Any) -> None:
    logger.log(level, json.dumps({"event": event, **fields}, default=str))


async def _send_h11_error_response(
    writer: asyncio.StreamWriter,
    conn: Any,
    status_code: int,
    code: str,
    message: str,
) -> None:
    import h11

    body = json.dumps({"error": {"code": code, "message": message, "requestId": "req_transport"}}).encode("utf-8")
    headers = [
        (b"content-type", b"application/json"),
        (b"content-length", str(len(body)).encode("ascii")),
        (b"connection", b"close"),
        (b"x-content-type-options", b"nosniff"),
    ]
    res = h11.Response(status_code=status_code, headers=headers)
    writer.write(conn.send(res))
    writer.write(conn.send(h11.Data(data=body)))
    writer.write(conn.send(h11.EndOfMessage()))
    await asyncio.wait_for(writer.drain(), timeout=H11_WRITE_TIMEOUT_SECONDS)


async def _read_with_timeout(reader: asyncio.StreamReader, size: int = 65536) -> bytes:
    return await asyncio.wait_for(reader.read(size), timeout=H11_READ_TIMEOUT_SECONDS)


async def _handle_http_client(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    app: Any,
    *,
    max_body_bytes: int = MAX_H11_BODY_BYTES,
    read_timeout: float = H11_READ_TIMEOUT_SECONDS,
) -> None:
    import h11

    conn = h11.Connection(h11.SERVER, max_incomplete_event_size=H11_MAX_INCOMPLETE_EVENT_SIZE)
    peer = writer.get_extra_info("peername")
    client_addr = (peer[0], peer[1]) if peer else ("127.0.0.1", 0)
    sock = writer.get_extra_info("sockname")
    server_addr = (sock[0], sock[1]) if sock else ("127.0.0.1", 8000)

    try:
        while True:
            event = conn.next_event()
            if event is h11.NEED_DATA:
                try:
                    data = await asyncio.wait_for(reader.read(65536), timeout=read_timeout)
                except asyncio.TimeoutError:
                    _log_server_event(logging.WARNING, "h11_header_or_idle_timeout", client=client_addr[0])
                    if conn.our_state is h11.IDLE:
                        # Cleanly close idle keep-alive socket; send 408 only if partial request started
                        if conn.they_are_waiting_for_100_continue or conn.trailing_data[0]:
                            await _send_h11_error_response(
                                writer, conn, 408, "REQUEST_TIMEOUT", "Request header timeout"
                            )
                    break
                if not data:
                    break
                conn.receive_data(data)
                continue

            if isinstance(event, h11.Request):
                headers_list = [(bytes(k).lower(), bytes(v)) for k, v in event.headers]

                # Enforce Content-Length limit before reading body
                for hk, hv in headers_list:
                    if hk == b"content-length":
                        try:
                            cl = int(hv.decode("ascii"))
                        except ValueError:
                            await _send_h11_error_response(
                                writer, conn, 400, "BAD_REQUEST", "Invalid Content-Length header"
                            )
                            return
                        if cl < 0:
                            await _send_h11_error_response(
                                writer, conn, 400, "BAD_REQUEST", "Negative Content-Length header"
                            )
                            return
                        if cl > max_body_bytes:
                            _log_server_event(
                                logging.WARNING,
                                "h11_payload_too_large",
                                client=client_addr[0],
                                content_length=cl,
                                max_body_bytes=max_body_bytes,
                            )
                            await _send_h11_error_response(
                                writer,
                                conn,
                                413,
                                "PAYLOAD_TOO_LARGE",
                                f"Request body exceeds {max_body_bytes} byte limit",
                            )
                            return

                body_chunks: list[bytes] = []
                total_body_bytes = 0
                while True:
                    ev = conn.next_event()
                    if ev is h11.NEED_DATA:
                        try:
                            data = await asyncio.wait_for(reader.read(65536), timeout=read_timeout)
                        except asyncio.TimeoutError:
                            _log_server_event(logging.WARNING, "h11_body_read_timeout", client=client_addr[0])
                            await _send_h11_error_response(
                                writer, conn, 408, "REQUEST_TIMEOUT", "Request body read timeout"
                            )
                            return
                        if not data:
                            break
                        conn.receive_data(data)
                    elif isinstance(ev, h11.Data):
                        chunk = bytes(ev.data)
                        total_body_bytes += len(chunk)
                        if total_body_bytes > max_body_bytes:
                            _log_server_event(
                                logging.WARNING,
                                "h11_stream_payload_too_large",
                                client=client_addr[0],
                                received_bytes=total_body_bytes,
                                max_body_bytes=max_body_bytes,
                            )
                            await _send_h11_error_response(
                                writer,
                                conn,
                                413,
                                "PAYLOAD_TOO_LARGE",
                                f"Request body exceeds {max_body_bytes} byte limit",
                            )
                            return
                        body_chunks.append(chunk)
                    elif isinstance(ev, h11.EndOfMessage):
                        break

                raw_target = event.target.decode("ascii", errors="replace")
                path, _, query = raw_target.partition("?")
                scope = {
                    "type": "http",
                    "asgi": {"version": "3.0", "spec_version": "2.3"},
                    "http_version": event.http_version.decode("ascii"),
                    "method": event.method.decode("ascii"),
                    "scheme": "http",
                    "path": unquote(path),
                    "raw_path": path.encode("ascii"),
                    "query_string": query.encode("ascii"),
                    "headers": headers_list,
                    "client": client_addr,
                    "server": server_addr,
                }

                req_body = b"".join(body_chunks)
                body_sent = False

                async def receive():
                    nonlocal body_sent
                    if not body_sent:
                        body_sent = True
                        return {"type": "http.request", "body": req_body, "more_body": False}
                    return {"type": "http.disconnect"}

                async def send(message):
                    if message["type"] == "http.response.start":
                        headers = [
                            (
                                k if isinstance(k, bytes) else k.encode("latin-1"),
                                v if isinstance(v, bytes) else v.encode("latin-1"),
                            )
                            for k, v in message.get("headers", [])
                        ]
                        res = h11.Response(status_code=message["status"], headers=headers)
                        writer.write(conn.send(res))
                    elif message["type"] == "http.response.body":
                        chunk = message.get("body", b"")
                        if chunk:
                            writer.write(conn.send(h11.Data(data=chunk)))
                        if not message.get("more_body", False):
                            writer.write(conn.send(h11.EndOfMessage()))
                            await asyncio.wait_for(writer.drain(), timeout=H11_WRITE_TIMEOUT_SECONDS)

                await app(scope, receive, send)

                if conn.our_state is h11.MUST_CLOSE:
                    break
                conn.start_next_cycle()
            elif isinstance(event, h11.ConnectionClosed):
                break
    except h11.RemoteProtocolError as exc:
        _log_server_event(
            logging.WARNING,
            "h11_protocol_error",
            client=client_addr[0],
            error=str(exc),
        )
    except Exception as exc:
        _log_server_event(
            logging.ERROR,
            "h11_client_handler_error",
            client=client_addr[0],
            error_type=type(exc).__name__,
            error=str(exc),
        )
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except Exception as exc:
            _log_server_event(
                logging.WARNING,
                "h11_writer_close_error",
                client=client_addr[0],
                error_type=type(exc).__name__,
                error=str(exc),
            )


async def _serve_h11(
    app: Any,
    host: str = "127.0.0.1",
    port: int = 8000,
    *,
    max_body_bytes: int = MAX_H11_BODY_BYTES,
    read_timeout: float = H11_READ_TIMEOUT_SECONDS,
) -> None:
    server = await asyncio.start_server(
        lambda r, w: _handle_http_client(
            r, w, app, max_body_bytes=max_body_bytes, read_timeout=read_timeout
        ),
        host,
        port,
        backlog=256,
    )
    _log_server_event(logging.INFO, "h11_server_started", host=host, port=port)
    print(f"Envision FastAPI server running at http://{host}:{port}", flush=True)
    async with server:
        await server.serve_forever()


def main() -> None:
    logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO").upper(), format="%(message)s")
    host = os.getenv("HOST", "127.0.0.1")
    port = _env_int("PORT", 8000, minimum=1)
    limit_concurrency = _env_int("UVICORN_LIMIT_CONCURRENCY", 128, minimum=1)
    backlog = _env_int("UVICORN_BACKLOG", 256, minimum=16)
    timeout_keep_alive = _env_int("UVICORN_TIMEOUT_KEEP_ALIVE", 10, minimum=1)
    timeout_graceful_shutdown = _env_int("UVICORN_TIMEOUT_GRACEFUL_SHUTDOWN", 10, minimum=1)

    try:
        import uvicorn  # type: ignore

        uvicorn.run(
            "backend.app.main:app",
            host=host,
            port=port,
            reload=False,
            proxy_headers=True,
            forwarded_allow_ips=os.getenv("FORWARDED_ALLOW_IPS", "127.0.0.1"),
            limit_concurrency=limit_concurrency,
            backlog=backlog,
            timeout_keep_alive=timeout_keep_alive,
            timeout_graceful_shutdown=timeout_graceful_shutdown,
            h11_max_incomplete_event_size=H11_MAX_INCOMPLETE_EVENT_SIZE,
            server_header=False,
        )
    except ImportError as exc:
        _log_server_event(
            logging.WARNING,
            "uvicorn_missing_falling_back_to_h11",
            error=str(exc),
        )
        from backend.app.main import app

        asyncio.run(_serve_h11(app, host=host, port=port))


if __name__ == "__main__":
    main()
