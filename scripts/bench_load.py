"""Dual-mode concurrent load & Server-Timing benchmark for Envision 2026.

Modes:
  --mode local  Runs concurrent asyncio/httpx bursts against an isolated temp SQLite DB.
  --mode live   Runs safe non-mutating concurrent bursts against the live deployment.
"""

from __future__ import annotations

import argparse
import asyncio
from collections import defaultdict
import json
import math
import os
from pathlib import Path
import re
import statistics
import sys
import tempfile
import time
from typing import Any

import httpx

ROOT_DIR = Path(__file__).resolve().parents[1]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

_PHASE_RE = re.compile(r"([a-z_]+);dur=([0-9.]+)")


def parse_server_timing(header: str) -> dict[str, float]:
    out: dict[str, float] = {}
    if not header:
        return out
    for match in _PHASE_RE.finditer(header):
        out[match.group(1)] = float(match.group(2))
    return out


def pct(sorted_vals: list[float], q: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, max(0, math.ceil(q * len(sorted_vals)) - 1))
    return round(sorted_vals[idx], 2)


def summarize(label: str, results: list[dict[str, Any]], wall_s: float) -> dict[str, Any]:
    lats = sorted(r["ms"] for r in results)
    ok = sum(1 for r in results if r["expected_ok"])
    errs = len(results) - ok
    phase_buckets: dict[str, list[float]] = defaultdict(list)
    for r in results:
        for k, v in r["phases"].items():
            phase_buckets[k].append(v)
    phases_avg = {k: round(statistics.mean(vs), 2) for k, vs in sorted(phase_buckets.items())}
    phases_p95 = {k: pct(sorted(vs), 0.95) for k, vs in sorted(phase_buckets.items())}
    status_counts: dict[int, int] = defaultdict(int)
    for r in results:
        status_counts[r["status"]] += 1
    return {
        "endpoint": label,
        "requests": len(results),
        "ok": ok,
        "errors": errs,
        "error_rate_pct": round((errs / len(results)) * 100.0, 2) if results else 0.0,
        "rps": round(len(results) / wall_s, 1) if wall_s > 0 else 0.0,
        "wall_s": round(wall_s, 2),
        "p50_ms": pct(lats, 0.50),
        "p95_ms": pct(lats, 0.95),
        "p99_ms": pct(lats, 0.99),
        "min_ms": round(lats[0], 2) if lats else 0.0,
        "max_ms": round(lats[-1], 2) if lats else 0.0,
        "avg_ms": round(statistics.mean(lats), 2) if lats else 0.0,
        "statuses": dict(status_counts),
        "phases_avg_ms": phases_avg,
        "phases_p95_ms": phases_p95,
    }


async def run_burst(
    client: httpx.AsyncClient,
    *,
    label: str,
    method: str,
    url: str,
    total_requests: int,
    concurrency: int,
    expected_statuses: set[int],
    json_body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    cookies: dict[str, str] | None = None,
) -> dict[str, Any]:
    sem = asyncio.Semaphore(max(1, concurrency))
    results: list[dict[str, Any]] = []

    async def _one(idx: int) -> None:
        req_headers = dict(headers or {})
        if "Idempotency-Key" in req_headers:
            req_headers["Idempotency-Key"] = f"{req_headers['Idempotency-Key']}-{idx}"
        async with sem:
            t0 = time.perf_counter()
            try:
                resp = await client.request(
                    method, url, json=json_body, headers=req_headers, cookies=cookies
                )
                dt = (time.perf_counter() - t0) * 1000.0
                results.append(
                    {
                        "status": resp.status_code,
                        "expected_ok": resp.status_code in expected_statuses,
                        "ms": dt,
                        "phases": parse_server_timing(resp.headers.get("server-timing", "")),
                    }
                )
            except Exception:
                dt = (time.perf_counter() - t0) * 1000.0
                results.append({"status": 0, "expected_ok": False, "ms": dt, "phases": {}})

    t_start = time.perf_counter()
    await asyncio.gather(*(_one(i) for i in range(total_requests)))
    wall_s = time.perf_counter() - t_start
    return summarize(label, results, wall_s)


