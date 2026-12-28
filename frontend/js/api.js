// Shared API client for Envision.
// Supports short-lived Bearer JWT + HttpOnly refresh cookie rotation,
// structured { error: { code, message, requestId } } parsing, Idempotency-Key,
// and stateless SHA-256 Proof-of-Work challenge solving.

const TOKEN_KEY = "envision_token";
const USER_KEY = "envision_user";
const HEALTH_CACHE_KEY = "envision_health_cache";
const HEALTH_CACHE_MAX_AGE_MS = 10_000;
const HEALTH_CACHE_STALE_REFRESH_MS = 5_000;
const SWR_KEY_PREFIX = "envision_swr_";

const ETAG_CACHE_PATHS = new Set([
  "/api/live/graph-snapshot",
  "/api/v1/live/graph-snapshot",
  "/api/auth/colleges",
  "/api/v1/auth/colleges",
]);

const _inFlightGets = new Map();
const _etagCache = new Map();

const NO_REFRESH_PATHS = new Set([
  "/api/auth/login",
  "/api/v1/auth/login",
  "/api/auth/register",
  "/api/v1/auth/register",
  "/api/auth/refresh",
  "/api/v1/auth/refresh",
  "/api/auth/logout",
  "/api/v1/auth/logout",
  "/api/auth/challenge",
  "/api/v1/auth/challenge",
  "/api/auth/request-otp",
  "/api/v1/auth/request-otp",
  "/api/auth/verify-otp",
  "/api/v1/auth/verify-otp",
]);

const REFRESH_LOCK_KEY = "envision_refresh_lock";
const REFRESH_LOCK_TTL_MS = 8000;
const AUTH_CHANNEL_NAME = "envision_auth";
const AUTH_REFRESH_SYNC_KEY = "envision_auth_refreshed_at";
const CROSS_TAB_REFRESH_COALESCE_MS = 3000;

let inFlightRefresh = null;
let inFlightHealthRefresh = null;
let lastRefreshStatus = 0;
let authChannel = null;
let lastCrossTabRefreshAt = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientHttpStatus(status) {
  return status === 0 || status === 429 || status >= 500;
}

function isTerminalRefreshStatus(status) {
  return status === 400 || status === 401 || status === 403;
}

function handleCrossTabRefreshSignal(ts, accessToken = "") {
  const numericTs = Number(ts) || Date.now();
  if (numericTs > lastCrossTabRefreshAt) {
    lastCrossTabRefreshAt = numericTs;
  }
  if (typeof accessToken === "string" && accessToken) {
    setToken(accessToken);
  }
}

function initCrossTabAuthSync() {
  if (typeof window === "undefined") return;

  if (typeof BroadcastChannel === "function" && !authChannel) {
    try {
      authChannel = new BroadcastChannel(AUTH_CHANNEL_NAME);
      authChannel.addEventListener("message", (event) => {
        if (event.origin && window.location?.origin && event.origin !== window.location.origin) {
          return;
        }
        const msg = event?.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "refreshed") {
          handleCrossTabRefreshSignal(msg.ts, msg.accessToken || "");
        }
      });
    } catch (_) {
      authChannel = null;
    }
  }

  window.addEventListener("storage", (event) => {
    if (event.key !== AUTH_REFRESH_SYNC_KEY || !event.newValue) return;
    const ts = Number(event.newValue);
    if (Number.isFinite(ts) && ts > 0) {
      handleCrossTabRefreshSignal(ts);
    }
  });
}

function broadcastAccessTokenRefreshed(accessToken) {
  const ts = Date.now();
  lastCrossTabRefreshAt = ts;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(AUTH_REFRESH_SYNC_KEY, String(ts));
    }
  } catch (_) {
    // Ignore storage access errors in restricted/private mode.
  }
  if (authChannel) {
    try {
      authChannel.postMessage({
        type: "refreshed",
        accessToken: String(accessToken || ""),
        ts,
      });
    } catch (_) {
      // Ignore closed/restricted channel errors.
    }
  }
}

