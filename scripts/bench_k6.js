// Envision 2026 — Event-Day k6 Load Test (ramped 10 -> 100 -> 500 VUs)
// Usage: k6 run -e BASE_URL=https://envision-dev.vercel.app scripts/bench_k6.js
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE_URL || "https://envision-dev.vercel.app";

export const options = {
  stages: [
    { duration: "20s", target: 10 },
    { duration: "40s", target: 100 },
    { duration: "40s", target: 500 },
    { duration: "20s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{endpoint:colleges}": ["p(95)<250"],
    "http_req_duration{endpoint:challenge}": ["p(95)<350"],
    "http_req_duration{endpoint:health}": ["p(95)<350"],
  },
};

export default function () {
  const colleges = http.get(`${BASE}/api/auth/colleges`, { tags: { endpoint: "colleges" } });
  check(colleges, { "colleges 200": (r) => r.status === 200 });

  const challenge = http.get(`${BASE}/api/auth/challenge`, { tags: { endpoint: "challenge" } });
  check(challenge, { "challenge 200": (r) => r.status === 200 });

  const health = http.get(`${BASE}/api/health`, { tags: { endpoint: "health" } });
  check(health, { "health 200": (r) => r.status === 200 });

  sleep(0.5);
}
