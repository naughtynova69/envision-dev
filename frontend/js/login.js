import {
  apiFetch,
  getCurrentUserMeta,
  getToken,
  logout,
  saveSession,
} from "./api.js";
import { createChallengeManager, withChallengeRetry } from "./challenge.js";

const ROLE_ROUTES = {
  student: "/student",
  volunteer: "/volunteer",
  admin: "/home",
};

const form = document.getElementById("login-form");
const emailInput = document.getElementById("email");
const passwordInput = document.getElementById("password");
const togglePasswordBtn = document.getElementById("toggle-password-btn");
const totpToggleBtn = document.getElementById("toggle-totp-btn") || document.getElementById("totp-toggle-btn");
const totpToggleState = document.getElementById("totp-toggle-state");
const totpPanel = document.getElementById("totp-field-group") || document.getElementById("totp-panel");
const totpInput = document.getElementById("totp-code");
const submitBtn = document.getElementById("login-submit-btn");
const errorBox = document.getElementById("login-error");
const challengeStatus = document.getElementById("pow-status") || document.getElementById("challenge-status");
const turnstileContainer = document.getElementById("turnstile-container");
const auditBadge = document.getElementById("audit-mode-badge");
const auditFreezeBanner = document.getElementById("audit-freeze-banner");
const retryChallengeBtn = document.getElementById("challenge-retry-btn");

function showError(err) {
  const msg = err?.toDisplayString ? err.toDisplayString() : (err?.message || String(err));
  if (errorBox) {
    errorBox.textContent = msg;
    errorBox.classList.remove("hidden");
  }
}

function hideError() {
  if (errorBox) {
    errorBox.classList.add("hidden");
    errorBox.textContent = "";
  }
}

const challenge = createChallengeManager({
  form,
  submitBtn,
  statusEl: challengeStatus,
  containerEl: turnstileContainer,
  retryBtnEl: retryChallengeBtn,
  retryBtnId: "challenge-retry-btn",
  retryBtnText: "Retry",
  emptyChallengeErrorMessage: "Security check could not be loaded. Please click Retry and try again.",
  onRetryClick: hideError,
});

function setTotpVisible(visible, focusField = false) {
  if (totpPanel) totpPanel.classList.toggle("hidden", !visible);
  if (totpToggleBtn) totpToggleBtn.setAttribute("aria-expanded", String(visible));
  if (totpToggleState) totpToggleState.textContent = visible ? "SHOWN" : "OPTIONAL";
  if (visible && focusField && totpInput) {
    totpInput.focus();
  }
}

if (togglePasswordBtn && passwordInput) {
  togglePasswordBtn.addEventListener("click", () => {
    const show = passwordInput.type === "password";
    passwordInput.type = show ? "text" : "password";
    togglePasswordBtn.textContent = show ? "Hide" : "Show";
    togglePasswordBtn.setAttribute("aria-pressed", String(show));
    togglePasswordBtn.setAttribute("aria-label", show ? "Hide password" : "Show password");
  });
}

if (totpToggleBtn && totpPanel) {
  totpToggleBtn.addEventListener("click", () => {
    const isHidden = totpPanel.classList.contains("hidden");
    setTotpVisible(isHidden, isHidden);
  });
}

async function checkAuditModeAndExistingSession() {
  const existing = getCurrentUserMeta();
  const token = getToken();
  const shouldCheckSession = Boolean(
    existing && token && ROLE_ROUTES[existing.role] && window.location.pathname === "/"
  );

  const [healthResult, meResult] = await Promise.allSettled([
    apiFetch("/api/health", { skipAuthRefresh: true }),
    shouldCheckSession ? apiFetch("/api/auth/me") : Promise.resolve(null),
  ]);

  if (healthResult.status === "fulfilled" && healthResult.value?.audit_mode?.read_only_freeze) {
    if (auditBadge) auditBadge.classList.remove("hidden");
    if (auditFreezeBanner) auditFreezeBanner.classList.remove("hidden");
  }

  if (shouldCheckSession) {
    if (meResult.status === "fulfilled") {
      const me = meResult.value;
      if (me && ROLE_ROUTES[me.role]) {
        window.location.href = ROLE_ROUTES[me.role];
      }
    } else if (meResult.reason?.status === 401) {
      await logout({ skipRequest: true, redirectTo: null });
    }
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideError();

  const email = emailInput.value.trim();
  const password = passwordInput.value;
  const totpRaw = totpInput.value.trim().replace(/\s+/g, "");

  if (!email) {
    showError("Please enter your email address.");
    emailInput.focus();
    return;
  }
  if (!password) {
    showError("Please enter your password.");
    passwordInput.focus();
    return;
  }
  if (totpRaw && !/^\d{6}$/.test(totpRaw)) {
    setTotpVisible(true, true);
    showError("Authenticator code must be a 6-digit number.");
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = "Signing In...";

  try {
    const data = await withChallengeRetry(
      async (isRetry, freshFields) => {
        const challengeFields =
          isRetry && freshFields ? freshFields : await challenge.buildChallengeFields(false);
        const payload = {
          email,
          password,
          ...challengeFields,
          ...(totpRaw ? { totp_code: totpRaw } : {}),
        };
        return apiFetch("/api/auth/login", {
          method: "POST",
          skipAuthRefresh: true,
          body: JSON.stringify(payload),
        });
      },
      challenge.buildFreshPowChallenge
    );
    saveSession(data.access_token, data.user);
    window.location.href = ROLE_ROUTES[data.user.role] || "/";
  } catch (err) {
    if (err?.code === "TOTP_REQUIRED" || err?.code === "INVALID_TOTP") {
      setTotpVisible(true, true);
    }
    challenge.resetTurnstile();
    showError(err);
    await challenge.refreshChallenge();
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Sign In";
  }
});

checkAuditModeAndExistingSession();
challenge.refreshChallenge();
