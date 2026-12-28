import {
  apiFetch,
  escapeHtml,
  formatTimestamp,
  getCurrentUserMeta,
  getToken,
  requireAuthPage,
  saveSession,
} from "./api.js";
import { initAppShell, showToast } from "./nav.js";

const state = {
  colleges: [],
  games: [],
  ccCodes: [],
  users: [],
  participations: [],
  participationsById: new Map(),
  usersById: new Map(),
  editingGameId: null,
  appShell: null,
  participationsQuery: {
    page: 1,
    pageSize: 50,
    collegeId: "",
    gameId: "",
    status: "",
    search: "",
    total: 0,
  },
  auditQuery: {
    limit: 50,
    currentCursor: null,
    cursorHistory: [],
    nextCursor: null,
    action: "",
    actorId: "",
  },
  lastSnapshotMeta: {
    totalRecords: null,
    totalPoints: null,
  },
  eventSource: null,
  sseReconnectTimer: null,
  sseReconnectPaused: false,
  sseRetryAttempt: 0,
  fallbackPollTimer: null,
  isPollingActive: false,
  isServerlessPolling: false,
  pollIntervalMs: 10000,
  isUnloading: false,
  lastCreatedSummaryText: "",
  lastFocusedElement: null,
};

// ---------------------------------------------------------------------------
// Error Formatting & UI Helpers
// ---------------------------------------------------------------------------
function formatError(err, fallback = "Request failed") {
  if (err && typeof err.toDisplayString === "function") {
    return err.toDisplayString();
  }
  return err?.message || fallback;
}

function formatShortTime(isoStr) {
  if (!isoStr) return "--";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return String(isoStr);
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function showGlobalError(message) {
  const box = document.getElementById("admin-error");
  if (!box) return;
  box.textContent = message;
  box.classList.remove("hidden");
}

function clearGlobalError() {
  const box = document.getElementById("admin-error");
  if (!box) return;
  box.classList.add("hidden");
  box.textContent = "";
}

function showInlineAlert(el, message, variant = "success") {
  if (!el) return;
  el.className = `alert alert-${variant}`;
  el.textContent = message;
  el.classList.remove("hidden");
}

function hideInlineAlert(el) {
  if (!el) return;
  el.classList.add("hidden");
  el.textContent = "";
}

// ---------------------------------------------------------------------------
// Modal Accessibility Controller
// ---------------------------------------------------------------------------
function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  state.lastFocusedElement = document.activeElement;
  modal.classList.remove("hidden");
  const firstInput = modal.querySelector(
    "input:not([type='hidden']), select, textarea, button:not(.modal-close)",
  );
  if (firstInput && typeof firstInput.focus === "function") {
    firstInput.focus();
  }
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (!modal) return;
  modal.classList.add("hidden");
  if (state.lastFocusedElement && typeof state.lastFocusedElement.focus === "function") {
    state.lastFocusedElement.focus();
  }
}

function closeAllModals() {
  document.querySelectorAll(".admin-modal-backdrop:not(.hidden)").forEach((el) => {
    el.classList.add("hidden");
  });
  if (state.lastFocusedElement && typeof state.lastFocusedElement.focus === "function") {
    state.lastFocusedElement.focus();
  }
}

// ---------------------------------------------------------------------------
// 00 & 01 // Live Graph Snapshot + SSE Streaming + Crisp SVG Charts
// ---------------------------------------------------------------------------
function setStreamStatus(label, variant) {
  const pill = document.getElementById("live-stream-pill");
  if (!pill) return;
  pill.className = `pill pill-${variant}`;
  pill.textContent = label;
}

function renderWinnerStatus(winnerStatus) {
  const banner = document.getElementById("winner-banner");
  const pill = document.getElementById("leader-highlight-pill");
  if (!winnerStatus) return;

  if (banner) {
    banner.classList.remove("hidden", "alert-success", "alert-warning");
    if (winnerStatus.status === "tie") {
      banner.classList.add("alert-warning");
      banner.innerHTML =
        `<div><strong>TIE DETECTED (${Number(winnerStatus.highest_points || 0)} pts):</strong> ${escapeHtml(winnerStatus.message)}` +
        `<br><small>${escapeHtml(winnerStatus.tie_breaking_rule)}</small></div>`;
    } else if (winnerStatus.status === "winner_declared" && winnerStatus.winning_college) {
      banner.classList.add("alert-success");
      banner.innerHTML =
        `<div><strong>LEADING COLLEGE:</strong> ${escapeHtml(winnerStatus.winning_college.college_name)} ` +
        `(${escapeHtml(winnerStatus.winning_college.college_code)}) — ${Number(winnerStatus.highest_points || 0)} points</div>`;
    } else {
      banner.classList.add("alert-warning");
      banner.textContent = winnerStatus.message || "No valid college scores recorded yet.";
    }
  }

  if (pill) {
    if (winnerStatus.status === "winner_declared" && winnerStatus.winning_college) {
      pill.className = "pill pill-winner";
      pill.textContent = `#1 ${winnerStatus.winning_college.college_code} (${winnerStatus.highest_points} PTS)`;
    } else if (winnerStatus.status === "tie") {
      pill.className = "pill pill-warning";
      pill.textContent = `TIE @ ${winnerStatus.highest_points} PTS`;
    } else {
      pill.className = "pill pill-neutral";
      pill.textContent = "NO SCORES YET";
    }
  }
}

function renderCollegeLeaderboardSVG(colleges, winnerStatus) {
  const container = document.getElementById("college-bar-chart");
  if (!container) return;

  if (!colleges || colleges.length === 0) {
    container.innerHTML = '<p class="muted">No colleges registered yet.</p>';
    return;
  }

  const maxDisplay = colleges.slice(0, 12);
  const maxPoints = Math.max(1, ...maxDisplay.map((c) => Number(c.total_points) || 0));
  const highestPoints = Number(winnerStatus?.highest_points || 0);
  const rowHeight = 36;
  const topPad = 14;
  const leftLabelWidth = 175;
  const rightValueWidth = 96;
  const width = 620;
  const barTrackWidth = width - leftLabelWidth - rightValueWidth - 16;
  const height = topPad + maxDisplay.length * rowHeight + 12;

  const barsSvg = maxDisplay
    .map((c, idx) => {
      const y = topPad + idx * rowHeight;
      const pts = Number(c.total_points) || 0;
      const isLeader = highestPoints > 0 && pts === highestPoints;
      const barW = pts > 0 ? Math.max(6, Math.round((pts / maxPoints) * barTrackWidth)) : 0;
      const barFill = isLeader ? "#E3FF05" : "#ECE5D1";
      const labelColor = isLeader ? "#E3FF05" : "#ECE5D1";
      const rawLabel = `#${c.rank} ${c.college_name}`;
      const shortLabel = rawLabel.length > 22 ? `${rawLabel.slice(0, 20)}..` : rawLabel;
      const tag = isLeader ? (winnerStatus?.is_tie ? "TIE" : "LEAD") : "";

      return `
        <g>
          <title>${escapeHtml(c.college_name)} (${escapeHtml(c.college_code)}): ${pts} pts, ${Number(c.total_participating_students) || 0} students, ${Number(c.total_game_participations) || 0} participations</title>
          <text x="8" y="${y + 18}" fill="${labelColor}" font-size="11" font-weight="${isLeader ? "700" : "500"}">${escapeHtml(shortLabel)}</text>
          <rect x="${leftLabelWidth}" y="${y + 5}" width="${barTrackWidth}" height="18" fill="#141211" stroke="#302F2C" stroke-width="1"></rect>
          ${barW > 0 ? `<rect x="${leftLabelWidth}" y="${y + 5}" width="${barW}" height="18" fill="${barFill}"></rect>` : ""}
          <text x="${leftLabelWidth + barTrackWidth + 10}" y="${y + 18}" fill="${labelColor}" font-size="11" font-weight="700">${pts} pts${tag ? ` [${tag}]` : ""}</text>
        </g>
      `;
    })
    .join("");

  container.innerHTML = `
    <svg class="svg-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Horizontal bar chart of college standings">
      ${barsSvg}
    </svg>
  `;
}

function renderVelocitySVG(velocityPoints) {
  const container = document.getElementById("velocity-bar-chart");
  const totalLabel = document.getElementById("velocity-total-label");
  if (!container) return;

  const points = Array.isArray(velocityPoints) ? velocityPoints : [];
  const totalEvents = points.reduce((acc, p) => acc + (Number(p.count) || 0), 0);
  if (totalLabel) {
    totalLabel.textContent = `${totalEvents} events (${points.length} buckets)`;
  }

  if (points.length === 0) {
    container.innerHTML = '<p class="muted">No participation velocity events recorded yet.</p>';
    return;
  }

  const recent = points.slice(-16);
  const maxCount = Math.max(1, ...recent.map((p) => Number(p.count) || 0));
  const width = 460;
  const height = 220;
  const padLeft = 34;
  const padRight = 12;
  const padTop = 18;
  const padBottom = 38;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const slotW = plotW / recent.length;
  const barW = Math.max(8, Math.min(26, Math.floor(slotW * 0.68)));

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = Math.round(padTop + plotH * (1 - ratio));
      const tickVal = Math.round(maxCount * ratio);
      return `
        <line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" stroke="#302F2C" stroke-dasharray="3 3"></line>
        <text x="${padLeft - 6}" y="${y + 4}" text-anchor="end" fill="#A6A49A" font-size="10">${tickVal}</text>
      `;
    })
    .join("");

  const bars = recent
    .map((p, idx) => {
      const count = Number(p.count) || 0;
      const pts = Number(p.points) || 0;
      const barH = Math.max(2, Math.round((count / maxCount) * plotH));
      const x = Math.round(padLeft + idx * slotW + (slotW - barW) / 2);
      const y = padTop + plotH - barH;
      const showLabel = recent.length <= 8 || idx % 2 === 0 || idx === recent.length - 1;
      const timeLabel = formatShortTime(p.bucket);
      return `
        <g>
          <title>${escapeHtml(p.bucket)}: ${count} participations (${pts} pts)</title>
          <rect x="${x}" y="${y}" width="${barW}" height="${barH}" fill="#E3FF05"></rect>
          ${count > 0 ? `<text x="${x + barW / 2}" y="${Math.max(12, y - 4)}" text-anchor="middle" fill="#ECE5D1" font-size="9">${count}</text>` : ""}
          ${showLabel ? `<text x="${x + barW / 2}" y="${height - 14}" text-anchor="middle" fill="#A6A49A" font-size="9">${escapeHtml(timeLabel)}</text>` : ""}
        </g>
      `;
    })
    .join("");

  container.innerHTML = `
    <svg class="svg-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Bar chart of participation velocity over 5-minute buckets">
      ${gridLines}
      ${bars}
    </svg>
  `;
}

