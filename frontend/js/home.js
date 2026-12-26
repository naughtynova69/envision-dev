import {
  apiFetch,
  escapeHtml,
  formatTimestamp,
  getToken,
  requireAuthPage,
} from "./api.js";
import { initShell, showToast } from "./nav.js";

let latestSnapshot = null;
let velocityMetric = "points"; // "points" | "count"
let eventSource = null;
let fallbackPollTimerId = null;
let isServerlessPolling = false;
let isUnloading = false;

const errorBox = document.getElementById("home-error");
const sseStatusPill = document.getElementById("sse-status-pill");
const lastUpdatedEl = document.getElementById("last-updated-text");
const winnerBanner = document.getElementById("winner-banner");
const winnerTitle = document.getElementById("winner-title");
const winnerSubtitle = document.getElementById("winner-subtitle");
const winnerScore = document.getElementById("winner-score");

const leaderboardContainer = document.getElementById("leaderboard-chart-container");
const leaderboardReadout = document.getElementById("leaderboard-readout");
const leaderboardTableBody = document.getElementById("leaderboard-table-tbody");

const velocityContainer = document.getElementById("velocity-chart-container");
const velocityReadout = document.getElementById("velocity-readout");
const velocityTableBody = document.getElementById("velocity-table-tbody");
const velocityLegendLabel = document.getElementById("velocity-legend-label");
const velPointsBtn = document.getElementById("vel-metric-points");
const velCountBtn = document.getElementById("vel-metric-count");

const turnoutContainer = document.getElementById("turnout-chart-container");
const turnoutReadout = document.getElementById("turnout-readout");
const turnoutTableBody = document.getElementById("turnout-table-tbody");

function setSseStatus(label, variant) {
  sseStatusPill.textContent = label;
  sseStatusPill.className = `pill pill-${variant}`;
}

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.classList.remove("hidden");
}

function hideError() {
  errorBox.classList.add("hidden");
}

