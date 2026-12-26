# API CONTRACT — Envision QR Event Management Platform

**Conventions:**
- All error responses use a structured JSON envelope:
  ```json
  {
    "error": {
      "code": "RATE_LIMITED",
      "message": "Too many requests. Retry shortly.",
      "requestId": "req_9f2a..."
    }
  }
  ```
- All mutating endpoints (`POST`, `PATCH`, `PUT`, `DELETE`) accept `Idempotency-Key` header (required on scan, participation, provisioning, adjustments, and reset).
- When `AUDIT_MODE` (`read_only_freeze=true`) is active, all non-admin state mutations return `423 LOCKED` (`AUDIT_MODE_ACTIVE`), logged in `audit_logs`.
- All `/api/v1/...` legacy aliases map to the canonical `/api/...` contracts below during transition unless noted.

---

## 1. Health & Pre-Auth Challenge

### `GET /api/health` (and `/api/v1/health`) — Public (exempt from strict API rate limit)
Returns `{ status: "ok", database: "ok", storage: "sqlite-wal"|"postgres", cache: "memory"|"redis", audit_mode: { enabled, read_only_freeze } }`.

### `GET /api/auth/challenge` — Public
Issues a short-lived stateless **SHA-256 Proof-of-Work challenge** (`{ challenge_id, prefix, difficulty, expires_at, signature }`) + Turnstile site key config when Turnstile is enabled.

---

## 2. Authentication, Sessions & OTP (`/api/auth`)

### `POST /api/auth/request-otp` — Public (Turnstile/PoW + 3 req/60s IP + 1/60s per target)
- **Body:** `{ target, channel: "telegram"|"email"|"dev", purpose: "register"|"login"|"reset", challenge_token?, pow_nonce? }`
- **Response:** `202` `{ sent: true, channel, expires_in_s: 300 }` (uses salted SHA-256 hash in `otp_challenges`, max 5 verify attempts).

### `POST /api/auth/verify-otp` — Public (Turnstile/PoW + rate-limited)
- **Body:** `{ target, purpose, code }`
- **Response:** `200` `{ verified: true, verification_token }` (single-use atomic burn).

### `POST /api/auth/register` (and `/api/v1/auth/register`) — Public (Turnstile/PoW + Idempotency)
- **Body:** `{ full_name, email, password (min 8), college_id?, custom_college_name?, cc_code?, custom_cc_name?, otp_verification_token?, challenge_token?, pow_nonce? }`
- **Response (`201`):** `{ access_token, token_type: "bearer", user: { id, email, full_name, role, college_id, college_name, cc_code } }` + sets `HttpOnly; SameSite=Lax` refresh cookie (`envision_refresh`).

### `POST /api/auth/login` (and `/api/v1/auth/login`) — Public (Turnstile/PoW + IP & email limiter)
- **Body:** `{ email, password, totp_code?, challenge_token?, pow_nonce? }`
- **Response (`200`):** `{ access_token, token_type: "bearer", user }` + `HttpOnly` refresh cookie + `sessions` DB row + `LOGIN_SUCCESS` audit entry.

### `POST /api/auth/refresh` — Cookie (`envision_refresh`)
- Rotates refresh session atomically; returns fresh `access_token` + updated cookie (`401` if revoked/expired).

### `POST /api/auth/logout` (and `/api/v1/auth/logout`) — Authenticated (or cookie)
- Immediately revokes active session (`sessions.revoked_at = NOW`), clears refresh cookie, writes `SIGN_OUT` audit log (`200 { signed_out: true }`).

### `GET /api/auth/me` (and `/api/v1/auth/me`) — Authenticated
- Returns live DB-checked `UserProfile` (zero stale cache lag on deactivation).

### `GET /api/auth/colleges` (and `/api/v1/auth/colleges`) — Public
- Returns canonical active colleges `[{ id, name, code, cc_code }]` plus CC codes list for registration dropdowns.

---

## 3. Student Portal (`/api/students`) — Role: `student`

### `GET /api/students/me` (and `/api/v1/students/me`)
Returns `{ id, student_name, email, college_id, college_name, cc_code, total_points }`.

### `GET /api/students/me/qr` (and `/api/v1/students/me/qr`)
Returns rotating signed QR pass:
`{ student_name, college_name, qr_token, issued_at, expires_at, refresh_after_s }`
Token format: `env2.<student_id>.<bucket>.<nonce>.<hmac_sha256_b64url>`.

### `GET /api/students/me/participation` (and `/api/v1/students/me/participation`)
Returns `{ student_name, college_name, total_points, participations: [{ participation_id, game_id, game_name, result, points_earned, is_valid, created_at }] }` (strictly own records, lowercase `result`: `"winner"|"participant"`).

---

## 4. Volunteer Operations (`/api/volunteer` & legacy `/api/v1`) — Role: `volunteer`

### `GET /api/volunteer/profile` — Locked read-only volunteer profile (`PUT`/`PATCH` returns `403` for volunteers).
### `GET /api/volunteer/games` (and `/api/v1/volunteers/me/games`) — Assigned active games.

### `POST /api/volunteer/qr/verify` (and `/api/v1/qr/verify`)
- **Body:** `{ qr_token, game_id }`
- Verifies HMAC signature, rotation TTL window, active student, volunteer assignment, and active participation (`WHERE is_valid = 1`). Logs every attempt in `qr_scan_events` & `audit_logs`.
- **Response (`200`):** `{ valid, eligible, student_id, student_name, college_name, game_id, game_name, already_participated, existing_result, message }`.

