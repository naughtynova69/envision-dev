# Envision 2026 — `$0.00` Production Deployment & Event-Day Ops Runbook

**Target Scale:** Up to `2,000` attendees, multi-college, multi-game, `200+` concurrent Live Graph SSE viewers  
**Infrastructure Budget:** `$0.00` (No paid Redis, SMS, APM, or paid PaaS tiers)

---

## 1. Architecture Overview (`$0.00` Single-Worker ASGI Topology)

Envision runs as a **single persistent ASGI worker** (`uvicorn backend.app.main:app --workers 1`) backed by **Neon.tech Serverless PostgreSQL** (free tier via `-pooler` URL). Running one persistent Python process keeps:
- **In-memory `LiveGraphAggregator`** debounced (`2s`) SSE fanout to `250` max concurrent `/api/live/graph-stream` listeners with zero per-client database polling.
- **In-memory `BoundedTokenBucketShield`** (`EdgeShieldMiddleware`, max `20,000` LRU IP keys) absorbing `1,000+ req/s` floods in RAM before acquiring a database connection.
- **Bounded `psycopg_pool`** (`min_size=1, max_size=5`, `statement_timeout=5000ms`) respecting Neon free-tier connection limits.

> [!IMPORTANT]
> Do **not** scale to `--workers > 1` without configuring a shared `REDIS_URL`, because in-memory SSE subscriber queues and token-bucket counters live inside the worker process. For `< 2,000` attendees, a single Uvicorn worker easily handles `1,000+ req/s` burst filtering and `200+` concurrent SSE streams.

---

## 2. Exact Environment Variables

Generate cryptographic secrets before deployment (never commit `.env` to Git):

```bash
python -c "import secrets; print('JWT_SECRET=' + secrets.token_urlsafe(48)); print('QR_HMAC_SECRET=' + secrets.token_urlsafe(48))"
```

### Core & Database (`Neon.tech` `-pooler`)

| Variable | Example / Production Value | Notes |
| --- | --- | --- |
| `ENVIRONMENT` | `prod` | Enforces strong secrets (`>= 32` chars), blocks `dev` OTP channel, forbids challenge bypass. |
| `APP_NAME` | `Envision` | Application display name in `/api/health` and OpenAPI. |
| `APP_VERSION` | `1.0.0` | Application version. |
| `ENVISION_ADMIN_PASSWORD` | `<strong-admin-password>` | **Required in `prod`**. Used on first boot to seed root admin `admin@envision.edu`. |
| `DATABASE_URL` | `postgresql://user:pass@ep-xxxx-pooler.us-east-2.aws.neon.tech/envision?sslmode=require` | **Must use Neon `-pooler` host**. `sslmode=require` is auto-enforced for `neon.tech` / `prod`. |
| `DB_POOL_MIN_SIZE` | `1` | Keeps warm minimal Neon pooler slot. |
| `DB_POOL_MAX_SIZE` | `5` | Caps concurrent DB connections well inside Neon free tier. |
| `DB_STATEMENT_TIMEOUT_MS` | `5000` | Aborts runaway queries after 5s. |
| `REDIS_URL` | `""` *(empty)* | Leave empty for `$0.00` in-memory LRU cache (`cache: "memory"`). |
| `CACHE_TTL_SECONDS` | `60` | Leaderboard & dashboard cache TTL. |

### JWT, Sessions, Rotating QR & Admin TOTP (`ADMIN_TOTP`)

