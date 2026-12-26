"""Brick 2 Flood Benchmark: 1,000+ req/s async flood verification against EdgeShieldMiddleware."""

from __future__ import annotations

import asyncio
from collections import Counter
from contextlib import contextmanager
import logging
from pathlib import Path
import sys
import time
import tracemalloc
from typing import Any, Iterator

from fastapi import FastAPI, Request
import httpx

ROOT_DIR = Path(__file__).resolve().parents[2]
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend.app.config import Settings
from backend.app.middleware import EdgeShieldMiddleware, install_error_handlers
from backend.app.rate_limit import BoundedTokenBucketShield


def _create_bench_app(
    *,
    settings: Settings,
    shield: BoundedTokenBucketShield,
) -> EdgeShieldMiddleware:
    app = FastAPI()
    app.state.settings = settings
    app.state.shield = shield
    install_error_handlers(app)

    @app.get("/api/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.post("/api/auth/request-otp")
    async def request_otp(request: Request) -> dict[str, Any]:
        _ = await request.body()
        return {"sent": True, "channel": "dev"}

    @app.post("/api/volunteer/scan")
    async def volunteer_scan(request: Request) -> dict[str, Any]:
        _ = await request.body()
        return {"valid": True, "eligible": True}

    return EdgeShieldMiddleware(app, settings=settings, shield=shield)


@contextmanager
def _null_log_sink() -> Iterator[None]:
    """Keep JSON log serialization active while avoiding console stderr I/O bottlenecks."""
    env_logger = logging.getLogger("envision")
    prev_handlers = list(env_logger.handlers)
    prev_propagate = env_logger.propagate
    null_handler = logging.NullHandler()
    env_logger.handlers = [null_handler]
    env_logger.propagate = False
    try:
        yield
    finally:
        env_logger.handlers = prev_handlers
        env_logger.propagate = prev_propagate


async def _fire_request(
    client: httpx.AsyncClient,
    endpoint: str,
    payload: dict[str, Any],
    spoofed_xff: str,
) -> tuple[int, dict[str, Any], str]:
    resp = await client.post(
        endpoint,
        json=payload,
        headers={
            "X-Forwarded-For": spoofed_xff,
            "X-Request-Id": "bench_flood",
        },
    )
    data = resp.json()
    retry_after = resp.headers.get("retry-after", "")
    return resp.status_code, data, retry_after


async def _run_untrusted_xff_flood() -> dict[str, Any]:
    """Phase 1: 1,100 concurrent burst requests across spoofed XFF headers with default shield limits."""
    settings = Settings(
        environment="test",
        disable_challenge_for_tests=True,
        trusted_proxies=(),
        max_json_body_bytes=16384,
    )
    shield = BoundedTokenBucketShield(
        max_keys=20000,
        max_target_keys=10000,
        global_requests=600,
        global_window_seconds=10.0,
        general_requests=120,
        general_window_seconds=10.0,
        auth_requests=5,
        auth_window_seconds=60.0,
        ban_strike_threshold=5,
        ban_strike_window_seconds=10.0,
        ban_ttl_seconds=60.0,
    )
    asgi_app = _create_bench_app(settings=settings, shield=shield)

    attacker_ips = ["203.0.113.10", "203.0.113.11", "203.0.113.12", "203.0.113.13"]
    clients = [
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=asgi_app, client=(ip, 40000 + idx)),
            base_url="http://bench.local",
        )
        for idx, ip in enumerate(attacker_ips)
    ]
    legit_client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=asgi_app, client=("198.51.100.77", 54321)),
        base_url="http://bench.local",
    )

    total_requests = 1100
    try:
        # Warm up ASGI route/client paths once before timing burst
        await legit_client.get("/api/health")

        tasks = []
        for i in range(total_requests):
            c = clients[i % len(clients)]
            endpoint = "/api/auth/request-otp" if i % 2 == 0 else "/api/volunteer/scan"
            spoofed_xff = f"198.18.{(i >> 8) & 255}.{i & 255}"
            payload = (
                {"target": f"bot{i}@spam.test", "channel": "dev"}
                if endpoint == "/api/auth/request-otp"
                else {"qr_token": f"env2.fake.{i}", "game_id": 1}
            )
            tasks.append(_fire_request(c, endpoint, payload, spoofed_xff))

        with _null_log_sink():
            started = time.perf_counter()
            results = await asyncio.gather(*tasks)
            elapsed_s = time.perf_counter() - started

        counts = Counter(code for code, _, _ in results)
        server_errors = sum(count for code, count in counts.items() if code >= 500)
        absorbed_429 = counts[429]
        rps = total_requests / max(elapsed_s, 1e-6)

        assert server_errors == 0, f"Unexpected 5xx responses: {counts}"
        assert elapsed_s < 2.0, f"Flood took {elapsed_s:.3f}s (expected < 2.0s)"
        assert rps >= 1000.0, f"Expected >= 1,000 req/s throughput, got {rps:.1f} req/s"
        assert absorbed_429 > total_requests / 2, (
            f"Expected majority 429 absorption, got {absorbed_429}/{total_requests}"
        )

        # Verify structured 429 envelope & Retry-After header
        sample_429 = next((body, ra) for code, body, ra in results if code == 429)
        assert sample_429[0]["error"]["code"] == "RATE_LIMITED"
        assert sample_429[0]["error"]["requestId"] == "bench_flood"
        assert int(sample_429[1]) >= 1

        # Verify attacker IPs were temp-banned while legitimate client stays healthy & fast
        for ip in attacker_ips:
            banned, _ = shield.is_ip_banned(ip)
            assert banned is True, f"Expected attacker IP {ip} to be temp-banned"

        legit_start = time.perf_counter()
        h_resp = await legit_client.get("/api/health")
        otp_resp = await legit_client.post(
            "/api/auth/request-otp",
            json={"target": "student@ait.edu", "channel": "dev"},
        )
        scan_resp = await legit_client.post(
            "/api/volunteer/scan",
            json={"qr_token": "env2.valid.token", "game_id": 1},
        )
        legit_ms = (time.perf_counter() - legit_start) * 1000.0

        assert h_resp.status_code == 200
        assert otp_resp.status_code == 200
        assert scan_resp.status_code == 200
        assert legit_ms < 250.0, f"Legitimate client latency too high: {legit_ms:.2f}ms"

        stats = shield.stats()
        assert stats["buckets"] <= stats["max_keys"]
        assert stats["windows"] <= stats["max_keys"]
        assert stats["strikes"] <= stats["max_keys"]
        assert stats["banned_ips"] <= stats["max_keys"]

        return {
            "total_requests": total_requests,
            "elapsed_s": round(elapsed_s, 4),
            "rps": round(rps, 1),
            "status_counts": dict(sorted(counts.items())),
            "absorbed_429_pct": round((absorbed_429 / total_requests) * 100.0, 2),
            "legit_3req_ms": round(legit_ms, 2),
            "shield_stats": stats,
        }
    finally:
        await asyncio.gather(*(c.aclose() for c in clients), legit_client.aclose())


