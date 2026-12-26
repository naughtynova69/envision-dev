import {
  apiFetch,
  getCurrentUserMeta,
  getToken,
  logout,
  saveSession,
  solvePowChallenge,
  withChallengeRetry,
} from "./api.js";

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
let turnstileContainer = document.getElementById("turnstile-container");
const auditBadge = document.getElementById("audit-mode-badge");
const auditFreezeBanner = document.getElementById("audit-freeze-banner");

let currentChallenge = null;
let turnstileWidgetId = null;
let turnstileToken = "";
let turnstileLoadFailed = false;
let turnstileLoadTimer = null;
let retryChallengeBtn = document.getElementById("challenge-retry-btn");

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

function setChallengeStatus(text, pillClass = "pill-neutral") {
  if (!challengeStatus) return;
  challengeStatus.textContent = text;
  if (challengeStatus.classList.contains("pill")) {
    challengeStatus.className = `pill ${pillClass}`;
  } else {
    challengeStatus.classList.remove("hidden");
  }
}

function ensureChallengeRetryButton() {
  if (retryChallengeBtn) return retryChallengeBtn;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "challenge-retry-btn";
  btn.className = "btn btn-secondary btn-sm hidden";
  btn.textContent = "Retry";
  btn.addEventListener("click", () => {
    hideError();
    refreshChallenge();
  });
  if (challengeStatus && challengeStatus.parentNode) {
    challengeStatus.insertAdjacentElement("afterend", btn);
  } else if (form) {
    if (submitBtn && submitBtn.parentNode === form) {
      form.insertBefore(btn, submitBtn);
    } else {
      form.appendChild(btn);
    }
  }
  retryChallengeBtn = btn;
  return retryChallengeBtn;
}

function setChallengeRetryVisible(visible) {
  const btn = visible ? ensureChallengeRetryButton() : retryChallengeBtn;
  if (!btn) return;
  btn.classList.toggle("hidden", !visible);
}

function clearTurnstileTokenAndReset() {
  turnstileToken = "";
  if (turnstileWidgetId !== null && window.turnstile && typeof window.turnstile.reset === "function") {
    try {
      window.turnstile.reset(turnstileWidgetId);
    } catch (_) {}
  }
}

function fallbackToPow(message = "Human verification unavailable — falling back to PoW") {
  if (turnstileLoadTimer) {
    clearTimeout(turnstileLoadTimer);
    turnstileLoadTimer = null;
  }
  turnstileToken = "";
  turnstileLoadFailed = true;
  if (turnstileContainer) {
    turnstileContainer.classList.add("hidden");
  }
  setChallengeStatus(message, "pill-warning");
}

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

function ensureTurnstileContainer() {
  if (turnstileContainer) return turnstileContainer;
  if (!form) return null;
  turnstileContainer = document.createElement("div");
  turnstileContainer.id = "turnstile-container";
  turnstileContainer.className = "form-field hidden";
  if (submitBtn && submitBtn.parentNode === form) {
    form.insertBefore(turnstileContainer, submitBtn);
  } else {
    form.appendChild(turnstileContainer);
  }
  return turnstileContainer;
}

function loadTurnstileScript(siteKey) {
  if (!siteKey || turnstileLoadFailed) return;
  const container = ensureTurnstileContainer();
  if (!container) return;
  container.classList.remove("hidden");
  const renderWidget = () => {
    if (!window.turnstile || turnstileLoadFailed) return;
    if (turnstileWidgetId !== null) {
      try {
        window.turnstile.reset(turnstileWidgetId);
      } catch (_) {}
      return;
    }
    try {
      turnstileWidgetId = window.turnstile.render("#turnstile-container", {
        sitekey: siteKey,
        theme: "dark",
        callback: (token) => {
          turnstileToken = token || "";
          setChallengeStatus("Human verification ready", "pill-participated");
        },
        "expired-callback": () => {
          turnstileToken = "";
          setChallengeStatus("Verification expired — please verify again", "pill-warning");
        },
        "error-callback": () => {
          fallbackToPow("Human verification unavailable — falling back to PoW");
        },
      });
    } catch (_) {
      fallbackToPow("Human verification unavailable — falling back to PoW");
    }
  };
  if (window.turnstile) {
    renderWidget();
    return;
  }

  if (turnstileLoadTimer) {
    clearTimeout(turnstileLoadTimer);
  }
  turnstileLoadTimer = setTimeout(() => {
    if (!window.turnstile) {
      fallbackToPow("Human verification unavailable — falling back to PoW");
    }
  }, 5000);

  const existingScript = document.querySelector('script[data-turnstile-api="1"]');
  const handleLoad = () => {
    if (turnstileLoadTimer) {
      clearTimeout(turnstileLoadTimer);
      turnstileLoadTimer = null;
    }
    if (!window.turnstile) {
      fallbackToPow("Human verification unavailable — falling back to PoW");
      return;
    }
    renderWidget();
  };
  const handleError = () => {
    fallbackToPow("Human verification unavailable — falling back to PoW");
  };

  if (!existingScript) {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.dataset.turnstileApi = "1";
    script.onload = handleLoad;
    script.onerror = handleError;
    document.head.appendChild(script);
  } else if (!existingScript.dataset.turnstileBound) {
    existingScript.dataset.turnstileBound = "1";
    existingScript.addEventListener("load", handleLoad);
    existingScript.addEventListener("error", handleError);
  }
}

