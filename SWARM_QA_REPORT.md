# SWARM QA & HARDENING REPORT — Envision QR Event Management Platform

Consolidated forensic QA report combining:
- **Areas 1–3:** `100milionseek` DeepSeek Swarm (`.seek/prior_findings.md`, seq 28–42)
- **Area 4:** GemLatch Read-Only Recon (`.seek/area4_findings.md`, `task_20261225_074904_fa6bb6`)
- **Areas 5–6:** Frontend & PRD/Contract Forensic Audits

---

## Wave 1 — DB, Schema, Seed, LiveGraph, Admin & Reset
**Owned files (disjoint):** `backend/app/db.py`, `database/schema.sql`, `backend/app/seed.py`, `backend/app/services/admin_service.py`, `backend/app/routers/admin.py`, `backend/app/services/reset_service.py`, `backend/app/routers/reset.py`, `backend/app/services/live_graph.py`, `backend/app/routers/live.py`.

| ID | Severity | Location | Defect | Planned Fix |
|---|---|---|---|---|
| W1-1 | HIGH | `routers/live.py:51-63, 106-117` | Sync `authenticate_bearer_token` called directly in `async def` handlers blocks asyncio loop | Wrap in `await asyncio.to_thread(authenticate_bearer_token, ...)` |
| W1-2 | HIGH | `db.py:919-945, 838-840` | Postgres `transaction()` lacks re-entrancy / `SAVEPOINT` support (pool deadlock risk) | Track active PG transaction conn via `threading.local()` and use nested `SAVEPOINT` |
| W1-3 | MEDIUM | `db.py:1066-1090` | `_upgrade_legacy_sqlite` updates `audit_logs` without dropping `trg_audit_logs_no_update` | `DROP TRIGGER IF EXISTS trg_audit_logs_no_update;` before backfill |
| W1-4 | MEDIUM | `db.py:694-697, 833, 872` | Duplicate `options=-c statement_timeout=5000` in URL and kwarg | Keep in URL normalization only |
| W1-5 | MEDIUM | `db.py:641-668`, `800-807`, `702-736` | `_adapt_sql_placeholders` skips comments/dollar-quotes; fragile `"returning"` check; `PoolTimeout` mapping | Extend scanner, use tail regex for `RETURNING`, add `DatabasePoolTimeoutError` |
| W1-6 | MEDIUM | `db.py`, `database/schema.sql` | No `totp_last_used_step` column on `users` for TOTP replay protection | Add `totp_last_used_step INTEGER` to schema + idempotent SQLite/PG upgrades |
| W1-7 | LOW | `routers/live.py:104-109` | SSE `/api/live/graph-stream` lacks per-user stream cap (1 user can exhaust 250 slots) | Add per-user concurrent stream cap (e.g., max 5 per user) |
| W1-8 | HIGH | `seed.py:61`, `admin_service.py:2005-2025` | `static_qr_code` 24-bit entropy (`token_hex(3)`) causes ~11% collision on 2,000-row CSV import | Upgrade to `token_hex(8)` (64-bit) + collision retry + clean per-row error |
| W1-9 | MEDIUM | `routers/admin.py:193-218`, `admin_service.py:829-868` | `PATCH /participations/{id}` & `POST /admin/users` lack `Idempotency-Key` / atomic pre-read | Wire `Idempotency-Key` and perform pre-read inside DB transaction |
| W1-10 | MEDIUM | `admin_service.py:668-713` | `adjust_participation` allows double `REVERSE`, `RESTORE` on active, `CORRECT_SCORE` on voided | Enforce strict state-machine transitions returning HTTP 409 |
| W1-11 | MEDIUM | `admin_service.py:1637-1696` | Any admin can edit/deactivate/change password of other `role='admin'` accounts | Block cross-admin modification/deactivation/password-reset of other admins |
| W1-12 | LOW | `admin_service.py:463-474, 1364-1367` | Unescaped LIKE wildcards (`%`, `_`) in admin search | Escape `%`, `_`, `\` with `ESCAPE '\'` |
| W1-13 | MEDIUM | `routers/reset.py:34-41, 85-110`, `reset_service.py:235-275, 709` | Backup exports raw `password_hash`/`totp_secret`/`qr_secret`/`refresh_token_hash`; local `ResetExecuteBody` bypasses `ResetExecuteRequest`; `scores_only` wipes `idempotency_keys` | Redact secrets from backup; use `ResetExecuteRequest`; preserve `idempotency_keys` on `scores_only` |

---

## Wave 2 — Config, Anti-Flood Shield, Rate Limiting, Auth, Security, OTP, Volunteers & Schemas
**Owned files (disjoint):** `backend/app/config.py`, `backend/app/rate_limit.py`, `backend/app/middleware.py`, `backend/app/main.py`, `backend/app/security.py`, `backend/app/otp.py`, `backend/app/schemas.py`, `backend/app/routers/auth.py`, `backend/app/routers/volunteers.py`.

