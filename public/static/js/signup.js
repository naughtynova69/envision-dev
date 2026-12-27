import {
  apiFetch,
  escapeHtml,
  fetchAndSolveChallenge,
  saveSession,
  solvePowChallenge,
  withChallengeRetry,
} from "./api.js";

const OTHER_VALUE = "__other__";

const form = document.getElementById("signup-form");
const fullNameInput = document.getElementById("full-name");
const emailInput = document.getElementById("email");
const collegeSelect = document.getElementById("college-select");
const customCollegeWrap = document.getElementById("custom-college-group") || document.getElementById("custom-college-wrap");
const customCollegeInput = document.getElementById("custom-college-name");
const ccSelect = document.getElementById("cc-select");
const customCcWrap = document.getElementById("custom-cc-group") || document.getElementById("custom-cc-wrap");
const customCcInput = document.getElementById("custom-cc-name");
const passwordInput = document.getElementById("password");
const togglePasswordBtn = document.getElementById("toggle-password-btn");
const submitBtn = document.getElementById("signup-submit-btn");
const errorBox = document.getElementById("signup-error");
const statusBox = document.getElementById("signup-status");

const otpToggleBtn = document.getElementById("toggle-otp-btn") || document.getElementById("otp-toggle-btn");
const otpPanel = document.getElementById("otp-panel");
const otpBadge = document.getElementById("otp-verified-pill") || document.getElementById("otp-badge");
const otpChannel = document.getElementById("otp-channel");
const otpTarget = document.getElementById("otp-target");
const otpCode = document.getElementById("otp-code");
const sendOtpBtn = document.getElementById("send-otp-btn");
const verifyOtpBtn = document.getElementById("verify-otp-btn");
const otpFeedback = document.getElementById("otp-status") || document.getElementById("otp-feedback");

const challengeStatus = document.getElementById("signup-pow-status") || document.getElementById("challenge-status");
let turnstileContainer = document.getElementById("turnstile-container");
let retryChallengeBtn = document.getElementById("retry-challenge-btn");
const auditBadge = document.getElementById("audit-mode-badge");
const auditFreezeBanner = document.getElementById("audit-freeze-banner");

let collegesList = [];
let otpVerificationToken = "";
let currentChallenge = null;
let turnstileWidgetId = null;
let turnstileToken = "";
let turnstileLoadFailed = false;
let turnstileLoadTimer = null;

function showError(err) {
  if (statusBox) statusBox.classList.add("hidden");
  if (errorBox) {
    errorBox.textContent = err?.toDisplayString ? err.toDisplayString() : (err?.message || String(err));
    errorBox.classList.remove("hidden");
  }
}

function showStatus(message) {
  if (errorBox) errorBox.classList.add("hidden");
  if (statusBox) {
    statusBox.textContent = message;
    statusBox.classList.remove("hidden");
  } else if (otpFeedback) {
    otpFeedback.className = "alert alert-success";
    otpFeedback.textContent = message;
    otpFeedback.classList.remove("hidden");
  }
}