function readCrossTabRefreshTimestamp() {
  let ts = lastCrossTabRefreshAt;
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(AUTH_REFRESH_SYNC_KEY);
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > ts) {
        ts = parsed;
      }
    }
  } catch (_) {
    // Ignore storage access errors.
  }
  return ts;
}

initCrossTabAuthSync();

function readRefreshLock() {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(REFRESH_LOCK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function tryWriteRefreshLock(owner, expiresAt) {
  try {
    if (typeof localStorage === "undefined") return false;
    localStorage.setItem(REFRESH_LOCK_KEY, JSON.stringify({ owner, expiresAt }));
    return true;
  } catch (_) {
    return false;
  }
}

function releaseRefreshLock(owner) {
  try {
    if (typeof localStorage === "undefined") return;
    const current = readRefreshLock();
    if (current && current.owner === owner) {
      localStorage.removeItem(REFRESH_LOCK_KEY);
    }
  } catch (_) {
    // Ignore storage access errors in restricted/private mode.
  }
}

async function withCrossTabRefreshLock(fn) {
  if (typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function") {
    try {
      return await navigator.locks.request("envision_auth_refresh_lock", { mode: "exclusive" }, fn);
    } catch (_) {
      // Fall back to localStorage mutex if Web Locks is unavailable/blocked.
    }
  }

  let storageAvailable = false;
  try {
    storageAvailable = typeof localStorage !== "undefined";
    if (storageAvailable) {
      localStorage.getItem(REFRESH_LOCK_KEY);
    }
  } catch (_) {
    storageAvailable = false;
  }

  if (!storageAvailable) {
    return fn();
  }

  const owner = generateIdempotencyKey("lock");
  const deadline = Date.now() + REFRESH_LOCK_TTL_MS;
  let acquired = false;

  try {
    while (Date.now() < deadline) {
      const current = readRefreshLock();
      const now = Date.now();
      if (!current || Number(current.expiresAt || 0) <= now) {
        const wrote = tryWriteRefreshLock(owner, now + REFRESH_LOCK_TTL_MS);
        if (!wrote) {
          return await fn();
        }
        await sleep(15);
        const confirmed = readRefreshLock();
        if (confirmed && confirmed.owner === owner) {
          acquired = true;
          break;
        }
      }
      const jitter = 50 + Math.floor(Math.random() * 51);
      await sleep(jitter);
    }
    return await fn();
  } finally {
    if (acquired) {
      releaseRefreshLock(owner);
    }
  }
}

export class ApiError extends Error {
  constructor({ status = 0, code = "REQUEST_FAILED", message = "Request failed", requestId = "", retryAfter = null, details = null }) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.retryAfter = retryAfter;
    this.details = details;
  }

  toDisplayString() {
    const parts = [];
    if (this.code) parts.push(`[${this.code}]`);
    parts.push(this.message || "Request failed");
    if (this.requestId) parts.push(`(Ref: ${this.requestId})`);
    return parts.join(" ");
  }
}

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatTimestamp(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function saveSession(token, user) {
  if (token) {
    sessionStorage.setItem(TOKEN_KEY, token);
  }
  if (user) {
    sessionStorage.setItem(
      USER_KEY,
      JSON.stringify({
        id: user.id,
        email: user.email || "",
        full_name: user.full_name,
        role: user.role,
        college_id: user.college_id ?? null,
        college_name: user.college_name || null,
        cc_code: user.cc_code || null,
        has_totp: Boolean(user.has_totp),
      })
    );
  }
}

export function setToken(token) {
  if (token) {
    sessionStorage.setItem(TOKEN_KEY, token);
  } else {
    sessionStorage.removeItem(TOKEN_KEY);
  }
}

export function getToken() {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function getCurrentUserMeta() {
  const raw = sessionStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

export function readSwrCache(key, maxAgeMs = 60_000) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || typeof parsed.ts !== "number") {
      return null;
    }
    if (Date.now() - parsed.ts > maxAgeMs) {
      return null;
    }
    return parsed.data ?? null;
  } catch (_) {
    return null;
  }
}

export function writeSwrCache(key, data) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ ts: Date.now(), data }));
  } catch (_) {
    // Ignore storage quota / private mode failures.
  }
}

