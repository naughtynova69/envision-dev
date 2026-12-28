import {
  apiFetch,
  escapeHtml,
  formatTimestamp,
  generateIdempotencyKey,
  requireAuthPage,
} from "./api.js";
import { initShell, showToast } from "./nav.js";

const alertBox = document.getElementById("vol-alert");
const freezeNotice = document.getElementById("vol-freeze-notice");
const volunteerNameBadge = document.getElementById("volunteer-name");

// Tabs & Panels
const tabProfileBtn = document.getElementById("tab-profile");
const tabScannerBtn = document.getElementById("tab-scanner");
const tabHistoryBtn = document.getElementById("tab-history");
const panelProfile = document.getElementById("panel-profile");
const panelScanner = document.getElementById("panel-scanner");
const panelHistory = document.getElementById("panel-history");

// Profile (Locked)
const profileNameEl = document.getElementById("profile-name");
const profileEmailEl = document.getElementById("profile-email");
const profileRoleEl = document.getElementById("profile-role");
const profileGamesTbody = document.getElementById("profile-games-tbody");

// Scanner Screen 1 & Screen 2
const screen1 = document.getElementById("scanner-screen-1");
const screen2 = document.getElementById("scanner-screen-2");
const gameSelect = document.getElementById("game-select");
const qrInput = document.getElementById("qr-input");
const verifyForm = document.getElementById("verify-form");
const verifyBtn = document.getElementById("verify-btn");
const verifyLoading = document.getElementById("verify-loading");
const verifyLoadingText = document.getElementById("verify-loading-text");
const verifyBadge = document.getElementById("verify-badge");

const submitForm = document.getElementById("submit-form");
const resultSelect = document.getElementById("result-select");
const notesInput = document.getElementById("notes-input");
const submitBtn = document.getElementById("submit-btn");
const backToScannerBtn = document.getElementById("back-to-scanner-btn");
const submitCompleteBox = document.getElementById("submit-complete-box");
const submitCompleteMsg = document.getElementById("submit-complete-msg");
const scanNextBtn = document.getElementById("scan-next-btn");
const legendWinnerPts = document.getElementById("legend-winner-pts");
const legendParticipantPts = document.getElementById("legend-participant-pts");

// Camera / Photo scanner controls
const scanToggleBtn = document.getElementById("scan-toggle-btn");
const scanPhotoBtn = document.getElementById("scan-photo-btn");
const qrFileInput = document.getElementById("qr-file-input");
const scannerBox = document.getElementById("scanner-box");
const scannerViewport = document.getElementById("scanner-viewport");
const scannerStatusPill = document.getElementById("scanner-status-pill");
const scannerHint = document.getElementById("scanner-hint");
const scannerEngine = document.getElementById("scanner-engine");
const videoEl = document.getElementById("qr-video");
const canvasEl = document.getElementById("qr-canvas");

// History
const historyCountPill = document.getElementById("history-count-pill");
const historyTbody = document.getElementById("history-tbody");

let activeTab = "scanner";
let assignedGames = [];
let currentVerified = null;
let currentIdempotencyKey = null;
let isAuditFrozen = false;

let mediaStream = null;
let scanTimerId = null;
let nativeDetector = null;
let jsQRLoadPromise = null;
let isScanningFrame = false;
let isVerifying = false;
let isSubmitting = false;
let lastScanKey = "";
let lastScanAt = 0;
let scanFrameCount = 0;
const SCAN_COOLDOWN_MS = 2800;
const JSQR_VENDOR_SRC = "/static/vendor/jsqr.min.js";

function showAlert(message, type = "success") {
  alertBox.className = `alert alert-${type}`;
  alertBox.textContent = message;
  alertBox.classList.remove("hidden");
}

function hideAlert() {
  alertBox.textContent = "";
  alertBox.classList.add("hidden");
}

function setScannerPill(text, variant = "neutral") {
  scannerStatusPill.textContent = text;
  scannerStatusPill.className = `pill pill-${variant}`;
}