| ID | Severity | Location | Defect | Planned Fix |
|---|---|---|---|---|
| W2-1 | MEDIUM | `rate_limit.py:153-174`, `config.py:376` | `CF-Connecting-IP`/`X-Real-IP` trusted without peer check; `TRUSTED_PROXIES="*"` allowed in prod | Gate proxy headers strictly behind `TRUSTED_PROXIES`; fail fast on `*` in prod |
| W2-2 | LOW | `rate_limit.py:212-226` | Hardcoded `Retry-After: "60"` on SlowAPI `RateLimitExceeded` | Compute real `Retry-After` seconds from limiter window |
| W2-3 | MEDIUM | `middleware.py:783-893` | `idempotency_keys` lacks periodic expired-row purge | Add throttled periodic purge of expired `idempotency_keys` |
| W2-4 | MEDIUM | `security.py:1122-1129`, `auth.py:769` | TOTP `window=1` replayable up to ~90s without `totp_last_used_step` check | Reject TOTP codes with step `<= totp_last_used_step` and persist latest step |
| W2-5 | HIGH | `routers/auth.py:571`, `schemas.py:151` | `POST /register` allows skipping OTP proof | Add `REQUIRE_OTP_ON_REGISTER` (`True` in prod, `False` in dev/test); align Telegram OTP target |
| W2-6 | HIGH | `routers/volunteers.py:121-141` | `POST /api/volunteer/qr/verify` lacks `Depends(require_not_audit_frozen)` | Add `Depends(require_not_audit_frozen)` guard |
| W2-7 | MEDIUM | `routers/auth.py:194-273, 442-466` | Student registration drops canonical `cc_code` when `custom_cc_name` is `None` | Persist selected canonical `cc_code` cleanly |
| W2-8 | LOW | `schemas.py:541-563` | `AdminCreateUserResponse` omits `cc_code`; `AdminUpdateUserRequest` conflates `cc_code` & `custom_cc_name` | Add `cc_code` to response and fix update request mapping |

---

## Wave 3 — Frontend Portals, QR Renderer, Accessibility & Contract Alignment
**Owned files (disjoint):** `frontend/admin.html`, `frontend/index.html`, `frontend/signup.html`, `frontend/js/qr.js`, `frontend/js/admin.js`, `frontend/js/reset.js`, `frontend/js/home.js`, `frontend/js/signup.js`.

| ID | Severity | Location | Defect | Planned Fix |
|---|---|---|---|---|
| W3-1 | MEDIUM | `frontend/admin.html:884-885` | `#audit-action-filter` uses `QR_VERIFY` / `PARTICIPATION_SUBMITTED` instead of backend strings | Update to `QR_VERIFIED`, `QR_REJECTED`, `PARTICIPATION_RECORDED`, `PARTICIPATION_REJECTED` |
| W3-2 | MEDIUM | `frontend/js/qr.js:322-335` | ISO/IEC 18004 Copy 2 format info omits bits 7 & 8 (`grid[8][size - 8]` & `grid[8][size - 7]`) | Write bits 7 & 8 in Copy 2 format placement |
| W3-3 | MEDIUM | `frontend/js/admin.js:88-115, 1552-1554`, `reset.js:465-511` | `.admin-modal-backdrop` click bypasses `closeModal()`; modals lack `Tab` focus trap | Route backdrop click through `closeModal()` and add `Tab`/`Shift+Tab` focus trap |
| W3-4 | LOW | `frontend/index.html`, `frontend/signup.html` | Missing `#audit-mode-badge` / `#audit-freeze-banner` markup referenced by `login.js`/`signup.js` | Add matching markup |
| W3-5 | LOW | `frontend/js/home.js:343-344` | Stacked Game Turnout SVG bar clamps `winW` and `partW` to `>=6` independently (up to 6px overflow) | Clamp proportionally so `winW + partW <= trackWidth` |
| W3-6 | MEDIUM | `frontend/signup.html:152-161`, `frontend/js/signup.js:244-298` | Telegram OTP target mismatched against backend registration verification | Align Telegram OTP target submission with Wave 2 backend contract |

---

## Design Trade-Offs / Preserved Contracts
- **Live Graph RBAC (`updated_on_qr_code.md:154` vs `API_CONTRACT.md:128`):** `API_CONTRACT.md` and `test_brick6_live_graph.py` specify authenticated student/volunteer/admin access to `/api/live/graph-snapshot` and `/api/live/graph-stream` for `/home`. Kept intact to preserve `API_CONTRACT.md` and `test_brick6_live_graph.py`.
- **SSE Query-Param Auth (`routers/live.py:66-88`):** Retained for native browser `EventSource` compatibility; short-lived SSE tickets recommended as a future enhancement.
