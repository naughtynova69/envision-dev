import { apiFetch, escapeHtml, getCurrentUserMeta, invalidateHealthCache, logout } from "./api.js";

const SVG_ICONS = {
  menu: `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>`,
  chevronRight: `<svg class="icon icon-sm brand-trigger-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>`,
  close: `<svg class="icon icon-md" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  home: `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5V21H3z"/><path d="M9 21v-6h6v6"/></svg>`,
  student: `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="4" y="14" width="6" height="6"/><path d="M14 14h2v2h-2zM18 14h2v2h-2zM14 18h6v2h-6z"/></svg>`,
  volunteer: `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M4 7V4h3M20 7V4h-3M4 17v3h3M20 17v3h-3"/><path d="M7 12h10"/></svg>`,
  admin: `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20v-4"/></svg>`,
  reset: `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 8v5l3 2"/></svg>`,
  refresh: `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>`,
  signOut: `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M9 21H4V3h5"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>`,
  shieldAlert: `<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M12 8v5M12 16h.01"/></svg>`,
};

const NAV_ITEMS = [
  {
    id: "home",
    label: "Home Page",
    href: "/home",
    roles: ["admin", "volunteer", "student"],
    icon: SVG_ICONS.home,
    tag: "LIVE GRAPH",
    cursor: "LIVE",
    danger: false,
  },
  {
    id: "student",
    label: "Student",
    href: "/student",
    roles: ["student"],
    icon: SVG_ICONS.student,
    tag: "QR PASS",
    cursor: "PASS",
    danger: false,
  },
  {
    id: "volunteer",
    label: "Volunteer",
    href: "/volunteer",
    roles: ["volunteer"],
    icon: SVG_ICONS.volunteer,
    tag: "SCANNER",
    cursor: "SCAN",
    danger: false,
  },
  {
    id: "admin",
    label: "Admin",
    href: "/admin",
    roles: ["admin"],
    icon: SVG_ICONS.admin,
    tag: "CONTROL",
    cursor: "ADMIN",
    danger: false,
  },
  {
    id: "reset",
    label: "Reset",
    href: "/reset",
    roles: ["admin"],
    icon: SVG_ICONS.reset,
    tag: "RECOVERY",
    cursor: "RESET",
    danger: true,
  },
];

let toastRegionEl = null;
let shellAbortController = null;

const DRAWER_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(DRAWER_FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.hasAttribute("disabled") || el.closest("[hidden], .hidden")) return false;
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      if (window.getComputedStyle(el).visibility === "hidden") return false;
    }
    return el.getClientRects().length > 0;
  });
}

function refreshFxInteractions() {
  try {
    if (
      typeof window !== "undefined" &&
      window.__ENVISION_FX__ &&
      window.__ENVISION_FX__.interactions &&
      typeof window.__ENVISION_FX__.interactions.refresh === "function"
    ) {
      window.__ENVISION_FX__.interactions.refresh();
    }
  } catch (_) {
    // Keep shell navigation resilient if motion layer is unavailable
  }
}

export function showToast(message, variant = "info", durationMs = 4200) {
  if (!toastRegionEl) {
    toastRegionEl = document.getElementById("app-toast-region");
    if (!toastRegionEl) {
      toastRegionEl = document.createElement("div");
      toastRegionEl.id = "app-toast-region";
      toastRegionEl.className = "toast-region";
      toastRegionEl.setAttribute("aria-live", "polite");
      toastRegionEl.setAttribute("aria-atomic", "true");
      document.body.appendChild(toastRegionEl);
    }
  }

  const toast = document.createElement("div");
  const cls =
    variant === "success"
      ? "toast toast-success"
      : variant === "error"
      ? "toast toast-error"
      : "toast";
  toast.className = cls;
  toast.innerHTML = `
    <span>${escapeHtml(message)}</span>
    <button type="button" class="btn btn-secondary btn-sm" data-cursor="CLOSE" aria-label="Dismiss notification">Close</button>
  `;
  const dismissBtn = toast.querySelector("button");
  const removeToast = () => {
    if (toast.parentNode) toast.parentNode.removeChild(toast);
  };
  dismissBtn.addEventListener("click", removeToast);
  toastRegionEl.appendChild(toast);
  if (durationMs > 0) {
    setTimeout(removeToast, durationMs);
  }
}