async def _run_distributed_ip_lru_flood() -> dict[str, Any]:
    """Phase 2: 1,200 distinct trusted-forwarded spoofed IPs stressing bounded LRU eviction + global burst."""
    max_keys = 500
    settings = Settings(
        environment="test",
        disable_challenge_for_tests=True,
        trusted_proxies=("127.0.0.1/32",),
        max_json_body_bytes=16384,
    )
    shield = BoundedTokenBucketShield(
        max_keys=max_keys,
        max_target_keys=250,
        global_requests=300,
        global_window_seconds=1.0,
        general_requests=10,
        general_window_seconds=10.0,
        auth_requests=3,
        auth_window_seconds=60.0,
        ban_strike_threshold=5,
        ban_strike_window_seconds=10.0,
        ban_ttl_seconds=30.0,
    )
    asgi_app = _create_bench_app(settings=settings, shield=shield)

    flood_client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=asgi_app, client=("127.0.0.1", 50000)),
        base_url="http://bench.local",
    )
    legit_client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=asgi_app, client=("127.0.0.1", 50001)),
        base_url="http://bench.local",
    )

    total_requests = 1200
    try:
        tasks = []
        for i in range(total_requests):
            endpoint = "/api/auth/request-otp" if i % 2 == 0 else "/api/volunteer/scan"
            spoofed_xff = f"10.{(i >> 8) & 255}.{i & 255}.{(i % 250) + 1}"
            payload = (
                {"target": f"dist{i}@spam.test", "channel": "dev"}
                if endpoint == "/api/auth/request-otp"
                else {"qr_token": f"env2.dist.{i}", "game_id": 2}
            )
            tasks.append(_fire_request(flood_client, endpoint, payload, spoofed_xff))

        with _null_log_sink():
            started = time.perf_counter()
            results = await asyncio.gather(*tasks)
            elapsed_s = time.perf_counter() - started

        counts = Counter(code for code, _, _ in results)
        server_errors = sum(count for code, count in counts.items() if code >= 500)
        absorbed_429 = counts[429]
        rps = total_requests / max(elapsed_s, 1e-6)

        assert server_errors == 0, f"Unexpected 5xx responses: {counts}"
        assert elapsed_s < 2.0, f"Distributed flood took {elapsed_s:.3f}s (expected < 2.0s)"
        assert rps >= 1000.0, f"Expected >= 1,000 req/s throughput, got {rps:.1f} req/s"
        assert absorbed_429 >= 850, f"Expected >= 850 absorbed by 429, got {absorbed_429}"

        stats = shield.stats()
        assert stats["buckets"] <= max_keys
        assert stats["windows"] <= max_keys
        assert stats["strikes"] <= max_keys
        assert stats["banned_ips"] <= max_keys
        assert stats["target_cooldowns"] <= stats["max_target_keys"]

        # Health endpoint stays exempt even immediately at peak burst
        health_during_burst = await legit_client.get(
            "/api/health",
            headers={"X-Forwarded-For": "198.51.100.88"},
        )
        assert health_during_burst.status_code == 200

        # Wait 1.05s for the 1.0s global burst window to refill, then verify legitimate client recovery
        await asyncio.sleep(1.05)
        legit_start = time.perf_counter()
        legit_scan = await legit_client.post(
            "/api/volunteer/scan",
            json={"qr_token": "env2.legit.token", "game_id": 2},
            headers={"X-Forwarded-For": "198.51.100.88"},
        )
        legit_ms = (time.perf_counter() - legit_start) * 1000.0
        assert legit_scan.status_code == 200
        assert legit_ms < 100.0

        return {
            "total_requests": total_requests,
            "elapsed_s": round(elapsed_s, 4),
            "rps": round(rps, 1),
            "status_counts": dict(sorted(counts.items())),
            "absorbed_429_pct": round((absorbed_429 / total_requests) * 100.0, 2),
            "legit_recovery_ms": round(legit_ms, 2),
            "shield_stats": stats,
        }
    finally:
        await asyncio.gather(flood_client.aclose(), legit_client.aclose())