function hideMessages() {
  if (errorBox) errorBox.classList.add("hidden");
  if (statusBox) statusBox.classList.add("hidden");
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

function setOtpFeedback(message, variant = "") {
  if (!otpFeedback) return;
  otpFeedback.textContent = message;
  if (otpFeedback.classList.contains("alert")) {
    otpFeedback.className = variant ? `alert alert-${variant}` : "alert";
    otpFeedback.classList.toggle("hidden", !message);
  }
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

function resetTurnstileState() {
  turnstileToken = "";
  if (typeof window !== "undefined" && window.turnstile && turnstileWidgetId !== null) {
    try {
      window.turnstile.reset(turnstileWidgetId);
    } catch (_) {}
  }
}

function ensureRetryChallengeButton() {
  if (retryChallengeBtn) return retryChallengeBtn;
  if (!challengeStatus || !challengeStatus.parentNode) return null;
  retryChallengeBtn = document.createElement("button");
  retryChallengeBtn.id = "retry-challenge-btn";
  retryChallengeBtn.type = "button";
  retryChallengeBtn.className = "btn btn-secondary btn-sm hidden";
  retryChallengeBtn.textContent = "Retry Check";
  retryChallengeBtn.style.marginLeft = "0.5rem";
  retryChallengeBtn.setAttribute("hidden", "");
  retryChallengeBtn.addEventListener("click", async () => {
    turnstileLoadFailed = false;
    await refreshChallenge();
  });
  challengeStatus.insertAdjacentElement("afterend", retryChallengeBtn);
  return retryChallengeBtn;
}

function setRetryChallengeVisible(visible) {
  const btn = ensureRetryChallengeButton();
  if (!btn) return;
  btn.classList.toggle("hidden", !visible);
  if (visible) {
    btn.removeAttribute("hidden");
  } else {
    btn.setAttribute("hidden", "");
  }
}

function fallbackToPow(message = "Human verification unavailable — falling back to PoW") {
  turnstileLoadFailed = true;
  turnstileToken = "";
  if (turnstileLoadTimer !== null) {
    clearTimeout(turnstileLoadTimer);
    turnstileLoadTimer = null;
  }
  if (turnstileContainer) {
    turnstileContainer.classList.add("hidden");
  }
  setChallengeStatus(message, "pill-warning");
}

function loadTurnstileScript(siteKey) {
  if (!siteKey || turnstileLoadFailed) return;
  const container = ensureTurnstileContainer();
  if (!container) return;
  container.classList.remove("hidden");
  const renderWidget = () => {
    if (turnstileLoadTimer !== null) {
      clearTimeout(turnstileLoadTimer);
      turnstileLoadTimer = null;
    }
    if (!window.turnstile) {
      fallbackToPow();
      return;
    }
    if (turnstileWidgetId !== null) {
      resetTurnstileState();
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
      fallbackToPow();
    }
  };
  if (window.turnstile) {
    renderWidget();
    return;
  }
  if (!document.querySelector('script[data-turnstile-api="1"]')) {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.dataset.turnstileApi = "1";
    script.onload = renderWidget;
    script.onerror = () => {
      fallbackToPow("Human verification unavailable — falling back to PoW");
    };
    document.head.appendChild(script);
  }
  if (turnstileLoadTimer !== null) {
    clearTimeout(turnstileLoadTimer);
  }
  turnstileLoadTimer = setTimeout(() => {
    turnstileLoadTimer = null;
    if (!window.turnstile) {
      fallbackToPow("Human verification unavailable — falling back to PoW");
    }
  }, 5000);
}

async function refreshChallenge() {
  resetTurnstileState();
  setRetryChallengeVisible(false);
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
    resetTurnstileState();
    setChallengeStatus("Security check unavailable — click Retry", "pill-warning");
    setRetryChallengeVisible(true);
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
    throw new Error("Security check could not be loaded. Please click Retry Check and try again.");
  }
  setChallengeStatus("Verifying Proof-of-Work...", "pill-warning");
  const powNonce = await solvePowChallenge(currentChallenge.prefix, Number(currentChallenge.difficulty || 0));
  setChallengeStatus("Security check verified", "pill-participated");
  return {
    challenge_token: currentChallenge.challenge_token,
    pow_nonce: powNonce,
  };
}

async function buildFreshPowChallenge() {
  resetTurnstileState();
  setChallengeStatus("Retrying with fresh Proof-of-Work...", "pill-warning");
  const fresh = await fetchAndSolveChallenge();
  currentChallenge = fresh.challenge || currentChallenge;
  setChallengeStatus("Security check verified", "pill-participated");
  return {
    challenge_token: fresh.challenge_token,
    pow_nonce: fresh.pow_nonce,
  };
}

function syncCollegeOtherVisibility() {
  const isOther = collegeSelect.value === OTHER_VALUE;
  if (customCollegeWrap) customCollegeWrap.classList.toggle("hidden", !isOther);
  if (customCollegeInput) customCollegeInput.required = isOther;
  if (!isOther) {
    if (customCollegeInput) customCollegeInput.value = "";
    const selected = collegesList.find((c) => String(c.id) === collegeSelect.value);
    if (selected && selected.cc_code && ccSelect) {
      const hasOption = Array.from(ccSelect.options).some((opt) => opt.value === selected.cc_code);
      if (hasOption) {
        ccSelect.value = selected.cc_code;
        syncCcOtherVisibility();
      }
    }
  }
}

function syncCcOtherVisibility() {
  const isOther = ccSelect.value === OTHER_VALUE;
  if (customCcWrap) customCcWrap.classList.toggle("hidden", !isOther);
  if (customCcInput) customCcInput.required = isOther;
  if (!isOther && customCcInput) {
    customCcInput.value = "";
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

if (collegeSelect) collegeSelect.addEventListener("change", syncCollegeOtherVisibility);
if (ccSelect) ccSelect.addEventListener("change", syncCcOtherVisibility);

if (otpToggleBtn && otpPanel) {
  otpToggleBtn.addEventListener("click", () => {
    const isHidden = otpPanel.classList.contains("hidden");
    otpPanel.classList.toggle("hidden", !isHidden);
    otpToggleBtn.setAttribute("aria-expanded", String(isHidden));
    if (isHidden && otpTarget && !otpTarget.value.trim() && emailInput && emailInput.value.trim()) {
      otpTarget.value = emailInput.value.trim();
    }
  });
}

function resolveOtpTarget() {
  const raw = otpTarget ? otpTarget.value.trim() : "";
  return raw || (emailInput ? emailInput.value.trim() : "");
}

if (sendOtpBtn) {
  sendOtpBtn.addEventListener("click", async () => {
    hideMessages();
    const target = resolveOtpTarget();
    if (!target) {
      showError("Enter your email or Telegram ID before requesting an OTP.");
      if (otpTarget) otpTarget.focus();
      return;
    }
    if (otpTarget) otpTarget.value = target;
    sendOtpBtn.disabled = true;
    sendOtpBtn.textContent = "Sending...";
    setOtpFeedback("");

    try {
      const res = await withChallengeRetry(
        async (_isRetry, freshFields) => {
          const challengeFields = freshFields || (await buildChallengeFields(false));
          return apiFetch("/api/auth/request-otp", {
            method: "POST",
            skipAuthRefresh: true,
            body: JSON.stringify({
              target,
              channel: otpChannel ? otpChannel.value : "dev",
              purpose: "register",
              ...challengeFields,
            }),
          });
        },
        buildFreshPowChallenge
      );
      setOtpFeedback(`OTP dispatched via ${res.channel} (expires in ${res.expires_in_s}s).`, "success");
      if (otpCode) otpCode.focus();
    } catch (err) {
      resetTurnstileState();
      setOtpFeedback(err?.toDisplayString ? err.toDisplayString() : (err?.message || String(err)), "error");
      showError(err);
    } finally {
      sendOtpBtn.disabled = false;
      sendOtpBtn.textContent = "Send OTP";
      await refreshChallenge();
    }
  });
}

if (verifyOtpBtn) {
  verifyOtpBtn.addEventListener("click", async () => {
    hideMessages();
    const target = resolveOtpTarget();
    const code = otpCode ? otpCode.value.trim() : "";
    if (!target || !code) {
      showError("Enter both OTP target and 6-digit code to verify.");
      return;
    }
    verifyOtpBtn.disabled = true;
    verifyOtpBtn.textContent = "Verifying...";

    try {
      const res = await apiFetch("/api/auth/verify-otp", {
        method: "POST",
        skipAuthRefresh: true,
        body: JSON.stringify({
          target,
          purpose: "register",
          code,
        }),
      });
      otpVerificationToken = res.verification_token;
      if (otpBadge) {
        otpBadge.textContent = "OTP VERIFIED";
        otpBadge.className = "pill pill-winner";
      }
      setOtpFeedback("Contact verified. Complete registration below.", "success");
      showStatus("OTP verified successfully.");
    } catch (err) {
      otpVerificationToken = "";
      if (otpBadge) {
        otpBadge.textContent = "FAILED";
        otpBadge.className = "pill pill-invalid";
      }
      setOtpFeedback(err?.toDisplayString ? err.toDisplayString() : (err?.message || String(err)), "error");
      showError(err);
    } finally {
      verifyOtpBtn.disabled = false;
      verifyOtpBtn.textContent = "Verify OTP";
    }
  });
}

async function loadCollegesAndCcCodes() {
  try {
    const data = await apiFetch("/api/auth/colleges", { skipAuthRefresh: true });
    collegesList = Array.isArray(data) ? data : (data.colleges || []);
    const ccCodes = Array.isArray(data) ? [] : (data.cc_codes || []);

    collegeSelect.innerHTML = [
      '<option value="">Select your college...</option>',
      ...collegesList.map(
        (c) => `<option value="${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.code)})</option>`
      ),
      `<option value="${OTHER_VALUE}">Other — Enter Your College Name</option>`,
    ].join("");

    ccSelect.innerHTML = [
      '<option value="">Select CC Name (optional)...</option>',
      ...ccCodes.map((cc) => {
        const label = cc.college_name ? `${cc.code} — ${cc.college_name}` : cc.code;
        return `<option value="${escapeHtml(cc.code)}">${escapeHtml(label)}</option>`;
      }),
      `<option value="${OTHER_VALUE}">Other — Enter Your CC Name</option>`,
    ].join("");
  } catch (err) {
    collegeSelect.innerHTML = `<option value="${OTHER_VALUE}">Other — Enter Your College Name</option>`;
    ccSelect.innerHTML = `<option value="${OTHER_VALUE}">Other — Enter Your CC Name</option>`;
    syncCollegeOtherVisibility();
    showError(err);
  }
}

function setAuditModeVisible(visible) {
  [auditBadge, auditFreezeBanner].forEach((el) => {
    if (!el) return;
    el.classList.toggle("hidden", !visible);
    if (visible) {
      el.removeAttribute("hidden");
    } else {
      el.setAttribute("hidden", "");
    }
  });
}

async function checkAuditMode() {
  try {
    const health = await apiFetch("/api/health", { skipAuthRefresh: true });
    if (health?.audit_mode?.read_only_freeze) {
      setAuditModeVisible(true);
    } else {
      setAuditModeVisible(false);
    }
  } catch (_) {}
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  hideMessages();

  const fullName = fullNameInput.value.trim();
  const email = emailInput.value.trim();
  const password = passwordInput.value;
  const collegeVal = collegeSelect.value;
  const ccVal = ccSelect.value;

  if (fullName.length < 2) {
    showError("Full name must be at least 2 characters.");
    fullNameInput.focus();
    return;
  }
  if (!email) {
    showError("Please enter a valid email address.");
    emailInput.focus();
    return;
  }
  if (!collegeVal) {
    showError("Please select your college or choose Other.");
    collegeSelect.focus();
    return;
  }
  if (collegeVal === OTHER_VALUE && customCollegeInput.value.trim().length < 2) {
    showError("Please enter your college name.");
    customCollegeInput.focus();
    return;
  }
  if (ccVal === OTHER_VALUE && !customCcInput.value.trim()) {
    showError("Please enter your CC name.");
    customCcInput.focus();
    return;
  }
  if (password.length < 8) {
    showError("Password must be at least 8 characters long.");
    passwordInput.focus();
    return;
  }

  submitBtn.disabled = true;
  submitBtn.textContent = "Creating Account...";

  try {
    const basePayload = {
      full_name: fullName,
      email,
      password,
    };

    if (collegeVal === OTHER_VALUE) {
      basePayload.custom_college_name = customCollegeInput.value.trim();
    } else {
      basePayload.college_id = Number(collegeVal);
    }

    if (ccVal === OTHER_VALUE) {
      basePayload.custom_cc_name = customCcInput.value.trim();
    } else if (ccVal) {
      basePayload.cc_code = ccVal;
    }

    if (otpVerificationToken) {
      basePayload.otp_verification_token = otpVerificationToken;
    }

    const data = await withChallengeRetry(
      async (_isRetry, freshFields) => {
        const challengeFields = freshFields || (await buildChallengeFields(false));
        return apiFetch("/api/auth/register", {
          method: "POST",
          skipAuthRefresh: true,
          autoIdempotency: true,
          body: JSON.stringify({
            ...basePayload,
            ...challengeFields,
          }),
        });
      },
      buildFreshPowChallenge
    );
    saveSession(data.access_token, data.user);
    window.location.href = "/student";
  } catch (err) {
    resetTurnstileState();
    if (err?.code === "AUDIT_MODE_ACTIVE") {
      setAuditModeVisible(true);
    }
    showError(err);
    await refreshChallenge();
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Register & Get QR Pass";
  }
});

checkAuditMode();
loadCollegesAndCcCodes();
refreshChallenge();