function renderGameTurnoutSVG(gameTurnout) {
  const container = document.getElementById("game-turnout-chart");
  if (!container) return;

  const games = Array.isArray(gameTurnout) ? gameTurnout : [];
  if (games.length === 0) {
    container.innerHTML = '<p class="muted">No game turnout records yet.</p>';
    return;
  }

  const maxTotal = Math.max(1, ...games.map((g) => Number(g.total_count) || 0));
  const width = 920;
  const rowH = 30;
  const padTop = 10;
  const labelW = 210;
  const valueW = 160;
  const trackW = width - labelW - valueW - 16;
  const height = padTop + games.length * rowH + 14;

  const rowsSvg = games
    .map((g, idx) => {
      const y = padTop + idx * rowH;
      const total = Number(g.total_count) || 0;
      const winners = Number(g.winner_count) || 0;
      const participants = Number(g.participant_count) || 0;
      const wW = total > 0 ? Math.round((winners / maxTotal) * trackW) : 0;
      const pW = total > 0 ? Math.round((participants / maxTotal) * trackW) : 0;
      const shortName = g.game_name.length > 26 ? `${g.game_name.slice(0, 24)}..` : g.game_name;
      return `
        <g>
          <title>${escapeHtml(g.game_name)}: ${total} total (${winners} winners, ${participants} participants)</title>
          <text x="8" y="${y + 17}" fill="#ECE5D1" font-size="11">${escapeHtml(shortName)}</text>
          <rect x="${labelW}" y="${y + 5}" width="${trackW}" height="16" fill="#141211" stroke="#302F2C" stroke-width="1"></rect>
          ${wW > 0 ? `<rect x="${labelW}" y="${y + 5}" width="${wW}" height="16" fill="#E3FF05"></rect>` : ""}
          ${pW > 0 ? `<rect x="${labelW + wW}" y="${y + 5}" width="${pW}" height="16" fill="#ECE5D1"></rect>` : ""}
          <text x="${labelW + trackW + 10}" y="${y + 17}" fill="#A6A49A" font-size="11">${total} (${winners}W / ${participants}P)</text>
        </g>
      `;
    })
    .join("");

  container.innerHTML = `
    <svg class="svg-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Horizontal stacked bar chart of game turnout">
      ${rowsSvg}
    </svg>
  `;
}

function renderCollegeLeaderboardTable(colleges) {
  const lbBody = document.getElementById("college-leaderboard-tbody");
  if (!lbBody) return;
  if (!colleges || colleges.length === 0) {
    lbBody.innerHTML = '<tr><td colspan="5" class="muted">No colleges registered.</td></tr>';
    return;
  }
  lbBody.innerHTML = colleges
    .map((c) => {
      const ccBadge = c.cc_code ? ` <span class="badge">${escapeHtml(c.cc_code)}</span>` : "";
      return `
        <tr>
          <td><strong>#${Number(c.rank)}</strong></td>
          <td>${escapeHtml(c.college_name)} <span class="muted">(${escapeHtml(c.college_code)})</span>${ccBadge}</td>
          <td><strong>${Number(c.total_points).toLocaleString()}</strong></td>
          <td>${Number(c.total_participating_students).toLocaleString()}</td>
          <td>${Number(c.total_game_participations).toLocaleString()}</td>
        </tr>
      `;
    })
    .join("");
}

function applyLiveGraphSnapshot(snapshot, { fromStream = false } = {}) {
  if (!snapshot || typeof snapshot !== "object") return;

  const kpis = snapshot.summary_kpis || {};
  document.getElementById("stat-colleges").textContent = kpis.total_participating_colleges ?? 0;
  document.getElementById("stat-students").textContent = kpis.total_registered_students ?? 0;
  document.getElementById("stat-games").textContent = kpis.total_games ?? 0;
  document.getElementById("stat-participations").textContent = kpis.total_participation_records ?? 0;
  document.getElementById("stat-points").textContent = kpis.total_points_distributed ?? 0;

  const sb = snapshot.status_breakdown || {};
  document.getElementById("sb-valid").textContent = sb.valid_count ?? 0;
  document.getElementById("sb-winners").textContent = sb.winner_count ?? 0;
  document.getElementById("sb-participants").textContent = sb.participant_count ?? 0;
  document.getElementById("sb-reversed").textContent = sb.reversed_count ?? 0;

  const updatedLabel = document.getElementById("graph-updated-at");
  if (updatedLabel) {
    updatedLabel.textContent = `Updated: ${formatTimestamp(snapshot.generated_at)}`;
  }
  const syncedLabel = document.getElementById("last-synced-label");
  if (syncedLabel) {
    syncedLabel.textContent = `Last synced: ${formatTimestamp(new Date().toISOString())}`;
  }

  renderWinnerStatus(snapshot.winner_status);
  renderCollegeLeaderboardSVG(snapshot.college_leaderboard, snapshot.winner_status);
  renderVelocitySVG(snapshot.participation_velocity);
  renderGameTurnoutSVG(snapshot.game_turnout);
  renderCollegeLeaderboardTable(snapshot.college_leaderboard);

  const prevRecords = state.lastSnapshotMeta.totalRecords;
  const prevPoints = state.lastSnapshotMeta.totalPoints;
  const curRecords = kpis.total_participation_records ?? null;
  const curPoints = kpis.total_points_distributed ?? null;
  state.lastSnapshotMeta = { totalRecords: curRecords, totalPoints: curPoints };

  if (fromStream && prevRecords !== null && (prevRecords !== curRecords || prevPoints !== curPoints)) {
    loadParticipations().catch(() => {});
    loadAuditLogs().catch(() => {});
  }
}

async function loadLiveGraphSnapshot() {
  const snapshot = await apiFetch("/api/live/graph-snapshot", { method: "GET" });
  applyLiveGraphSnapshot(snapshot, { fromStream: false });
}

function applyJitter(baseMs, factor = 0.2) {
  const n = Math.max(0, Number(baseMs) || 0);
  const delta = n * factor;
  return Math.max(250, Math.round(n + (Math.random() * 2 - 1) * delta));
}

function isDocumentHidden() {
  return typeof document !== "undefined" && document.hidden === true;
}

function stopSnapshotPolling({ keepActiveFlag = false } = {}) {
  if (!keepActiveFlag) {
    state.isPollingActive = false;
  }
  if (state.fallbackPollTimer) {
    clearTimeout(state.fallbackPollTimer);
    state.fallbackPollTimer = null;
  }
}

function scheduleNextPoll(cadence) {
  if (state.isUnloading || !state.isPollingActive || state.fallbackPollTimer || isDocumentHidden()) {
    return;
  }
  const jitteredDelay = applyJitter(cadence, 0.2);
  state.fallbackPollTimer = setTimeout(async () => {
    state.fallbackPollTimer = null;
    if (state.isUnloading || !state.isPollingActive || isDocumentHidden()) {
      return;
    }
    await loadLiveGraphSnapshot().catch(() => {});
    if (!state.isUnloading && state.isPollingActive && !isDocumentHidden()) {
      scheduleNextPoll(cadence);
    }
  }, jitteredDelay);
}

function startSnapshotPolling(intervalMs = state.pollIntervalMs || 10000) {
  if (state.isUnloading) return;
  const cadence = Math.max(5000, Number(intervalMs) || 10000);
  state.pollIntervalMs = cadence;
  state.isPollingActive = true;
  if (isDocumentHidden()) {
    stopSnapshotPolling({ keepActiveFlag: true });
    return;
  }
  scheduleNextPoll(cadence);
}

function closeLiveStream() {
  stopSnapshotPolling();
  state.sseReconnectPaused = false;
  if (state.sseReconnectTimer) {
    clearTimeout(state.sseReconnectTimer);
    state.sseReconnectTimer = null;
  }
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
}

function connectLiveStream() {
  closeLiveStream();
  if (state.isUnloading) return;
  if (state.isServerlessPolling) {
    setStreamStatus("STREAM: POLLING", "winner");
    startSnapshotPolling();
    return;
  }
  const token = getToken();
  if (!token || typeof EventSource === "undefined") {
    setStreamStatus("STREAM: POLLING", "neutral");
    startSnapshotPolling();
    return;
  }

  setStreamStatus("STREAM: CONNECTING", "neutral");
  const url = `/api/live/graph-stream?token=${encodeURIComponent(token)}`;
  const es = new EventSource(url);
  state.eventSource = es;

  es.onopen = () => {
    if (state.isServerlessPolling) return;
    state.sseRetryAttempt = 0;
    state.sseReconnectPaused = false;
    setStreamStatus("STREAM: LIVE", "winner");
  };

  es.addEventListener("graph_update", (ev) => {
    if (state.isServerlessPolling) return;
    setStreamStatus("STREAM: LIVE", "winner");
    try {
      const payload = JSON.parse(ev.data);
      applyLiveGraphSnapshot(payload, { fromStream: true });
    } catch (_) {
      // Ignore malformed SSE frame
    }
  });

  es.addEventListener("heartbeat", () => {
    if (state.isServerlessPolling) return;
    state.sseRetryAttempt = 0;
    setStreamStatus("STREAM: LIVE", "winner");
  });

  es.addEventListener("serverless_polling", (ev) => {
    state.isServerlessPolling = true;
    let pollMs = state.pollIntervalMs || 10000;
    try {
      const data = JSON.parse(ev.data);
      if (data && Number(data.poll_interval_ms) >= 5000) {
        pollMs = Number(data.poll_interval_ms);
      }
    } catch (_) {}
    state.pollIntervalMs = pollMs;
    closeLiveStream();
    setStreamStatus("STREAM: POLLING", "winner");
    startSnapshotPolling(pollMs);
  });

  es.onerror = () => {
    es.close();
    if (state.eventSource === es) {
      state.eventSource = null;
    }
    if (state.isUnloading || state.isServerlessPolling) return;
    if (isDocumentHidden()) {
      state.sseReconnectPaused = true;
      setStreamStatus("STREAM: PAUSED", "neutral");
      return;
    }
    setStreamStatus("STREAM: RECONNECTING", "warning");
    state.sseRetryAttempt += 1;
    const baseDelayMs = Math.min(30000, 1500 * Math.pow(2, Math.min(4, state.sseRetryAttempt - 1)));
    const delayMs = applyJitter(baseDelayMs, 0.2);
    state.sseReconnectTimer = setTimeout(async () => {
      state.sseReconnectTimer = null;
      if (state.isUnloading || state.isServerlessPolling) return;
      if (isDocumentHidden()) {
        state.sseReconnectPaused = true;
        return;
      }
      await loadLiveGraphSnapshot().catch(() => {});
      if (state.isUnloading || state.isServerlessPolling || isDocumentHidden()) return;
      connectLiveStream();
    }, delayMs);
  };
}

