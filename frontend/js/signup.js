import {
  apiFetch,
  escapeHtml,
  saveSession,
} from "./api.js";
import { createChallengeManager, withChallengeRetry } from "./challenge.js";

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
const turnstileContainer = document.getElementById("turnstile-container");
const retryChallengeBtn = document.getElementById("retry-challenge-btn");
const auditBadge = document.getElementById("audit-mode-badge");
const auditFreezeBanner = document.getElementById("audit-freeze-banner");

const FIELD_CONTROLS = {
  fullName: {
    input: fullNameInput,
    errorEl: document.getElementById("full-name-error"),
  },
  email: {
    input: emailInput,
    errorEl: document.getElementById("email-error"),
  },
  college: {
    input: collegeSelect,
    errorEl: document.getElementById("college-error"),
  },
  customCollege: {
    input: customCollegeInput,
    errorEl: document.getElementById("custom-college-error"),
  },
  cc: {
    input: ccSelect,
    errorEl: document.getElementById("cc-error"),
  },
  customCc: {
    input: customCcInput,
    errorEl: document.getElementById("custom-cc-error"),
  },
  password: {
    input: passwordInput,
    errorEl: document.getElementById("password-error"),
  },
};

let collegesList = [];
let otpVerificationToken = "";
let otpSendInFlight = false;

const challenge = createChallengeManager({
  form,
  submitBtn,
  statusEl: challengeStatus,
  containerEl: turnstileContainer,
  retryBtnEl: retryChallengeBtn,
  retryBtnId: "retry-challenge-btn",
  retryBtnText: "Retry Check",
  retryMarginLeft: "0.5rem",
  emptyChallengeErrorMessage:
    "Security check could not be loaded. Please click Retry Check and try again.",
  onRefreshStart: () => {
    if (sendOtpBtn) {
      sendOtpBtn.disabled = true;
    }
  },
  onRefreshEnd: () => {
    if (sendOtpBtn && !otpSendInFlight) {
      sendOtpBtn.disabled = false;
    }
  },
});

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

function setFieldError(fieldKey, message) {
  const entry = FIELD_CONTROLS[fieldKey];
  if (!entry) return;
  if (entry.errorEl) {
    entry.errorEl.textContent = message;
    entry.errorEl.classList.remove("hidden");
  }
  if (entry.input) {
    entry.input.setAttribute("aria-invalid", "true");
  }
}

function clearFieldError(fieldKey) {
  const entry = FIELD_CONTROLS[fieldKey];
  if (!entry) return;
  if (entry.errorEl) {
    entry.errorEl.textContent = "";
    entry.errorEl.classList.add("hidden");
  }
  if (entry.input) {
    entry.input.removeAttribute("aria-invalid");
  }
}