async def run_live(url: str, concurrency: int, total_requests: int) -> list[dict[str, Any]]:
    base = url.rstrip("/")
    limits = httpx.Limits(max_connections=concurrency * 2, max_keepalive_connections=concurrency)
    summaries: list[dict[str, Any]] = []
    async with httpx.AsyncClient(base_url=base, timeout=15.0, limits=limits) as client:
        # Warm connection first so keep-alive metrics reflect real HTTP/1.1+ browser behavior.
        await client.get("/api/warm")
        etag = (await client.get("/api/auth/colleges")).headers.get("etag", "")

        targets = [
            ("GET /api/health", "GET", "/api/health", {200}, None, None, None),
            ("GET /api/warm", "GET", "/api/warm", {200}, None, None, None),
            ("GET /api/auth/challenge", "GET", "/api/auth/challenge", {200}, None, None, None),
            ("GET /api/auth/colleges", "GET", "/api/auth/colleges", {200}, None, None, None),
            (
                "GET /api/auth/colleges (304)",
                "GET",
                "/api/auth/colleges",
                {304},
                None,
                {"If-None-Match": etag} if etag else None,
                None,
            ),
            ("GET /api/auth/me (401)", "GET", "/api/auth/me", {401}, None, None, None),
            (
                "POST /api/auth/refresh (neg-cache 401)",
                "POST",
                "/api/auth/refresh",
                {401},
                None,
                None,
                {"envision_refresh": "bench-dummy-nonexistent"},
            ),
        ]
        for label, method, path, ok_set, body, hdrs, cks in targets:
            res = await run_burst(
                client,
                label=label,
                method=method,
                url=path,
                total_requests=total_requests,
                concurrency=concurrency,
                expected_statuses=ok_set,
                json_body=body,
                headers=hdrs,
                cookies=cks,
            )
            summaries.append(res)
    return summaries