def _run_memory_plateau_check() -> dict[str, Any]:
    """Phase 3: Verify limiter key-table memory stays bounded under 10,000 unique spoofed IPs."""
    max_keys = 500
    shield = BoundedTokenBucketShield(
        max_keys=max_keys,
        max_target_keys=250,
        global_requests=1_000_000,
        global_window_seconds=10.0,
        general_requests=1,
        general_window_seconds=60.0,
        auth_requests=1,
        auth_window_seconds=60.0,
    )

    now = 5000.0
    for i in range(max_keys):
        shield.check_request(f"10.0.{i // 250}.{(i % 250) + 1}", "/api/volunteer/scan", "POST", now=now)

    tracemalloc.start()
    try:
        base_cur, _ = tracemalloc.get_traced_memory()
        for i in range(max_keys, 10_000):
            shield.check_request(f"10.{(i >> 8) & 255}.{i & 255}.1", "/api/volunteer/scan", "POST", now=now)
        after_cur, peak_mem = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    stats = shield.stats()
    assert stats["buckets"] <= max_keys
    assert stats["windows"] <= max_keys
    assert stats["strikes"] <= max_keys
    assert stats["banned_ips"] <= max_keys

    growth_kb = (after_cur - base_cur) / 1024.0
    peak_delta_kb = (peak_mem - base_cur) / 1024.0
    assert peak_delta_kb < 1024.0, f"Unexpected limiter memory growth: {peak_delta_kb:.1f} KiB"

    return {
        "unique_ips_tested": 10000,
        "max_keys": max_keys,
        "post_eviction_growth_kb": round(growth_kb, 2),
        "peak_delta_kb": round(peak_delta_kb, 2),
        "shield_stats": stats,
    }


async def main() -> None:
    phase1 = await _run_untrusted_xff_flood()
    phase2 = await _run_distributed_ip_lru_flood()
    phase3 = _run_memory_plateau_check()
    print("=== Brick 2 Flood Benchmark Report ===")
    print("Phase 1 (Untrusted XFF Spoof Flood - 1,100 reqs):", phase1)
    print("Phase 2 (Distributed 1,200-IP LRU Bound Flood):", phase2)
    print("Phase 3 (10,000-IP Limiter Memory Plateau):", phase3)


if __name__ == "__main__":
    asyncio.run(main())
