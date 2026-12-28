import {
  apiFetch,
  escapeHtml,
  formatTimestamp,
  generateIdempotencyKey,
  getCurrentUserMeta,
  getToken,
  requireAuthPage,
  saveSession,
} from "./api.js";
import { initShell, showToast } from "./nav.js";

const PAGE_SIZE = 25;

const SCOPE_DESCRIPTIONS = {
  scores_only: "Wipes participations, score adjustments, and QR scan events. Preserves users, colleges, games, and idempotency keys.",
  users_only: "Wipes scores plus students, volunteers, assignments, OTP challenges, and non-admin sessions. Preserves admins, colleges, and games.",
  full_reset: "Wipes scores and non-admin users, then resets colleges, CC codes, games, and audit mode to clean defaults.",
};

let overviewData = {
  students: [],
  volunteers: [],
  counts: {},
  recent_snapshots: [],
};
let activeTab = "students"; // "students" | "volunteers" | "snapshots"
let currentPage = 1;
let searchTerm = "";
let statusFilter = "all";
let isDownloadingBackup = false;
let isExecutingReset = false;
let pendingResetAttemptKey = null;
let lastFocusedBeforeModal = null;

// DOM refs
const errorBox = document.getElementById("reset-error");
const alertBox = document.getElementById("reset-alert");
const backupStatusPill = document.getElementById("backup-status-pill");
const downloadBackupBtn = document.getElementById("download-backup-btn");
const downloadBackupCardBtn = document.getElementById("download-backup-card-btn");
const lastBackupFilenameEl = document.getElementById("last-backup-filename");
const lastBackupShaEl = document.getElementById("last-backup-sha");

const tabStudentsBtn = document.getElementById("tab-students-btn");
const tabVolunteersBtn = document.getElementById("tab-volunteers-btn");
const tabSnapshotsBtn = document.getElementById("tab-snapshots-btn");
const panelStudents = document.getElementById("panel-students");
const panelVolunteers = document.getElementById("panel-volunteers");
const panelSnapshots = document.getElementById("panel-snapshots");
const dirToolbar = document.getElementById("dir-toolbar");
const dirSearchInput = document.getElementById("dir-search-input");
const dirStatusFilter = document.getElementById("dir-status-filter");
const dirPageInfo = document.getElementById("dir-page-info");
const dirPageBadge = document.getElementById("dir-page-badge");
const dirPrevBtn = document.getElementById("dir-prev-btn");
const dirNextBtn = document.getElementById("dir-next-btn");

const studentsTbody = document.getElementById("students-dir-tbody");
const volunteersTbody = document.getElementById("volunteers-dir-tbody");
const snapshotsTbody = document.getElementById("snapshots-dir-tbody");

const totpStatusPill = document.getElementById("totp-status-pill");
const totpFeedback = document.getElementById("totp-feedback");
const totpSetupBtn = document.getElementById("totp-setup-btn");
const totpSecretPanel = document.getElementById("totp-secret-panel");
const totpSecretValue = document.getElementById("totp-secret-value");
const totpIssuerValue = document.getElementById("totp-issuer-value");
const totpUriValue = document.getElementById("totp-uri-value");
const totpConfirmForm = document.getElementById("totp-confirm-form");
const totpEnrollCode = document.getElementById("totp-enroll-code");
const totpEnrollError = document.getElementById("totp-enroll-error");
const totpConfirmBtn = document.getElementById("totp-confirm-btn");

const resetForm = document.getElementById("reset-execute-form");
const resetPasswordInput = document.getElementById("reset-password");
const resetPasswordError = document.getElementById("reset-password-error");
const resetTotpInput = document.getElementById("reset-totp");
const resetTotpError = document.getElementById("reset-totp-error");
const resetTotpReqMark = document.getElementById("reset-totp-req-mark");
const resetTotpHint = document.getElementById("reset-totp-hint");
const resetPhraseInput = document.getElementById("reset-phrase");
const resetPhraseError = document.getElementById("reset-phrase-error");
const expectedPhraseCode = document.getElementById("expected-phrase-code");
const phraseMatchHint = document.getElementById("phrase-match-hint");
const openResetModalBtn = document.getElementById("open-reset-modal-btn");