function applyAuditFreezeState(frozen) {
  isAuditFrozen = Boolean(frozen);
  freezeNotice.classList.toggle("hidden", !isAuditFrozen);
  submitBtn.disabled = isAuditFrozen || isSubmitting;
  if (isAuditFrozen) {
    submitBtn.textContent = "Frozen (Audit Mode)";
  } else if (!isSubmitting) {
    submitBtn.textContent = "Submit";
  }
}

window.addEventListener("envision:audit-mode-changed", (event) => {
  applyAuditFreezeState(Boolean(event?.detail?.read_only_freeze));
});

function switchTab(nextTab) {
  activeTab = nextTab;
  const tabMap = [
    ["profile", tabProfileBtn, panelProfile],
    ["scanner", tabScannerBtn, panelScanner],
    ["history", tabHistoryBtn, panelHistory],
  ];

  for (const [id, btn, panel] of tabMap) {
    const selected = id === nextTab;
    btn.classList.toggle("is-active", selected);
    btn.setAttribute("aria-selected", String(selected));
    panel.classList.toggle("hidden", !selected);
  }

  if (nextTab !== "scanner") {
    stopScanner();
  }
  if (nextTab === "history") {
    loadVolunteerHistory(false);
  } else if (nextTab === "profile") {
    loadVolunteerProfile(false);
  }
}

tabProfileBtn.addEventListener("click", () => switchTab("profile"));
tabScannerBtn.addEventListener("click", () => switchTab("scanner"));
tabHistoryBtn.addEventListener("click", () => switchTab("history"));

function showScreen1(clearInput = true) {
  currentVerified = null;
  currentIdempotencyKey = null;
  lastScanKey = "";
  lastScanAt = 0;

  screen2.classList.add("hidden");
  screen1.classList.remove("hidden");
  submitForm.classList.remove("hidden");
  submitCompleteBox.classList.add("hidden");
  notesInput.value = "";
  resultSelect.value = "participant";
  if (clearInput) {
    qrInput.value = "";
  }
  setScannerPill("[ SCANNER READY ]", "neutral");
  qrInput.focus();
}

function showScreen2(verifyRes, cleanToken, gameId) {
  stopScanner();
  currentVerified = { qr_token: cleanToken, game_id: gameId };
  currentIdempotencyKey = generateIdempotencyKey("scan");

  const gameMeta = assignedGames.find((g) => Number(g.game_id) === Number(gameId));
  const winnerPts = Number(gameMeta?.winner_points ?? 10);
  const participantPts = Number(gameMeta?.participant_points ?? 5);

  legendWinnerPts.textContent = `Winner +${winnerPts}`;
  legendParticipantPts.textContent = `Participant +${participantPts}`;
  resultSelect.innerHTML = `
    <option value="participant">Participant (+${participantPts} points)</option>
    <option value="winner">Winner (+${winnerPts} points)</option>
  `;

  document.getElementById("v-student-name").textContent = verifyRes.student_name || "Unknown";
  document.getElementById("v-college-name").textContent = verifyRes.college_name || "Unknown";
  document.getElementById("v-game-name").textContent = verifyRes.game_name || "Assigned Game";
  document.getElementById("v-status-msg").textContent = verifyRes.message || "Verified and eligible";

  verifyBadge.textContent = "ELIGIBLE";
  verifyBadge.className = "pill pill-winner";

  submitForm.classList.remove("hidden");
  submitCompleteBox.classList.add("hidden");
  applyAuditFreezeState(isAuditFrozen);

  screen1.classList.add("hidden");
  screen2.classList.remove("hidden");
  resultSelect.focus();
}

backToScannerBtn.addEventListener("click", () => {
  hideAlert();
  showScreen1(true);
});

scanNextBtn.addEventListener("click", () => {
  hideAlert();
  showScreen1(true);
});