function clearAllFieldErrors() {
  for (const key of Object.keys(FIELD_CONTROLS)) {
    clearFieldError(key);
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

function invalidateOtpVerification() {
  const hadToken = Boolean(otpVerificationToken);
  otpVerificationToken = "";
  if (otpBadge) {
    otpBadge.textContent = "OTP VERIFIED";
    otpBadge.className = "pill pill-winner hidden";
  }
  if (hadToken) {
    setOtpFeedback("Contact changed — please re-verify OTP if desired.", "");
  }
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

if (collegeSelect) {
  collegeSelect.addEventListener("change", () => {
    clearFieldError("college");
    syncCollegeOtherVisibility();
    if (collegeSelect.value !== OTHER_VALUE) {
      clearFieldError("customCollege");
    }
  });
}
if (ccSelect) {
  ccSelect.addEventListener("change", () => {
    clearFieldError("cc");
    syncCcOtherVisibility();
    if (ccSelect.value !== OTHER_VALUE) {
      clearFieldError("customCc");
    }
  });
}
if (fullNameInput) fullNameInput.addEventListener("input", () => clearFieldError("fullName"));
if (emailInput) {
  emailInput.addEventListener("input", () => {
    clearFieldError("email");
    invalidateOtpVerification();
  });
}
if (customCollegeInput) {
  customCollegeInput.addEventListener("input", () => clearFieldError("customCollege"));
}
if (customCcInput) {
  customCcInput.addEventListener("input", () => clearFieldError("customCc"));
}
if (passwordInput) passwordInput.addEventListener("input", () => clearFieldError("password"));
if (otpTarget) otpTarget.addEventListener("input", invalidateOtpVerification);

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
  sendOtpBtn.disabled = true;
  sendOtpBtn.addEventListener("click", async () => {
    hideMessages();
    const target = resolveOtpTarget();
    if (!target) {
      showError("Enter your email or Telegram ID before requesting an OTP.");
      if (otpTarget) otpTarget.focus();
      return;
    }
    if (otpTarget) otpTarget.value = target;
    otpSendInFlight = true;
    sendOtpBtn.disabled = true;
    sendOtpBtn.textContent = "Sending...";
    setOtpFeedback("");

    try {
      const res = await withChallengeRetry(
        async (_isRetry, freshFields) => {
          const challengeFields = freshFields || (await challenge.buildChallengeFields(false));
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
        challenge.buildFreshPowChallenge
      );
      setOtpFeedback(`OTP dispatched via ${res.channel} (expires in ${res.expires_in_s}s).`, "success");
      if (otpCode) otpCode.focus();
    } catch (err) {
      challenge.resetTurnstile();
      setOtpFeedback(err?.toDisplayString ? err.toDisplayString() : (err?.message || String(err)), "error");
      showError(err);
    } finally {
      otpSendInFlight = false;
      sendOtpBtn.textContent = "Send OTP";
      await challenge.refreshChallenge();
      sendOtpBtn.disabled = false;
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
  clearAllFieldErrors();

  const fullName = fullNameInput.value.trim();
  const email = emailInput.value.trim();
  const password = passwordInput.value;
  const collegeVal = collegeSelect.value;
  const ccVal = ccSelect.value;

  const validationErrors = [];
  if (fullName.length < 2) {
    validationErrors.push({
      key: "fullName",
      input: fullNameInput,
      message: "Full name must be at least 2 characters.",
    });
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    validationErrors.push({
      key: "email",
      input: emailInput,
      message: "Please enter a valid email address.",
    });
  }
  if (!collegeVal) {
    validationErrors.push({
      key: "college",
      input: collegeSelect,
      message: "Please select your college or choose Other.",
    });
  }
  if (collegeVal === OTHER_VALUE && customCollegeInput.value.trim().length < 2) {
    validationErrors.push({
      key: "customCollege",
      input: customCollegeInput,
      message: "Please enter your college name.",
    });
  }
  if (ccVal === OTHER_VALUE && !customCcInput.value.trim()) {
    validationErrors.push({
      key: "customCc",
      input: customCcInput,
      message: "Please enter your CC name.",
    });
  }
  if (password.length < 8) {
    validationErrors.push({
      key: "password",
      input: passwordInput,
      message: "Password must be at least 8 characters long.",
    });
  }

  if (validationErrors.length > 0) {
    for (const item of validationErrors) {
      setFieldError(item.key, item.message);
    }
    showError(validationErrors[0].message);
    validationErrors[0].input?.focus();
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
        const challengeFields = freshFields || (await challenge.buildChallengeFields(false));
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
      challenge.buildFreshPowChallenge
    );
    saveSession(data.access_token, data.user);
    window.location.href = "/student";
  } catch (err) {
    challenge.resetTurnstile();
    if (err?.code === "AUDIT_MODE_ACTIVE") {
      setAuditModeVisible(true);
    }
    showError(err);
    await challenge.refreshChallenge();
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Register & Get QR Pass";
  }
});

checkAuditMode();
loadCollegesAndCcCodes();
(async () => {
  if (sendOtpBtn) sendOtpBtn.disabled = true;
  try {
    await challenge.refreshChallenge();
  } finally {
    if (sendOtpBtn && !otpSendInFlight) sendOtpBtn.disabled = false;
  }
})();
