/**
 * Envision 2026 — Micro-interactions module
 * Pure ES module with zero external imports.
 *
 * Exports:
 *   initInteractions() -> { refresh(), destroy() }
 */

const FINE_POINTER_QUERY = "(hover: hover) and (pointer: fine)";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

const DOT_LERP = 0.45;
const RING_LERP = 0.18;
const SETTLE_EPSILON = 0.05;

const MAX_TILT_DEG = 7;
const TILT_PERSPECTIVE_PX = 900;
const TILT_LIFT_PX = 4;
const TILT_MOVE_TRANSITION = "transform 110ms cubic-bezier(0.22, 1, 0.36, 1)";
const TILT_SPRING_TRANSITION = "transform 480ms cubic-bezier(0.22, 1, 0.36, 1)";
const TILT_PAUSE_TRANSITION = "transform 280ms cubic-bezier(0.22, 1, 0.36, 1)";

const MAX_MAGNETIC_PX = 7;
const MAGNETIC_PULL = 0.28;
const MAGNETIC_MOVE_TRANSITION = "transform 120ms cubic-bezier(0.22, 1, 0.36, 1), scale 280ms cubic-bezier(0.22, 1, 0.36, 1)";
const MAGNETIC_SPRING_TRANSITION = "transform 280ms cubic-bezier(0.22, 1, 0.36, 1), scale 280ms cubic-bezier(0.22, 1, 0.36, 1)";
const MAGNETIC_PRESS_SCALE = 0.96;

const ACTION_CURSOR_SELECTOR = "a, button, [data-magnetic], [role='tab'], summary";
const TEXT_ELEMENT_SELECTOR =
  "p, h1, h2, h3, h4, h5, h6, li, td, th, code, pre, blockquote, label, input, textarea, [contenteditable='true'], .detail-value, .qr-token-text, .card-copy, .page-subtitle, .step-desc, .alert, .field-hint, .field-error";
const FOCUS_PAUSE_SELECTOR = "input, select, textarea, iframe";

function hasActiveTextSelection() {
  try {
    const sel = window.getSelection?.();
    return Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
  } catch {
    return false;
  }
}

function isOverSelectableText(target) {
  if (!(target instanceof Element)) return false;
  if (target.closest(ACTION_CURSOR_SELECTOR)) return false;
  return Boolean(target.closest(TEXT_ELEMENT_SELECTOR));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function noopController() {
  return {
    refresh() {},
    destroy() {},
  };
}

function supportsEnhancedInteractions() {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    !document.body ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }

  const hasFinePointer = window.matchMedia(FINE_POINTER_QUERY).matches;
  const prefersReducedMotion = window.matchMedia(REDUCED_MOTION_QUERY).matches;
  return hasFinePointer && !prefersReducedMotion;
}

function inferLabelFromText(raw) {
  if (!raw) return "";
  const text = raw.toLowerCase();

  if (/\b(copy|share|token)\b/.test(text)) return "COPY";
  if (/\b(scan|qr|camera)\b/.test(text)) return "SCAN";
  if (/\b(drag|slider|resize|reorder)\b/.test(text)) return "DRAG";
  if (/\b(register|sign\s*up|signup|claim)\b/.test(text)) return "REGISTER";
  if (/\b(log\s*in|login|sign\s*in|signin|enter\s*portal)\b/.test(text)) return "LOGIN";
  if (/\b(download|export)\b/.test(text)) return "DOWNLOAD";
  if (/\b(explore|live|leaderboard|arena|dashboard|home)\b/.test(text)) return "EXPLORE";
  if (/\b(view|open|details|inspect|preview)\b/.test(text)) return "VIEW";
  return "";
}

function resolveCursorLabel(el) {
  if (!(el instanceof Element)) return "";

  const explicit = el.getAttribute("data-cursor");
  if (explicit !== null) {
    const normalized = explicit.trim().toUpperCase();
    if (!normalized || normalized === "NONE" || normalized === "DEFAULT") {
      return "";
    }
    return normalized;
  }

  const tag = el.tagName;

  if (tag === "SELECT") {
    return "SELECT";
  }

  if (tag === "TEXTAREA") {
    return "";
  }

  if (tag === "INPUT") {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (type === "range") return "DRAG";
    if (type === "checkbox" || type === "radio") return "SELECT";
    if (type === "submit" || type === "button" || type === "reset") {
      const hint = [
        el.id,
        el.getAttribute("aria-label") || "",
        el.getAttribute("value") || "",
      ].join(" ");
      return inferLabelFromText(hint) || (type === "submit" ? "LOGIN" : "CLICK");
    }
    return "";
  }

  const hint = [
    el.id,
    el.getAttribute("href") || "",
    el.getAttribute("aria-label") || "",
    (el.textContent || "").slice(0, 64),
  ].join(" ");

  const inferred = inferLabelFromText(hint);
  if (inferred) return inferred;

  if (tag === "A") return "VIEW";
  if (tag === "BUTTON") {
    const btnType = (el.getAttribute("type") || "").toLowerCase();
    return btnType === "submit" ? "SUBMIT" : "CLICK";
  }

  return "";
}