function renderProfileAndGames(profile) {
  volunteerNameBadge.textContent = profile.full_name || "VOLUNTEER";
  profileNameEl.textContent = profile.full_name || "—";
  profileEmailEl.textContent = profile.email || "—";
  profileRoleEl.textContent = profile.role || "volunteer";

  assignedGames = Array.isArray(profile.assigned_games) ? profile.assigned_games : [];

  if (assignedGames.length === 0) {
    profileGamesTbody.innerHTML = '<tr><td colspan="4" class="muted">No active games assigned yet.</td></tr>';
    gameSelect.innerHTML = '<option value="">No games assigned</option>';
    return;
  }

  profileGamesTbody.innerHTML = assignedGames
    .map(
      (g) => `
      <tr>
        <td><strong>${escapeHtml(g.game_name)}</strong></td>
        <td>${escapeHtml(g.category)}</td>
        <td class="tabular-nums">+${Number(g.winner_points)}</td>
        <td class="tabular-nums">+${Number(g.participant_points)}</td>
      </tr>
    `
    )
    .join("");

  const prevSelected = gameSelect.value;
  gameSelect.innerHTML = assignedGames
    .map(
      (g) =>
        `<option value="${Number(g.game_id)}">${escapeHtml(g.game_name)} (${escapeHtml(g.category)})</option>`
    )
    .join("");
  if (prevSelected && assignedGames.some((g) => String(g.game_id) === prevSelected)) {
    gameSelect.value = prevSelected;
  }
}

async function loadVolunteerProfile(notifyOnDone = false) {
  try {
    const profile = await apiFetch("/api/volunteer/profile");
    renderProfileAndGames(profile);
    if (notifyOnDone) {
      showToast("Volunteer profile & assigned games refreshed.", "success");
    }
  } catch (err) {
    showAlert(
      err?.toDisplayString ? err.toDisplayString() : err?.message || "Failed to load volunteer profile",
      "error"
    );
  }
}

async function loadVolunteerHistory(notifyOnDone = false) {
  try {
    const data = await apiFetch("/api/volunteer/history");
    const items = Array.isArray(data?.items) ? data.items : [];
    historyCountPill.textContent = `${items.length} RECORDS`;

    if (items.length === 0) {
      historyTbody.innerHTML = '<tr><td colspan="5" class="muted">No scans or marks recorded yet.</td></tr>';
      if (notifyOnDone) showToast("History refreshed.", "success");
      return;
    }

    historyTbody.innerHTML = items
      .map((item) => {
        const isWinner = String(item.result || "").toLowerCase() === "winner";
        const resultPill = isWinner ? "pill-winner" : "pill-participated";
        const resultLabel = isWinner ? "Winner" : "Participant";
        const statusPill = item.is_valid
          ? '<span class="pill pill-winner">Valid</span>'
          : '<span class="pill pill-invalid">Reversed</span>';

        return `
          <tr>
            <td><strong>${escapeHtml(item.student_name)}</strong></td>
            <td>${escapeHtml(item.game_name)}</td>
            <td>
              <span class="pill ${resultPill}">${escapeHtml(resultLabel)} (+${Number(item.points_awarded)})</span>
            </td>
            <td>${statusPill}</td>
            <td class="mono">${escapeHtml(formatTimestamp(item.created_at))}</td>
          </tr>
        `;
      })
      .join("");

    if (notifyOnDone) {
      showToast("Volunteer history synced.", "success");
    }
  } catch (err) {
    showAlert(
      err?.toDisplayString ? err.toDisplayString() : err?.message || "Failed to load volunteer history",
      "error"
    );
  }
}

async function verifyParticipant(qrToken, gameId) {
  const cleanToken = String(qrToken || "").trim();
  if (!cleanToken) {
    showAlert("Please scan or enter a student QR pass token.", "warning");
    return;
  }
  if (!gameId) {
    showAlert("Please select an assigned game.", "warning");
    return;
  }
  if (isVerifying) return;

  isVerifying = true;
  verifyBtn.disabled = true;
  hideAlert();
  verifyLoadingText.textContent = "Verifying student QR pass...";
  verifyLoading.classList.remove("hidden");

  try {
    const res = await apiFetch("/api/volunteer/qr/verify", {
      method: "POST",
      body: JSON.stringify({ qr_token: cleanToken, game_id: gameId }),
    });
    verifyLoading.classList.add("hidden");

    if (res.valid && res.eligible) {
      showScreen2(res, cleanToken, gameId);
      return;
    }

    if (res.already_participated) {
      setScannerPill("Already Participated", "warning");
      showAlert(`${res.student_name || "Student"}: ${res.message}`, "warning");
    } else {
      setScannerPill("Invalid / Expired QR", "invalid");
      showAlert(res.message || "QR pass verification failed.", "error");
    }
  } catch (err) {
    verifyLoading.classList.add("hidden");
    setScannerPill("Verification Error", "invalid");
    showAlert(
      err?.toDisplayString ? err.toDisplayString() : err?.message || "QR verification failed",
      "error"
    );
  } finally {
    isVerifying = false;
    verifyBtn.disabled = false;
  }
}

verifyForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const gameId = Number(gameSelect.value);
  const qrToken = qrInput.value.trim();
  lastScanKey = `${gameId}:${qrToken}`;
  lastScanAt = Date.now();
  await verifyParticipant(qrToken, gameId);
});

submitForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentVerified || isSubmitting) return;
  if (isAuditFrozen) {
    showAlert("AUDIT MODE ACTIVE: Score submissions are frozen until unfrozen by an admin.", "error");
    return;
  }

  isSubmitting = true;
  submitBtn.disabled = true;
  submitBtn.textContent = "Submitting...";
  hideAlert();

  const result = resultSelect.value;
  const notes = notesInput.value.trim();

  try {
    const res = await apiFetch("/api/volunteer/participation", {
      method: "POST",
      idempotencyKey: currentIdempotencyKey,
      body: JSON.stringify({
        qr_token: currentVerified.qr_token,
        game_id: currentVerified.game_id,
        result,
        idempotency_key: currentIdempotencyKey,
        notes,
      }),
    });

    verifyBadge.textContent = res.idempotent_replay ? "REPLAY RECORDED" : "RECORDED";
    verifyBadge.className = "pill pill-winner";
    document.getElementById("v-status-msg").textContent = `Recorded: ${res.result} (+${res.points_awarded} pts)`;

    submitForm.classList.add("hidden");
    submitCompleteMsg.textContent = res.message || `Recorded ${res.result} (+${res.points_awarded} pts)`;
    submitCompleteBox.classList.remove("hidden");
    showToast(res.message || "Marks recorded.", "success");

    currentVerified = null;
    currentIdempotencyKey = null;
  } catch (err) {
    if (err?.code === "AUDIT_MODE_ACTIVE" || err?.status === 423) {
      applyAuditFreezeState(true);
    }
    showAlert(
      err?.toDisplayString ? err.toDisplayString() : err?.message || "Failed to submit marks",
      "error"
    );
  } finally {
    isSubmitting = false;
    applyAuditFreezeState(isAuditFrozen);
  }
});

gameSelect.addEventListener("change", () => {
  lastScanKey = "";
  lastScanAt = 0;
});

// --- QR Camera & Image Scanner (Hardware BarcodeDetector + lazy jsQR) ---
async function initDetector() {
  if ("BarcodeDetector" in window) {
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats();
      if (Array.isArray(formats) && formats.includes("qr_code")) {
        return new window.BarcodeDetector({ formats: ["qr_code"] });
      }
    } catch (_) {}
  }
  return null;
}