| Variable | Example / Production Value | Notes |
| --- | --- | --- |
| `JWT_SECRET` | `<48-byte-url-safe-random>` | **Required in `prod`** (`>= 32` chars; startup fails fast if weak/default). |
| `JWT_ACCESS_EXP_MINUTES` | `15` | Short-lived strict `HS256` access token lifetime. |
| `REFRESH_EXP_HOURS` | `12` | DB-backed revocable `sessions` table & `HttpOnly; SameSite=Lax` `envision_refresh` cookie. |
| `QR_HMAC_SECRET` | `<48-byte-url-safe-random>` | **Required in `prod`** (`>= 32` chars; combined with per-student `qr_secret`). |
| `QR_ROTATION_SECONDS` | `30` | Student QR auto-refresh cadence (minimum `5`). |
| `QR_WINDOW_BUCKETS` | `3` | Acceptance window (`3` buckets = ±1 step clock skew tolerance). |
| `ALLOW_STATIC_QR_FALLBACK` | `false` | Keep `false` during normal ops; set `true` only as an emergency printed-badge fallback. |
| `ADMIN_TOTP_ISSUER` | `EnvisionQR` | Issuer label shown in authenticator apps (Google Authenticator, 1Password, Authy). |
| `REQUIRE_TOTP_FOR_RESET` | `true` | Requires Admin RFC 6238 TOTP 2FA enrollment before `POST /api/admin/reset/execute` is permitted. |
| `ENVISION_BACKUP_DIR` | `/var/backups/envision` | Persistent directory for automatic pre-reset JSON snapshots. |