const resetResultCard = document.getElementById("reset-result-card");
const resetResultDetails = document.getElementById("reset-result-details");
const resetDeletedCountsTbody = document.getElementById("reset-deleted-counts-tbody");

const modalBackdrop = document.getElementById("reset-confirm-modal");
const modalCloseBtn = document.getElementById("reset-modal-close-btn");
const modalConfirmBtn = document.getElementById("reset-modal-confirm-btn");
const modalDenyBtn = document.getElementById("reset-modal-deny-btn");
const modalSummary = document.getElementById("reset-modal-summary");
const modalError = document.getElementById("reset-modal-error");

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.classList.remove("hidden");
}

function clearError() {
  errorBox.classList.add("hidden");
  errorBox.textContent = "";
}

function showAlert(msg, variant = "success") {
  alertBox.className = `alert alert-${variant}`;
  alertBox.textContent = msg;
  alertBox.classList.remove("hidden");
}

function clearAlert() {
  alertBox.classList.add("hidden");
  alertBox.textContent = "";
}

function setFieldError(inputEl, errorEl, msg) {
  if (msg) {
    inputEl.setAttribute("aria-invalid", "true");
    errorEl.textContent = msg;
    errorEl.classList.remove("hidden");
  } else {
    inputEl.removeAttribute("aria-invalid");
    errorEl.textContent = "";
    errorEl.classList.add("hidden");
  }
}

function getSelectedScope() {
  const checked = document.querySelector('input[name="reset_scope"]:checked');
  return checked ? checked.value : "scores_only";
}

function getExpectedPhrase(scope = getSelectedScope()) {
  return `CONFIRM RESET ${String(scope).toUpperCase()}`;
}

function updateScopeUI() {
  const scope = getSelectedScope();
  const expected = getExpectedPhrase(scope);
  expectedPhraseCode.textContent = expected;
  resetPhraseInput.placeholder = expected;

  document.querySelectorAll("[data-scope-card]").forEach((card) => {
    const isSelected = card.getAttribute("data-scope-card") === scope;
    card.classList.toggle("is-selected", isSelected);
  });

  updatePhraseMatchHint();
}

function updatePhraseMatchHint() {
  const expected = getExpectedPhrase();
  const typed = resetPhraseInput.value.trim();
  if (!typed) {
    phraseMatchHint.textContent = `Type "${expected}" exactly to unlock reset confirmation.`;
    phraseMatchHint.style.color = "";
    return;
  }
  if (typed === expected) {
    phraseMatchHint.textContent = "Confirmation phrase matches.";
    phraseMatchHint.style.color = "var(--primary)";
  } else {
    phraseMatchHint.textContent = `Mismatch — expected "${expected}".`;
    phraseMatchHint.style.color = "var(--danger)";
  }
}

function syncTotpStatusUI(userMeta) {
  const hasTotp = Boolean(userMeta?.has_totp);
  if (hasTotp) {
    totpStatusPill.textContent = "2FA ENROLLED";
    totpStatusPill.className = "pill pill-winner";
    resetTotpReqMark.classList.remove("hidden");
    resetTotpHint.textContent = "Admin TOTP 2FA is active. Enter your current 6-digit authenticator code.";
  } else {
    totpStatusPill.textContent = "NOT ENROLLED";
    totpStatusPill.className = "pill pill-warning";
    resetTotpReqMark.classList.add("hidden");
    resetTotpHint.textContent = "Required if TOTP 2FA is enrolled or enforced by server configuration.";
  }
}

