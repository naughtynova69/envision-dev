const INTRO_SEEN_KEY = "envision_intro_seen";
const COUNT_DURATION_MS = 260;
const EXIT_TRANSITION_MS = 220;
const EXIT_FALLBACK_PAD_MS = 80;
const SAFETY_TIMEOUT_MS = 700;

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function readIntroSeen() {
  try {
    return Boolean(window.sessionStorage.getItem(INTRO_SEEN_KEY));
  } catch {
    // Skip intro when sessionStorage is blocked so it cannot replay every navigation.
    return true;
  }
}

function markIntroSeen() {
  try {
    window.sessionStorage.setItem(INTRO_SEEN_KEY, "1");
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

function prefersReducedMotion() {
  try {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

function shouldActivateLoader() {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (document.body?.dataset?.cinematicLoader !== "true") {
    return false;
  }
  if (readIntroSeen()) {
    return false;
  }
  if (prefersReducedMotion()) {
    return false;
  }
  if (document.querySelector(".fx-loader")) {
    return false;
  }
  return true;
}

function formatPercent(value) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  return `${String(clamped).padStart(3, "0")}%`;
}

function applyFallbackStyles(els) {
  const { overlay, curtainTop, curtainBottom, content, kicker, counter, bar, fill } = els;
  Object.assign(overlay.style, {
    position: "fixed",
    inset: "0",
    zIndex: "200",
    display: "grid",
    placeItems: "center",
    overflow: "hidden",
    background: "transparent",
    color: "#F4F4F8",
  });

  const curtainBase = {
    position: "absolute",
    left: "0",
    right: "0",
    height: "50.5%",
    background: "#050507",
    transition: `transform ${EXIT_TRANSITION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
    willChange: "transform",
  };
  Object.assign(curtainTop.style, curtainBase, {
    top: "0",
    borderBottom: "1px solid rgba(255, 255, 255, 0.14)",
  });
  Object.assign(curtainBottom.style, curtainBase, {
    bottom: "0",
    borderTop: "1px solid rgba(255, 255, 255, 0.14)",
  });
  Object.assign(content.style, {
    position: "relative",
    zIndex: "1",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "0.75rem",
    width: "min(420px, 82vw)",
    transition: `opacity ${Math.round(EXIT_TRANSITION_MS * 0.5)}ms cubic-bezier(0.22, 1, 0.36, 1)`,
  });
  Object.assign(kicker.style, {
    fontFamily: '"JetBrains Mono", monospace',
    fontSize: "0.75rem",
    letterSpacing: "0.22em",
    textTransform: "uppercase",
    color: "#CCFF00",
  });
  Object.assign(counter.style, {
    fontFamily: '"Syne", "Space Grotesk", sans-serif',
    fontSize: "clamp(3.25rem, 11vw, 6.5rem)",
    fontWeight: "800",
    lineHeight: "0.9",
    letterSpacing: "-0.04em",
    fontVariantNumeric: "tabular-nums",
  });
  Object.assign(bar.style, {
    width: "100%",
    height: "3px",
    background: "rgba(255, 255, 255, 0.14)",
    overflow: "hidden",
  });
  Object.assign(fill.style, {
    width: "0%",
    height: "100%",
    background: "#CCFF00",
  });
}

export function initCinematicLoader() {
  if (!shouldActivateLoader()) {
    return { active: false, destroy() {} };
  }

  const overlay = document.createElement("div");
  overlay.className = "fx-loader";
  overlay.setAttribute("aria-hidden", "true");
  overlay.setAttribute("role", "presentation");
  overlay.style.pointerEvents = "none";
  overlay.style.setProperty("--loader-progress", "0");

  const curtainTop = document.createElement("div");
  curtainTop.className = "fx-loader-curtain fx-loader-curtain-top";

  const curtainBottom = document.createElement("div");
  curtainBottom.className = "fx-loader-curtain fx-loader-curtain-bottom";

  const content = document.createElement("div");
  content.className = "fx-loader-content";

  const kicker = document.createElement("div");
  kicker.className = "fx-loader-kicker";
  kicker.textContent = "ENVISION // 2026";

  const counter = document.createElement("div");
  counter.className = "fx-loader-counter tabular-nums";
  counter.textContent = "000%";

  const bar = document.createElement("div");
  bar.className = "fx-loader-bar";

  const fill = document.createElement("div");
  fill.className = "fx-loader-bar-fill";
  bar.appendChild(fill);

  content.append(kicker, counter, bar);
  overlay.append(curtainTop, curtainBottom, content);
  document.body.appendChild(overlay);

  let usedFallback = false;
  if (window.getComputedStyle(overlay).position !== "fixed") {
    usedFallback = true;
    applyFallbackStyles({
      overlay,
      curtainTop,
      curtainBottom,
      content,
      kicker,
      counter,
      bar,
      fill,
    });
  }
  const cssDrivesFillScale =
    !usedFallback &&
    window.getComputedStyle(fill).transform === "matrix(0, 0, 0, 1, 0, 0)";

  let rafId = 0;
  let exitTimer = 0;
  let safetyTimer = 0;
  let startTime = 0;
  let finishing = false;
  let removed = false;

  const onTransitionEnd = (event) => {
    if (
      event.target !== curtainTop &&
      event.target !== curtainBottom &&
      event.target !== overlay
    ) {
      return;
    }
    removeOverlay();
  };

  function cancelPending() {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (exitTimer) {
      window.clearTimeout(exitTimer);
      exitTimer = 0;
    }
    if (safetyTimer) {
      window.clearTimeout(safetyTimer);
      safetyTimer = 0;
    }
    overlay.removeEventListener("transitionend", onTransitionEnd);
  }

  function removeOverlay() {
    if (removed) {
      return;
    }
    removed = true;
    cancelPending();
    if (overlay.parentNode) {
      overlay.parentNode.removeChild(overlay);
    }
  }

  function setProgress(value) {
    const clamped = Math.max(0, Math.min(1, value));
    counter.textContent = formatPercent(clamped * 100);
    overlay.style.setProperty("--loader-progress", clamped.toFixed(4));
    if (!cssDrivesFillScale) {
      fill.style.width = `${(clamped * 100).toFixed(2)}%`;
    }
  }

  function finish() {
    if (finishing || removed) {
      return;
    }
    finishing = true;
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    setProgress(1);
    markIntroSeen();
    overlay.style.pointerEvents = "none";
    overlay.classList.add("is-done");
    if (usedFallback) {
      curtainTop.style.transform = "translateY(-100%)";
      curtainBottom.style.transform = "translateY(100%)";
      content.style.opacity = "0";
    }
    overlay.addEventListener("transitionend", onTransitionEnd);
    exitTimer = window.setTimeout(
      removeOverlay,
      EXIT_TRANSITION_MS + EXIT_FALLBACK_PAD_MS,
    );
  }

  function tick(now) {
    if (finishing || removed) {
      return;
    }
    if (!startTime) {
      startTime = now;
    }
    const elapsed = Math.max(0, now - startTime);
    const linear = Math.min(1, elapsed / COUNT_DURATION_MS);
    setProgress(easeOutCubic(linear));
    if (linear >= 1) {
      finish();
      return;
    }
    rafId = window.requestAnimationFrame(tick);
  }

  // Hard safety cap guarantees dismissal even if RAF or transitionend is throttled.
  safetyTimer = window.setTimeout(() => {
    markIntroSeen();
    removeOverlay();
  }, SAFETY_TIMEOUT_MS);

  rafId = window.requestAnimationFrame(tick);

  return {
    active: true,
    destroy: removeOverlay,
  };
}