async function refreshChallenge() {
  clearTurnstileTokenAndReset();
  setChallengeRetryVisible(false);
  setChallengeStatus("Syncing security check...", "pill-neutral");
  try {
    currentChallenge = await apiFetch("/api/auth/challenge", { skipAuthRefresh: true });
    if (currentChallenge.turnstile_site_key && !turnstileLoadFailed) {
      loadTurnstileScript(currentChallenge.turnstile_site_key);
      if (!turnstileLoadFailed) {
        setChallengeStatus("Human verification required", "pill-neutral");
      }
    } else {
      if (turnstileContainer) {
        turnstileContainer.classList.add("hidden");
      }
      setChallengeStatus("Security check ready (PoW)", "pill-participated");
    }
  } catch (_) {
    currentChallenge = null;
    setChallengeStatus("Security check unavailable — click Retry", "pill-warning");
    setChallengeRetryVisible(true);
  }
}

async function buildChallengeFields(forcePow = false) {
  if (!forcePow && !turnstileLoadFailed && currentChallenge?.turnstile_site_key) {
    if (turnstileToken) {
      return { challenge_token: turnstileToken };
    }
    throw new Error("Please complete the human verification check before continuing.");
  }

  if (!currentChallenge || Math.floor(Date.now() / 1000) >= Number(currentChallenge.expires_at || 0) - 10) {
    await refreshChallenge();
  }
  if (!currentChallenge) {
    throw new Error("Security check could not be loaded. Please click Retry and try again.");
  }

  if (!forcePow && !turnstileLoadFailed && currentChallenge.turnstile_site_key) {
    if (turnstileToken) {
      return { challenge_token: turnstileToken };
    }
    throw new Error("Please complete the human verification check before continuing.");
  }

  setChallengeStatus("Verifying Proof-of-Work...", "pill-warning");
  const powNonce = await solvePowChallenge(currentChallenge.prefix, Number(currentChallenge.difficulty || 0));
  setChallengeStatus("Security check verified", "pill-participated");
  return {
    challenge_token: currentChallenge.challenge_token,
    pow_nonce: powNonce,
  };
}

async function checkAuditModeAndExistingSession() {
  try {
    const health = await apiFetch("/api/health", { skipAuthRefresh: true });
    if (health?.audit_mode?.read_only_freeze) {
      if (auditBadge) auditBadge.classList.remove("hidden");
      if (auditFreezeBanner) auditFreezeBanner.classList.remove("hidden");
    }
  } catch (_) {}

  const existing = getCurrentUserMeta();
  const token = getToken();
  if (existing && token && ROLE_ROUTES[existing.role] && window.location.pathname === "/") {
    try {
      const me = await apiFetch("/api/auth/me");
      if (me && ROLE_ROUTES[me.role]) {
        window.location.href = ROLE_ROUTES[me.role];
      }
    } catch (err) {
      if (err?.status === 401) {
        await logout({ skipRequest: true, redirectTo: null });
      }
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
        const challengeFields = isRetry && freshFields
          ? freshFields
          : await buildChallengeFields(false);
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
      async () => {
        clearTurnstileTokenAndReset();
        currentChallenge = null;
        return buildChallengeFields(true);
      }
    );
    saveSession(data.access_token, data.user);
    window.location.href = ROLE_ROUTES[data.user.role] || "/";
  } catch (err) {
    if (err?.code === "TOTP_REQUIRED" || err?.code === "INVALID_TOTP") {
      setTotpVisible(true, true);
    }
    clearTurnstileTokenAndReset();
    showError(err);
    await refreshChallenge();
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Sign In";
  }
});

checkAuditModeAndExistingSession();
refreshChallenge();