async function handleVisibilityChange() {
  if (state.isUnloading) return;
  if (isDocumentHidden()) {
    if (state.isPollingActive) {
      stopSnapshotPolling({ keepActiveFlag: true });
    }
    if (state.sseReconnectTimer) {
      clearTimeout(state.sseReconnectTimer);
      state.sseReconnectTimer = null;
      state.sseReconnectPaused = true;
    }
    return;
  }

  if (state.isServerlessPolling || state.isPollingActive) {
    stopSnapshotPolling({ keepActiveFlag: true });
    await loadLiveGraphSnapshot().catch(() => {});
    if (!state.isUnloading && !isDocumentHidden()) {
      startSnapshotPolling(state.pollIntervalMs);
    }
    return;
  }

  if (state.sseReconnectPaused || (!state.eventSource && !state.sseReconnectTimer)) {
    state.sseReconnectPaused = false;
    await loadLiveGraphSnapshot().catch(() => {});
    if (!state.isUnloading && !state.isServerlessPolling && !isDocumentHidden()) {
      connectLiveStream();
    }
  }
}

// ---------------------------------------------------------------------------
// 02 // All The Details (Participations Table + Filters + Reason Modal)
// ---------------------------------------------------------------------------
function renderParticipationsTable(data) {
  const tbody = document.getElementById("individual-records-tbody");
  const countBadge = document.getElementById("participations-count-badge");
  const pageInfo = document.getElementById("participations-page-info");
  const prevBtn = document.getElementById("participations-prev-btn");
  const nextBtn = document.getElementById("participations-next-btn");
  if (!tbody) return;

  const items = data.items || data.records || [];
  const total = Number(data.total ?? items.length) || 0;
  const page = Number(data.page || state.participationsQuery.page || 1);
  const pageSize = Number(data.page_size || state.participationsQuery.pageSize || 50);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  state.participations = items;
  state.participationsQuery.total = total;
  state.participationsById.clear();
  for (const row of items) {
    state.participationsById.set(Number(row.participation_id), row);
  }

  if (countBadge) countBadge.textContent = `${total} total records`;
  if (pageInfo) pageInfo.textContent = `Page ${page} of ${totalPages} (${total} total)`;
  if (prevBtn) prevBtn.disabled = page <= 1;
  if (nextBtn) nextBtn.disabled = page >= totalPages;

  if (items.length === 0) {
    tbody.innerHTML = '<tr><td colspan="8" class="muted">No participation records match the current filters.</td></tr>';
    return;
  }

  tbody.innerHTML = items
    .map((r) => {
      const resultPill =
        r.result === "winner"
          ? '<span class="pill pill-winner">Winner</span>'
          : '<span class="pill pill-participated">Participant</span>';
      const statusPill = r.is_valid
        ? '<span class="pill pill-winner">Valid</span>'
        : '<span class="pill pill-invalid">Reversed</span>';
      const adjBadge =
        Number(r.adjustment_count) > 0
          ? `<span class="subtext">Adj: ${Number(r.adjustment_count)}</span>`
          : "";
      const reverseOrRestoreBtn = r.is_valid
        ? `<button class="btn btn-secondary btn-xs-touch" type="button" data-adjust-action="REVERSE" data-id="${Number(r.participation_id)}">Reverse</button>`
        : `<button class="btn btn-secondary btn-xs-touch" type="button" data-adjust-action="RESTORE" data-id="${Number(r.participation_id)}">Restore</button>`;

      return `
        <tr>
          <td>
            <strong>${escapeHtml(r.student_name)}</strong>
            ${r.student_email ? `<span class="subtext">${escapeHtml(r.student_email)}</span>` : ""}
          </td>
          <td>${escapeHtml(r.college_name)}</td>
          <td>${escapeHtml(r.game_name)}</td>
          <td>${resultPill}</td>
          <td><strong>${r.is_valid ? Number(r.points) || 0 : 0}</strong>${!r.is_valid ? `<span class="subtext">(was ${Number(r.points) || 0})</span>` : ""}</td>
          <td>${statusPill}${adjBadge}</td>
          <td>${escapeHtml(r.volunteer_name)}</td>
          <td>
            <div class="action-group">
              <button class="btn btn-secondary btn-xs-touch" type="button" data-adjust-action="VERIFY" data-id="${Number(r.participation_id)}">Verify</button>
              <button class="btn btn-secondary btn-xs-touch" type="button" data-adjust-action="CORRECT_SCORE" data-id="${Number(r.participation_id)}">Correct</button>
              ${reverseOrRestoreBtn}
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

async function loadParticipations() {
  const q = state.participationsQuery;
  const params = new URLSearchParams({
    page: String(q.page),
    page_size: String(q.pageSize),
  });
  if (q.collegeId) params.set("college_id", String(q.collegeId));
  if (q.gameId) params.set("game_id", String(q.gameId));
  if (q.status) params.set("status", q.status);
  if (q.search) params.set("search", q.search);

  const data = await apiFetch(`/api/admin/participations?${params.toString()}`, { method: "GET" });
  renderParticipationsTable(data);
}

function syncAdjustResultVisibility() {
  const actionSelect = document.getElementById("adjust-action-select");
  const resultWrap = document.getElementById("adjust-result-wrap");
  if (!actionSelect || !resultWrap) return;
  const showResult = actionSelect.value === "CORRECT_SCORE" || actionSelect.value === "RESTORE";
  resultWrap.classList.toggle("hidden", !showResult);
}

function openAdjustModal(participationId, action) {
  const record = state.participationsById.get(Number(participationId));
  if (!record) return;

  const errBox = document.getElementById("adjust-modal-error");
  hideInlineAlert(errBox);

  document.getElementById("adjust-participation-id").value = String(record.participation_id);
  const actionSelect = document.getElementById("adjust-action-select");
  actionSelect.value = action;

  const resultSelect = document.getElementById("adjust-result-select");
  if (action === "CORRECT_SCORE") {
    resultSelect.value = record.result === "winner" ? "participant" : "winner";
  } else {
    resultSelect.value = record.result;
  }
  syncAdjustResultVisibility();

  document.getElementById("adjust-reason-input").value = "";
  document.getElementById("adjust-record-summary").innerHTML = `
    <div class="detail-label">Record ID</div><div class="detail-value">#${Number(record.participation_id)}</div>
    <div class="detail-label">Student</div><div class="detail-value">${escapeHtml(record.student_name)}</div>
    <div class="detail-label">College</div><div class="detail-value">${escapeHtml(record.college_name)}</div>
    <div class="detail-label">Game</div><div class="detail-value">${escapeHtml(record.game_name)}</div>
    <div class="detail-label">Current</div><div class="detail-value">${escapeHtml(record.result)} (${Number(record.points) || 0} pts) — ${record.is_valid ? "Valid" : "Reversed"}</div>
  `;

  openModal("adjust-modal");
}

async function handleAdjustSubmit(e) {
  e.preventDefault();
  const errBox = document.getElementById("adjust-modal-error");
  hideInlineAlert(errBox);

  const participationId = Number(document.getElementById("adjust-participation-id").value);
  const action = document.getElementById("adjust-action-select").value;
  const result = document.getElementById("adjust-result-select").value;
  const reason = document.getElementById("adjust-reason-input").value.trim();

  if (reason.length < 3) {
    showInlineAlert(errBox, "Reason must be at least 3 characters.", "error");
    return;
  }

  const payload = { action, reason };
  if (action === "CORRECT_SCORE" || action === "RESTORE") {
    payload.result = result;
  }

  const submitBtn = document.getElementById("adjust-submit-btn");
  submitBtn.disabled = true;
  try {
    await apiFetch(`/api/admin/participations/${participationId}/adjust`, {
      method: "POST",
      autoIdempotency: true,
      body: JSON.stringify(payload),
    });
    closeModal("adjust-modal");
    showToast(`Participation #${participationId} updated (${action}).`, "success");
    await Promise.all([loadParticipations(), loadLiveGraphSnapshot(), loadAuditLogs()]);
  } catch (err) {
    showInlineAlert(errBox, formatError(err, "Failed to adjust participation"), "error");
  } finally {
    submitBtn.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// 03 // User Provisioning, Edit Modal, CC Codes, Colleges & Bulk CSV
// ---------------------------------------------------------------------------
function renderCollegeAndGameOptions() {
  const filterCollege = document.getElementById("filter-college");
  const filterGame = document.getElementById("filter-game");
  const newCollege = document.getElementById("new-college");
  const editCollege = document.getElementById("edit-user-college");
  const newGamesList = document.getElementById("new-games-list");
  const editGamesList = document.getElementById("edit-user-games-list");
  const newCcSelect = document.getElementById("new-cc-code");

  const collegeOpts = state.colleges
    .map((c) => `<option value="${Number(c.id)}">${escapeHtml(c.name)} (${escapeHtml(c.code)})${c.is_custom ? " [Custom]" : ""}</option>`)
    .join("");

  if (filterCollege) {
    const prev = filterCollege.value;
    filterCollege.innerHTML = `<option value="">All Colleges</option>${collegeOpts}`;
    filterCollege.value = prev;
  }
  if (newCollege) {
    newCollege.innerHTML = `${collegeOpts}<option value="__OTHER__">Other (Enter Custom College)</option>`;
  }
  if (editCollege) {
    editCollege.innerHTML = collegeOpts;
  }

  const gameOpts = state.games
    .map((g) => `<option value="${Number(g.game_id)}">${escapeHtml(g.game_name)} (${escapeHtml(g.category)})</option>`)
    .join("");

  if (filterGame) {
    const prev = filterGame.value;
    filterGame.innerHTML = `<option value="">All Games</option>${gameOpts}`;
    filterGame.value = prev;
  }

  const renderCheckboxes = (container, prefix) => {
    if (!container) return;
    if (state.games.length === 0) {
      container.innerHTML = '<span class="muted">No games configured.</span>';
      return;
    }
    container.innerHTML = state.games
      .map(
        (g) => `
        <label class="checkbox-card" for="${prefix}-game-${Number(g.game_id)}">
          <input id="${prefix}-game-${Number(g.game_id)}" type="checkbox" value="${Number(g.game_id)}" />
          <span>${escapeHtml(g.game_name)} <span class="subtext">${escapeHtml(g.category)}</span></span>
        </label>
      `,
      )
      .join("");
  };

  renderCheckboxes(newGamesList, "create");
  renderCheckboxes(editGamesList, "edit");

  if (newCcSelect) {
    const activeCC = state.ccCodes.filter((cc) => cc.is_active);
    newCcSelect.innerHTML =
      '<option value="">None / Default College CC</option>' +
      activeCC
        .map(
          (cc) =>
            `<option value="${escapeHtml(cc.code)}">${escapeHtml(cc.code)}${cc.college_name ? ` — ${escapeHtml(cc.college_name)}` : ""}</option>`,
        )
        .join("");
  }
}

function renderCollegesManagerTable() {
  const tbody = document.getElementById("colleges-tbody");
  if (!tbody) return;
  if (state.colleges.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted">No colleges found.</td></tr>';
    return;
  }
  tbody.innerHTML = state.colleges
    .map((c) => {
      const typePill = c.is_custom
        ? c.approved
          ? '<span class="pill pill-warning">Custom</span>'
          : '<span class="pill pill-invalid">Pending</span>'
        : '<span class="pill pill-winner">Canonical</span>';
      const approveBtn =
        c.is_custom || !c.approved
          ? `<button class="btn btn-secondary btn-xs-touch" type="button" data-college-action="approve" data-id="${Number(c.id)}">Approve</button>`
          : "";
      const mergeBtn =
        state.colleges.length > 1
          ? `<button class="btn btn-secondary btn-xs-touch" type="button" data-college-action="merge" data-id="${Number(c.id)}">Merge</button>`
          : "";
      return `
        <tr>
          <td><strong>${escapeHtml(c.name)}</strong></td>
          <td><code>${escapeHtml(c.code)}</code>${c.cc_code ? `<span class="subtext">CC: ${escapeHtml(c.cc_code)}</span>` : ""}</td>
          <td>${typePill}</td>
          <td><div class="action-group">${approveBtn}${mergeBtn}</div></td>
        </tr>
      `;
    })
    .join("");
}

function renderCCCodesTable() {
  const tbody = document.getElementById("cc-codes-tbody");
  if (!tbody) return;
  if (state.ccCodes.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted">No CC codes created yet.</td></tr>';
    return;
  }
  tbody.innerHTML = state.ccCodes
    .map((cc) => {
      const statusPill = cc.is_active
        ? '<span class="pill pill-winner">Active</span>'
        : '<span class="pill pill-invalid">Inactive</span>';
      const toggleText = cc.is_active ? "Deactivate" : "Activate";
      return `
        <tr>
          <td><code>${escapeHtml(cc.code)}</code></td>
          <td>${escapeHtml(cc.college_name || "--")}</td>
          <td>${statusPill}</td>
          <td>
            <button
              class="btn btn-secondary btn-xs-touch"
              type="button"
              data-cc-action="toggle"
              data-id="${Number(cc.id)}"
              data-next-active="${!cc.is_active}"
            >${toggleText}</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

function renderUsersDirectory(users) {
  const tbody = document.getElementById("users-directory-tbody");
  if (!tbody) return;
  state.users = users || [];
  state.usersById.clear();
  for (const u of state.users) {
    state.usersById.set(Number(u.id), u);
  }

  if (state.users.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">No matching accounts found.</td></tr>';
    return;
  }

  tbody.innerHTML = state.users
    .map((u) => {
      const statusPill = u.is_active
        ? '<span class="pill pill-winner">Active</span>'
        : '<span class="pill pill-invalid">Suspended</span>';
      const metaCell =
        u.role === "volunteer"
          ? u.assigned_game_names && u.assigned_game_names.length > 0
            ? escapeHtml(u.assigned_game_names.join(", "))
            : '<span class="muted">No games assigned</span>'
          : escapeHtml(u.college_name || "--");
      const editBtn =
        u.role !== "admin"
          ? `<button class="btn btn-secondary btn-xs-touch" type="button" data-user-action="edit" data-id="${Number(u.id)}">Edit</button>`
          : '<span class="subtext">Root Admin</span>';
      return `
        <tr>
          <td><strong>${escapeHtml(u.full_name)}</strong></td>
          <td><code>${escapeHtml(u.email)}</code></td>
          <td><span class="badge">${escapeHtml(u.role)}</span></td>
          <td>${metaCell}</td>
          <td>${statusPill}</td>
          <td>${editBtn}</td>
        </tr>
      `;
    })
    .join("");
}

async function loadUsersDirectory() {
  const role = document.getElementById("users-role-filter")?.value || "";
  const search = document.getElementById("users-search")?.value.trim() || "";
  const params = new URLSearchParams();
  if (role) params.set("role", role);
  if (search) params.set("search", search);
  const query = params.toString();
  const data = await apiFetch(`/api/admin/users${query ? `?${query}` : ""}`, { method: "GET" });
  renderUsersDirectory(data.users || []);
}

function renderGamesManagerTable() {
  const tbody = document.getElementById("games-tbody");
  if (!tbody) return;
  if (state.games.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">No games configured yet.</td></tr>';
    return;
  }
  tbody.innerHTML = state.games
    .map((g) => {
      const gid = Number(g.game_id);
      const isEditing = state.editingGameId !== null && Number(state.editingGameId) === gid;
      if (isEditing) {
        return `
          <tr data-editing-game-id="${gid}">
            <td>
              <input type="text" data-game-edit-field="name" aria-label="Game name" minlength="2" maxlength="120" value="${escapeHtml(g.game_name)}" style="margin-bottom:0.35rem;" />
              <input type="text" data-game-edit-field="description" aria-label="Game description" maxlength="500" placeholder="Description (optional)" value="${escapeHtml(g.description || "")}" style="margin-bottom:0;" />
            </td>
            <td>
              <input type="text" data-game-edit-field="category" aria-label="Game category" maxlength="60" value="${escapeHtml(g.category || "General")}" style="margin-bottom:0;" />
            </td>
            <td>
              <div style="display:flex;gap:0.35rem;align-items:center;">
                <input type="number" data-game-edit-field="winner_points" aria-label="Winner points" min="0" max="1000" value="${Number(g.winner_points) || 0}" style="width:76px;margin-bottom:0;" />
                <span>/</span>
                <input type="number" data-game-edit-field="participant_points" aria-label="Participant points" min="0" max="1000" value="${Number(g.participant_points) || 0}" style="width:76px;margin-bottom:0;" />
              </div>
            </td>
            <td>
              <span class="subtext">${Number(g.volunteer_count) || 0} volunteers</span>
              <span class="subtext">${Number(g.participation_count) || 0} participations</span>
            </td>
            <td>
              <select data-game-edit-field="is_active" aria-label="Game active status" style="width:auto;margin-bottom:0;">
                <option value="true"${g.is_active ? " selected" : ""}>Active</option>
                <option value="false"${!g.is_active ? " selected" : ""}>Inactive</option>
              </select>
            </td>
            <td>
              <div class="action-group">
                <button class="btn btn-primary btn-xs-touch" type="button" data-game-action="save-edit" data-id="${gid}">Save</button>
                <button class="btn btn-secondary btn-xs-touch" type="button" data-game-action="cancel-edit" data-id="${gid}">Cancel</button>
              </div>
            </td>
          </tr>
        `;
      }

      const statusPill = g.is_active
        ? '<span class="pill pill-winner">Active</span>'
        : '<span class="pill pill-invalid">Inactive</span>';
      const toggleLabel = g.is_active ? "Deactivate" : "Activate";
      return `
        <tr>
          <td>
            <strong>${escapeHtml(g.game_name)}</strong>
            ${g.description ? `<span class="subtext">${escapeHtml(g.description)}</span>` : ""}
          </td>
          <td><span class="badge">${escapeHtml(g.category || "General")}</span></td>
          <td class="mono"><strong>${Number(g.winner_points) || 0}</strong>W / <strong>${Number(g.participant_points) || 0}</strong>P</td>
          <td>
            <span class="subtext">${Number(g.volunteer_count) || 0} volunteers</span>
            <span class="subtext">${Number(g.participation_count) || 0} participations</span>
          </td>
          <td>${statusPill}</td>
          <td>
            <div class="action-group">
              <button class="btn btn-secondary btn-xs-touch" type="button" data-game-action="edit" data-id="${gid}">Edit</button>
              <button class="btn btn-secondary btn-xs-touch" type="button" data-game-action="toggle" data-id="${gid}" data-next-active="${!g.is_active}">${toggleLabel}</button>
              <button class="btn btn-danger btn-xs-touch" type="button" data-game-action="delete" data-id="${gid}">Delete</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function applyProvisioningState({ colleges, games, ccCodes }) {
  state.colleges = Array.isArray(colleges) ? colleges : [];
  state.games = Array.isArray(games) ? games : [];
  state.ccCodes = Array.isArray(ccCodes) ? ccCodes : [];

  renderCollegeAndGameOptions();
  renderCollegesManagerTable();
  renderGamesManagerTable();
  renderCCCodesTable();
}

async function loadProvisioningOptions() {
  const [colleges, games, ccCodes] = await Promise.all([
    apiFetch("/api/admin/colleges", { method: "GET" }),
    apiFetch("/api/admin/games", { method: "GET" }),
    apiFetch("/api/admin/cc-codes", { method: "GET" }),
  ]);
  applyProvisioningState({ colleges, games, ccCodes });
}

function syncCreateUserRoleUI() {
  const role = document.getElementById("new-role").value;
  const collegeWrap = document.getElementById("new-college-wrap");
  const gamesWrap = document.getElementById("new-games-wrap");
  const isVolunteer = role === "volunteer";
  collegeWrap.classList.toggle("hidden", isVolunteer);
  gamesWrap.classList.toggle("hidden", !isVolunteer);
  syncCreateCustomCollegeUI();
}

function syncCreateCustomCollegeUI() {
  const role = document.getElementById("new-role").value;
  const collegeSelect = document.getElementById("new-college");
  const customWrap = document.getElementById("new-custom-college-wrap");
  const customInput = document.getElementById("new-custom-college");
  const showCustom = role === "student" && collegeSelect.value === "__OTHER__";
  customWrap.classList.toggle("hidden", !showCustom);
  customInput.required = showCustom;
}

function showCreatedAccountModal(created) {
  const box = document.getElementById("user-created-details");
  if (!box) return;

  const gameNamesById = new Map(state.games.map((g) => [Number(g.game_id), g.game_name]));
  const assignedNames = (created.assigned_game_ids || []).map(
    (gid) => gameNamesById.get(Number(gid)) || `Game #${gid}`,
  );

  const rows = [
    ["Account ID", `#${created.id}`],
    ["Role", String(created.role).toUpperCase()],
    ["Full Name", created.full_name],
    ["Email", created.email],
    ["Status", created.is_active ? "Active" : "Inactive"],
  ];

  if (created.role === "student") {
    rows.push(["College", created.college_name || "--"]);
    rows.push(["QR Code", created.qr_token || created.static_qr_code || "--"]);
  } else {
    rows.push(["Assigned Games", assignedNames.length > 0 ? assignedNames.join(", ") : "None"]);
    rows.push(["Profile Lock", "Admin-only editable (Locked for volunteer)"]);
  }

  box.innerHTML = rows
    .map(
      ([label, val]) =>
        `<div class="detail-label">${escapeHtml(label)}</div><div class="detail-value">${escapeHtml(val)}</div>`,
    )
    .join("");

  state.lastCreatedSummaryText = rows.map(([k, v]) => `${k}: ${v}`).join("\n");
  openModal("user-created-modal");
}

async function handleCreateUserSubmit(e) {
  e.preventDefault();
  const alertBox = document.getElementById("create-user-alert");
  hideInlineAlert(alertBox);

  const role = document.getElementById("new-role").value;
  const fullName = document.getElementById("new-name").value.trim();
  const email = document.getElementById("new-email").value.trim();
  const password = document.getElementById("new-password").value;

  const payload = {
    full_name: fullName,
    email,
    password,
    role,
  };

  if (role === "student") {
    const colVal = document.getElementById("new-college").value;
    if (colVal === "__OTHER__") {
      const customName = document.getElementById("new-custom-college").value.trim();
      if (customName.length < 2) {
        showInlineAlert(alertBox, "Please enter a valid custom college name.", "error");
        return;
      }
      payload.custom_college_name = customName;
    } else {
      payload.college_id = Number(colVal);
    }
    const ccCode = document.getElementById("new-cc-code").value.trim();
    if (ccCode) {
      payload.cc_code = ccCode;
    }
  } else {
    payload.game_ids = Array.from(
      document.querySelectorAll('#new-games-list input[type="checkbox"]:checked'),
    ).map((cb) => Number(cb.value));
  }

  const submitBtn = document.getElementById("create-user-submit");
  submitBtn.disabled = true;
  try {
    const created = await apiFetch("/api/admin/users", {
      method: "POST",
      autoIdempotency: true,
      body: JSON.stringify(payload),
    });

    e.target.reset();
    document.querySelectorAll('#new-games-list input[type="checkbox"]').forEach((cb) => {
      cb.checked = false;
    });
    syncCreateUserRoleUI();

    showInlineAlert(
      alertBox,
      `Created ${created.role} account for ${created.full_name} (${created.email}).`,
      "success",
    );
    showCreatedAccountModal(created);

    await Promise.all([
      loadProvisioningOptions(),
      loadUsersDirectory(),
      loadLiveGraphSnapshot(),
      loadAuditLogs(),
    ]);
  } catch (err) {
    showInlineAlert(alertBox, formatError(err, "Failed to create account"), "error");
  } finally {
    submitBtn.disabled = false;
  }
}

function openEditUserModal(userId) {
  const user = state.usersById.get(Number(userId));
  if (!user) return;

  const errBox = document.getElementById("edit-user-error");
  hideInlineAlert(errBox);

  document.getElementById("edit-user-id").value = String(user.id);
  document.getElementById("edit-user-role").value = user.role;
  document.getElementById("edit-user-title").textContent = `Edit ${user.role === "volunteer" ? "Volunteer" : "Student"} Account #${user.id}`;
  document.getElementById("edit-user-name").value = user.full_name || "";
  document.getElementById("edit-user-email").value = user.email || "";
  document.getElementById("edit-user-password").value = "";
  document.getElementById("edit-user-active").value = user.is_active ? "true" : "false";

  const isVolunteer = user.role === "volunteer";
  const collegeWrap = document.getElementById("edit-user-college-wrap");
  const gamesWrap = document.getElementById("edit-user-games-wrap");
  collegeWrap.classList.toggle("hidden", isVolunteer);
  gamesWrap.classList.toggle("hidden", !isVolunteer);

  if (!isVolunteer && user.college_id) {
    document.getElementById("edit-user-college").value = String(user.college_id);
  }
  if (isVolunteer) {
    const assigned = new Set((user.assigned_game_ids || []).map((id) => Number(id)));
    document.querySelectorAll('#edit-user-games-list input[type="checkbox"]').forEach((cb) => {
      cb.checked = assigned.has(Number(cb.value));
    });
  }

  openModal("edit-user-modal");
}

async function handleEditUserSubmit(e) {
  e.preventDefault();
  const errBox = document.getElementById("edit-user-error");
  hideInlineAlert(errBox);

  const userId = Number(document.getElementById("edit-user-id").value);
  const role = document.getElementById("edit-user-role").value;
  const fullName = document.getElementById("edit-user-name").value.trim();
  const email = document.getElementById("edit-user-email").value.trim();
  const password = document.getElementById("edit-user-password").value;
  const isActive = document.getElementById("edit-user-active").value === "true";

  const payload = {
    full_name: fullName,
    email,
    is_active: isActive,
  };
  if (password) {
    if (password.length < 8) {
      showInlineAlert(errBox, "New password must be at least 8 characters.", "error");
      return;
    }
    payload.password = password;
  }
  if (role === "volunteer") {
    payload.game_ids = Array.from(
      document.querySelectorAll('#edit-user-games-list input[type="checkbox"]:checked'),
    ).map((cb) => Number(cb.value));
  } else if (role === "student") {
    const colId = Number(document.getElementById("edit-user-college").value);
    if (colId > 0) payload.college_id = colId;
  }

  const submitBtn = document.getElementById("edit-user-submit-btn");
  submitBtn.disabled = true;
  try {
    const updated = await apiFetch(`/api/admin/users/${userId}`, {
      method: "PATCH",
      autoIdempotency: true,
      body: JSON.stringify(payload),
    });
    closeModal("edit-user-modal");
    showToast(`Updated ${updated.role} account ${updated.full_name}.`, "success");
    await Promise.all([loadUsersDirectory(), loadAuditLogs()]);
  } catch (err) {
    showInlineAlert(errBox, formatError(err, "Failed to update account"), "error");
  } finally {
    submitBtn.disabled = false;
  }
}

async function handleCCCreateSubmit(e) {
  e.preventDefault();
  const alertBox = document.getElementById("cc-alert");
  hideInlineAlert(alertBox);

  const code = document.getElementById("cc-code-input").value.trim().toUpperCase();
  const collegeName = document.getElementById("cc-college-input").value.trim();

  try {
    const created = await apiFetch("/api/admin/cc-codes", {
      method: "POST",
      autoIdempotency: true,
      body: JSON.stringify({ code, college_name: collegeName, is_active: true }),
    });
    e.target.reset();
    showInlineAlert(alertBox, `Added CC code ${created.code}.`, "success");
    await Promise.all([loadProvisioningOptions(), loadAuditLogs()]);
  } catch (err) {
    showInlineAlert(alertBox, formatError(err, "Failed to create CC code"), "error");
  }
}

async function handleCollegeCreateSubmit(e) {
  e.preventDefault();
  const alertBox = document.getElementById("college-alert");
  hideInlineAlert(alertBox);

  const name = document.getElementById("college-name-input").value.trim();
  const code = document.getElementById("college-code-input").value.trim().toUpperCase();
  const ccCode = document.getElementById("college-cc-input").value.trim().toUpperCase();

  try {
    const created = await apiFetch("/api/admin/colleges", {
      method: "POST",
      autoIdempotency: true,
      body: JSON.stringify({
        name,
        code,
        cc_code: ccCode || null,
        approved: true,
      }),
    });
    e.target.reset();
    showInlineAlert(alertBox, `Added college ${created.name} (${created.code}).`, "success");
    await Promise.all([loadProvisioningOptions(), loadLiveGraphSnapshot(), loadAuditLogs()]);
  } catch (err) {
    showInlineAlert(alertBox, formatError(err, "Failed to create college"), "error");
  }
}

async function handleGameCreateSubmit(e) {
  e.preventDefault();
  const alertBox = document.getElementById("games-alert");
  hideInlineAlert(alertBox);

  const name = document.getElementById("game-name-input").value.trim();
  const category = document.getElementById("game-category-input").value.trim() || "General";
  const description = document.getElementById("game-description-input").value.trim();
  const winnerPoints = Number(document.getElementById("game-winner-points-input").value);
  const participantPoints = Number(document.getElementById("game-participant-points-input").value);
  const isActive = document.getElementById("game-active-input").value === "true";

  if (name.length < 2) {
    showInlineAlert(alertBox, "Game name must be at least 2 characters.", "error");
    return;
  }
  if (!Number.isInteger(winnerPoints) || winnerPoints < 0 || winnerPoints > 1000) {
    showInlineAlert(alertBox, "Winner points must be an integer between 0 and 1000.", "error");
    return;
  }
  if (!Number.isInteger(participantPoints) || participantPoints < 0 || participantPoints > 1000) {
    showInlineAlert(alertBox, "Participant points must be an integer between 0 and 1000.", "error");
    return;
  }

  const submitBtn = document.getElementById("game-create-submit");
  submitBtn.disabled = true;
  try {
    const created = await apiFetch("/api/admin/games", {
      method: "POST",
      autoIdempotency: true,
      body: JSON.stringify({
        name,
        category,
        description,
        winner_points: winnerPoints,
        participant_points: participantPoints,
        is_active: isActive,
      }),
    });
    e.target.reset();
    document.getElementById("game-category-input").value = "General";
    document.getElementById("game-winner-points-input").value = "10";
    document.getElementById("game-participant-points-input").value = "5";
    document.getElementById("game-active-input").value = "true";

    showInlineAlert(alertBox, `Added game "${created.game_name}" (${created.category}).`, "success");
    showToast(`Added game ${created.game_name}.`, "success");
    await Promise.all([loadProvisioningOptions(), loadLiveGraphSnapshot(), loadAuditLogs()]);
  } catch (err) {
    showInlineAlert(alertBox, formatError(err, "Failed to create game"), "error");
  } finally {
    submitBtn.disabled = false;
  }
}

async function handleGameInlineSave(gameId, rowEl, triggerBtn) {
  const alertBox = document.getElementById("games-alert");
  hideInlineAlert(alertBox);

  const name = rowEl.querySelector('[data-game-edit-field="name"]')?.value.trim() || "";
  const description = rowEl.querySelector('[data-game-edit-field="description"]')?.value.trim() || "";
  const category = rowEl.querySelector('[data-game-edit-field="category"]')?.value.trim() || "";
  const winnerPoints = Number(rowEl.querySelector('[data-game-edit-field="winner_points"]')?.value);
  const participantPoints = Number(rowEl.querySelector('[data-game-edit-field="participant_points"]')?.value);
  const isActive = rowEl.querySelector('[data-game-edit-field="is_active"]')?.value === "true";

  if (name.length < 2) {
    showInlineAlert(alertBox, "Game name must be at least 2 characters.", "error");
    return;
  }
  if (!category) {
    showInlineAlert(alertBox, "Category cannot be empty.", "error");
    return;
  }
  if (!Number.isInteger(winnerPoints) || winnerPoints < 0 || winnerPoints > 1000) {
    showInlineAlert(alertBox, "Winner points must be an integer between 0 and 1000.", "error");
    return;
  }
  if (!Number.isInteger(participantPoints) || participantPoints < 0 || participantPoints > 1000) {
    showInlineAlert(alertBox, "Participant points must be an integer between 0 and 1000.", "error");
    return;
  }

  if (triggerBtn) triggerBtn.disabled = true;
  try {
    const updated = await apiFetch(`/api/admin/games/${Number(gameId)}`, {
      method: "PATCH",
      autoIdempotency: true,
      body: JSON.stringify({
        name,
        category,
        description,
        winner_points: winnerPoints,
        participant_points: participantPoints,
        is_active: isActive,
      }),
    });
    state.editingGameId = null;
    showInlineAlert(alertBox, `Updated game "${updated.game_name}".`, "success");
    showToast(`Updated game ${updated.game_name}.`, "success");
    await Promise.all([
      loadProvisioningOptions(),
      loadLiveGraphSnapshot(),
      loadUsersDirectory(),
      loadAuditLogs(),
    ]);
  } catch (err) {
    showInlineAlert(alertBox, formatError(err, "Failed to update game"), "error");
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

function openDeleteGameModal(gameId) {
  const game = state.games.find((g) => Number(g.game_id) === Number(gameId));
  if (!game) return;

  const errBox = document.getElementById("delete-game-error");
  hideInlineAlert(errBox);

  document.getElementById("delete-game-id").value = String(Number(game.game_id));
  const partCount = Number(game.participation_count) || 0;
  const volCount = Number(game.volunteer_count) || 0;

  document.getElementById("delete-game-copy").textContent =
    partCount > 0
      ? `Game "${game.game_name}" currently has ${partCount} participation record(s). Deleting it will be blocked unless participations are cleared.`
      : `Delete "${game.game_name}" (${game.category})? This removes its volunteer game assignments and cannot be undone.`;

  document.getElementById("delete-game-summary").innerHTML = `
    <div class="detail-label">Game ID</div><div class="detail-value">#${Number(game.game_id)}</div>
    <div class="detail-label">Name</div><div class="detail-value">${escapeHtml(game.game_name)}</div>
    <div class="detail-label">Category</div><div class="detail-value">${escapeHtml(game.category || "General")}</div>
    <div class="detail-label">Points</div><div class="detail-value">${Number(game.winner_points) || 0}W / ${Number(game.participant_points) || 0}P</div>
    <div class="detail-label">Assignments</div><div class="detail-value">${volCount} volunteer(s), ${partCount} participation(s)</div>
  `;

  openModal("delete-game-modal");
}

async function handleDeleteGameSubmit(e) {
  e.preventDefault();
  const errBox = document.getElementById("delete-game-error");
  const alertBox = document.getElementById("games-alert");
  hideInlineAlert(errBox);
  hideInlineAlert(alertBox);

  const gameId = Number(document.getElementById("delete-game-id").value);
  const game = state.games.find((g) => Number(g.game_id) === gameId);
  const confirmBtn = document.getElementById("delete-game-confirm-btn");
  confirmBtn.disabled = true;
  try {
    await apiFetch(`/api/admin/games/${gameId}`, {
      method: "DELETE",
      autoIdempotency: true,
    });
    if (state.editingGameId === gameId) {
      state.editingGameId = null;
    }
    closeModal("delete-game-modal");
    const label = game ? game.game_name : `#${gameId}`;
    showInlineAlert(alertBox, `Deleted game "${label}".`, "success");
    showToast(`Deleted game ${label}.`, "success");
    await Promise.all([
      loadProvisioningOptions(),
      loadLiveGraphSnapshot(),
      loadUsersDirectory(),
      loadAuditLogs(),
    ]);
  } catch (err) {
    const msg = formatError(err, "Failed to delete game");
    showInlineAlert(errBox, msg, "error");
    showInlineAlert(alertBox, msg, "error");
  } finally {
    confirmBtn.disabled = false;
  }
}

function openMergeCollegeModal(sourceId) {
  const source = state.colleges.find((c) => Number(c.id) === Number(sourceId));
  if (!source) return;

  const errBox = document.getElementById("merge-college-error");
  hideInlineAlert(errBox);

  document.getElementById("merge-source-id").value = String(source.id);
  document.getElementById("merge-college-copy").textContent =
    `Reassign all students from "${source.name} (${source.code})" into a canonical college and remove the duplicate entry.`;

  const targetSelect = document.getElementById("merge-target-select");
  targetSelect.innerHTML = state.colleges
    .filter((c) => Number(c.id) !== Number(source.id))
    .map((c) => `<option value="${Number(c.id)}">${escapeHtml(c.name)} (${escapeHtml(c.code)})</option>`)
    .join("");

  openModal("merge-college-modal");
}

async function handleMergeCollegeSubmit(e) {
  e.preventDefault();
  const errBox = document.getElementById("merge-college-error");
  hideInlineAlert(errBox);

  const sourceId = Number(document.getElementById("merge-source-id").value);
  const targetId = Number(document.getElementById("merge-target-select").value);

  try {
    const res = await apiFetch(`/api/admin/colleges/${sourceId}/merge`, {
      method: "POST",
      autoIdempotency: true,
      body: JSON.stringify({ target_college_id: targetId }),
    });
    closeModal("merge-college-modal");
    showToast(
      `Merged ${res.source_college_name} into ${res.target_college_name} (${res.reassigned_students} students reassigned).`,
      "success",
    );
    await Promise.all([
      loadProvisioningOptions(),
      loadLiveGraphSnapshot(),
      loadParticipations(),
      loadAuditLogs(),
    ]);
  } catch (err) {
    showInlineAlert(errBox, formatError(err, "Failed to merge college"), "error");
  }
}

async function handleCSVImportSubmit(e) {
  e.preventDefault();
  const alertBox = document.getElementById("csv-import-alert");
  const reportBox = document.getElementById("csv-report-box");
  hideInlineAlert(alertBox);

  let csvText = document.getElementById("csv-text-input").value.trim();
  const fileInput = document.getElementById("csv-file-input");
  if (!csvText && fileInput.files && fileInput.files[0]) {
    try {
      csvText = (await fileInput.files[0].text()).trim();
      document.getElementById("csv-text-input").value = csvText;
    } catch (err) {
      showInlineAlert(alertBox, formatError(err, "Failed to read selected CSV file"), "error");
      return;
    }
  }

  if (!csvText) {
    showInlineAlert(alertBox, "Please upload a CSV file or paste CSV rows.", "error");
    return;
  }

  const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length - 1 > 2000) {
    showInlineAlert(alertBox, "CSV exceeds the 2,000 student row limit per batch.", "error");
    return;
  }

  const submitBtn = document.getElementById("csv-import-submit");
  submitBtn.disabled = true;
  try {
    const report = await apiFetch("/api/admin/users/import-csv", {
      method: "POST",
      autoIdempotency: true,
      body: JSON.stringify({ csv: csvText }),
    });

    document.getElementById("csv-stat-total").textContent = report.total_rows ?? 0;
    document.getElementById("csv-stat-created").textContent = report.created_count ?? 0;
    document.getElementById("csv-stat-skipped").textContent = report.skipped_count ?? 0;
    document.getElementById("csv-stat-errors").textContent = report.error_count ?? 0;
    reportBox.classList.remove("hidden");

    const errorsWrap = document.getElementById("csv-errors-wrap");
    const errorsBody = document.getElementById("csv-errors-tbody");
    const errors = report.errors || [];
    if (errors.length > 0) {
      errorsBody.innerHTML = errors
        .map(
          (errRow) => `
          <tr>
            <td>${Number(errRow.row_number) || 0}</td>
            <td><code>${escapeHtml(errRow.email || "--")}</code></td>
            <td>${escapeHtml(errRow.error)}</td>
          </tr>
        `,
        )
        .join("");
      errorsWrap.classList.remove("hidden");
    } else {
      errorsBody.innerHTML = "";
      errorsWrap.classList.add("hidden");
    }

    showInlineAlert(
      alertBox,
      `Imported ${report.created_count} accounts (${report.skipped_count} skipped, ${report.error_count} errors).`,
      report.error_count > 0 ? "warning" : "success",
    );

    await Promise.all([
      loadProvisioningOptions(),
      loadUsersDirectory(),
      loadLiveGraphSnapshot(),
      loadAuditLogs(),
    ]);
  } catch (err) {
    showInlineAlert(alertBox, formatError(err, "CSV import failed"), "error");
  } finally {
    submitBtn.disabled = false;
  }
}

function downloadSampleCSV() {
  const firstCode = state.colleges[0]?.code || "AIT";
  const firstCC = state.ccCodes[0]?.code || "CC-AIT";
  const sample = [
    "full_name,email,password,role,college_code,cc_code",
    `Riya Sharma,riya.sharma@${firstCode.toLowerCase()}.edu,Student@2026,student,${firstCode},${firstCC}`,
    `Kabir Mehta,kabir.mehta@${firstCode.toLowerCase()}.edu,Student@2026,student,${firstCode},${firstCC}`,
  ].join("\n");

  const blob = new Blob([sample], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "envision-students-template.csv";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// 04 // System Audit Log & Volunteer Scan Summary
// ---------------------------------------------------------------------------
function formatAuditDetails(details, outcome, reasonCode, requestId) {
  const chips = [];
  if (outcome && outcome !== "success") {
    chips.push(`<span class="pill pill-invalid">${escapeHtml(outcome)}</span>`);
  }
  if (reasonCode) {
    chips.push(`<span class="detail-chip"><span class="detail-chip-key">code:</span> ${escapeHtml(reasonCode)}</span>`);
  }
  if (details && typeof details === "object") {
    for (const [key, val] of Object.entries(details)) {
      if (val === null || val === undefined || val === "") continue;
      const formattedVal = typeof val === "object" ? JSON.stringify(val) : String(val);
      chips.push(
        `<span class="detail-chip" title="${escapeHtml(`${key}: ${formattedVal}`)}"><span class="detail-chip-key">${escapeHtml(key)}:</span> ${escapeHtml(formattedVal)}</span>`,
      );
    }
  }
  const reqNote = requestId ? `<span class="subtext">req: ${escapeHtml(requestId)}</span>` : "";
  if (chips.length === 0) {
    return `<span class="muted">--</span>${reqNote}`;
  }
  return `<div class="detail-chips">${chips.join("")}</div>${reqNote}`;
}

function renderVolunteerScanSummary(summary) {
  const grid = document.getElementById("volunteer-scan-summary-grid");
  const actorSelect = document.getElementById("audit-actor-filter");
  if (!grid) return;

  const list = Array.isArray(summary) ? summary : [];
  if (actorSelect) {
    const prevVal = actorSelect.value;
    actorSelect.innerHTML =
      '<option value="">All Actors</option>' +
      list
        .map(
          (v) =>
            `<option value="${Number(v.volunteer_id)}">${escapeHtml(v.volunteer_name)} (${Number(v.total_scans) || 0} scans)</option>`,
        )
        .join("");
    actorSelect.value = prevVal;
  }

  if (list.length === 0) {
    grid.innerHTML = '<p class="muted">No volunteers registered yet.</p>';
    return;
  }

  grid.innerHTML = list
    .map(
      (v) => `
      <div class="scan-summary-card">
        <div class="scan-summary-head">
          <strong>${escapeHtml(v.volunteer_name)}</strong>
          <button
            class="btn btn-secondary btn-xs-touch"
            type="button"
            data-filter-actor="${Number(v.volunteer_id)}"
          >View Logs</button>
        </div>
        <div class="scan-summary-stats">
          <span>Scans: <strong>${Number(v.total_scans) || 0}</strong></span>
          <span>Valid: <strong>${Number(v.valid_scans) || 0}</strong></span>
          <span>Submitted: <strong>${Number(v.submitted_count) || 0}</strong></span>
        </div>
      </div>
    `,
    )
    .join("");
}

function renderAuditLogs(data) {
  const tbody = document.getElementById("audit-logs-tbody");
  const pageInfo = document.getElementById("audit-page-info");
  const prevBtn = document.getElementById("audit-prev-btn");
  const nextBtn = document.getElementById("audit-next-btn");

  renderVolunteerScanSummary(data.volunteer_scan_summary || []);
  state.auditQuery.nextCursor = data.next_cursor ?? null;

  if (prevBtn) prevBtn.disabled = state.auditQuery.cursorHistory.length === 0;
  if (nextBtn) nextBtn.disabled = state.auditQuery.nextCursor === null;
  if (pageInfo) {
    const depth = state.auditQuery.cursorHistory.length;
    pageInfo.textContent = depth === 0 ? "Latest records" : `Cursor page ${depth + 1}`;
  }

  if (!tbody) return;
  const items = data.items || [];
  if (items.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">No audit log records match the current filters.</td></tr>';
    return;
  }

  tbody.innerHTML = items
    .map((a) => {
      const actorLabel = a.actor_name
        ? `${escapeHtml(a.actor_name)} <span class="subtext">${escapeHtml(a.actor_role)} #${Number(a.actor_id)}</span>`
        : `<span class="muted">${escapeHtml(a.actor_role || "system")}</span>`;
      return `
        <tr>
          <td>${escapeHtml(formatTimestamp(a.created_at))}</td>
          <td>${actorLabel}</td>
          <td><code>${escapeHtml(a.action)}</code></td>
          <td>${escapeHtml(a.entity_type)}${a.entity_id ? ` #${escapeHtml(a.entity_id)}` : ""}</td>
          <td>${formatAuditDetails(a.details, a.outcome, a.reason_code, a.request_id)}</td>
        </tr>
      `;
    })
    .join("");
}

async function loadAuditLogs() {
  const q = state.auditQuery;
  const params = new URLSearchParams({ limit: String(q.limit) });
  if (q.currentCursor !== null) params.set("cursor", String(q.currentCursor));
  if (q.action) params.set("action", q.action);
  if (q.actorId) params.set("actor_id", q.actorId);

  const data = await apiFetch(`/api/admin/audit-logs?${params.toString()}`, { method: "GET" });
  renderAuditLogs(data);
}

// ---------------------------------------------------------------------------
// Admin 2FA (TOTP) Setup & Confirmation
// ---------------------------------------------------------------------------
async function handleTOTPSetup() {
  const alertBox = document.getElementById("totp-alert");
  const secretBox = document.getElementById("totp-secret-box");
  hideInlineAlert(alertBox);

  try {
    const res = await apiFetch("/api/admin/totp/setup", { method: "GET" });
    secretBox.innerHTML = `
      <div class="detail-label">Issuer</div><div class="detail-value">${escapeHtml(res.issuer)}</div>
      <div class="detail-label">Secret</div><div class="detail-value"><code>${escapeHtml(res.secret)}</code></div>
      <div class="detail-label">OTPAuth URI</div><div class="detail-value"><code>${escapeHtml(res.otpauth_uri)}</code></div>
    `;
    secretBox.classList.remove("hidden");
    showInlineAlert(alertBox, "TOTP secret generated. Enter a 6-digit code below to activate.", "warning");
  } catch (err) {
    showInlineAlert(alertBox, formatError(err, "Failed to initiate TOTP setup"), "error");
  }
}

async function handleTOTPConfirm(e) {
  e.preventDefault();
  const alertBox = document.getElementById("totp-alert");
  hideInlineAlert(alertBox);

  const code = document.getElementById("totp-code-input").value.trim();
  try {
    await apiFetch("/api/admin/totp/confirm", {
      method: "POST",
      autoIdempotency: true,
      body: JSON.stringify({ code }),
    });
    const freshUser = await apiFetch("/api/auth/me", { method: "GET" }).catch(() => null);
    if (freshUser) {
      saveSession(getToken(), freshUser);
    } else {
      const currentMeta = getCurrentUserMeta();
      if (currentMeta) {
        saveSession(getToken(), { ...currentMeta, has_totp: true });
      }
    }
    e.target.reset();
    showInlineAlert(alertBox, "Admin TOTP 2FA enabled successfully.", "success");
    await loadAuditLogs();
  } catch (err) {
    showInlineAlert(alertBox, formatError(err, "Invalid TOTP verification code"), "error");
  }
}

// ---------------------------------------------------------------------------
// Provisioning Tabs & Centralized Event Wiring (Zero Duplicate Listeners)
// ---------------------------------------------------------------------------
function activateProvisioningTab(tabName) {
  const tabs = ["create", "volunteers", "games", "cc", "csv"];
  for (const t of tabs) {
    const btn = document.getElementById(`tab-btn-${t}`);
    const panel = document.getElementById(`panel-${t}`);
    const selected = t === tabName;
    if (btn) btn.setAttribute("aria-selected", selected ? "true" : "false");
    if (panel) panel.classList.toggle("hidden", !selected);
  }
}

function applyDashboardSummary(dashboard) {
  if (!dashboard || typeof dashboard !== "object") return;
  document.getElementById("stat-colleges").textContent = Number(dashboard.total_participating_colleges || 0);
  document.getElementById("stat-students").textContent = Number(dashboard.total_registered_students || 0);
  document.getElementById("stat-games").textContent = Number(dashboard.total_games || 0);
  document.getElementById("stat-participations").textContent = Number(dashboard.total_participation_records || 0);
  document.getElementById("stat-points").textContent = Number(dashboard.total_points_distributed || 0);

  if (dashboard.winner_status) {
    renderWinnerStatus(dashboard.winner_status);
  }
  if (Array.isArray(dashboard.college_leaderboard)) {
    renderCollegeLeaderboardSVG(dashboard.college_leaderboard, dashboard.winner_status);
    renderCollegeLeaderboardTable(dashboard.college_leaderboard);
  }
  if (Array.isArray(dashboard.volunteer_scan_counts)) {
    renderVolunteerScanSummary(dashboard.volunteer_scan_counts);
  }
}

async function refreshAllDashboardData() {
  clearGlobalError();
  try {
    await Promise.all([
      loadLiveGraphSnapshot(),
      loadProvisioningOptions(),
      loadParticipations(),
      loadUsersDirectory(),
      loadAuditLogs(),
    ]);
  } catch (err) {
    showGlobalError(formatError(err, "Failed to load admin control data"));
  }
}

let searchDebounceTimer = null;
function scheduleParticipationsSearch() {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    state.participationsQuery.page = 1;
    state.participationsQuery.search = document.getElementById("filter-search").value.trim();
    loadParticipations().catch((err) => showGlobalError(formatError(err)));
  }, 260);
}

function bindEventsOnce() {
  // Audit Mode toggle event dispatched by shared nav.js shell
  window.addEventListener("envision:audit-mode-changed", () => {
    loadAuditLogs().catch(() => {});
  });

  document.getElementById("open-totp-modal-btn")?.addEventListener("click", () => {
    openModal("totp-modal");
  });

  // Global modal close buttons, backdrop clicks, and Escape key
  document.addEventListener("click", (e) => {
    const closeTarget = e.target.closest("[data-close-modal]");
    if (closeTarget) {
      closeModal(closeTarget.getAttribute("data-close-modal"));
      return;
    }
    if (e.target.classList && e.target.classList.contains("admin-modal-backdrop")) {
      if (e.target.id) { closeModal(e.target.id); } else { closeAllModals(); }
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeAllModals();
      return;
    }
    if (e.key === "Tab") {
      const openModals = document.querySelectorAll(".admin-modal-backdrop:not(.hidden)");
      if (!openModals.length) return;
      const activeModal = openModals[openModals.length - 1];
      const focusables = Array.from(
        activeModal.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first || !activeModal.contains(document.activeElement)) {
          e.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !activeModal.contains(document.activeElement)) {
        e.preventDefault();
        first.focus();
      }
    }
  });

  // 02 // Participations Filter, Pagination & Delegated Table Actions
  document.getElementById("participations-filter-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    state.participationsQuery.page = 1;
    state.participationsQuery.search = document.getElementById("filter-search").value.trim();
    state.participationsQuery.collegeId = document.getElementById("filter-college").value;
    state.participationsQuery.gameId = document.getElementById("filter-game").value;
    state.participationsQuery.status = document.getElementById("filter-status").value;
    loadParticipations().catch((err) => showGlobalError(formatError(err)));
  });

  document.getElementById("filter-search")?.addEventListener("input", scheduleParticipationsSearch);
  document.getElementById("filter-college")?.addEventListener("change", () => {
    state.participationsQuery.page = 1;
    state.participationsQuery.collegeId = document.getElementById("filter-college").value;
    loadParticipations().catch((err) => showGlobalError(formatError(err)));
  });
  document.getElementById("filter-game")?.addEventListener("change", () => {
    state.participationsQuery.page = 1;
    state.participationsQuery.gameId = document.getElementById("filter-game").value;
    loadParticipations().catch((err) => showGlobalError(formatError(err)));
  });
  document.getElementById("filter-status")?.addEventListener("change", () => {
    state.participationsQuery.page = 1;
    state.participationsQuery.status = document.getElementById("filter-status").value;
    loadParticipations().catch((err) => showGlobalError(formatError(err)));
  });

  document.getElementById("filter-reset-btn")?.addEventListener("click", () => {
    document.getElementById("participations-filter-form").reset();
    state.participationsQuery = {
      ...state.participationsQuery,
      page: 1,
      collegeId: "",
      gameId: "",
      status: "",
      search: "",
    };
    loadParticipations().catch((err) => showGlobalError(formatError(err)));
  });

  document.getElementById("participations-page-size")?.addEventListener("change", (e) => {
    state.participationsQuery.pageSize = Number(e.target.value) || 50;
    state.participationsQuery.page = 1;
    loadParticipations().catch((err) => showGlobalError(formatError(err)));
  });

  document.getElementById("participations-prev-btn")?.addEventListener("click", () => {
    if (state.participationsQuery.page > 1) {
      state.participationsQuery.page -= 1;
      loadParticipations().catch((err) => showGlobalError(formatError(err)));
    }
  });

  document.getElementById("participations-next-btn")?.addEventListener("click", () => {
    const totalPages = Math.max(
      1,
      Math.ceil(state.participationsQuery.total / state.participationsQuery.pageSize),
    );
    if (state.participationsQuery.page < totalPages) {
      state.participationsQuery.page += 1;
      loadParticipations().catch((err) => showGlobalError(formatError(err)));
    }
  });

  // Delegated click handler on #individual-records-tbody (replaces buggy nested listeners)
  document.getElementById("individual-records-tbody")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-adjust-action]");
    if (!btn) return;
    openAdjustModal(btn.getAttribute("data-id"), btn.getAttribute("data-adjust-action"));
  });

  document.getElementById("adjust-action-select")?.addEventListener("change", syncAdjustResultVisibility);
  document.getElementById("adjust-modal-form")?.addEventListener("submit", handleAdjustSubmit);

  // 03 // Provisioning Tabs & Forms
  document.querySelector(".tabs-bar")?.addEventListener("click", (e) => {
    const tabBtn = e.target.closest("button[data-tab]");
    if (!tabBtn) return;
    activateProvisioningTab(tabBtn.getAttribute("data-tab"));
  });

  document.getElementById("new-role")?.addEventListener("change", syncCreateUserRoleUI);
  document.getElementById("new-college")?.addEventListener("change", syncCreateCustomCollegeUI);
  document.getElementById("create-user-form")?.addEventListener("submit", handleCreateUserSubmit);

  document.getElementById("copy-created-details-btn")?.addEventListener("click", async () => {
    if (!state.lastCreatedSummaryText) return;
    try {
      await navigator.clipboard.writeText(state.lastCreatedSummaryText);
      showToast("Account details copied to clipboard.", "success");
    } catch (_) {
      showToast("Clipboard unavailable in this browser context.", "error");
    }
  });

  // Manage Accounts Directory & Edit Modal
  document.getElementById("users-role-filter")?.addEventListener("change", () => {
    loadUsersDirectory().catch((err) => showGlobalError(formatError(err)));
  });
  document.getElementById("users-refresh-btn")?.addEventListener("click", () => {
    loadUsersDirectory().catch((err) => showGlobalError(formatError(err)));
  });
  document.getElementById("users-search")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      loadUsersDirectory().catch((err) => showGlobalError(formatError(err)));
    }
  });
  document.getElementById("users-directory-tbody")?.addEventListener("click", (e) => {
    const btn = e.target.closest('button[data-user-action="edit"]');
    if (!btn) return;
    openEditUserModal(btn.getAttribute("data-id"));
  });
  document.getElementById("edit-user-form")?.addEventListener("submit", handleEditUserSubmit);

  // Games CRUD Manager
  document.getElementById("game-create-form")?.addEventListener("submit", handleGameCreateSubmit);
  document.getElementById("games-tbody")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-game-action]");
    if (!btn) return;
    const gameId = Number(btn.getAttribute("data-id"));
    const action = btn.getAttribute("data-game-action");
    const alertBox = document.getElementById("games-alert");

    if (action === "edit") {
      hideInlineAlert(alertBox);
      state.editingGameId = gameId;
      renderGamesManagerTable();
      return;
    }
    if (action === "cancel-edit") {
      hideInlineAlert(alertBox);
      state.editingGameId = null;
      renderGamesManagerTable();
      return;
    }
    if (action === "save-edit") {
      const rowEl = btn.closest("tr");
      if (rowEl) {
        await handleGameInlineSave(gameId, rowEl, btn);
      }
      return;
    }
    if (action === "toggle") {
      hideInlineAlert(alertBox);
      const nextActive = btn.getAttribute("data-next-active") === "true";
      btn.disabled = true;
      try {
        const updated = await apiFetch(`/api/admin/games/${gameId}`, {
          method: "PATCH",
          autoIdempotency: true,
          body: JSON.stringify({ is_active: nextActive }),
        });
        showInlineAlert(
          alertBox,
          `Game "${updated.game_name}" is now ${updated.is_active ? "Active" : "Inactive"}.`,
          "success",
        );
        showToast(
          `${updated.game_name} ${updated.is_active ? "activated" : "deactivated"}.`,
          "success",
        );
        await Promise.all([
          loadProvisioningOptions(),
          loadLiveGraphSnapshot(),
          loadUsersDirectory(),
          loadAuditLogs(),
        ]);
      } catch (err) {
        showInlineAlert(alertBox, formatError(err, "Failed to update game status"), "error");
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (action === "delete") {
      hideInlineAlert(alertBox);
      openDeleteGameModal(gameId);
    }
  });
  document.getElementById("delete-game-form")?.addEventListener("submit", handleDeleteGameSubmit);

  // CC Codes & College Registry Delegated Handlers
  document.getElementById("cc-create-form")?.addEventListener("submit", handleCCCreateSubmit);
  document.getElementById("cc-codes-tbody")?.addEventListener("click", async (e) => {
    const btn = e.target.closest('button[data-cc-action="toggle"]');
    if (!btn) return;
    const ccId = Number(btn.getAttribute("data-id"));
    const nextActive = btn.getAttribute("data-next-active") === "true";
    const alertBox = document.getElementById("cc-alert");
    hideInlineAlert(alertBox);
    try {
      const updated = await apiFetch(`/api/admin/cc-codes/${ccId}`, {
        method: "PATCH",
        autoIdempotency: true,
        body: JSON.stringify({ is_active: nextActive }),
      });
      showInlineAlert(
        alertBox,
        `CC code ${updated.code} is now ${updated.is_active ? "Active" : "Inactive"}.`,
        "success",
      );
      await Promise.all([loadProvisioningOptions(), loadAuditLogs()]);
    } catch (err) {
      showInlineAlert(alertBox, formatError(err, "Failed to update CC code"), "error");
    }
  });

  document.getElementById("college-create-form")?.addEventListener("submit", handleCollegeCreateSubmit);
  document.getElementById("colleges-tbody")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-college-action]");
    if (!btn) return;
    const collegeId = Number(btn.getAttribute("data-id"));
    const action = btn.getAttribute("data-college-action");
    if (action === "merge") {
      openMergeCollegeModal(collegeId);
      return;
    }
    if (action === "approve") {
      const alertBox = document.getElementById("college-alert");
      hideInlineAlert(alertBox);
      try {
        const updated = await apiFetch(`/api/admin/colleges/${collegeId}`, {
          method: "PATCH",
          autoIdempotency: true,
          body: JSON.stringify({ approved: true }),
        });
        showInlineAlert(alertBox, `Approved college ${updated.name}.`, "success");
        await Promise.all([loadProvisioningOptions(), loadAuditLogs()]);
      } catch (err) {
        showInlineAlert(alertBox, formatError(err, "Failed to approve college"), "error");
      }
    }
  });
  document.getElementById("merge-college-form")?.addEventListener("submit", handleMergeCollegeSubmit);

  // Bulk CSV Import
  document.getElementById("csv-file-input")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const alertBox = document.getElementById("csv-import-alert");
    hideInlineAlert(alertBox);
    try {
      document.getElementById("csv-text-input").value = await file.text();
    } catch (err) {
      showInlineAlert(alertBox, formatError(err, "Failed to read selected CSV file"), "error");
    }
  });
  document.getElementById("csv-sample-btn")?.addEventListener("click", downloadSampleCSV);
  document.getElementById("csv-import-form")?.addEventListener("submit", handleCSVImportSubmit);

  // 04 // System Audit Log & Volunteer Scan Summary
  document.getElementById("volunteer-scan-summary-grid")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-filter-actor]");
    if (!btn) return;
    const actorId = btn.getAttribute("data-filter-actor") || "";
    document.getElementById("audit-actor-filter").value = actorId;
    state.auditQuery.actorId = actorId;
    state.auditQuery.currentCursor = null;
    state.auditQuery.cursorHistory = [];
    loadAuditLogs().catch((err) => showGlobalError(formatError(err)));
  });

  document.getElementById("audit-filter-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    state.auditQuery.action = document.getElementById("audit-action-filter").value;
    state.auditQuery.actorId = document.getElementById("audit-actor-filter").value;
    state.auditQuery.limit = Number(document.getElementById("audit-limit-select").value) || 50;
    state.auditQuery.currentCursor = null;
    state.auditQuery.cursorHistory = [];
    loadAuditLogs().catch((err) => showGlobalError(formatError(err)));
  });

  document.getElementById("audit-filter-clear-btn")?.addEventListener("click", () => {
    document.getElementById("audit-filter-form").reset();
    state.auditQuery = {
      limit: 50,
      currentCursor: null,
      cursorHistory: [],
      nextCursor: null,
      action: "",
      actorId: "",
    };
    loadAuditLogs().catch((err) => showGlobalError(formatError(err)));
  });

  document.getElementById("audit-next-btn")?.addEventListener("click", () => {
    if (state.auditQuery.nextCursor === null) return;
    state.auditQuery.cursorHistory.push(state.auditQuery.currentCursor);
    state.auditQuery.currentCursor = state.auditQuery.nextCursor;
    loadAuditLogs().catch((err) => showGlobalError(formatError(err)));
  });

  document.getElementById("audit-prev-btn")?.addEventListener("click", () => {
    if (state.auditQuery.cursorHistory.length === 0) return;
    state.auditQuery.currentCursor = state.auditQuery.cursorHistory.pop() ?? null;
    loadAuditLogs().catch((err) => showGlobalError(formatError(err)));
  });

  // Admin 2FA TOTP Modal
  document.getElementById("totp-generate-btn")?.addEventListener("click", handleTOTPSetup);
  document.getElementById("totp-confirm-form")?.addEventListener("submit", handleTOTPConfirm);

  document.addEventListener("visibilitychange", () => {
    handleVisibilityChange().catch(() => {});
  });

  window.addEventListener("pagehide", () => {
    state.isUnloading = true;
    closeLiveStream();
  });
  window.addEventListener("beforeunload", () => {
    state.isUnloading = true;
    closeLiveStream();
  });
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
async function init() {
  const user = await requireAuthPage(["admin"]);
  if (!user) return;

  state.appShell = initAppShell({
    subtitle: "ADMIN CONTROL",
    activePath: "/admin",
    onRefresh: refreshAllDashboardData,
    showRefresh: true,
  });

  bindEventsOnce();
  syncCreateUserRoleUI();
  clearGlobalError();

  let bootstrapData = null;
  try {
    bootstrapData = await apiFetch("/api/admin/bootstrap", { method: "GET" });
  } catch (_) {
    bootstrapData = null;
  }

  let healthSummary = null;
  if (bootstrapData && typeof bootstrapData === "object") {
    applyProvisioningState({
      colleges: bootstrapData.colleges,
      games: bootstrapData.games,
      ccCodes: bootstrapData.cc_codes,
    });
    if (bootstrapData.dashboard) {
      applyDashboardSummary(bootstrapData.dashboard);
    }
    if (bootstrapData.audit_mode && state.appShell?.setAuditModeUI) {
      state.appShell.setAuditModeUI(bootstrapData.audit_mode);
    }
    if (bootstrapData.health_summary && typeof bootstrapData.health_summary === "object") {
      healthSummary = bootstrapData.health_summary;
    }
    await Promise.all([
      loadLiveGraphSnapshot(),
      loadParticipations(),
      loadUsersDirectory(),
      loadAuditLogs(),
    ]).catch((err) => showGlobalError(formatError(err, "Failed to load admin control data")));
  } else {
    const [health] = await Promise.all([
      apiFetch("/api/health", { skipAuthRefresh: true }).catch(() => null),
      refreshAllDashboardData(),
    ]);
    healthSummary = health;
  }

  if (!healthSummary || !("serverless_polling" in healthSummary)) {
    healthSummary = await apiFetch("/api/health", { skipAuthRefresh: true }).catch(() => null);
  }

  if (healthSummary?.serverless_polling === true) {
    state.isServerlessPolling = true;
    setStreamStatus("STREAM: POLLING", "winner");
    startSnapshotPolling();
    return;
  }
  connectLiveStream();
}

init();