> [!NOTE]
> Admin TOTP (`ADMIN_TOTP`) is enrolled per-admin via `/admin` (**2FA Setup** button) or `/reset` (**03 // Admin 2FA**), which calls `GET /api/admin/totp/setup` and `POST /api/admin/totp/confirm`. Once enrolled, `totp_code` is enforced on admin login and every system reset.

### Anti-Bot Challenge (Cloudflare Turnstile + Stateless SHA-256 PoW Fallback)

| Variable | Example / Production Value | Notes |
| --- | --- | --- |
| `TURNSTILE_SITE_KEY` | `0x4AAAAAAA...` *(or empty)* | Public Turnstile site key; leave empty to use built-in stateless SHA-256 PoW. |
| `TURNSTILE_SECRET_KEY` | `0x4AAAAAAA...` *(or empty)* | Turnstile verification secret (`challenges.cloudflare.com/turnstile/v0/siteverify`). |
| `POW_DIFFICULTY` | `14` | Leading zero bits (`0..32`) for stateless SHA-256 PoW fallback when Turnstile is absent/unsubmitted. |
| `DISABLE_CHALLENGE_FOR_TESTS` | `false` | **Forbidden (`ValueError`) in `prod`**. Never set `true` in production. |

### `$0.00` OTP Delivery (Telegram Bot & Multi-SMTP Pool)

Set `OTP_PROVIDER` to `telegram` or `smtp_pool` in production (`dev` channel is blocked when `ENVIRONMENT=prod`):

- **Option A — Free Telegram Bot OTP:**
  ```env
  OTP_PROVIDER=telegram
  TELEGRAM_BOT_TOKEN=123456789:AAH...your_botfather_token
  ```
- **Option B — Free Multi-SMTP Pool (Round-Robin + Daily Quota + Circuit Breaker):**
  ```env
  OTP_PROVIDER=smtp_pool
  SMTP_POOL_JSON='[{"name":"gmail-1","host":"smtp.gmail.com","port":587,"username":"envision1@gmail.com","password":"app-password-1","from_email":"envision1@gmail.com","use_tls":true,"daily_quota":450},{"name":"brevo-free","host":"smtp-relay.brevo.com","port":587,"username":"user@example.com","password":"smtp-key","from_email":"noreply@yourdomain.edu","use_tls":true,"daily_quota":300}]'
  ```
  Each provider entry accepts `host`, `port`, `username`, `password`, `from_email`, `use_tls`, `use_ssl`, `daily_quota`, and `name`. When a relay hits `daily_quota` or fails twice (`failure_threshold=2`), the pool trips an exponential-backoff circuit breaker and fails over to the next relay automatically.

### Edge Shield, Proxy & CORS Hardening

| Variable | Example / Production Value | Notes |
| --- | --- | --- |
| `CORS_ORIGINS` | `https://envision.yourdomain.edu` | Explicit origin allowlist (never `*` with credentials). |
| `TRUSTED_PROXIES` | `127.0.0.1/32` | Reverse proxy/Cloudflare CIDRs trusted for `X-Forwarded-For` / `CF-Connecting-IP`. |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | Passed to Uvicorn `--forwarded-allow-ips`. |
| `MAX_JSON_BODY_BYTES` | `16384` | `16 KB` pre-parse body cap (`413 PAYLOAD_TOO_LARGE`); `/api/admin/users/import-csv` allows `1 MB`. |
| `BLOCK_PERSONAL_EMAILS` | `false` | Set `true` only if restricting OTP/signup to institutional `.edu` domains. |
| `RATE_LIMIT_REQUESTS` | `120` | General API requests per window (`RATE_LIMIT_WINDOW_SECONDS=60`). |
| `SHIELD_GLOBAL_MAX_REQUESTS` | `600` | Global burst ceiling across `SHIELD_GLOBAL_WINDOW_SECONDS=10.0`. |
| `SHIELD_AUTH_REQUESTS` | `5` | Strict auth/OTP quota per IP over `SHIELD_AUTH_WINDOW_SECONDS=60.0`. |
| `SHIELD_BAN_STRIKE_THRESHOLD` | `5` | `429` strikes within `10.0s` trigger a `60.0s` temporary IP ban. |

---

## 3. Production Installation & Uvicorn Launch Command

### 1) Install Dependencies
```bash
python -m venv .venv
source .venv/bin/activate  # Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### 2) Initialize Neon PostgreSQL Schema (Automatic on Startup, or Explicit)
`create_app()` automatically applies `database/schema.sql` and runs idempotent `seed_defaults()` during lifespan startup without demo users in `prod`. You can also verify DB connectivity beforehand:
```bash
python -c "from backend.app.config import get_settings; from backend.app.db import Database; cfg=get_settings(); db=Database(cfg.database_url); db.init_schema(); print('DB ping:', db.ping()); db.close()"
```

### 3) Production Uvicorn Command (Recommended)
```bash
uvicorn backend.app.main:app \
  --host 0.0.0.0 \
  --port 8000 \
  --workers 1 \
  --proxy-headers \
  --forwarded-allow-ips "${FORWARDED_ALLOW_IPS:-127.0.0.1}" \
  --limit-concurrency 128 \
  --backlog 256 \
  --timeout-keep-alive 10 \
  --timeout-graceful-shutdown 10 \
  --h11-max-incomplete-event-size 16384 \
  --no-server-header
```
Or run via the hardened launcher (`backend/run_server.py`), which applies the same Uvicorn concurrency/timeout limits:
```bash
HOST=0.0.0.0 PORT=8000 python backend/run_server.py
```

### 4) Reverse Proxy (Cloudflare / Nginx / Caddy) SSE Requirements
Because `/api/live/graph-stream` serves Server-Sent Events (`text/event-stream`), ensure your reverse proxy does **not** buffer responses:
- Response already sends `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`.
- On Nginx, set `proxy_buffering off;` and `proxy_read_timeout 120s;` for `/api/live/graph-stream`.

---

## 4. Event-Day Runbook

### T-24 Hours (Pre-Event Setup)
1. **Health Verification:** Confirm `GET /api/health` returns `{"status":"ok","database":"ok","storage":"postgres","audit_mode":{"enabled":false,"read_only_freeze":false}}`.
2. **Root Admin Login & Mandatory 2FA Enrollment:**
   - Sign in at `/` as `admin@envision.edu` using `ENVISION_ADMIN_PASSWORD`.
   - Open `/admin` -> **2FA Setup** (or `/reset` -> **03 // Admin 2FA**) and enroll your authenticator app (`GET /api/admin/totp/setup` -> `POST /api/admin/totp/confirm`).
   - Store backup recovery codes / TOTP secret in an offline password vault.
3. **Colleges, CC Codes & Games:**
   - Open `/admin` -> **03 // User Provisioning -> CC Codes & Colleges** to verify canonical colleges and active CC codes.
4. **Provision Volunteers:**
   - Create booth volunteer accounts (`Create Account` -> Role: `Volunteer` -> select assigned games) and record credentials from the confirmation modal.
   - Verify volunteers can open `/volunteer` and see **Profile (Locked)** + **Scanner** + **History**.
5. **Bulk Import Pre-Registered Students (Optional):**
   - Upload CSV (`full_name,email,password,role,college_code,cc_code`, max `2,000` rows per batch) under `/admin` -> **Bulk CSV Import**.

### T-0 to Event Close (Live Operations)
1. **Live Standings Display:** Project `/home` (`Home Page`) on main stage screens. Verify the `STREAM LIVE` pill is active; if SSE drops transiently, `/home` automatically falls back to `/api/live/graph-snapshot` polling and reconnects with exponential backoff.
2. **Booth Scanning:** Volunteers use `/volunteer` **Scanner** (Screen 1 camera/photo/token -> Screen 2 student details + Winner `+10` / Participant `+5` -> `Submit`). Duplicate scans for the same student and game are blocked (`409 DUPLICATE_PARTICIPATION`).
3. **"Other" Custom College Hygiene:** Periodically check `/admin` -> **CC Codes & Colleges** for student-submitted `"Other"` colleges and click **Approve** or **Merge** if a student misspelled an existing canonical college.
4. **Score Disputes & Corrections:** Use `/admin` -> **02 // All The Details** (`VERIFY`, `CORRECT_SCORE`, `REVERSE`, `RESTORE`) with a mandatory audit reason (`>= 3` chars). Every change writes an immutable row to `score_adjustments` and `audit_logs`.
5. **Freeze & Winner Declaration (`AUDIT_MODE`):**
   - Once games conclude, click the top-right `• AUDIT MODE` pill (or `POST /api/admin/system/audit-mode` with `{"enabled":true,"read_only_freeze":true}`).
   - All non-admin mutations (volunteer submissions, student signups, register OTPs) immediately return `423 AUDIT_MODE_ACTIVE`, while Admin adjustments and `/home` Live Graph reads continue working.
   - Check `/admin` winner banner for official winner or tie status (`status: "winner_declared" | "tie"`).

---

## 5. Backup & Scoped Reset Procedures (`/reset`)

> [!CAUTION]
> Always download an off-box JSON backup **before** executing any reset. Although the backend writes an atomic server-side backup before deleting rows, ephemeral container disks can be recycled on redeploy.

### Download Pre-Reset Backup
- **UI:** Navigate to `/reset` -> click **Download Pre-Reset Backup** (`GET /api/admin/reset/backup`).
- **Verify Integrity:** Compare the downloaded file's SHA-256 against the `X-Backup-SHA256` response header:
  ```bash
  sha256sum envision-backup-*.json
  ```

### Scoped Reset Options (`POST /api/admin/reset/execute`)

| Scope | Confirmation Phrase | What Is Deleted | What Is Preserved |
| --- | --- | --- | --- |
| `scores_only` | `CONFIRM RESET SCORES_ONLY` | `participations`, `score_adjustments`, `qr_scan_events`, `idempotency_keys` | All users, assignments, colleges, CC codes, games, `audit_logs`, `reset_snapshots` |
| `users_only` | `CONFIRM RESET USERS_ONLY` | Everything in `scores_only` + non-admin `users`, `volunteer_game_assignments`, `otp_challenges`, non-admin `sessions` | Root/executing Admin accounts, colleges, CC codes, games, `audit_logs`, `reset_snapshots` |
| `full_reset` | `CONFIRM RESET FULL_RESET` | Everything in `users_only` + custom colleges, CC codes, games, `audit_mode` state | Root/executing Admin accounts, baseline canonical colleges/games re-seeded, `audit_logs`, `reset_snapshots` |

### Executing a Safe Reset
1. Open `/reset` and inspect the **Student Directory**, **Volunteer Directory**, and **Counts**.
2. Click **Download Pre-Reset Backup** and verify the `.json` file is saved locally.
3. Under **04 // Danger Zone**:
   - Select the target scope (`scores_only`, `users_only`, or `full_reset`).
   - Enter your Administrator password and current 6-digit TOTP code.
   - Type the exact confirmation phrase (`CONFIRM RESET <SCOPE>`).
4. Click **Reset System**, review the summary in the confirmation modal, and click **CONFIRM** (left) to execute or **DENY** (right) to abort.
5. Verify a surviving `SYSTEM_RESET` audit record appears under `/admin` -> **04 // System Audit Log** and the server-side artifact is listed under `/reset` -> **Reset Snapshots**.