function renderCounts(counts) {
  const c = counts || {};
  document.getElementById("cnt-colleges").textContent = Number(c.colleges || 0).toLocaleString();
  document.getElementById("cnt-students").textContent = Number(c.students || 0).toLocaleString();
  document.getElementById("cnt-volunteers").textContent = Number(c.volunteers || 0).toLocaleString();
  document.getElementById("cnt-games").textContent = Number(c.games || 0).toLocaleString();
  document.getElementById("cnt-participations").textContent = Number(c.participations || 0).toLocaleString();
  document.getElementById("cnt-adjustments").textContent = Number(c.score_adjustments || 0).toLocaleString();
  document.getElementById("cnt-scans").textContent = Number(c.qr_scan_events || 0).toLocaleString();
}

function filterUsers(list) {
  const q = searchTerm.trim().toLowerCase();
  return (Array.isArray(list) ? list : []).filter((u) => {
    if (statusFilter === "active" && !u.is_active) return false;
    if (statusFilter === "inactive" && u.is_active) return false;
    if (!q) return true;
    const haystack = [
      u.id,
      u.full_name,
      u.email,
      u.college_name,
      u.cc_code,
      u.static_qr_code,
      ...(u.assigned_game_names || []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

function renderActiveDirectory() {
  const students = overviewData.students || [];
  const volunteers = overviewData.volunteers || [];
  const snapshots = overviewData.recent_snapshots || [];

  document.getElementById("badge-students-count").textContent = String(students.length);
  document.getElementById("badge-volunteers-count").textContent = String(volunteers.length);
  document.getElementById("badge-snapshots-count").textContent = String(snapshots.length);

  let rows = [];
  if (activeTab === "students") {
    rows = filterUsers(students);
  } else if (activeTab === "volunteers") {
    rows = filterUsers(volunteers);
  } else {
    rows = snapshots;
  }

  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const startIdx = (currentPage - 1) * PAGE_SIZE;
  const slice = rows.slice(startIdx, startIdx + PAGE_SIZE);

  dirPageBadge.textContent = `Page ${currentPage} / ${totalPages}`;
  dirPrevBtn.disabled = currentPage <= 1;
  dirNextBtn.disabled = currentPage >= totalPages;
  dirPageInfo.textContent =
    total === 0
      ? "Showing 0 records"
      : `Showing ${startIdx + 1}-${startIdx + slice.length} of ${total} records`;

  if (activeTab === "students") {
    if (slice.length === 0) {
      studentsTbody.innerHTML = '<tr><td colspan="8" class="muted">No matching students found.</td></tr>';
      return;
    }
    studentsTbody.innerHTML = slice
      .map((s) => {
        const statusBadge = s.is_active
          ? '<span class="pill pill-participated">Active</span>'
          : '<span class="pill pill-invalid">Suspended</span>';
        return `
          <tr>
            <td class="mono">#${Number(s.id)}</td>
            <td><strong>${escapeHtml(s.full_name)}</strong></td>
            <td class="mono">${escapeHtml(s.email)}</td>
            <td>${escapeHtml(s.college_name || "—")}</td>
            <td><code>${escapeHtml(s.cc_code || "—")}</code></td>
            <td><code>${escapeHtml(s.static_qr_code || "Rotating HMAC")}</code></td>
            <td>${statusBadge}</td>
            <td class="mono">${escapeHtml(formatTimestamp(s.created_at))}</td>
          </tr>
        `;
      })
      .join("");
    return;
  }

  if (activeTab === "volunteers") {
    if (slice.length === 0) {
      volunteersTbody.innerHTML = '<tr><td colspan="6" class="muted">No matching volunteers found.</td></tr>';
      return;
    }
    volunteersTbody.innerHTML = slice
      .map((v) => {
        const statusBadge = v.is_active
          ? '<span class="pill pill-participated">Active</span>'
          : '<span class="pill pill-invalid">Suspended</span>';
        const games = (v.assigned_game_names || []).length
          ? v.assigned_game_names.map((g) => `<span class="badge">${escapeHtml(g)}</span>`).join(" ")
          : '<span class="muted">None assigned</span>';
        return `
          <tr>
            <td class="mono">#${Number(v.id)}</td>
            <td><strong>${escapeHtml(v.full_name)}</strong></td>
            <td class="mono">${escapeHtml(v.email)}</td>
            <td>${games}</td>
            <td>${statusBadge}</td>
            <td class="mono">${escapeHtml(formatTimestamp(v.created_at))}</td>
          </tr>
        `;
      })
      .join("");
    return;
  }

  if (slice.length === 0) {
    snapshotsTbody.innerHTML = '<tr><td colspan="6" class="muted">No reset snapshots recorded yet.</td></tr>';
    return;
  }
  snapshotsTbody.innerHTML = slice
    .map(
      (snap) => `
      <tr>
        <td class="mono">#${Number(snap.id)}</td>
        <td><code>${escapeHtml(snap.scope)}</code></td>
        <td class="mono">${escapeHtml(snap.backup_filename)}</td>
        <td class="mono" style="font-size: 0.76rem;">${escapeHtml(snap.backup_sha256)}</td>
        <td class="mono">Admin #${Number(snap.executed_by)}</td>
        <td class="mono">${escapeHtml(formatTimestamp(snap.created_at))}</td>
      </tr>
    `
    )
    .join("");
}

function switchTab(tab) {
  activeTab = tab;
  currentPage = 1;

  const tabs = [
    { id: "students", btn: tabStudentsBtn, panel: panelStudents },
    { id: "volunteers", btn: tabVolunteersBtn, panel: panelVolunteers },
    { id: "snapshots", btn: tabSnapshotsBtn, panel: panelSnapshots },
  ];

  tabs.forEach(({ id, btn, panel }) => {
    const active = id === tab;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
    panel.classList.toggle("hidden", !active);
  });

  dirToolbar.classList.toggle("hidden", tab === "snapshots");
  renderActiveDirectory();
}

async function loadOverview(notifyToast = false) {
  clearError();
  try {
    const data = await apiFetch("/api/admin/reset/overview", { method: "GET" });
    overviewData = {
      students: data.students || [],
      volunteers: data.volunteers || [],
      counts: data.counts || {},
      recent_snapshots: data.recent_snapshots || [],
    };
    renderCounts(overviewData.counts);
    renderActiveDirectory();
    if (notifyToast) {
      showToast("Reset overview directories refreshed.", "success", 2500);
    }
  } catch (err) {
    showError(err?.toDisplayString ? err.toDisplayString() : err.message || "Failed to load reset overview.");
  }
}

function parseFilenameFromDisposition(headerVal) {
  if (!headerVal) return null;
  const match = /filename\*?=(?:UTF-8''|"?)([^";\n]+)"?/i.exec(headerVal);
  return match ? match[1].trim() : null;
}

async function downloadPreResetBackup() {
  if (isDownloadingBackup) return;
  isDownloadingBackup = true;
  downloadBackupBtn.disabled = true;
  downloadBackupCardBtn.disabled = true;
  backupStatusPill.textContent = "GENERATING BACKUP";
  backupStatusPill.className = "pill pill-warning";
  clearError();

  try {
    const resp = await apiFetch("/api/admin/reset/backup", {
      method: "GET",
      rawResponse: true,
    });
    const blob = await resp.blob();
    const filename =
      parseFilenameFromDisposition(resp.headers.get("Content-Disposition")) ||
      `envision-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    const sha256 = resp.headers.get("X-Backup-SHA256") || "verified";

    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);

    lastBackupFilenameEl.textContent = filename;
    lastBackupShaEl.textContent = sha256;
    backupStatusPill.textContent = "BACKUP DOWNLOADED";
    backupStatusPill.className = "pill pill-winner";
    showToast(`Downloaded backup ${filename}`, "success");
  } catch (err) {
    backupStatusPill.textContent = "BACKUP FAILED";
    backupStatusPill.className = "pill pill-invalid";
    showError(err?.toDisplayString ? err.toDisplayString() : err.message || "Failed to download backup.");
  } finally {
    isDownloadingBackup = false;
    downloadBackupBtn.disabled = false;
    downloadBackupCardBtn.disabled = false;
  }
}

async function setupTotpSecret() {
  totpFeedback.classList.add("hidden");
  totpSetupBtn.disabled = true;
  try {
    const data = await apiFetch("/api/admin/totp/setup", { method: "GET" });
    totpSecretValue.textContent = data.secret || "—";
    totpIssuerValue.textContent = data.issuer || "Envision";
    totpUriValue.textContent = data.otpauth_uri || "—";
    totpSecretPanel.classList.remove("hidden");
    totpFeedback.className = "alert alert-warning";
    totpFeedback.textContent = "Add this secret to your authenticator app, then enter a 6-digit code below to activate 2FA.";
    totpFeedback.classList.remove("hidden");
    totpEnrollCode.focus();
  } catch (err) {
    totpFeedback.className = "alert alert-error";
    totpFeedback.textContent = err?.toDisplayString ? err.toDisplayString() : err.message || "Failed to generate TOTP secret.";
    totpFeedback.classList.remove("hidden");
  } finally {
    totpSetupBtn.disabled = false;
  }
}

async function confirmTotpEnrollment(event) {
  event.preventDefault();
  setFieldError(totpEnrollCode, totpEnrollError, "");
  totpFeedback.classList.add("hidden");

  const cleanCode = totpEnrollCode.value.trim().replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleanCode)) {
    setFieldError(totpEnrollCode, totpEnrollError, "Enter a valid 6-digit numeric TOTP code.");
    totpEnrollCode.focus();
    return;
  }

  totpConfirmBtn.disabled = true;
  try {
    await apiFetch("/api/admin/totp/confirm", {
      method: "POST",
      autoIdempotency: true,
      body: JSON.stringify({ code: cleanCode }),
    });
    const freshUser = await apiFetch("/api/auth/me", { method: "GET" }).catch(() => null);
    if (freshUser) {
      saveSession(getToken(), freshUser);
      syncTotpStatusUI(freshUser);
    } else {
      const currentMeta = getCurrentUserMeta();
      if (currentMeta) {
        saveSession(getToken(), { ...currentMeta, has_totp: true });
      }
      syncTotpStatusUI({ ...(currentMeta || {}), has_totp: true });
    }
    totpEnrollCode.value = "";
    totpFeedback.className = "alert alert-success";
    totpFeedback.textContent = "Admin TOTP 2FA verified and enabled.";
    totpFeedback.classList.remove("hidden");
    showToast("Admin TOTP 2FA is now active.", "success");
  } catch (err) {
    const msg = err?.toDisplayString ? err.toDisplayString() : err.message || "TOTP verification failed.";
    setFieldError(totpEnrollCode, totpEnrollError, msg);
  } finally {
    totpConfirmBtn.disabled = false;
  }
}

function validateResetForm() {
  let valid = true;
  setFieldError(resetPasswordInput, resetPasswordError, "");
  setFieldError(resetTotpInput, resetTotpError, "");
  setFieldError(resetPhraseInput, resetPhraseError, "");

  const scope = getSelectedScope();
  const expectedPhrase = getExpectedPhrase(scope);
  const password = resetPasswordInput.value;
  const totpRaw = resetTotpInput.value.trim().replace(/\s+/g, "");
  const phrase = resetPhraseInput.value.trim();
  const user = getCurrentUserMeta();

  if (!password) {
    setFieldError(resetPasswordInput, resetPasswordError, "Administrator password is required.");
    valid = false;
  }

  if (user?.has_totp && !/^\d{6}$/.test(totpRaw)) {
    setFieldError(resetTotpInput, resetTotpError, "A valid 6-digit TOTP code is required.");
    valid = false;
  } else if (totpRaw && !/^\d{6}$/.test(totpRaw)) {
    setFieldError(resetTotpInput, resetTotpError, "TOTP code must be exactly 6 digits.");
    valid = false;
  }

  if (phrase !== expectedPhrase) {
    setFieldError(resetPhraseInput, resetPhraseError, `Confirmation phrase must exactly match "${expectedPhrase}".`);
    valid = false;
  }

  if (!valid) {
    const firstInvalid = resetForm.querySelector('[aria-invalid="true"]');
    if (firstInvalid) firstInvalid.focus();
  }

  return valid;
}

function openConfirmModal() {
  const scope = getSelectedScope();
  const expected = getExpectedPhrase(scope);
  const counts = overviewData.counts || {};

  lastFocusedBeforeModal = document.activeElement;
  pendingResetAttemptKey = generateIdempotencyKey("reset");
  modalError.classList.add("hidden");
  modalError.textContent = "";

  modalSummary.innerHTML = `
    <span class="detail-label">Scope</span>
    <span class="detail-value"><code>${escapeHtml(scope)}</code></span>

    <span class="detail-label">Impact</span>
    <span class="detail-value">${escapeHtml(SCOPE_DESCRIPTIONS[scope] || scope)}</span>

    <span class="detail-label">Current Records</span>
    <span class="detail-value tabular-nums">
      ${Number(counts.students || 0)} students, ${Number(counts.volunteers || 0)} volunteers, ${Number(counts.participations || 0)} participations
    </span>

    <span class="detail-label">Verified Phrase</span>
    <span class="detail-value mono">${escapeHtml(expected)}</span>
  `;

  modalBackdrop.classList.remove("hidden");
  modalDenyBtn.focus();
}

function closeConfirmModal() {
  if (isExecutingReset) return;
  modalBackdrop.classList.add("hidden");
  pendingResetAttemptKey = null;
  if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === "function") {
    lastFocusedBeforeModal.focus();
  }
}

async function executeConfirmedReset() {
  if (isExecutingReset) return;
  isExecutingReset = true;
  modalConfirmBtn.disabled = true;
  modalDenyBtn.disabled = true;
  modalCloseBtn.disabled = true;
  modalConfirmBtn.textContent = "EXECUTING...";
  modalError.classList.add("hidden");
  clearError();
  clearAlert();

  const scope = getSelectedScope();
  const totpClean = resetTotpInput.value.trim().replace(/\s+/g, "");
  const payload = {
    scope,
    password: resetPasswordInput.value,
    totp_code: totpClean || null,
    confirmation_phrase: resetPhraseInput.value.trim(),
  };

  try {
    const res = await apiFetch("/api/admin/reset/execute", {
      method: "POST",
      idempotencyKey: pendingResetAttemptKey || generateIdempotencyKey("reset"),
      body: JSON.stringify(payload),
    });

    isExecutingReset = false;
    closeConfirmModal();

    resetPasswordInput.value = "";
    resetTotpInput.value = "";
    resetPhraseInput.value = "";
    updatePhraseMatchHint();

    showAlert(
      `System reset (${res.scope}) completed successfully. Pre-reset backup saved as ${res.backup_filename}.`,
      "success"
    );
    showToast(`Reset (${res.scope}) executed.`, "success");

    renderExecutionResult(res);
    await loadOverview(false);
  } catch (err) {
    const msg = err?.toDisplayString ? err.toDisplayString() : err.message || "Reset execution failed.";
    modalError.textContent = msg;
    modalError.classList.remove("hidden");
    showError(msg);

    if (err?.code === "TOTP_ENROLLMENT_REQUIRED" || err?.code === "TOTP_REQUIRED" || err?.code === "INVALID_TOTP") {
      setFieldError(resetTotpInput, resetTotpError, msg);
    } else if (err?.code === "INVALID_PASSWORD") {
      setFieldError(resetPasswordInput, resetPasswordError, msg);
    }
  } finally {
    isExecutingReset = false;
    modalConfirmBtn.disabled = false;
    modalDenyBtn.disabled = false;
    modalCloseBtn.disabled = false;
    modalConfirmBtn.textContent = "CONFIRM";
  }
}

function renderExecutionResult(res) {
  resetResultDetails.innerHTML = `
    <span class="detail-label">Scope</span>
    <span class="detail-value"><code>${escapeHtml(res.scope)}</code></span>

    <span class="detail-label">Backup File</span>
    <span class="detail-value mono">${escapeHtml(res.backup_filename)}</span>

    <span class="detail-label">Backup SHA-256</span>
    <span class="detail-value mono" style="font-size: 0.78rem;">${escapeHtml(res.backup_sha256)}</span>

    <span class="detail-label">Executed At</span>
    <span class="detail-value mono">${escapeHtml(formatTimestamp(res.executed_at))}</span>
  `;

  const entries = Object.entries(res.deleted_counts || {});
  resetDeletedCountsTbody.innerHTML = entries.length
    ? entries
        .map(
          ([table, count]) => `
        <tr>
          <td class="mono">${escapeHtml(table)}</td>
          <td class="mono"><strong>${Number(count).toLocaleString()}</strong></td>
        </tr>
      `
        )
        .join("")
    : '<tr><td colspan="2" class="muted">No rows removed.</td></tr>';

  resetResultCard.classList.remove("hidden");
}

// Event bindings
tabStudentsBtn.addEventListener("click", () => switchTab("students"));
tabVolunteersBtn.addEventListener("click", () => switchTab("volunteers"));
tabSnapshotsBtn.addEventListener("click", () => switchTab("snapshots"));

dirSearchInput.addEventListener("input", () => {
  searchTerm = dirSearchInput.value || "";
  currentPage = 1;
  renderActiveDirectory();
});

dirStatusFilter.addEventListener("change", () => {
  statusFilter = dirStatusFilter.value || "all";
  currentPage = 1;
  renderActiveDirectory();
});

dirPrevBtn.addEventListener("click", () => {
  if (currentPage > 1) {
    currentPage -= 1;
    renderActiveDirectory();
  }
});

dirNextBtn.addEventListener("click", () => {
  currentPage += 1;
  renderActiveDirectory();
});

downloadBackupBtn.addEventListener("click", downloadPreResetBackup);
downloadBackupCardBtn.addEventListener("click", downloadPreResetBackup);

totpSetupBtn.addEventListener("click", setupTotpSecret);
totpConfirmForm.addEventListener("submit", confirmTotpEnrollment);

document.querySelectorAll('input[name="reset_scope"]').forEach((radio) => {
  radio.addEventListener("change", updateScopeUI);
});

resetPhraseInput.addEventListener("input", updatePhraseMatchHint);

resetForm.addEventListener("submit", (event) => {
  event.preventDefault();
  clearAlert();
  clearError();
  if (validateResetForm()) {
    openConfirmModal();
  }
});

modalConfirmBtn.addEventListener("click", executeConfirmedReset);
modalDenyBtn.addEventListener("click", closeConfirmModal);
modalCloseBtn.addEventListener("click", closeConfirmModal);

modalBackdrop.addEventListener("click", (event) => {
  if (event.target === modalBackdrop) {
    closeConfirmModal();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Tab" && !modalBackdrop.classList.contains("hidden")) {
    const focusables = Array.from(
      modalBackdrop.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((el) => el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey) {
      if (document.activeElement === first || !modalBackdrop.contains(document.activeElement)) {
        event.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !modalBackdrop.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
    return;
  }
  if (event.key === "Escape" && !modalBackdrop.classList.contains("hidden")) {
    event.preventDefault();
    closeConfirmModal();
  }
});

async function bootstrap() {
  const user = await requireAuthPage("admin");
  if (!user) return;

  initShell({
    activePage: "reset",
    subtitle: "ADMIN // SYSTEM RESET",
    activePath: "/reset",
    onRefresh: () => loadOverview(true),
  });

  updateScopeUI();
  syncTotpStatusUI(user);

  // Sync latest has_totp status from /api/auth/me without blocking initial overview load
  const [freshMe] = await Promise.all([
    apiFetch("/api/auth/me", { method: "GET" }).catch(() => null),
    loadOverview(false),
  ]);

  if (freshMe) {
    saveSession(getToken(), freshMe);
    syncTotpStatusUI(freshMe);
  }
}

bootstrap();
