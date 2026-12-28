import {
  apiFetch,
  escapeHtml,
  formatTimestamp,
  readSwrCache,
  requireAuthPage,
  writeSwrCache,
} from "./api.js";
import { initShell, showToast } from "./nav.js";
import { renderQRPassSVG } from "./qr.js";

const errorBox = document.getElementById("student-error");
const downloadQrBtn = document.getElementById("download-qr-btn");
const refreshQrBtn = document.getElementById("refresh-qr-btn");
const qrStatusPill = document.getElementById("qr-status-pill");
const qrCountdownPill = document.getElementById("qr-countdown-pill");
const qrCountdownText = document.getElementById("qr-countdown-text");
const qrSvgContainer = document.getElementById("qr-svg-container");
const qrTokenText = document.getElementById("qr-token-text");

let currentQrPass = null;
let refreshAfterSeconds = 30;
let secondsRemaining = 30;
let countdownTimerId = null;
let isRefreshingQr = false;
let qrErrorRetryCount = 0;

const QR_RETRY_BASE_S = 5;
const QR_RETRY_MAX_S = 40;

function showError(message) {
  errorBox.textContent = message;
  errorBox.classList.remove("hidden");
}

function hideError() {
  errorBox.textContent = "";
  errorBox.classList.add("hidden");
}

function setQrStatus(label, variant = "winner") {
  qrStatusPill.textContent = label;
  qrStatusPill.className = `pill pill-${variant}`;
}

function updateCountdownUI() {
  const sec = Math.max(0, secondsRemaining);
  qrCountdownPill.textContent = `REFRESH IN ${sec}S`;
  if (currentQrPass?.expires_at) {
    qrCountdownText.textContent = `Auto-refreshes in ${sec}s • Window expires ${formatTimestamp(currentQrPass.expires_at)}`;
  } else {
    qrCountdownText.textContent = `Rotating pass auto-refreshes in ${sec}s`;
  }
}

function renderQrPass(qrData) {
  currentQrPass = qrData;
  qrErrorRetryCount = 0;
  refreshAfterSeconds = Math.max(5, Number(qrData.refresh_after_s || 30));
  const negativeJitter = Math.floor(Math.random() * 3); // 0-2s negative jitter
  secondsRemaining = Math.max(5, refreshAfterSeconds - negativeJitter);

  document.getElementById("student-name").textContent = qrData.student_name || "—";
  document.getElementById("college-name").textContent = qrData.college_name || "—";
  qrSvgContainer.innerHTML = renderQRPassSVG(qrData.qr_token, 220);
  qrTokenText.textContent = qrData.qr_token || "—";
  downloadQrBtn.disabled = !qrData.qr_token;

  setQrStatus("ROTATING LIVE", "winner");
  updateCountdownUI();
}

function getNextRetryDelaySeconds() {
  const baseDelay = Math.min(QR_RETRY_MAX_S, QR_RETRY_BASE_S * Math.pow(2, qrErrorRetryCount));
  qrErrorRetryCount += 1;
  const jitterFactor = 0.8 + Math.random() * 0.4; // +/-20% jitter
  return Math.min(QR_RETRY_MAX_S, Math.max(4, Math.round(baseDelay * jitterFactor)));
}

async function refreshQrPass(manual = false) {
  if (isRefreshingQr) return;
  isRefreshingQr = true;
  if (manual) {
    refreshQrBtn.disabled = true;
    setQrStatus("REFRESHING...", "participated");
  }

  try {
    const qrData = await apiFetch("/api/students/me/qr");
    renderQrPass(qrData);
    hideError();
    if (manual) {
      showToast("Rotating QR pass refreshed.", "success");
    }
  } catch (err) {
    setQrStatus("RETRYING", "warning");
    showError(err?.toDisplayString ? err.toDisplayString() : err?.message || "Unable to refresh QR pass");
    secondsRemaining = getNextRetryDelaySeconds();
    updateCountdownUI();
  } finally {
    isRefreshingQr = false;
    refreshQrBtn.disabled = false;
  }
}

function startCountdownLoop() {
  if (countdownTimerId) {
    clearInterval(countdownTimerId);
  }
  countdownTimerId = setInterval(() => {
    if (document.hidden) return;
    secondsRemaining -= 1;
    if (secondsRemaining <= 0) {
      secondsRemaining = 0;
      updateCountdownUI();
      refreshQrPass(false);
    } else {
      updateCountdownUI();
    }
  }, 1000);
}