async def run_local(concurrency: int, total_requests: int) -> list[dict[str, Any]]:
    with tempfile.TemporaryDirectory(prefix="envision_bench_") as tmpdir:
        db_path = Path(tmpdir) / "bench.sqlite"
        os.environ["DATABASE_URL"] = f"sqlite:///{db_path.as_posix()}"
        os.environ["ENVIRONMENT"] = "dev"
        os.environ["DISABLE_CHALLENGE_FOR_TESTS"] = "true"
        os.environ["PASSWORD_PEPPER"] = "b" * 40
        os.environ["JWT_SECRET"] = "j" * 48
        os.environ["QR_HMAC_SECRET"] = "q" * 48
        os.environ["SHIELD_GLOBAL_REQUESTS"] = "100000"
        os.environ["SHIELD_GENERAL_REQUESTS"] = "100000"
        os.environ["SHIELD_AUTH_REQUESTS"] = "100000"

        from backend.app.config import Settings
        from backend.app.main import create_app
        from backend.app.seed import seed_demo_data

        cfg = Settings(
            database_url=f"sqlite:///{db_path.as_posix()}",
            environment="dev",
            disable_challenge_for_tests=True,
            password_pepper="b" * 40,
            jwt_secret="j" * 48,
            qr_hmac_secret="q" * 48,
        )
        app = create_app(settings=cfg, seed_on_startup=True, enable_rate_limit=False)
        summaries: list[dict[str, Any]] = []

        async with app.router.lifespan_context(app):
            seed_demo_data(app.state.db, settings=cfg, seed_demo_users=True)
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://localbench") as client:
                login_res = await client.post(
                    "/api/auth/login",
                    json={"email": "volunteer1@envision.edu", "password": "Envision@2026"},
                )
                assert login_res.status_code == 200, login_res.text
                vol_token = login_res.json()["access_token"]
                vol_hdrs = {"Authorization": f"Bearer {vol_token}"}

                stud_res = await client.post(
                    "/api/auth/login",
                    json={"email": "aarav@ait.edu", "password": "Envision@2026"},
                )
                assert stud_res.status_code == 200, stud_res.text
                stud_token = stud_res.json()["access_token"]
                stud_hdrs = {"Authorization": f"Bearer {stud_token}"}

                games_res = await client.get("/api/volunteer/games", headers=vol_hdrs)
                game_id = games_res.json()[0]["game_id"]
                qr_res = await client.get("/api/students/me/qr", headers=stud_hdrs)
                assert qr_res.status_code == 200, qr_res.text
                qr_body = qr_res.json()
                qr_token = qr_body.get("qr_token") or qr_body.get("token")
                assert qr_token, qr_body

                targets = [
                    ("GET /api/health", "GET", "/api/health", {200}, None, None, None),
                    ("GET /api/warm", "GET", "/api/warm", {200}, None, None, None),
                    ("GET /api/auth/colleges", "GET", "/api/auth/colleges", {200}, None, None, None),
                    ("GET /api/auth/challenge", "GET", "/api/auth/challenge", {200}, None, None, None),
                    ("GET /api/auth/me", "GET", "/api/auth/me", {200}, None, stud_hdrs, None),
                    (
                        "POST /api/auth/login (pep1)",
                        "POST",
                        "/api/auth/login",
                        {200},
                        {"email": "aarav@ait.edu", "password": "Envision@2026"},
                        None,
                        None,
                    ),
                    (
                        "POST /api/volunteer/qr/verify",
                        "POST",
                        "/api/volunteer/qr/verify",
                        {200},
                        {"qr_token": qr_token, "game_id": game_id},
                        vol_hdrs,
                        None,
                    ),
                    (
                        "POST /api/auth/refresh (dummy 401)",
                        "POST",
                        "/api/auth/refresh",
                        {401},
                        None,
                        None,
                        {"envision_refresh": "bench-dummy-nonexistent"},
                    ),
                ]
                for label, method, path, ok_set, body, hdrs, cks in targets:
                    res = await run_burst(
                        client,
                        label=label,
                        method=method,
                        url=path,
                        total_requests=total_requests,
                        concurrency=concurrency,
                        expected_statuses=ok_set,
                        json_body=body,
                        headers=hdrs,
                        cookies=cks,
                    )
                    summaries.append(res)
    return summaries


def print_markdown(mode: str, summaries: list[dict[str, Any]]) -> None:
    print(f"### Concurrent Load Results (`{mode}`)")
    print("| Endpoint | Reqs | OK/Err | RPS | p50 | p95 | p99 | Avg | `Server-Timing` Avg (ms) |")
    print("| --- | ---: | :---: | ---: | ---: | ---: | ---: | ---: | --- |")
    for s in summaries:
        phases = ", ".join(f"{k}={v}" for k, v in s["phases_avg_ms"].items()) or "—"
        print(
            f"| `{s['endpoint']}` | {s['requests']} | {s['ok']}/{s['errors']} | "
            f"{s['rps']} | {s['p50_ms']} ms | {s['p95_ms']} ms | {s['p99_ms']} ms | "
            f"{s['avg_ms']} ms | {phases} |"
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Envision 2026 concurrent load benchmark")
    parser.add_argument("--mode", choices=["local", "live"], default="local")
    parser.add_argument("--url", default="https://envision-dev.vercel.app")
    parser.add_argument("--concurrency", type=int, default=20)
    parser.add_argument("--requests", type=int, default=100)
    parser.add_argument("--json-out", default="")
    args = parser.parse_args()

    if args.mode == "live":
        summaries = asyncio.run(run_live(args.url, args.concurrency, args.requests))
    else:
        summaries = asyncio.run(run_local(args.concurrency, args.requests))

    print_markdown(args.mode, summaries)
    if args.json_out:
        Path(args.json_out).write_text(json.dumps(summaries, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