function hasFocusedInputInside(card) {
  const active = document.activeElement;
  if (!(active instanceof Element)) return false;
  return card.contains(active) && active.matches(FOCUS_PAUSE_SELECTOR);
}

function createCursorElement(className) {
  const el = document.createElement("div");
  el.className = className;
  el.setAttribute("aria-hidden", "true");
  el.style.opacity = "0";
  return el;
}

export function initInteractions() {
  if (!supportsEnhancedInteractions()) {
    return noopController();
  }

  let destroyed = false;

  const body = document.body;
  const finePointerMql = window.matchMedia(FINE_POINTER_QUERY);
  const reducedMotionMql = window.matchMedia(REDUCED_MOTION_QUERY);

  const injectedCursorNodes = [];
  const ensureCursorNode = (className) => {
    let el = document.querySelector(`.${className}`);
    if (!el) {
      el = createCursorElement(className);
      body.appendChild(el);
      injectedCursorNodes.push(el);
    } else {
      el.style.opacity = "0";
    }
    return el;
  };

  const cursorDot = ensureCursorNode("fx-cursor");
  const cursorRing = ensureCursorNode("fx-cursor-ring");
  const cursorBadge = ensureCursorNode("fx-cursor-badge");
  body.classList.add("has-fx-cursor");

  let dotX = 0;
  let dotY = 0;
  let ringX = 0;
  let ringY = 0;
  let targetX = 0;
  let targetY = 0;
  let hasPosition = false;
  let cursorVisible = false;
  let pointerDown = false;
  let overText = false;
  let currentBadgeLabel = "";
  let cursorRafId = 0;

  const tiltBindings = new Map();
  const magneticBindings = new Map();

  function syncSelectingState() {
    const selecting = pointerDown || hasActiveTextSelection();
    body.classList.toggle("is-selecting-text", selecting);
    if (selecting || overText) {
      cursorRing.classList.add("is-hidden");
      cursorBadge.classList.add("is-hidden");
    } else if (cursorVisible) {
      cursorRing.classList.remove("is-hidden");
      cursorBadge.classList.toggle("is-hidden", !currentBadgeLabel);
    }
    return selecting;
  }

  function applyCursorTransform(el, x, y) {
    el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
  }

  function renderCursorPositions() {
    applyCursorTransform(cursorDot, dotX, dotY);
    applyCursorTransform(cursorRing, ringX, ringY);
    applyCursorTransform(cursorBadge, ringX, ringY);
  }

  function stopCursorRaf() {
    if (cursorRafId !== 0) {
      window.cancelAnimationFrame(cursorRafId);
      cursorRafId = 0;
    }
  }

  function tickCursor() {
    cursorRafId = 0;
    if (destroyed || !cursorVisible || document.hidden) {
      return;
    }

    dotX += (targetX - dotX) * DOT_LERP;
    dotY += (targetY - dotY) * DOT_LERP;
    ringX += (targetX - ringX) * RING_LERP;
    ringY += (targetY - ringY) * RING_LERP;

    const settled =
      Math.abs(targetX - dotX) < SETTLE_EPSILON &&
      Math.abs(targetY - dotY) < SETTLE_EPSILON &&
      Math.abs(targetX - ringX) < SETTLE_EPSILON &&
      Math.abs(targetY - ringY) < SETTLE_EPSILON;

    if (settled) {
      dotX = targetX;
      dotY = targetY;
      ringX = targetX;
      ringY = targetY;
    }

    renderCursorPositions();

    if (!settled) {
      cursorRafId = window.requestAnimationFrame(tickCursor);
    }
  }

  function scheduleCursorRaf() {
    if (!destroyed && cursorVisible && !document.hidden && cursorRafId === 0) {
      cursorRafId = window.requestAnimationFrame(tickCursor);
    }
  }

  function setCursorPressed(pressed) {
    cursorDot.classList.toggle("is-pressed", pressed);
    cursorRing.classList.toggle("is-pressed", pressed);
    cursorBadge.classList.toggle("is-pressed", pressed);
  }

  function setCursorTargetFromEvent(eventTarget) {
    if (!(eventTarget instanceof Element)) {
      overText = false;
      updateCursorContext(null);
      syncSelectingState();
      return;
    }
    overText = isOverSelectableText(eventTarget);
    if (overText || pointerDown || hasActiveTextSelection()) {
      updateCursorContext(null);
      syncSelectingState();
      return;
    }
    const actionEl = eventTarget.closest(ACTION_CURSOR_SELECTOR);
    updateCursorContext(actionEl);
    syncSelectingState();
  }

  function updateCursorContext(interactiveEl) {
    const isInteractive = Boolean(interactiveEl);
    const nextLabel = isInteractive ? resolveCursorLabel(interactiveEl) : "";
    const showBadge = nextLabel.length > 0;

    if (nextLabel !== currentBadgeLabel) {
      currentBadgeLabel = nextLabel;
      cursorBadge.textContent = nextLabel;
    }

    cursorDot.classList.toggle("is-active", cursorVisible && isInteractive);
    cursorDot.classList.toggle("is-badge", cursorVisible && showBadge);
    cursorRing.classList.toggle("is-active", cursorVisible && isInteractive);
    cursorRing.classList.toggle("is-badge", cursorVisible && showBadge);
    cursorBadge.classList.toggle("is-active", cursorVisible && showBadge);
    cursorBadge.classList.toggle("is-badge", cursorVisible && showBadge);
    cursorBadge.style.opacity = cursorVisible && showBadge ? "" : "0";
  }

  function showCursor() {
    if (cursorVisible) return;
    cursorVisible = true;
    cursorDot.style.opacity = "";
    cursorRing.style.opacity = "";
    cursorBadge.style.opacity = currentBadgeLabel ? "" : "0";
  }

  function hideCursor() {
    cursorVisible = false;
    hasPosition = false;
    stopCursorRaf();
    setCursorPressed(false);
    cursorDot.classList.remove("is-active", "is-badge");
    cursorRing.classList.remove("is-active", "is-badge");
    cursorBadge.classList.remove("is-active", "is-badge");
    cursorDot.style.opacity = "0";
    cursorRing.style.opacity = "0";
    cursorBadge.style.opacity = "0";
  }

  function handlePointerMove(event) {
    if (destroyed || event.pointerType === "touch") return;

    targetX = event.clientX;
    targetY = event.clientY;

    if (!hasPosition) {
      dotX = targetX;
      dotY = targetY;
      ringX = targetX;
      ringY = targetY;
      hasPosition = true;
      renderCursorPositions();
    }

    showCursor();
    setCursorTargetFromEvent(event.target);
    scheduleCursorRaf();
  }

  function handlePointerOver(event) {
    if (destroyed || event.pointerType === "touch") return;
    if (cursorVisible) {
      setCursorTargetFromEvent(event.target);
    }
  }

  function handlePointerDown(event) {
    if (destroyed || event.pointerType === "touch") return;
    pointerDown = true;
    setCursorPressed(true);
    syncSelectingState();
  }

  function handlePointerUp() {
    if (destroyed) return;
    pointerDown = false;
    setCursorPressed(false);
    syncSelectingState();
  }

  function handleSelectionChange() {
    if (destroyed) return;
    syncSelectingState();
  }

  function handlePointerOut(event) {
    if (destroyed) return;
    if (!event.relatedTarget) {
      hideCursor();
    }
  }

  function handleVisibilityChange() {
    if (document.hidden) {
      stopCursorRaf();
    } else {
      scheduleCursorRaf();
    }
  }

  function handleMediaChange() {
    if (!finePointerMql.matches || reducedMotionMql.matches) {
      destroy();
    }
  }

  function bindTiltCard(card) {
    if (tiltBindings.has(card)) return;

    let injectedGlare = null;
    if (!card.querySelector(":scope > .tilt-glare")) {
      const glare = document.createElement("span");
      glare.className = "tilt-glare";
      glare.setAttribute("aria-hidden", "true");
      card.appendChild(glare);
      injectedGlare = glare;
    }

    let rafId = 0;
    let pendingX = 0;
    let pendingY = 0;
    let focusOutTimer = 0;

    function cancelPendingTilt() {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function clearFocusOutTimer() {
      if (focusOutTimer !== 0) {
        window.clearTimeout(focusOutTimer);
        focusOutTimer = 0;
      }
    }

    function pauseTilt() {
      cancelPendingTilt();
      card.classList.add("is-tilt-paused");
      card.style.transition = TILT_PAUSE_TRANSITION;
      card.style.transform = "none";
      card.style.setProperty("--glare-opacity", "0");
    }

    function flushTilt() {
      rafId = 0;
      if (destroyed) return;

      if (hasFocusedInputInside(card) || pointerDown || hasActiveTextSelection()) {
        pauseTilt();
        return;
      }

      const rect = card.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const px = clamp((pendingX - rect.left) / rect.width, 0, 1);
      const py = clamp((pendingY - rect.top) / rect.height, 0, 1);
      const rotateY = clamp((px - 0.5) * 2 * MAX_TILT_DEG, -MAX_TILT_DEG, MAX_TILT_DEG);
      const rotateX = clamp((0.5 - py) * 2 * MAX_TILT_DEG, -MAX_TILT_DEG, MAX_TILT_DEG);

      card.classList.remove("is-tilt-paused");
      card.style.transition = TILT_MOVE_TRANSITION;
      card.style.transform = `perspective(${TILT_PERSPECTIVE_PX}px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg) translateZ(${TILT_LIFT_PX}px)`;
      card.style.setProperty("--glare-x", `${(px * 100).toFixed(2)}%`);
      card.style.setProperty("--glare-y", `${(py * 100).toFixed(2)}%`);
      card.style.setProperty("--glare-opacity", "1");
    }

    function onPointerMove(event) {
      if (destroyed || event.pointerType === "touch") return;
      if (
        (event.buttons & 1) !== 0 ||
        pointerDown ||
        hasFocusedInputInside(card) ||
        hasActiveTextSelection() ||
        isOverSelectableText(event.target)
      ) {
        pauseTilt();
        return;
      }
      pendingX = event.clientX;
      pendingY = event.clientY;
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(flushTilt);
      }
    }

    function onPointerLeave() {
      cancelPendingTilt();
      card.style.transition = TILT_SPRING_TRANSITION;
      card.style.transform = hasFocusedInputInside(card)
        ? "none"
        : `perspective(${TILT_PERSPECTIVE_PX}px) rotateX(0deg) rotateY(0deg) translateZ(0px)`;
      card.style.setProperty("--glare-opacity", "0");
    }

    function onFocusIn(event) {
      if (event.target instanceof Element && event.target.matches(FOCUS_PAUSE_SELECTOR)) {
        clearFocusOutTimer();
        pauseTilt();
      }
    }

    function onFocusOut() {
      clearFocusOutTimer();
      focusOutTimer = window.setTimeout(() => {
        focusOutTimer = 0;
        if (!destroyed && !hasFocusedInputInside(card)) {
          card.classList.remove("is-tilt-paused");
        }
      }, 0);
    }

    card.addEventListener("pointermove", onPointerMove, { passive: true });
    card.addEventListener("pointerleave", onPointerLeave, { passive: true });
    card.addEventListener("focusin", onFocusIn);
    card.addEventListener("focusout", onFocusOut);

    tiltBindings.set(card, () => {
      cancelPendingTilt();
      clearFocusOutTimer();
      card.removeEventListener("pointermove", onPointerMove);
      card.removeEventListener("pointerleave", onPointerLeave);
      card.removeEventListener("focusin", onFocusIn);
      card.removeEventListener("focusout", onFocusOut);
      card.classList.remove("is-tilt-paused");
      card.style.transform = "";
      card.style.transition = "";
      card.style.removeProperty("--glare-x");
      card.style.removeProperty("--glare-y");
      card.style.removeProperty("--glare-opacity");
      if (injectedGlare && injectedGlare.parentNode === card) {
        card.removeChild(injectedGlare);
      }
    });
  }

  function bindMagneticButton(el) {
    if (magneticBindings.has(el)) return;

    let rafId = 0;
    let pendingX = 0;
    let pendingY = 0;
    let offsetX = 0;
    let offsetY = 0;
    let isPressed = false;

    function cancelPendingMagnetic() {
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function applyTransform() {
      el.style.transform =
        offsetX === 0 && offsetY === 0
          ? ""
          : `translate3d(${offsetX.toFixed(2)}px, ${offsetY.toFixed(2)}px, 0)`;
      el.style.scale = isPressed ? String(MAGNETIC_PRESS_SCALE) : "";
    }

    function flushMagnetic() {
      rafId = 0;
      if (destroyed) return;

      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const rawX = (pendingX - (rect.left + rect.width / 2)) * MAGNETIC_PULL;
      const rawY = (pendingY - (rect.top + rect.height / 2)) * MAGNETIC_PULL;
      offsetX = clamp(rawX, -MAX_MAGNETIC_PX, MAX_MAGNETIC_PX);
      offsetY = clamp(rawY, -MAX_MAGNETIC_PX, MAX_MAGNETIC_PX);

      el.style.transition = MAGNETIC_MOVE_TRANSITION;
      applyTransform();
    }

    function onPointerMove(event) {
      if (destroyed || event.pointerType === "touch") return;
      pendingX = event.clientX;
      pendingY = event.clientY;
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(flushMagnetic);
      }
    }

    function onPointerDown(event) {
      if (destroyed || event.pointerType === "touch") return;
      isPressed = true;
      el.style.transition = MAGNETIC_SPRING_TRANSITION;
      applyTransform();
    }

    function onPointerUp() {
      if (destroyed) return;
      isPressed = false;
      el.style.transition = MAGNETIC_SPRING_TRANSITION;
      applyTransform();
    }

    function onPointerLeave() {
      cancelPendingMagnetic();
      offsetX = 0;
      offsetY = 0;
      isPressed = false;
      el.style.transition = MAGNETIC_SPRING_TRANSITION;
      el.style.transform = "";
      el.style.scale = "";
    }

    el.addEventListener("pointermove", onPointerMove, { passive: true });
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    el.addEventListener("pointerup", onPointerUp, { passive: true });
    el.addEventListener("pointercancel", onPointerUp, { passive: true });
    el.addEventListener("pointerleave", onPointerLeave, { passive: true });

    magneticBindings.set(el, () => {
      cancelPendingMagnetic();
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointerup", onPointerUp);
      el.removeEventListener("pointercancel", onPointerUp);
      el.removeEventListener("pointerleave", onPointerLeave);
      el.style.transform = "";
      el.style.scale = "";
      el.style.transition = "";
    });
  }

  function pruneDetached(bindings) {
    for (const [el, cleanup] of bindings) {
      if (!el.isConnected) {
        cleanup();
        bindings.delete(el);
      }
    }
  }

  function refresh() {
    if (destroyed) return;
    pruneDetached(tiltBindings);
    pruneDetached(magneticBindings);

    document.querySelectorAll("[data-tilt]").forEach(bindTiltCard);
    document.querySelectorAll("[data-magnetic]").forEach(bindMagneticButton);
  }

  function addMqlListener(mql, listener) {
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", listener);
    } else if (typeof mql.addListener === "function") {
      mql.addListener(listener);
    }
  }

  function removeMqlListener(mql, listener) {
    if (typeof mql.removeEventListener === "function") {
      mql.removeEventListener("change", listener);
    } else if (typeof mql.removeListener === "function") {
      mql.removeListener(listener);
    }
  }

  document.addEventListener("pointermove", handlePointerMove, { passive: true });
  document.addEventListener("pointerover", handlePointerOver, { passive: true });
  document.addEventListener("pointerdown", handlePointerDown, { passive: true });
  document.addEventListener("pointerup", handlePointerUp, { passive: true });
  document.addEventListener("pointercancel", handlePointerUp, { passive: true });
  document.addEventListener("selectionchange", handleSelectionChange);
  document.addEventListener("pointerout", handlePointerOut, { passive: true });
  document.documentElement.addEventListener("pointerleave", hideCursor, { passive: true });
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("blur", hideCursor);
  addMqlListener(finePointerMql, handleMediaChange);
  addMqlListener(reducedMotionMql, handleMediaChange);

  refresh();

  function destroy() {
    if (destroyed) return;
    destroyed = true;

    stopCursorRaf();

    document.removeEventListener("pointermove", handlePointerMove);
    document.removeEventListener("pointerover", handlePointerOver);
    document.removeEventListener("pointerdown", handlePointerDown);
    document.removeEventListener("pointerup", handlePointerUp);
    document.removeEventListener("pointercancel", handlePointerUp);
    document.removeEventListener("selectionchange", handleSelectionChange);
    document.removeEventListener("pointerout", handlePointerOut);
    document.documentElement.removeEventListener("pointerleave", hideCursor);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    window.removeEventListener("blur", hideCursor);
    removeMqlListener(finePointerMql, handleMediaChange);
    removeMqlListener(reducedMotionMql, handleMediaChange);

    for (const cleanup of tiltBindings.values()) {
      cleanup();
    }
    tiltBindings.clear();

    for (const cleanup of magneticBindings.values()) {
      cleanup();
    }
    magneticBindings.clear();

    body.classList.remove("has-fx-cursor", "is-selecting-text");
    for (const node of injectedCursorNodes) {
      if (node.parentNode) {
        node.parentNode.removeChild(node);
      }
    }
    injectedCursorNodes.length = 0;
  }

  return { refresh, destroy };
}