function ensureJsQR() {
  if (typeof window.jsQR === "function") {
    return Promise.resolve(window.jsQR);
  }
  if (jsQRLoadPromise) {
    return jsQRLoadPromise;
  }

  jsQRLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${JSQR_VENDOR_SRC}"]`);
    if (existing) {
      existing.addEventListener(
        "load",
        () => {
          if (typeof window.jsQR === "function") {
            resolve(window.jsQR);
          } else {
            jsQRLoadPromise = null;
            reject(new Error("Local QR decoder failed to initialize."));
          }
        },
        { once: true }
      );
      existing.addEventListener(
        "error",
        () => {
          jsQRLoadPromise = null;
          reject(new Error("Unable to load local QR decoder."));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement("script");
    script.src = JSQR_VENDOR_SRC;
    script.async = true;
    script.onload = () => {
      if (typeof window.jsQR === "function") {
        resolve(window.jsQR);
      } else {
        jsQRLoadPromise = null;
        reject(new Error("Local QR decoder failed to initialize."));
      }
    };
    script.onerror = () => {
      script.remove();
      jsQRLoadPromise = null;
      reject(new Error("Unable to load local QR decoder."));
    };
    document.head.appendChild(script);
  });

  return jsQRLoadPromise;
}

function stopScanner() {
  if (scanTimerId) {
    clearTimeout(scanTimerId);
    scanTimerId = null;
  }
  isScanningFrame = false;
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  videoEl.srcObject = null;
  scannerBox.classList.add("hidden");
  scannerViewport.classList.remove("is-detected");
  scanToggleBtn.textContent = "Start Camera Scan";
  setScannerPill("[ SCANNER READY ]", "neutral");
}

function handleDetectedToken(rawToken) {
  const token = String(rawToken || "").trim();
  if (!token) return;

  const gameId = Number(gameSelect.value);
  const scanKey = `${gameId}:${token}`;
  const now = Date.now();

  if (isVerifying) return;
  if (currentVerified && currentVerified.qr_token === token && currentVerified.game_id === gameId) return;
  if (scanKey === lastScanKey && now - lastScanAt < SCAN_COOLDOWN_MS) return;

  lastScanKey = scanKey;
  lastScanAt = now;

  scannerViewport.classList.add("is-detected");
  setScannerPill("QR Detected — Verifying", "winner");
  scannerHint.textContent = "QR detected — verifying student pass...";
  qrInput.value = token;

  setTimeout(() => {
    scannerViewport.classList.remove("is-detected");
  }, 500);

  verifyParticipant(token, gameId);
}

async function scanLoop() {
  scanTimerId = null;
  if (!mediaStream || document.hidden || isScanningFrame) return;

  isScanningFrame = true;
  try {
    if (!isVerifying && videoEl.readyState >= videoEl.HAVE_CURRENT_DATA && videoEl.videoWidth > 0) {
      scanFrameCount += 1;
      let detected = null;

      if (nativeDetector) {
        try {
          const codes = await nativeDetector.detect(videoEl);
          if (codes && codes.length > 0 && codes[0].rawValue) {
            detected = codes[0].rawValue;
          }
        } catch (_) {
          nativeDetector = null;
          ensureJsQR()
            .then(() => {
              if (mediaStream) {
                scannerEngine.textContent = "jsQR Canvas Decoder";
              }
            })
            .catch(() => {});
        }
      }

      if (!detected && typeof window.jsQR === "function") {
        const vw = videoEl.videoWidth;
        const vh = videoEl.videoHeight;
        const targetW = Math.min(480, vw);
        const targetH = Math.max(1, Math.round((vh / vw) * targetW));

        if (canvasEl.width !== targetW || canvasEl.height !== targetH) {
          canvasEl.width = targetW;
          canvasEl.height = targetH;
        }
        const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(videoEl, 0, 0, targetW, targetH);
          const imgData = ctx.getImageData(0, 0, targetW, targetH);
          const code = window.jsQR(imgData.data, targetW, targetH, {
            inversionAttempts: scanFrameCount % 5 === 0 ? "attemptBoth" : "dontInvert",
          });
          if (code && code.data) {
            detected = code.data;
          }
        }
      }

      if (detected) {
        handleDetectedToken(detected);
      }
    }
  } catch (_) {
    // Keep scanning on transient frame errors
  } finally {
    isScanningFrame = false;
    if (mediaStream && !document.hidden && !scanTimerId) {
      scanTimerId = setTimeout(scanLoop, 70);
    }
  }
}

async function startScanner() {
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showAlert(
      'Live camera streaming requires HTTPS or localhost. Use "Scan Photo / Camera" or paste the QR token directly.',
      "warning"
    );
    return;
  }

  hideAlert();
  setScannerPill("Starting Camera...", "warning");
  scanToggleBtn.disabled = true;

  try {
    nativeDetector = await initDetector();
    if (!nativeDetector) {
      await ensureJsQR();
    }
    if (!nativeDetector && typeof window.jsQR !== "function") {
      throw new Error("In-browser QR camera decoder is unavailable; paste the token or use a Chromium browser.");
    }

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
    } catch (_) {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      });
    }

    videoEl.setAttribute("playsinline", "true");
    videoEl.setAttribute("webkit-playsinline", "true");
    videoEl.muted = true;
    videoEl.srcObject = mediaStream;
    await videoEl.play();

    scannerBox.classList.remove("hidden");
    scanToggleBtn.textContent = "Stop Camera";
    setScannerPill("Scanning Live", "participated");
    scannerHint.textContent = "Point camera at the participant's QR pass";
    scannerEngine.textContent = nativeDetector ? "Hardware BarcodeDetector" : "jsQR Canvas Decoder";

    if (!document.hidden) {
      scanLoop();
    }
  } catch (err) {
    stopScanner();
    showAlert(`Unable to start camera: ${err?.message || err}`, "error");
  } finally {
    scanToggleBtn.disabled = false;
  }
}