function renderHistory(meData, historyData) {
  const participations = Array.isArray(historyData?.participations) ? historyData.participations : [];
  const validItems = participations.filter((item) => Boolean(item.is_valid));
  const winsCount = validItems.filter((item) => String(item.result).toLowerCase() === "winner").length;
  const totalPoints = Number(
    meData?.total_points !== undefined ? meData.total_points : historyData?.total_points || 0
  );

  document.getElementById("student-email").textContent = meData?.email || "—";
  document.getElementById("student-cc-code").textContent = meData?.cc_code || "—";
  document.getElementById("student-points").textContent = String(totalPoints);

  document.getElementById("kpi-total-points").textContent = totalPoints.toLocaleString();
  document.getElementById("kpi-valid-count").textContent = validItems.length.toLocaleString();
  document.getElementById("kpi-wins-count").textContent = winsCount.toLocaleString();
  document.getElementById("kpi-cc-code").textContent = meData?.cc_code || "—";
  document.getElementById("history-count-pill").textContent = `${participations.length} RECORDS`;

  const tbody = document.getElementById("participation-tbody");
  if (participations.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">No game participations recorded yet.</td></tr>';
    return;
  }

  tbody.innerHTML = participations
    .map((item) => {
      const normalizedResult = String(item.result || "").toLowerCase();
      const isWinner = normalizedResult === "winner";
      const resultPillClass = isWinner ? "pill-winner" : "pill-participated";
      const resultLabel = isWinner ? "Winner" : "Participant";
      const statusPill = item.is_valid
        ? '<span class="pill pill-winner">Valid</span>'
        : '<span class="pill pill-invalid">Reversed</span>';

      return `
        <tr>
          <td><strong>${escapeHtml(item.game_name)}</strong></td>
          <td><span class="pill ${resultPillClass}">${escapeHtml(resultLabel)}</span></td>
          <td class="tabular-nums"><strong>${Number(item.points_earned)}</strong></td>
          <td>${statusPill}</td>
          <td class="mono">${escapeHtml(formatTimestamp(item.created_at))}</td>
        </tr>
      `;
    })
    .join("");
}

async function loadStudentDashboard(notifyOnDone = false) {
  hideError();
  try {
    const [meData, qrData, historyData] = await Promise.all([
      apiFetch("/api/students/me"),
      apiFetch("/api/students/me/qr"),
      apiFetch("/api/students/me/participation"),
    ]);

    renderQrPass(qrData);
    renderHistory(meData, historyData);
    writeSwrCache("envision_swr_student_dash", { meData, historyData });
    if (notifyOnDone) {
      showToast("Student pass & points synced.", "success");
    }
  } catch (err) {
    showError(err?.toDisplayString ? err.toDisplayString() : err?.message || "Unable to load student dashboard");
  }
}

function downloadQRPassAsPNG() {
  if (!currentQrPass?.qr_token) return;
  const svgEl = qrSvgContainer.querySelector("svg");
  if (!svgEl) return;

  const svgData = new XMLSerializer().serializeToString(svgEl);
  const svgBlob = new Blob([svgData], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  const img = new Image();
  img.onload = () => {
    const width = 640;
    const height = 740;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = "#0e0e0d";
    ctx.font = "700 24px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("ENVISION ROTATING EVENT PASS", width / 2, 48);

    ctx.drawImage(img, 70, 72, 500, 500);

    ctx.fillStyle = "#0e0e0d";
    ctx.font = "700 14px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(currentQrPass.qr_token, width / 2, 616);

    ctx.fillStyle = "#475569";
    ctx.font = "500 18px -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    ctx.fillText(`${currentQrPass.student_name} — ${currentQrPass.college_name}`, width / 2, 654);

    ctx.font = "500 14px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText("Short-lived rotating HMAC pass", width / 2, 690);

    URL.revokeObjectURL(url);

    const link = document.createElement("a");
    link.download = `envision-qr-pass-${Date.now()}.png`;
    link.href = canvas.toDataURL("image/png");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    showToast("Failed to export QR PNG.", "error");
  };
  img.src = url;
}

refreshQrBtn.addEventListener("click", () => refreshQrPass(true));
downloadQrBtn.addEventListener("click", downloadQRPassAsPNG);

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && currentQrPass?.expires_at) {
    const expMs = Date.parse(currentQrPass.expires_at);
    if (!Number.isNaN(expMs) && Date.now() >= expMs - 3000) {
      refreshQrPass(false);
    }
  }
});

window.addEventListener("pagehide", () => {
  if (countdownTimerId) {
    clearInterval(countdownTimerId);
    countdownTimerId = null;
  }
});

async function bootstrap() {
  const user = await requireAuthPage(["student"]);
  if (!user) return;

  initShell({
    subtitle: "STUDENT // QR PASS",
    activePage: "student",
    activePath: "/student",
    onRefresh: () => loadStudentDashboard(true),
  });

  const cachedDash = readSwrCache("envision_swr_student_dash", 60_000);
  if (cachedDash && cachedDash.meData && cachedDash.historyData) {
    renderHistory(cachedDash.meData, cachedDash.historyData);
  }

  await loadStudentDashboard(false);
  startCountdownLoop();
}

bootstrap();