### `POST /api/volunteer/participation` (and `/api/v1/participation`) — Requires `Idempotency-Key` (header or body)
- **Body:** `{ qr_token, game_id, result: "winner"|"participant", idempotency_key?, notes? }`
- Runs in a single ACID transaction: verifies QR & assignment, enforces `UNIQUE(student_id, game_id) WHERE is_valid = 1`, binds `idempotency_key` to `(actor_key, endpoint, payload_hash)`, writes `participations` + `audit_logs`, invalidates/updates `Live Graph` aggregator.
- **Response (`200`/`201`):** `{ participation_id, student_name, college_name, game_name, result, points_awarded, idempotent_replay, message }`.

### `GET /api/volunteer/history`
- **Privacy enforced (`updated_on_qr_code.md` §3.3):** Returns `{ items: [{ participation_id, student_name, game_name, result, points_awarded, is_valid, created_at }] }` — omits email, college PII, and personal details.

---

## 5. Admin Control Plane (`/api/admin`) — Role: `admin`

### `GET /api/admin/dashboard` (and `/api/v1/admin/dashboard`)
KPIs (`total_participating_colleges`, `total_registered_students`, `total_games`, `total_participation_records`, `total_points_distributed`), `winner_status`, `college_leaderboard`, `volunteer_scan_counts`.

### `GET /api/admin/participations` (and paginated `/api/v1/admin/leaderboard/students`)
- **Query:** `page`, `page_size`, `college_id`, `game_id`, `status` (`valid` | `reversed`), `search`.
- Returns `All The Details` rows: `{ items: [{ participation_id, student_id, student_name, college_name, game_id, game_name, result, points, is_valid, volunteer_name, adjustment_count, created_at, updated_at }], total, page, page_size }`.

### `POST /api/admin/participations/{id}/adjust` (and `PATCH /api/v1/admin/participation/{id}`) — Idempotent
- **Body:** `{ action: "VERIFY"|"CORRECT_SCORE"|"REVERSE"|"RESTORE", result?: "winner"|"participant", reason: str (min 3 chars) }`
- Acquires row lock (`FOR UPDATE` on Postgres / `BEGIN IMMEDIATE` on SQLite), updates `participations`, inserts immutable `score_adjustments` delta + `audit_logs` record in the **same transaction**.

### `GET /api/admin/colleges` / `POST /api/admin/colleges` / `PATCH /api/admin/colleges/{id}` & `/api/admin/cc-codes`
Exclusive Admin management of colleges, normalized custom ("Other") colleges, and CC codes.

### `GET /api/admin/users` & `POST /api/admin/users` (and `/api/v1/admin/users`) & `PATCH /api/admin/users/{id}`
- Admin creates Students or Volunteers (returns created account details for confirmation modal; writes `USER_PROVISIONED` audit log), edits volunteer/student profiles & game assignments (`USER_UPDATED`), and views full Student/Volunteer directories.
- `POST /api/admin/users/import-csv` — Bulk CSV import (bounded batch up to 2,000 rows, per-row validation report, single audit entry).

### `GET /api/admin/audit-logs` (and `/api/v1/admin/audit-logs`)
Cursor-paginated (`cursor`, `limit`, `actor_id`, `action`), includes volunteer scan counts (`volunteer_scan_summary`) and immutable action records.

### `POST /api/admin/system/audit-mode`
- **Body:** `{ enabled: bool, read_only_freeze: bool }`
- Persists in `system_state`, logs `AUDIT_MODE_TOGGLED`, enforces read-only freeze across non-admin mutations.

### `GET /api/admin/totp/setup` & `POST /api/admin/totp/confirm`
Enrolls/verifies RFC 6238 TOTP for Admin & Reset operations.

---

## 6. Real-Time `Live Graph` (`/api/live`)

### `GET /api/live/graph-snapshot` — Authenticated (`Home Page` / `Admin`)
Returns pre-aggregated cached payload: `{ generated_at, winner_status, college_leaderboard, participation_velocity, game_turnout, status_breakdown }`.

### `GET /api/live/graph-stream` — Authenticated SSE (`text/event-stream`)
Streams debounced (`2s`) incremental `graph_update` events + `15s` heartbeats from the in-memory `LiveGraphAggregator` (capped max subscribers, zero per-client DB polling).

---

## 7. High-Safety `Reset` Console (`/api/admin/reset`) — Role: `admin`

### `GET /api/admin/reset/overview`
Returns full Student & Volunteer directories (`updated_on_qr_code.md` §1.4) plus current record counts and recent `reset_snapshots`.

### `GET /api/admin/reset/backup`
Generates and streams a downloadable timestamped JSON snapshot (`Content-Disposition: attachment; filename="envision-backup-<ts>.json"`) with SHA-256 checksum.

### `POST /api/admin/reset/execute` — Requires Admin JWT + `password` (re-auth) + `totp_code` + `confirmation_phrase` + `scope`
- `scope`: `"scores_only"` | `"users_only"` | `"full_reset"`
- `confirmation_phrase`: must match `"CONFIRM RESET <SCOPE>"`
- Automatically persists a server-side backup snapshot before wiping inside one ACID transaction, always preserves the executing root Admin account, and inserts a surviving `SYSTEM_RESET` record in `audit_logs` + `reset_snapshots`.