export function invalidateHealthCache() {
  try {
    sessionStorage.removeItem(HEALTH_CACHE_KEY);
  } catch (_) {
    // Ignore storage failures.
  }
  inFlightHealthRefresh = null;
  _inFlightGets.delete("/api/health");
  _inFlightGets.delete("/api/v1/health");
}

export function clearSession() {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  lastCrossTabRefreshAt = 0;
  inFlightHealthRefresh = null;
  try {
    sessionStorage.removeItem(HEALTH_CACHE_KEY);
    const toRemove = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && (k.startsWith(SWR_KEY_PREFIX) || k.startsWith("envision_health_"))) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      sessionStorage.removeItem(k);
    }
  } catch (_) {
    // Ignore storage failures.
  }
  _inFlightGets.clear();
  _etagCache.clear();
}

export function generateIdempotencyKey(prefix = "env") {
  const cleanPrefix = String(prefix || "env").replace(/[^a-zA-Z0-9_-]/g, "");
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${cleanPrefix}-${crypto.randomUUID()}`;
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${cleanPrefix}-${hex}`;
  }
  return `${cleanPrefix}-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
}

function normalizePath(path) {
  return String(path || "").split("?")[0].replace(/\/+$/, "") || "/";
}

function parseApiErrorPayload(resp, data) {
  const headerReqId = resp.headers.get("X-Request-Id") || "";
  const retryAfterRaw = resp.headers.get("Retry-After");
  const retryAfter = retryAfterRaw ? Number(retryAfterRaw) : null;

  if (data && typeof data === "object" && data.error && typeof data.error === "object") {
    return new ApiError({
      status: resp.status,
      code: String(data.error.code || `HTTP_${resp.status}`),
      message: String(data.error.message || `Request failed (${resp.status})`),
      requestId: String(data.error.requestId || headerReqId || ""),
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : null,
      details: data,
    });
  }

  if (data && typeof data === "object" && data.detail) {
    if (typeof data.detail === "object") {
      return new ApiError({
        status: resp.status,
        code: String(data.detail.code || `HTTP_${resp.status}`),
        message: String(data.detail.message || `Request failed (${resp.status})`),
        requestId: headerReqId,
        retryAfter: Number.isFinite(retryAfter) ? retryAfter : null,
        details: data,
      });
    }
    return new ApiError({
      status: resp.status,
      code: `HTTP_${resp.status}`,
      message: String(data.detail),
      requestId: headerReqId,
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : null,
      details: data,
    });
  }

  return new ApiError({
    status: resp.status,
    code: `HTTP_${resp.status}`,
    message: `Request failed (${resp.status})`,
    requestId: headerReqId,
    retryAfter: Number.isFinite(retryAfter) ? retryAfter : null,
    details: data,
  });
}

export async function logout(options = {}) {
  // Handle direct click-listener usage where options is a PointerEvent/MouseEvent.
  const opts =
    options && typeof options === "object" && !("preventDefault" in options)
      ? options
      : {};
  const skipRequest = Boolean(opts.skipRequest);
  const redirectTo = opts.redirectTo === undefined ? "/" : opts.redirectTo;

  const token = getToken();
  if (!skipRequest) {
    try {
      const headers = {};
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
      await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "include",
        headers,
      });
    } catch (_) {
      // Best-effort revocation; always clear local session state below.
    }
  }

  clearSession();
  if (redirectTo && typeof window !== "undefined") {
    window.location.href = redirectTo;
  }
}

async function fetchCurrentUserWithRetry(token) {
  let lastStatus = 0;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const resp = await fetch("/api/auth/me", {
        method: "GET",
        credentials: "include",
        headers: { Authorization: `Bearer ${token}` },
      });
      lastStatus = resp.status;
      if (resp.ok) {
        const me = await resp.json().catch(() => null);
        if (me && me.role) {
          saveSession(token, me);
          return { user: me, transient: false, status: resp.status };
        }
        return { user: null, transient: false, status: resp.status };
      }
      if (!isTransientHttpStatus(resp.status)) {
        return { user: null, transient: false, status: resp.status };
      }
    } catch (_) {
      lastStatus = 0;
    }
    if (attempt === 0) {
      await sleep(250);
    }
  }
  return { user: null, transient: isTransientHttpStatus(lastStatus), status: lastStatus };
}

export async function tryRefreshSession() {
  if (inFlightRefresh) {
    return inFlightRefresh;
  }

  const tokenBeforeRefresh = getToken();
  const refreshStartedAt = Date.now();

  inFlightRefresh = (async () => {
    try {
      return await withCrossTabRefreshLock(async () => {
        try {
          let currentToken = getToken();
          if (currentToken && currentToken !== tokenBeforeRefresh) {
            lastRefreshStatus = 200;
            return true;
          }

          const peerRefreshTs = readCrossTabRefreshTimestamp();
          if (
            peerRefreshTs >= refreshStartedAt - 1000 &&
            Date.now() - peerRefreshTs < CROSS_TAB_REFRESH_COALESCE_MS
          ) {
            await sleep(25);
            currentToken = getToken();
            if (currentToken && currentToken !== tokenBeforeRefresh) {
              lastRefreshStatus = 200;
              return true;
            }
          }

          const resp = await fetch("/api/auth/refresh", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
          });
          lastRefreshStatus = resp.status;
          if (!resp.ok) {
            return false;
          }
          const data = await resp.json().catch(() => null);
          if (!data || !data.access_token) {
            return false;
          }
          setToken(data.access_token);
          broadcastAccessTokenRefreshed(data.access_token);

          if (!getCurrentUserMeta()) {
            try {
              const meResp = await fetch("/api/auth/me", {
                method: "GET",
                credentials: "include",
                headers: { Authorization: `Bearer ${data.access_token}` },
              });
              if (meResp.ok) {
                const user = await meResp.json().catch(() => null);
                if (user && user.role) {
                  saveSession(data.access_token, user);
                }
              }
            } catch (_) {
              // Ignore transient /api/auth/me failures; access token was refreshed.
            }
          }
          return true;
        } catch (_) {
          lastRefreshStatus = 0;
          return false;
        }
      });
    } catch (_) {
      lastRefreshStatus = 0;
      return false;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

export function requireRolePage(expectedRoles) {
  const allowed = Array.isArray(expectedRoles) ? expectedRoles : [expectedRoles];
  const token = getToken();
  const user = getCurrentUserMeta();
  if (!token || !user || !allowed.includes(user.role)) {
    if (typeof window !== "undefined") {
      window.location.href = "/";
    }
    return null;
  }
  return user;
}

export async function requireAuthPage(allowedRoles = ["admin", "volunteer", "student"]) {
  const allowed = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  let token = getToken();
  let user = getCurrentUserMeta();

  if (!token) {
    const refreshed = await tryRefreshSession();
    if (refreshed) {
      token = getToken();
      user = getCurrentUserMeta();
    } else if (isTransientHttpStatus(lastRefreshStatus)) {
      return null;
    }
  }

  if (token && !user) {
    let meResult = await fetchCurrentUserWithRetry(token);
    if (meResult.user) {
      user = meResult.user;
    } else if (meResult.status === 401) {
      const refreshed = await tryRefreshSession();
      if (refreshed) {
        token = getToken();
        user = getCurrentUserMeta();
        if (token && !user) {
          meResult = await fetchCurrentUserWithRetry(token);
          if (meResult.user) {
            user = meResult.user;
          } else if (meResult.transient) {
            return null;
          }
        }
      } else if (isTransientHttpStatus(lastRefreshStatus)) {
        return null;
      }
    } else if (meResult.transient) {
      return null;
    }
  }

  if (!token || !user) {
    clearSession();
    if (typeof window !== "undefined") {
      window.location.href = "/";
    }
    return null;
  }

  if (!allowed.includes(user.role)) {
    const fallbackByRole = {
      student: "/student",
      volunteer: "/volunteer",
      admin: "/admin",
    };
    if (typeof window !== "undefined") {
      window.location.href = fallbackByRole[user.role] || "/";
    }
    return null;
  }

  return user;
}

export async function apiFetch(path, options = {}) {
  const {
    idempotencyKey,
    autoIdempotency = false,
    skipAuthRefresh = false,
    rawResponse = false,
    bypassDedupe = false,
    headers: customHeaders = {},
    ...fetchOptions
  } = options;

  const method = String(fetchOptions.method || "GET").toUpperCase();
  const isMutating = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
  const cleanPath = normalizePath(path);
  const isHealthPath = cleanPath === "/api/health" || cleanPath === "/api/v1/health";
  const isEtagPath = method === "GET" && !rawResponse && ETAG_CACHE_PATHS.has(cleanPath);

  if (method === "GET" && !rawResponse && !bypassDedupe && isHealthPath) {
    try {
      const rawHealth = sessionStorage.getItem(HEALTH_CACHE_KEY);
      if (rawHealth) {
        const cachedHealth = JSON.parse(rawHealth);
        const ageMs = cachedHealth && typeof cachedHealth.ts === "number" ? Date.now() - cachedHealth.ts : Infinity;
        if (ageMs < HEALTH_CACHE_MAX_AGE_MS && cachedHealth.data) {
          if (ageMs > HEALTH_CACHE_STALE_REFRESH_MS && !inFlightHealthRefresh && !_inFlightGets.has(path)) {
            const refreshPromise = apiFetch(path, { ...options, bypassDedupe: true })
              .catch(() => {})
              .finally(() => {
                if (inFlightHealthRefresh === refreshPromise) {
                  inFlightHealthRefresh = null;
                }
              });
            inFlightHealthRefresh = refreshPromise;
          }
          return cachedHealth.data;
        }
      }
    } catch (_) {
      // Fall through to network fetch.
    }
  }

  const canDedupe = method === "GET" && !rawResponse && !bypassDedupe && !fetchOptions.signal;
  if (canDedupe && _inFlightGets.has(path)) {
    return _inFlightGets.get(path);
  }

  const buildHeaders = (bearerToken) => {
    const h = { ...customHeaders };
    if (!(fetchOptions.body instanceof FormData) && !h["Content-Type"] && !h["content-type"]) {
      h["Content-Type"] = "application/json";
    }
    if (bearerToken) {
      h["Authorization"] = `Bearer ${bearerToken}`;
    }
    if (isEtagPath && !h["If-None-Match"] && !h["if-none-match"]) {
      const cached = _etagCache.get(path);
      if (cached && cached.etag) {
        h["If-None-Match"] = cached.etag;
      }
    }
    if (idempotencyKey) {
      h["Idempotency-Key"] = idempotencyKey;
    } else if (autoIdempotency && isMutating && !h["Idempotency-Key"] && !h["idempotency-key"]) {
      h["Idempotency-Key"] = generateIdempotencyKey();
    }
    return h;
  };

  const runRequest = async () => {
    const initialToken = getToken();
    let resp = await fetch(path, {
      ...fetchOptions,
      credentials: "include",
      headers: buildHeaders(initialToken),
    });

    let shouldLogoutOn401 = false;
    if (resp.status === 401 && !skipAuthRefresh && !NO_REFRESH_PATHS.has(cleanPath)) {
      const latestToken = getToken();
      const refreshed =
        latestToken && latestToken !== initialToken ? true : await tryRefreshSession();
      if (refreshed) {
        resp = await fetch(path, {
          ...fetchOptions,
          credentials: "include",
          headers: buildHeaders(getToken()),
        });
        if (resp.status === 401) {
          shouldLogoutOn401 = true;
        }
      } else if (isTerminalRefreshStatus(lastRefreshStatus)) {
        shouldLogoutOn401 = true;
      }
    }

    if (isEtagPath && resp.status === 304) {
      const cached = _etagCache.get(path);
      if (cached && cached.data !== undefined) {
        return cached.data;
      }
    }

    if (rawResponse) {
      if (!resp.ok) {
        const errData = await resp.json().catch(() => null);
        const apiErr = parseApiErrorPayload(resp, errData);
        if (shouldLogoutOn401) {
          await logout({ skipRequest: true });
        }
        throw apiErr;
      }
      return resp;
    }

    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      const apiErr = parseApiErrorPayload(resp, data);
      if (shouldLogoutOn401) {
        await logout({ skipRequest: true });
      }
      throw apiErr;
    }

    if (isHealthPath && method === "GET" && data) {
      try {
        sessionStorage.setItem(HEALTH_CACHE_KEY, JSON.stringify({ ts: Date.now(), data }));
      } catch (_) {
        // Ignore storage failures.
      }
    }

    if (isEtagPath && data !== null) {
      const etag = resp.headers.get("ETag");
      if (etag) {
        _etagCache.set(path, { etag, data });
      }
    }

    return data;
  };

  if (!canDedupe) {
    return runRequest();
  }

  const promise = runRequest().finally(() => {
    if (_inFlightGets.get(path) === promise) {
      _inFlightGets.delete(path);
    }
  });
  _inFlightGets.set(path, promise);
  return promise;
}

// ---------------------------------------------------------------------------
// Stateless SHA-256 Proof-of-Work Challenge Solver (with pure-JS HTTP fallback)
// ---------------------------------------------------------------------------
export function hasLeadingZeroBits(digestBytes, difficulty) {
  const diff = Number(difficulty) || 0;
  if (diff <= 0) return true;
  const fullBytes = Math.floor(diff / 8);
  const remBits = diff % 8;
  if (fullBytes > digestBytes.length) return false;
  for (let i = 0; i < fullBytes; i += 1) {
    if (digestBytes[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = (0xff << (8 - remBits)) & 0xff;
    if ((digestBytes[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256BytesFallback(inputBytes) {
  const len = inputBytes.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(inputBytes);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

async function sha256Bytes(text) {
  const bytes = new TextEncoder().encode(text);
  if (typeof crypto !== "undefined" && crypto.subtle && typeof crypto.subtle.digest === "function") {
    const buf = await crypto.subtle.digest("SHA-256", bytes);
    return new Uint8Array(buf);
  }
  return sha256BytesFallback(bytes);
}

export async function solvePowChallenge(challengeOrPrefix, maybeDifficulty, maxAttempts = 2_000_000) {
  const prefix =
    typeof challengeOrPrefix === "object" && challengeOrPrefix !== null
      ? String(challengeOrPrefix.prefix || "")
      : String(challengeOrPrefix || "");
  const difficulty =
    typeof challengeOrPrefix === "object" && challengeOrPrefix !== null
      ? Number(challengeOrPrefix.difficulty ?? 0)
      : Number(maybeDifficulty ?? 0);

  if (difficulty <= 0) {
    return "0";
  }
  if (!prefix) {
    throw new Error("PoW challenge prefix is required");
  }

  for (let nonce = 0; nonce < maxAttempts; nonce += 1) {
    const nonceStr = String(nonce);
    const digest = await sha256Bytes(`${prefix}:${nonceStr}`);
    if (hasLeadingZeroBits(digest, difficulty)) {
      return nonceStr;
    }
    if (nonce > 0 && nonce % 1024 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  throw new Error("Exceeded max attempts solving Proof-of-Work challenge");
}

export const RETRYABLE_CHALLENGE_CODES = new Set([
  "CHALLENGE_FAILED",
  "POW_MISSING",
  "POW_EXPIRED",
  "POW_BAD_SIGNATURE",
  "POW_INVALID_NONCE",
  "POW_REPLAYED",
]);

export async function withChallengeRetry(requestFn, buildFreshChallengeFn) {
  try {
    return await requestFn(false);
  } catch (err) {
    const isRetryableChallenge =
      err instanceof ApiError &&
      err.status === 403 &&
      RETRYABLE_CHALLENGE_CODES.has(err.code) &&
      typeof buildFreshChallengeFn === "function";
    if (!isRetryableChallenge) {
      throw err;
    }
    const freshFields = await buildFreshChallengeFn();
    return await requestFn(true, freshFields);
  }
}

export async function fetchAndSolveChallenge() {
  const challenge = await apiFetch("/api/auth/challenge", {
    method: "GET",
    skipAuthRefresh: true,
  });
  const powNonce = await solvePowChallenge(challenge.prefix, challenge.difficulty);
  return {
    challenge,
    challenge_token: challenge.challenge_token || "",
    pow_nonce: powNonce,
    turnstile_site_key: challenge.turnstile_site_key || "",
  };
}