function truncateLabel(text, maxLen = 18) {
  const s = String(text || "");
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function formatBucketLabel(isoBucket) {
  const dt = new Date(isoBucket);
  if (Number.isNaN(dt.getTime())) return String(isoBucket || "");
  return dt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function renderKpis(snapshot) {
  const kpis = snapshot.summary_kpis || {};
  document.getElementById("kpi-colleges").textContent = Number(kpis.total_participating_colleges || 0).toLocaleString();
  document.getElementById("kpi-students").textContent = Number(kpis.total_registered_students || 0).toLocaleString();
  document.getElementById("kpi-games").textContent = Number(kpis.total_games || 0).toLocaleString();
  document.getElementById("kpi-participations").textContent = Number(kpis.total_participation_records || 0).toLocaleString();
  document.getElementById("kpi-points").textContent = Number(kpis.total_points_distributed || 0).toLocaleString();
  document.getElementById("kpi-subscribers").textContent = Number(kpis.active_subscribers || 0).toLocaleString();
  lastUpdatedEl.textContent = formatTimestamp(snapshot.generated_at);
}

function renderWinnerBanner(winnerStatus) {
  const w = winnerStatus || {};
  winnerBanner.classList.remove("is-tie", "is-empty");

  if (w.status === "winner_declared" && w.winning_college) {
    const c = w.winning_college;
    winnerTitle.textContent = `${c.college_name} (${c.college_code}) — Rank #${c.rank}`;
    winnerSubtitle.textContent = `${c.total_participating_students} participating students across ${c.total_game_participations} validated game entries.`;
    winnerScore.textContent = `${Number(w.highest_points || 0).toLocaleString()} PTS`;
    return;
  }

  if (w.status === "tie") {
    winnerBanner.classList.add("is-tie");
    const names = (w.tied_colleges || []).map((c) => `${c.college_name} (${c.college_code})`).join(" vs ");
    winnerTitle.textContent = `Tie at #1: ${names || "Multiple Colleges"}`;
    winnerSubtitle.textContent = `${w.message || "Colleges are tied."} ${w.tie_breaking_rule || ""}`.trim();
    winnerScore.textContent = `${Number(w.highest_points || 0).toLocaleString()} PTS`;
    return;
  }

  winnerBanner.classList.add("is-empty");
  winnerTitle.textContent = "No College Points Recorded Yet";
  winnerSubtitle.textContent = w.message || "Points appear here live as volunteers verify student QR passes.";
  winnerScore.textContent = "0 PTS";
}

function renderLeaderboardChart(colleges) {
  const list = Array.isArray(colleges) ? colleges : [];
  if (list.length === 0) {
    leaderboardContainer.innerHTML = '<div class="chart-empty">No colleges registered yet.</div>';
    leaderboardTableBody.innerHTML = '<tr><td colspan="6" class="muted">No colleges registered.</td></tr>';
    return;
  }

  leaderboardTableBody.innerHTML = list
    .map(
      (c) => `
      <tr>
        <td><strong>#${Number(c.rank)}</strong></td>
        <td>${escapeHtml(c.college_name)}</td>
        <td><code>${escapeHtml(c.college_code)}</code></td>
        <td><strong>${Number(c.total_points).toLocaleString()}</strong></td>
        <td>${Number(c.total_participating_students).toLocaleString()}</td>
        <td>${Number(c.total_game_participations).toLocaleString()}</td>
      </tr>
    `
    )
    .join("");

  const maxPoints = Math.max(10, ...list.map((c) => Number(c.total_points || 0)));
  const topScore = Math.max(0, ...list.map((c) => Number(c.total_points || 0)));

  const svgWidth = 760;
  const labelX = 186;
  const barMaxW = 450;
  const rowH = 38;
  const topPad = 18;
  const bottomPad = 24;
  const svgHeight = topPad + list.length * rowH + bottomPad;

  const gridTicks = 4;
  const gridLines = Array.from({ length: gridTicks + 1 }, (_, idx) => {
    const ratio = idx / gridTicks;
    const x = labelX + ratio * barMaxW;
    const tickVal = Math.round(maxPoints * ratio);
    return `
      <line x1="${x.toFixed(1)}" y1="${topPad - 6}" x2="${x.toFixed(1)}" y2="${svgHeight - bottomPad}" stroke="#302F2C" stroke-dasharray="3 3" />
      <text x="${x.toFixed(1)}" y="${svgHeight - 6}" fill="#A6A49A" font-family="Fira Code, monospace" font-size="11" text-anchor="middle">${tickVal}</text>
    `;
  }).join("");

  const bars = list
    .map((c, idx) => {
      const pts = Number(c.total_points || 0);
      const isLeader = topScore > 0 && pts === topScore;
      const y = topPad + idx * rowH;
      const barW = pts > 0 ? Math.max(8, (pts / maxPoints) * barMaxW) : 2;
      const barColor = isLeader ? "#E3FF05" : "#ECE5D1";
      const rankPrefix = isLeader ? `#${c.rank} [LEAD]` : `#${c.rank}`;
      const labelText = `${rankPrefix} ${truncateLabel(c.college_code || c.college_name, 14)}`;
      const aria = `Rank ${c.rank}, ${c.college_name}, ${pts} points, ${c.total_participating_students} students, ${c.total_game_participations} participations`;

      return `
        <g
          class="chart-bar-group"
          role="listitem"
          tabindex="0"
          data-chart="leaderboard"
          data-index="${idx}"
          aria-label="${escapeHtml(aria)}"
        >
          <text x="${labelX - 10}" y="${y + 18}" fill="${isLeader ? "#E3FF05" : "#ECE5D1"}" font-family="Fira Code, monospace" font-size="12" font-weight="${isLeader ? "700" : "500"}" text-anchor="end">${escapeHtml(labelText)}</text>
          <rect x="${labelX}" y="${y + 4}" width="${barMaxW}" height="22" fill="#1C1A19" stroke="#302F2C" />
          <rect x="${labelX}" y="${y + 4}" width="${barW.toFixed(1)}" height="22" fill="${barColor}" />
          <text x="${(labelX + barMaxW + 10).toFixed(1)}" y="${y + 19}" fill="${isLeader ? "#E3FF05" : "#ECE5D1"}" font-family="Fira Code, monospace" font-size="12" font-weight="700">${pts} pts</text>
        </g>
      `;
    })
    .join("");

  leaderboardContainer.innerHTML = `
    <svg
      class="chart-svg"
      viewBox="0 0 ${svgWidth} ${svgHeight}"
      role="list"
      aria-label="College leaderboard horizontal bar chart"
    >
      ${gridLines}
      ${bars}
    </svg>
  `;
}

function renderVelocityChart(velocity) {
  const list = Array.isArray(velocity) ? velocity : [];
  if (list.length === 0) {
    velocityContainer.innerHTML = '<div class="chart-empty">No timestamped participation buckets yet.</div>';
    velocityTableBody.innerHTML = '<tr><td colspan="3" class="muted">No velocity buckets recorded yet.</td></tr>';
    return;
  }

  velocityTableBody.innerHTML = list
    .map(
      (v) => `
      <tr>
        <td>${escapeHtml(formatBucketLabel(v.bucket))}</td>
        <td>${Number(v.count).toLocaleString()}</td>
        <td><strong>${Number(v.points).toLocaleString()}</strong></td>
      </tr>
    `
    )
    .join("");

  const isPoints = velocityMetric === "points";
  velocityLegendLabel.textContent = isPoints
    ? "Points Awarded per 5-Minute Bucket"
    : "Participation Entries per 5-Minute Bucket";

  const values = list.map((v) => Number(isPoints ? v.points : v.count) || 0);
  const maxVal = Math.max(5, ...values);

  const svgWidth = 560;
  const svgHeight = 230;
  const padLeft = 44;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 34;
  const plotW = svgWidth - padLeft - padRight;
  const plotH = svgHeight - padTop - padBottom;

  const yTicks = 3;
  const grid = Array.from({ length: yTicks + 1 }, (_, idx) => {
    const ratio = idx / yTicks;
    const y = padTop + plotH - ratio * plotH;
    const val = Math.round(maxVal * ratio);
    return `
      <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${svgWidth - padRight}" y2="${y.toFixed(1)}" stroke="#302F2C" stroke-dasharray="3 3" />
      <text x="${padLeft - 8}" y="${(y + 4).toFixed(1)}" fill="#A6A49A" font-family="Fira Code, monospace" font-size="11" text-anchor="end">${val}</text>
    `;
  }).join("");

  const points = list.map((v, idx) => {
    const x =
      list.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (list.length - 1)) * plotW;
    const val = Number(isPoints ? v.points : v.count) || 0;
    const y = padTop + plotH - (val / maxVal) * plotH;
    return { x, y, val, item: v, idx };
  });

  const polylineStr = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const baselineY = padTop + plotH;
  const areaStr =
    points.length > 1
      ? `${points[0].x.toFixed(1)},${baselineY} ${polylineStr} ${points[points.length - 1].x.toFixed(1)},${baselineY}`
      : "";

  const labelStride = Math.max(1, Math.ceil(points.length / 5));
  const xLabels = points
    .filter((_, idx) => idx === 0 || idx === points.length - 1 || idx % labelStride === 0)
    .map(
      (p) =>
        `<text x="${p.x.toFixed(1)}" y="${svgHeight - 8}" fill="#A6A49A" font-family="Fira Code, monospace" font-size="10" text-anchor="middle">${escapeHtml(formatBucketLabel(p.item.bucket))}</text>`
    )
    .join("");

  const nodes = points
    .map((p) => {
      const timeLabel = formatBucketLabel(p.item.bucket);
      const aria = `${timeLabel}: ${p.item.count} entries, ${p.item.points} points`;
      return `
        <g
          class="chart-bar-group"
          role="listitem"
          tabindex="0"
          data-chart="velocity"
          data-index="${p.idx}"
          aria-label="${escapeHtml(aria)}"
        >
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="12" fill="transparent" />
          <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="#E3FF05" stroke="#0E0E0D" stroke-width="1.5" />
        </g>
      `;
    })
    .join("");

  velocityContainer.innerHTML = `
    <svg
      class="chart-svg"
      viewBox="0 0 ${svgWidth} ${svgHeight}"
      role="list"
      aria-label="Participation velocity line chart"
    >
      ${grid}
      ${areaStr ? `<polygon points="${areaStr}" fill="rgba(227, 255, 5, 0.12)" />` : ""}
      ${points.length > 1 ? `<polyline points="${polylineStr}" fill="none" stroke="#E3FF05" stroke-width="2.5" />` : ""}
      ${xLabels}
      ${nodes}
    </svg>
  `;
}

function renderTurnoutChart(turnout, statusBreakdown) {
  const sb = statusBreakdown || {};
  document.getElementById("sb-valid").textContent = Number(sb.valid_count || 0).toLocaleString();
  document.getElementById("sb-reversed").textContent = Number(sb.reversed_count || 0).toLocaleString();
  document.getElementById("sb-winners").textContent = Number(sb.winner_count || 0).toLocaleString();
  document.getElementById("sb-participants").textContent = Number(sb.participant_count || 0).toLocaleString();

  const list = Array.isArray(turnout) ? turnout : [];
  if (list.length === 0) {
    turnoutContainer.innerHTML = '<div class="chart-empty">No games configured yet.</div>';
    turnoutTableBody.innerHTML = '<tr><td colspan="4" class="muted">No games found.</td></tr>';
    return;
  }

  turnoutTableBody.innerHTML = list
    .map(
      (g) => `
      <tr>
        <td>${escapeHtml(g.game_name)}</td>
        <td>${Number(g.winner_count).toLocaleString()}</td>
        <td>${Number(g.participant_count).toLocaleString()}</td>
        <td><strong>${Number(g.total_count).toLocaleString()}</strong></td>
      </tr>
    `
    )
    .join("");

  const maxTotal = Math.max(4, ...list.map((g) => Number(g.total_count || 0)));
  const svgWidth = 560;
  const labelX = 148;
  const barMaxW = 330;
  const rowH = 34;
  const topPad = 14;
  const bottomPad = 20;
  const svgHeight = topPad + list.length * rowH + bottomPad;

  const bars = list
    .map((g, idx) => {
      const winners = Number(g.winner_count || 0);
      const participants = Number(g.participant_count || 0);
      const total = Number(g.total_count || 0);
      const y = topPad + idx * rowH;

      let winW = winners > 0 ? Math.max(6, (winners / maxTotal) * barMaxW) : 0;
      let partW = participants > 0 ? Math.max(6, (participants / maxTotal) * barMaxW) : 0;
      if (winW + partW > barMaxW) {
        const scale = barMaxW / (winW + partW);
        winW *= scale;
        partW *= scale;
      }
      const aria = `${g.game_name}: ${winners} winners, ${participants} participants, ${total} total`;

      return `
        <g
          class="chart-bar-group"
          role="listitem"
          tabindex="0"
          data-chart="turnout"
          data-index="${idx}"
          aria-label="${escapeHtml(aria)}"
        >
          <text x="${labelX - 8}" y="${y + 16}" fill="#ECE5D1" font-family="Fira Code, monospace" font-size="11" text-anchor="end">${escapeHtml(truncateLabel(g.game_name, 16))}</text>
          <rect x="${labelX}" y="${y + 4}" width="${barMaxW}" height="18" fill="#1C1A19" stroke="#302F2C" />
          ${winW > 0 ? `<rect x="${labelX}" y="${y + 4}" width="${winW.toFixed(1)}" height="18" fill="#E3FF05" />` : ""}
          ${partW > 0 ? `<rect x="${(labelX + winW).toFixed(1)}" y="${y + 4}" width="${partW.toFixed(1)}" height="18" fill="#ECE5D1" />` : ""}
          <text x="${(labelX + barMaxW + 8).toFixed(1)}" y="${y + 17}" fill="#ECE5D1" font-family="Fira Code, monospace" font-size="11" font-weight="700">${total}</text>
        </g>
      `;
    })
    .join("");

  turnoutContainer.innerHTML = `
    <svg
      class="chart-svg"
      viewBox="0 0 ${svgWidth} ${svgHeight}"
      role="list"
      aria-label="Game turnout stacked bar chart"
    >
      ${bars}
    </svg>
  `;
}

function renderSnapshot(snapshot) {
  if (!snapshot) return;
  latestSnapshot = snapshot;
  hideError();
  renderKpis(snapshot);
  renderWinnerBanner(snapshot.winner_status);
  renderLeaderboardChart(snapshot.college_leaderboard);
  renderVelocityChart(snapshot.participation_velocity);
  renderTurnoutChart(snapshot.game_turnout, snapshot.status_breakdown);
}

function handleChartInteraction(event) {
  const group = event.target.closest("[data-chart]");
  if (!group || !latestSnapshot) return;
  const chart = group.getAttribute("data-chart");
  const idx = Number(group.getAttribute("data-index"));

  if (chart === "leaderboard") {
    const item = latestSnapshot.college_leaderboard?.[idx];
    if (item) {
      leaderboardReadout.textContent = `#${item.rank} ${item.college_name} (${item.college_code}) — ${item.total_points} pts | ${item.total_participating_students} students | ${item.total_game_participations} participations`;
    }
  } else if (chart === "velocity") {
    const item = latestSnapshot.participation_velocity?.[idx];
    if (item) {
      velocityReadout.textContent = `${formatBucketLabel(item.bucket)} — ${item.count} participations (+${item.points} pts)`;
    }
  } else if (chart === "turnout") {
    const item = latestSnapshot.game_turnout?.[idx];
    if (item) {
      turnoutReadout.textContent = `${item.game_name} — ${item.winner_count} winners, ${item.participant_count} participants (${item.total_count} total)`;
    }
  }
}

[leaderboardContainer, velocityContainer, turnoutContainer].forEach((container) => {
  container.addEventListener("mouseover", handleChartInteraction);
  container.addEventListener("focusin", handleChartInteraction);
  container.addEventListener("click", handleChartInteraction);
});

velPointsBtn.addEventListener("click", () => {
  velocityMetric = "points";
  velPointsBtn.className = "btn btn-primary btn-sm";
  velPointsBtn.setAttribute("aria-pressed", "true");
  velCountBtn.className = "btn btn-secondary btn-sm";
  velCountBtn.setAttribute("aria-pressed", "false");
  if (latestSnapshot) renderVelocityChart(latestSnapshot.participation_velocity);
});

velCountBtn.addEventListener("click", () => {
  velocityMetric = "count";
  velCountBtn.className = "btn btn-primary btn-sm";
  velCountBtn.setAttribute("aria-pressed", "true");
  velPointsBtn.className = "btn btn-secondary btn-sm";
  velPointsBtn.setAttribute("aria-pressed", "false");
  if (latestSnapshot) renderVelocityChart(latestSnapshot.participation_velocity);
});

async function loadSnapshot(notifyToast = false) {
  try {
    const snapshot = await apiFetch("/api/live/graph-snapshot", { method: "GET" });
    renderSnapshot(snapshot);
    if (notifyToast) {
      showToast("Live Graph snapshot refreshed.", "success", 2500);
    }
  } catch (err) {
    showError(err?.toDisplayString ? err.toDisplayString() : err.message || "Failed to load Live Graph snapshot.");
  }
}

function stopSnapshotFallbackPolling() {
  if (fallbackPollTimerId) {
    clearInterval(fallbackPollTimerId);
    fallbackPollTimerId = null;
  }
}

function startSnapshotFallbackPolling() {
  if (isUnloading || fallbackPollTimerId) return;
  fallbackPollTimerId = setInterval(() => {
    if (!isUnloading) {
      loadSnapshot(false);
    }
  }, 10000);
}

function closeStream() {
  stopSnapshotFallbackPolling();
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
}

function connectLiveStream() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  const token = getToken();
  if (!token) return;

  if (typeof window.EventSource !== "function") {
    setSseStatus("SNAPSHOT MODE", "neutral");
    startSnapshotFallbackPolling();
    return;
  }

  const streamUrl = `/api/live/graph-stream?token=${encodeURIComponent(token)}`;
  const es = new EventSource(streamUrl, { withCredentials: true });
  eventSource = es;

  es.addEventListener("open", () => {
    if (isServerlessPolling) return;
    stopSnapshotFallbackPolling();
    setSseStatus("STREAM LIVE", "winner");
  });

  es.addEventListener("graph_update", (event) => {
    if (isServerlessPolling) return;
    stopSnapshotFallbackPolling();
    setSseStatus("STREAM LIVE", "winner");
    try {
      const payload = JSON.parse(event.data);
      renderSnapshot(payload);
    } catch (_) {
      // Ignore malformed SSE frame
    }
  });

  es.addEventListener("heartbeat", (event) => {
    if (isServerlessPolling) return;
    setSseStatus("STREAM LIVE", "winner");
    try {
      const data = JSON.parse(event.data);
      if (data?.ts) {
        lastUpdatedEl.textContent = formatTimestamp(data.ts);
      }
    } catch (_) {}
  });

  es.addEventListener("serverless_polling", () => {
    isServerlessPolling = true;
    closeStream();
    setSseStatus("LIVE POLLING", "winner");
    startSnapshotFallbackPolling();
  });

  es.addEventListener("error", () => {
    es.close();
    if (eventSource === es) {
      eventSource = null;
    }
    if (isUnloading || isServerlessPolling) return;
    setSseStatus("SNAPSHOT FALLBACK", "warning");
    startSnapshotFallbackPolling();
  });
}

window.addEventListener("pagehide", () => {
  isUnloading = true;
  closeStream();
});

async function bootstrap() {
  const user = await requireAuthPage(["admin", "volunteer", "student"]);
  if (!user) return;

  initShell({
    activePage: "home",
    subtitle: "HOME // LIVE GRAPH",
    activePath: "/home",
    onRefresh: () => loadSnapshot(true),
  });

  const [health] = await Promise.all([
    apiFetch("/api/health", { skipAuthRefresh: true }).catch(() => null),
    loadSnapshot(false),
  ]);

  if (health?.serverless_polling === true) {
    isServerlessPolling = true;
    setSseStatus("LIVE POLLING", "winner");
    startSnapshotFallbackPolling();
    return;
  }

  connectLiveStream();
}

bootstrap();