scanToggleBtn.addEventListener("click", () => {
  if (mediaStream) {
    stopScanner();
  } else {
    startScanner();
  }
});

async function decodeImageFile(file) {
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not load selected image"));
      el.src = imgUrl;
    });

    let detector = await initDetector();
    if (detector) {
      try {
        const codes = await detector.detect(img);
        if (codes && codes.length > 0 && codes[0].rawValue) {
          return codes[0].rawValue;
        }
      } catch (_) {
        detector = null;
      }
    }

    if (!detector) {
      await ensureJsQR();
    }

    if (typeof window.jsQR === "function") {
      const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
      const widths = [
        Math.min(1000, img.naturalWidth),
        Math.min(640, img.naturalWidth),
        Math.min(400, img.naturalWidth),
      ];
      for (const targetW of widths) {
        if (targetW < 1) continue;
        const scale = targetW / img.naturalWidth;
        const targetH = Math.max(1, Math.round(img.naturalHeight * scale));
        canvasEl.width = targetW;
        canvasEl.height = targetH;
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const data = ctx.getImageData(0, 0, targetW, targetH);
        const code = window.jsQR(data.data, targetW, targetH, {
          inversionAttempts: "attemptBoth",
        });
        if (code && code.data) {
          return code.data;
        }
      }
    }
    return null;
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (scanTimerId) {
      clearTimeout(scanTimerId);
      scanTimerId = null;
    }
    return;
  }
  if (mediaStream && !scanTimerId && !isScanningFrame && activeTab === "scanner") {
    if (videoEl.paused) {
      videoEl.play().catch(() => {});
    }
    scanLoop();
  }
});

scanPhotoBtn.addEventListener("click", () => {
  qrFileInput.value = "";
  qrFileInput.click();
});

qrFileInput.addEventListener("change", async () => {
  const file = qrFileInput.files && qrFileInput.files[0];
  if (!file) return;
  hideAlert();
  setScannerPill("Reading QR Image...", "warning");
  try {
    const token = await decodeImageFile(file);
    if (!token) {
      setScannerPill("No QR Found", "invalid");
      showAlert(
        "Could not detect a QR code in that photo. Try moving closer or enter the token manually.",
        "warning"
      );
      return;
    }
    qrInput.value = token.trim();
    const gameId = Number(gameSelect.value);
    await verifyParticipant(token.trim(), gameId);
  } catch (err) {
    setScannerPill("Read Error", "invalid");
    showAlert(err?.message || "Unable to read QR image.", "error");
  }
});

window.addEventListener("pagehide", stopScanner);

async function refreshActiveTab(notifyOnDone = false) {
  await loadVolunteerProfile(false);
  if (activeTab === "history") {
    await loadVolunteerHistory(notifyOnDone);
  } else if (notifyOnDone) {
    showToast("Volunteer desk synced.", "success");
  }
}

async function bootstrap() {
  const user = await requireAuthPage(["volunteer"]);
  if (!user) return;

  volunteerNameBadge.textContent = user.full_name || "VOLUNTEER";

  const shell = initShell({
    subtitle: "VOLUNTEER // DESK",
    activePage: "volunteer",
    activePath: "/volunteer",
    onRefresh: () => refreshActiveTab(true),
  });

  if (shell && typeof shell.getAuditState === "function") {
    applyAuditFreezeState(shell.getAuditState().read_only_freeze);
  }

  switchTab("scanner");
  await loadVolunteerProfile(false);
}

bootstrap();