export function initAppShell({
  subtitle = "ENVISION TELEMETRY",
  activePage = "",
  activePath = typeof window !== "undefined" ? window.location.pathname : "/home",
  onRefresh = null,
  onAuditModeChange = null,
  showRefresh = true,
} = {}) {
  if (shellAbortController) {
    shellAbortController.abort();
  }
  shellAbortController = new AbortController();
  const { signal } = shellAbortController;

  const user = getCurrentUserMeta() || { full_name: "Authenticated User", role: "student" };
  const role = String(user.role || "").toLowerCase();
  const isAdmin = role === "admin";

  // 1. Ensure skip-to-content link exists
  if (!document.querySelector(".skip-link")) {
    const skip = document.createElement("a");
    skip.href = "#main-content";
    skip.className = "skip-link";
    skip.textContent = "Skip to main content";
    document.body.prepend(skip);
  }

  // 2. Render Liquid-Glass Topbar + Audit Freeze Banner + Left Drawer
  const topbarHost = document.getElementById("app-topbar") || document.querySelector("header.topbar");
  if (!topbarHost) {
    throw new Error("App shell requires #app-topbar or <header class=\"topbar\">");
  }

  topbarHost.className = "topbar glass-topbar";
  topbarHost.innerHTML = `
    <div class="brand">
      <button
        id="brand-drawer-trigger"
        class="brand-trigger"
        type="button"
        data-magnetic
        data-cursor="MENU"
        aria-expanded="false"
        aria-controls="app-nav-drawer"
        aria-label="Open navigation menu"
      >
        <span class="brand-badge">${SVG_ICONS.menu}<span>ENVISION</span></span>
        ${SVG_ICONS.chevronRight}
        <span class="brand-subtitle">${escapeHtml(subtitle)}</span>
      </button>
    </div>
    <div class="topbar-actions">
      ${
        isAdmin
          ? `<button id="audit-mode-toggle" class="audit-pill" type="button" data-magnetic data-cursor="AUDIT" aria-pressed="false" title="Toggle system Audit Mode & read-only freeze">
              <span class="audit-pill-dot" aria-hidden="true"></span>
              <span id="audit-mode-label">• AUDIT MODE: CHECKING</span>
            </button>`
          : `<span id="audit-mode-toggle" class="audit-pill" data-cursor="STATUS" role="status" aria-live="polite">
              <span class="audit-pill-dot" aria-hidden="true"></span>
              <span id="audit-mode-label">• AUDIT MODE: CHECKING</span>
            </span>`
      }
      ${
        showRefresh
          ? `<button id="nav-refresh-btn" class="btn btn-secondary btn-sm" type="button" data-magnetic data-cursor="SYNC">
              ${SVG_ICONS.refresh}<span>Refresh</span>
            </button>`
          : ""
      }
      <button id="nav-logout-btn" class="btn btn-secondary btn-sm" type="button" data-magnetic data-cursor="EXIT">
        ${SVG_ICONS.signOut}<span>Sign Out</span>
      </button>
    </div>
  `;

  let freezeBanner = document.getElementById("audit-freeze-banner");
  if (!freezeBanner) {
    freezeBanner = document.createElement("div");
    freezeBanner.id = "audit-freeze-banner";
    freezeBanner.className = "audit-freeze-banner audit-banner hidden";
    freezeBanner.setAttribute("role", "status");
    freezeBanner.setAttribute("aria-live", "polite");
    topbarHost.insertAdjacentElement("afterend", freezeBanner);
  }

  let drawerBackdrop = document.getElementById("app-nav-backdrop");
  if (!drawerBackdrop) {
    drawerBackdrop = document.createElement("div");
    drawerBackdrop.id = "app-nav-backdrop";
    drawerBackdrop.className = "nav-drawer-backdrop nav-drawer-backdrop-glass";
    drawerBackdrop.setAttribute("aria-hidden", "true");
    document.body.appendChild(drawerBackdrop);
  }

  let drawerEl = document.getElementById("app-nav-drawer");
  if (!drawerEl) {
    drawerEl = document.createElement("aside");
    drawerEl.id = "app-nav-drawer";
    drawerEl.className = "nav-drawer nav-drawer-glass";
    drawerEl.setAttribute("aria-label", "Primary navigation");
    drawerEl.setAttribute("aria-hidden", "true");
    drawerEl.setAttribute("data-lenis-prevent", "");
    if ("inert" in drawerEl) {
      drawerEl.inert = true;
    }
    document.body.appendChild(drawerEl);
  }

  const visibleItems = NAV_ITEMS.filter((item) => item.roles.includes(role));
  const rawActive = String(activePage || activePath || "/").trim().toLowerCase();
  const normalizedActive = rawActive.startsWith("/") ? rawActive.replace(/\/+$/, "") || "/" : `/${rawActive}`;

  drawerEl.innerHTML = `
    <div class="nav-drawer-header nav-drawer-header-glass">
      <div class="brand">
        <span class="brand-badge">ENVISION</span>
        <span class="brand-subtitle">NAVIGATION</span>
      </div>
      <button id="nav-drawer-close" class="nav-drawer-close" type="button" data-magnetic data-cursor="CLOSE" aria-label="Close navigation menu">
        ${SVG_ICONS.close}
      </button>
    </div>
    <div class="nav-drawer-user nav-drawer-user-glass">
      <div class="nav-drawer-user-name">${escapeHtml(user.full_name || "User")}</div>
      <div class="nav-drawer-user-meta">
        <span class="pill ${role === "admin" ? "pill-winner" : "pill-participated"}">${escapeHtml(role || "user")}</span>
        ${user.college_name ? `<span>${escapeHtml(user.college_name)}</span>` : ""}
      </div>
    </div>
    <div class="nav-drawer-section-label">Role Workspaces</div>
    <ul class="nav-list">
      ${visibleItems
        .map((item) => {
          const isCurrent = normalizedActive === item.href || rawActive === item.id;
          const classes = [
            "nav-link",
            "nav-link-glass",
            isCurrent ? "is-active" : "",
            item.danger ? "nav-link-danger" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return `
            <li>
              <a
                href="${item.href}"
                class="${classes}"
                data-cursor="${escapeHtml(item.cursor || "OPEN")}"
                ${isCurrent ? 'aria-current="page"' : ""}
              >
                <span class="nav-link-main">${item.icon}<span>${escapeHtml(item.label)}</span></span>
                <span class="nav-link-tag">${escapeHtml(item.tag)}</span>
              </a>
            </li>
          `;
        })
        .join("")}
    </ul>
    <div class="nav-drawer-footer nav-drawer-footer-glass">
      <button id="drawer-logout-btn" class="btn btn-danger btn-block" type="button" data-magnetic data-cursor="EXIT">
        ${SVG_ICONS.signOut}<span>Sign Out</span>
      </button>
    </div>
  `;

  // 3. Drawer open/close behavior & focus management
  const triggerBtn = document.getElementById("brand-drawer-trigger");
  const closeBtn = document.getElementById("nav-drawer-close");

  function openDrawer() {
    if ("inert" in drawerEl) {
      drawerEl.inert = false;
    }
    drawerEl.classList.add("is-open");
    drawerEl.setAttribute("aria-hidden", "false");
    drawerBackdrop.classList.add("is-open");
    triggerBtn.setAttribute("aria-expanded", "true");
    closeBtn.focus();
  }

  function closeDrawer(restoreFocus = false) {
    drawerEl.classList.remove("is-open");
    drawerEl.setAttribute("aria-hidden", "true");
    if ("inert" in drawerEl) {
      drawerEl.inert = true;
    }
    drawerBackdrop.classList.remove("is-open");
    triggerBtn.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      triggerBtn.focus();
    }
  }

  triggerBtn.addEventListener(
    "click",
    () => {
      if (drawerEl.classList.contains("is-open")) {
        closeDrawer(true);
      } else {
        openDrawer();
      }
    },
    { signal }
  );
  closeBtn.addEventListener("click", () => closeDrawer(true), { signal });
  drawerBackdrop.addEventListener("click", () => closeDrawer(true), { signal });

  document.addEventListener(
    "keydown",
    (event) => {
      if (!drawerEl.classList.contains("is-open")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        closeDrawer(true);
        return;
      }
      if (event.key === "Tab") {
        const focusables = getFocusableElements(drawerEl);
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (!drawerEl.contains(active) || active === first) {
            event.preventDefault();
            last.focus();
          }
        } else if (!drawerEl.contains(active) || active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    },
    { signal }
  );

  // 4. Logout buttons
  document.getElementById("nav-logout-btn").addEventListener("click", () => logout(), { signal });
  document.getElementById("drawer-logout-btn").addEventListener("click", () => logout(), { signal });

  // 5. Refresh button with in-flight debounce
  const refreshBtn = document.getElementById("nav-refresh-btn");
  let refreshInFlight = false;
  if (refreshBtn) {
    refreshBtn.addEventListener(
      "click",
      async () => {
        if (refreshInFlight) return;
        refreshInFlight = true;
        refreshBtn.disabled = true;
        const labelSpan = refreshBtn.querySelector("span");
        if (labelSpan) labelSpan.textContent = "Refreshing...";
        try {
          invalidateHealthCache();
          await refreshAuditMode(true);
          if (typeof onRefresh === "function") {
            await onRefresh();
          }
        } catch (err) {
          showToast(err?.message || "Refresh failed", "error");
        } finally {
          refreshInFlight = false;
          refreshBtn.disabled = false;
          if (labelSpan) labelSpan.textContent = "Refresh";
        }
      },
      { signal }
    );
  }

  // 6. Backend-synced Audit Mode badge / toggle
  const auditBtn = document.getElementById("audit-mode-toggle");
  const auditLabel = document.getElementById("audit-mode-label");
  let currentAuditState = { enabled: false, read_only_freeze: false, updated_at: null };
  let auditToggleInFlight = false;

  function setAuditModeUI(state) {
    const enabled = Boolean(state?.enabled);
    const frozen = Boolean(state?.read_only_freeze);
    currentAuditState = {
      enabled,
      read_only_freeze: frozen,
      updated_at: state?.updated_at || null,
    };

    auditBtn.classList.remove("is-enabled", "is-frozen");
    if (frozen) {
      auditBtn.classList.add("is-frozen");
      auditLabel.textContent = "• AUDIT MODE: FROZEN";
    } else if (enabled) {
      auditBtn.classList.add("is-enabled");
      auditLabel.textContent = "• AUDIT MODE: ACTIVE";
    } else {
      auditLabel.textContent = "• AUDIT MODE: OFF";
    }

    if (isAdmin) {
      auditBtn.setAttribute("aria-pressed", String(enabled || frozen));
    }

    if (frozen || enabled) {
      freezeBanner.classList.remove("hidden", "is-monitoring");
      if (!frozen) {
        freezeBanner.classList.add("is-monitoring");
      }
      freezeBanner.innerHTML = `
        <div class="audit-freeze-banner-inner">
          <span class="audit-freeze-banner-title">
            ${SVG_ICONS.shieldAlert}
            <span>${frozen ? "AUDIT MODE ACTIVE — READ-ONLY FREEZE ENGAGED" : "AUDIT MODE ACTIVE — ENHANCED MONITORING"}</span>
          </span>
          <span class="muted">
            ${
              frozen
                ? "Non-admin score submissions and registrations return 423 LOCKED until unfrozen."
                : "System audit telemetry is elevated."
            }
          </span>
        </div>
      `;
    } else {
      freezeBanner.classList.add("hidden");
      freezeBanner.innerHTML = "";
    }

    if (typeof onAuditModeChange === "function") {
      try {
        onAuditModeChange({ ...currentAuditState });
      } catch (_) {
        // Ignore listener errors so shell UI stays intact
      }
    }

    window.dispatchEvent(
      new CustomEvent("envision:audit-mode-changed", { detail: { ...currentAuditState } })
    );
  }

  async function refreshAuditMode(forceFresh = false) {
    const force = Boolean(
      typeof forceFresh === "object" && forceFresh !== null ? forceFresh.force : forceFresh
    );
    try {
      if (force) {
        invalidateHealthCache();
      }
      const health = await apiFetch("/api/health", {
        method: "GET",
        skipAuthRefresh: true,
        bypassDedupe: force,
      });
      if (health && health.audit_mode) {
        setAuditModeUI(health.audit_mode);
        return health.audit_mode;
      }
      if (isAdmin) {
        const state = await apiFetch("/api/admin/system/audit-mode", {
          method: "GET",
          bypassDedupe: force,
        });
        setAuditModeUI(state);
        return state;
      }
      return currentAuditState;
    } catch (_) {
      auditLabel.textContent = "• AUDIT MODE";
      return currentAuditState;
    }
  }

  if (isAdmin) {
    auditBtn.addEventListener(
      "click",
      async () => {
      if (auditToggleInFlight) return;
      auditToggleInFlight = true;
      auditBtn.disabled = true;
      const nextEnabled = !(currentAuditState.enabled || currentAuditState.read_only_freeze);
      try {
        const updated = await apiFetch("/api/admin/system/audit-mode", {
          method: "POST",
          autoIdempotency: true,
          body: JSON.stringify({
            enabled: nextEnabled,
            read_only_freeze: nextEnabled,
          }),
        });
        invalidateHealthCache();
        setAuditModeUI(updated);
        showToast(
          nextEnabled
            ? "Audit Mode & Read-Only Freeze enabled."
            : "Audit Mode disabled; normal submissions resumed.",
          "success"
        );
      } catch (err) {
        showToast(err?.toDisplayString ? err.toDisplayString() : err.message || "Failed to toggle Audit Mode", "error");
      } finally {
        auditToggleInFlight = false;
        auditBtn.disabled = false;
      }
    },
    { signal }
  );
  }

  // Bind micro-interactions on dynamically mounted topbar/drawer controls
  refreshFxInteractions();

  // Initial sync
  refreshAuditMode();

  return {
    setAuditModeUI,
    refreshAuditMode,
    openDrawer,
    closeDrawer,
    getAuditState: () => ({ ...currentAuditState }),
  };
}

export function initShell(options = {}) {
  return initAppShell(options);
}

export function renderShell(options = {}) {
  return initAppShell(options);
}
