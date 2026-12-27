import { gsap, ScrollTrigger } from "/static/vendor/gsap.esm.min.js";
import { Lenis } from "/static/vendor/lenis.esm.min.js";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const MOTION_READY_CLASS = "fx-motion-ready";
const NESTED_SCROLL_SELECTOR =
  "[data-lenis-prevent], [data-lenis-prevent-wheel], [data-lenis-prevent-touch], .nav-drawer, .modal-card";
const TABLE_WRAP_SELECTOR = ".table-wrap";
const INLINE_RESET_SELECTOR =
  "[data-reveal], [data-stagger-group], [data-stagger-group] > *, [data-scrub-clip], [data-split-text], [data-scroll-skew]";
const MARQUEE_DEFAULT_SPEED = 56; // px/sec
const MAX_HUE_SHIFT_DEG = 190;
const CHAR_SPLIT_AUTO_LIMIT = 32;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function prefersReducedMotion() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function computePageScrollProgress() {
  const docEl = document.documentElement;
  const maxScroll = Math.max(0, docEl.scrollHeight - window.innerHeight);
  if (maxScroll <= 0) return 0;
  const y = window.scrollY || window.pageYOffset || docEl.scrollTop || 0;
  return clamp(y / maxScroll, 0, 1);
}

function isVerticallyScrollable(el) {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  const overflowY = window.getComputedStyle(el).overflowY;
  return overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
}

function isHorizontallyScrollable(el) {
  if (el.scrollWidth <= el.clientWidth + 1) return false;
  const overflowX = window.getComputedStyle(el).overflowX;
  return overflowX === "auto" || overflowX === "scroll" || overflowX === "overlay";
}

function shouldPreventLenis(node) {
  if (!(node instanceof Element)) return false;
  if (node.closest(NESTED_SCROLL_SELECTOR)) return true;

  const tableWrap = node.closest(TABLE_WRAP_SELECTOR);
  if (tableWrap && (isVerticallyScrollable(tableWrap) || isHorizontallyScrollable(tableWrap))) {
    return true;
  }

  let current = node;
  while (
    current &&
    current instanceof Element &&
    current !== document.body &&
    current !== document.documentElement
  ) {
    if (isVerticallyScrollable(current)) return true;
    current = current.parentElement;
  }

  return false;
}

function revealAllImmediately() {
  document.documentElement.classList.remove(MOTION_READY_CLASS);
  const nodes = document.querySelectorAll(INLINE_RESET_SELECTOR);
  for (const el of nodes) {
    if (!(el instanceof HTMLElement)) continue;
    el.style.opacity = "1";
    el.style.transform = "none";
    el.style.clipPath = "none";
  }
}

function createSplitSpan(className, text) {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

function splitTextIntoFragment(rootNode, mode, targets) {
  const fragment = document.createDocumentFragment();

  const walk = (node, container) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue || "";
      const parts = value.split(/(\s+)/);
      for (const part of parts) {
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          container.appendChild(document.createTextNode(" "));
          continue;
        }

        if (mode === "chars") {
          const wordWrap = document.createElement("span");
          wordWrap.className = "split-word";
          wordWrap.style.display = "inline-block";
          wordWrap.style.whiteSpace = "nowrap";

          for (const char of Array.from(part)) {
            const mask = document.createElement("span");
            mask.className = "split-mask";
            mask.style.display = "inline-block";
            mask.style.overflow = "hidden";
            mask.style.verticalAlign = "top";

            const charEl = createSplitSpan("split-char", char);
            charEl.style.display = "inline-block";
            mask.appendChild(charEl);
            wordWrap.appendChild(mask);
            targets.push(charEl);
          }

          container.appendChild(wordWrap);
        } else {
          const mask = document.createElement("span");
          mask.className = "split-mask";
          mask.style.display = "inline-block";
          mask.style.overflow = "hidden";
          mask.style.verticalAlign = "top";

          const wordEl = createSplitSpan("split-word", part);
          wordEl.style.display = "inline-block";
          mask.appendChild(wordEl);
          container.appendChild(mask);
          targets.push(wordEl);
        }
      }
      return;
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = /** @type {Element} */ (node);
      if (el.tagName === "BR") {
        container.appendChild(document.createElement("br"));
        return;
      }

      const clone = /** @type {Element} */ (el.cloneNode(false));
      clone.removeAttribute("id");
      for (const child of Array.from(el.childNodes)) {
        walk(child, clone);
      }
      container.appendChild(clone);
    }
  };

  for (const child of Array.from(rootNode.childNodes)) {
    walk(child, fragment);
  }

  return fragment;
}

function isInInitialViewport(el, thresholdRatio = 0.94) {
  const rect = el.getBoundingClientRect();
  return rect.top < window.innerHeight * thresholdRatio && rect.bottom > 0;
}

function revealElementFinal(el, hadRevealed) {
  el.classList.add("is-revealed");
  el.style.opacity = "1";
  el.style.transform = "none";
  return () => {
    if (!hadRevealed) el.classList.remove("is-revealed");
  };
}

function saveInlineStyles(el, props) {
  const snapshot = {};
  for (const prop of props) {
    snapshot[prop] = el.style[prop];
  }
  return snapshot;
}

function restoreInlineStyles(el, snapshot) {
  for (const [prop, val] of Object.entries(snapshot)) {
    el.style[prop] = val;
  }
}

export function initMotionEngine({ onScroll } = {}) {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { lenis: null, destroy() {} };
  }

  if (prefersReducedMotion()) {
    revealAllImmediately();
    return { lenis: null, destroy() {} };
  }

  gsap.registerPlugin(ScrollTrigger);

  const root = document.documentElement;
  const previousScrollHue = root.style.getPropertyValue("--scroll-hue");
  root.classList.add(MOTION_READY_CLASS);

  let destroyed = false;
  let lastHueValue = "";
  let currentProgress = computePageScrollProgress();
  let currentVelocity = 0;
  let marqueeVelocityTarget = 0;
  let refreshRafId = null;

  const tweens = [];
  const triggers = [];
  const restoreCallbacks = [];
  const marquees = [];
  const resizeCleanups = [];

  const updateScrollHue = (progress) => {
    const hueDeg = Math.round(clamp(progress, 0, 1) * MAX_HUE_SHIFT_DEG * 10) / 10;
    const nextValue = `${hueDeg}deg`;
    if (nextValue === lastHueValue) return;
    lastHueValue = nextValue;
    root.style.setProperty("--scroll-hue", nextValue);
  };

  const emitScroll = (progress, velocity) => {
    if (typeof onScroll !== "function") return;
    const p = Number.isFinite(progress) ? clamp(progress, 0, 1) : 0;
    const v = Number.isFinite(velocity) ? velocity : 0;
    onScroll({ progress: p, velocity: v });
  };

  // Initialize Lenis smooth scrolling with nested-scroll protection.
  const lenis = new Lenis({
    duration: 1.15,
    easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
    smoothWheel: true,
    touchMultiplier: 1.5,
    prevent: shouldPreventLenis,
  });

  const handleLenisScroll = (instance) => {
    if (destroyed) return;
    ScrollTrigger.update();
    const rawProgress =
      typeof instance?.progress === "number"
        ? instance.progress
        : computePageScrollProgress();
    currentProgress = clamp(rawProgress, 0, 1);
    currentVelocity =
      typeof instance?.velocity === "number" && Number.isFinite(instance.velocity)
        ? instance.velocity
        : 0;
    marqueeVelocityTarget = currentVelocity;

    updateScrollHue(currentProgress);
    emitScroll(currentProgress, currentVelocity);
  };

  lenis.on("scroll", handleLenisScroll);

  // Sync initial scroll hue and hero scroll progress immediately.
  updateScrollHue(currentProgress);
  emitScroll(currentProgress, 0);

  // Drive Lenis and velocity-reactive marquees from GSAP's ticker at 60fps.
  const tickMarquees = (deltaTimeMs) => {
    if (marquees.length === 0) return;
    const dt = clamp((deltaTimeMs || 16.67) / 1000, 0.001, 0.05);

    marqueeVelocityTarget *= Math.pow(0.04, dt);
    if (Math.abs(marqueeVelocityTarget) < 0.01) {
      marqueeVelocityTarget = 0;
    }

    const desiredBoost = clamp(marqueeVelocityTarget * 0.12, -6, 6);

    for (const item of marquees) {
      if (item.groupWidth <= 0) continue;
      item.velocityBoost += (desiredBoost - item.velocityBoost) * Math.min(1, dt * 8);
      const speedPx =
        item.baseSpeed * (item.baseDirection + item.velocityBoost * 0.85 * item.baseDirection);
      item.offset += speedPx * dt;

      const wrapped = ((item.offset % item.groupWidth) + item.groupWidth) % item.groupWidth;
      item.track.style.transform = `translate3d(${(-wrapped).toFixed(2)}px, 0, 0)`;
    }
  };

  const tickerCallback = (time, deltaTime) => {
    if (destroyed) return;
    lenis.raf(time * 1000);
    tickMarquees(deltaTime);
  };

  gsap.ticker.add(tickerCallback);
  gsap.ticker.lagSmoothing(0);

  // Keep --scroll-hue synced even on programmatic or instant native scrolls.
  const hueTrigger = ScrollTrigger.create({
    start: 0,
    end: "max",
    onUpdate: (self) => {
      if (destroyed) return;
      updateScrollHue(self.progress);
    },
  });
  triggers.push(hueTrigger);

  // 1. Kinetic Split-Text Reveals ([data-split-text]).
  const splitElements = document.querySelectorAll("[data-split-text]");
  for (const el of splitElements) {
    if (!(el instanceof HTMLElement)) continue;
    const rawText = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (!rawText) continue;

    const originalHtml = el.innerHTML;
    const originalAriaLabel = el.getAttribute("aria-label");
    const hadRevealed = el.classList.contains("is-revealed");
    const explicitMode = (el.dataset.splitText || "").trim().toLowerCase();
    const mode =
      explicitMode === "chars" || explicitMode === "words"
        ? explicitMode
        : rawText.length <= CHAR_SPLIT_AUTO_LIMIT
          ? "chars"
          : "words";

    if (!originalAriaLabel) {
      el.setAttribute("aria-label", rawText);
    }

    const targets = [];
    const visualRoot = document.createElement("span");
    visualRoot.className = "split-visual";
    visualRoot.setAttribute("aria-hidden", "true");
    visualRoot.appendChild(splitTextIntoFragment(el, mode, targets));

    el.innerHTML = "";
    el.appendChild(visualRoot);

    restoreCallbacks.push(() => {
      el.innerHTML = originalHtml;
      if (!hadRevealed) el.classList.remove("is-revealed");
      if (originalAriaLabel === null) {
        el.removeAttribute("aria-label");
      } else {
        el.setAttribute("aria-label", originalAriaLabel);
      }
    });

    if (targets.length === 0) continue;

    const isHero = el.classList.contains("kinetic-hero-title");
    const stagger = mode === "chars" ? 0.03 : 0.055;
    const immediate = isHero || isInInitialViewport(el);

    const markSplitDone = () => {
      if (!destroyed) el.classList.add("is-revealed");
    };

    if (immediate) {
      const tween = gsap.fromTo(
        targets,
        { yPercent: 110 },
        {
          yPercent: 0,
          duration: 0.85,
          stagger,
          delay: isHero ? 0.1 : 0.04,
          ease: "power4.out",
          clearProps: "transform",
          onComplete: markSplitDone,
        }
      );
      tweens.push(tween);
    } else {
      const tween = gsap.fromTo(
        targets,
        { yPercent: 110 },
        {
          yPercent: 0,
          duration: 0.8,
          stagger,
          ease: "power4.out",
          clearProps: "transform",
          onComplete: markSplitDone,
          scrollTrigger: {
            trigger: el,
            start: "top 88%",
            once: true,
          },
        }
      );
      tweens.push(tween);
      if (tween.scrollTrigger) triggers.push(tween.scrollTrigger);
    }
  }

  // 2. Variable Scroll Typography ([data-scroll-skew]).
  const skewElements = document.querySelectorAll("[data-scroll-skew]");
  for (const el of skewElements) {
    if (!(el instanceof HTMLElement)) continue;
    const styleSnapshot = saveInlineStyles(el, ["transform", "letterSpacing", "willChange"]);
    const computed = window.getComputedStyle(el);
    const baseLsPx =
      computed.letterSpacing && computed.letterSpacing !== "normal"
        ? parseFloat(computed.letterSpacing) || 0
        : 0;
    const fontSizePx = parseFloat(computed.fontSize) || 16;

    el.style.willChange = "transform, letter-spacing";

    const st = ScrollTrigger.create({
      trigger: el,
      start: "top bottom",
      end: "bottom top",
      scrub: 0.4,
      onUpdate: (self) => {
        if (destroyed) return;
        const progressOffset = (self.progress - 0.5) * 2;
        const velSkew = clamp(self.getVelocity() * -0.0008, -3, 3);
        const skewDeg = clamp(progressOffset * -2.2 + velSkew, -5.5, 5.5);
        const lsDeltaPx = -progressOffset * fontSizePx * 0.015;
        el.style.transform = `skewX(${skewDeg.toFixed(2)}deg)`;
        el.style.letterSpacing = `${(baseLsPx + lsDeltaPx).toFixed(2)}px`;
      },
    });
    triggers.push(st);
    restoreCallbacks.push(() => restoreInlineStyles(el, styleSnapshot));
  }

  // 3. Velocity-Reactive Infinite Marquee ([data-marquee]).
  const marqueeElements = document.querySelectorAll("[data-marquee]");
  for (const el of marqueeElements) {
    if (!(el instanceof HTMLElement)) continue;
    const originalHtml = el.innerHTML;
    let track = el.querySelector(".marquee-track");

    if (!(track instanceof HTMLElement)) {
      track = document.createElement("div");
      track.className = "marquee-track";
      while (el.firstChild) {
        track.appendChild(el.firstChild);
      }
      el.appendChild(track);
    }

    let groups = Array.from(track.children).filter(
      (child) => child instanceof HTMLElement && child.classList.contains("marquee-group")
    );

    if (groups.length === 0) {
      const group = document.createElement("div");
      group.className = "marquee-group";
      while (track.firstChild) {
        group.appendChild(track.firstChild);
      }
      track.appendChild(group);
      groups = [group];
    }

    if (groups.length === 1) {
      const clone = /** @type {HTMLElement} */ (groups[0].cloneNode(true));
      clone.setAttribute("aria-hidden", "true");
      track.appendChild(clone);
      groups = [groups[0], clone];
    }

    const trackStyleSnapshot = saveInlineStyles(track, ["transform", "animation", "willChange"]);
    track.style.animation = "none";
    track.style.willChange = "transform";

    const parsedSpeed = Number.parseFloat(el.dataset.marqueeSpeed || "");
    const baseSpeed =
      Number.isFinite(parsedSpeed) && parsedSpeed > 0 ? parsedSpeed : MARQUEE_DEFAULT_SPEED;
    const baseDirection =
      (el.dataset.marqueeDirection || "").trim().toLowerCase() === "right" ? -1 : 1;

    const state = {
      track,
      firstGroup: /** @type {HTMLElement} */ (groups[0]),
      secondGroup: /** @type {HTMLElement} */ (groups[1]),
      groupWidth: 0,
      offset: 0,
      velocityBoost: 0,
      baseSpeed,
      baseDirection,
    };

    const measure = () => {
      const span = state.secondGroup.offsetLeft - state.firstGroup.offsetLeft;
      const fallback = state.firstGroup.getBoundingClientRect().width;
      state.groupWidth = span > 1 ? span : fallback;
    };

    measure();
    marquees.push(state);

    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => {
        if (!destroyed) measure();
      });
      ro.observe(state.firstGroup);
      ro.observe(el);
      resizeCleanups.push(() => ro.disconnect());
    } else {
      const onResize = () => {
        if (!destroyed) measure();
      };
      window.addEventListener("resize", onResize, { passive: true });
      resizeCleanups.push(() => window.removeEventListener("resize", onResize));
    }

    restoreCallbacks.push(() => {
      restoreInlineStyles(track, trackStyleSnapshot);
      el.innerHTML = originalHtml;
    });
  }

  // 4. Scrollytelling: Staggered Bento Groups ([data-stagger-group]).
  const staggerGroups = document.querySelectorAll("[data-stagger-group]");
  for (const group of staggerGroups) {
    if (!(group instanceof HTMLElement)) continue;
    const children = Array.from(group.children).filter(
      (child) =>
        child instanceof HTMLElement &&
        child.tagName !== "SCRIPT" &&
        child.tagName !== "STYLE" &&
        !child.classList.contains("tilt-glare")
    );
    if (children.length === 0) continue;

    const snapshots = children.map((child) => ({
      el: child,
      styles: saveInlineStyles(child, ["opacity", "transform"]),
      hadRevealed: child.classList.contains("is-revealed"),
    }));
    restoreCallbacks.push(() => {
      for (const entry of snapshots) {
        restoreInlineStyles(entry.el, entry.styles);
        if (!entry.hadRevealed) entry.el.classList.remove("is-revealed");
      }
    });

    const isScrubbed = (group.dataset.staggerGroup || "").trim().toLowerCase() === "scrub";
    const immediate = !isScrubbed && isInInitialViewport(group);

    const finalizeChildren = () => {
      if (destroyed) return;
      for (const entry of snapshots) {
        revealElementFinal(entry.el, entry.hadRevealed);
      }
    };

    if (immediate) {
      const tween = gsap.fromTo(
        children,
        { opacity: 0, y: 28, scale: 0.98 },
        {
          opacity: 1,
          y: 0,
          scale: 1,
          duration: 0.72,
          stagger: 0.08,
          delay: 0.08,
          ease: "power3.out",
          onComplete: finalizeChildren,
        }
      );
      tweens.push(tween);
    } else if (isScrubbed) {
      const tween = gsap.fromTo(
        children,
        { opacity: 0.2, y: 36, scale: 0.97 },
        {
          opacity: 1,
          y: 0,
          scale: 1,
          stagger: 0.1,
          ease: "power2.out",
          scrollTrigger: {
            trigger: group,
            start: "top 92%",
            end: "top 45%",
            scrub: 0.55,
          },
        }
      );
      tweens.push(tween);
      if (tween.scrollTrigger) triggers.push(tween.scrollTrigger);
    } else {
      const tween = gsap.fromTo(
        children,
        { opacity: 0, y: 30, scale: 0.975 },
        {
          opacity: 1,
          y: 0,
          scale: 1,
          duration: 0.72,
          stagger: 0.08,
          ease: "power3.out",
          onComplete: finalizeChildren,
          scrollTrigger: {
            trigger: group,
            start: "top 88%",
            once: true,
          },
        }
      );
      tweens.push(tween);
      if (tween.scrollTrigger) triggers.push(tween.scrollTrigger);
    }
  }

  // 5. Scrollytelling: Individual Reveals ([data-reveal]).
  const revealElements = document.querySelectorAll("[data-reveal]");
  for (const el of revealElements) {
    if (!(el instanceof HTMLElement)) continue;
    const parentGroup = el.parentElement?.closest("[data-stagger-group]");
    if (parentGroup && el.parentElement === parentGroup) continue;

    const styleSnapshot = saveInlineStyles(el, ["opacity", "transform"]);
    const hadRevealed = el.classList.contains("is-revealed");
    restoreCallbacks.push(() => {
      restoreInlineStyles(el, styleSnapshot);
      if (!hadRevealed) el.classList.remove("is-revealed");
    });

    const mode = (el.dataset.reveal || "").trim().toLowerCase();
    const immediate = mode !== "scrub" && isInInitialViewport(el);

    const finalizeReveal = () => {
      if (!destroyed) revealElementFinal(el, hadRevealed);
    };

    if (immediate) {
      const tween = gsap.fromTo(
        el,
        { opacity: 0, y: 24 },
        {
          opacity: 1,
          y: 0,
          duration: 0.7,
          delay: 0.06,
          ease: "power3.out",
          onComplete: finalizeReveal,
        }
      );
      tweens.push(tween);
    } else if (mode === "scrub") {
      const tween = gsap.fromTo(
        el,
        { opacity: 0.25, y: 36, scale: 0.975 },
        {
          opacity: 1,
          y: 0,
          scale: 1,
          ease: "none",
          scrollTrigger: {
            trigger: el,
            start: "top 94%",
            end: "top 55%",
            scrub: 0.5,
          },
        }
      );
      tweens.push(tween);
      if (tween.scrollTrigger) triggers.push(tween.scrollTrigger);
    } else {
      const tween = gsap.fromTo(
        el,
        { opacity: 0, y: 28 },
        {
          opacity: 1,
          y: 0,
          duration: 0.72,
          ease: "power3.out",
          onComplete: finalizeReveal,
          scrollTrigger: {
            trigger: el,
            start: "top 88%",
            once: true,
          },
        }
      );
      tweens.push(tween);
      if (tween.scrollTrigger) triggers.push(tween.scrollTrigger);
    }
  }

  // 6. Scrollytelling: Scroll-Scrubbed Clip-Path Expansions ([data-scrub-clip]).
  const scrubClipElements = document.querySelectorAll("[data-scrub-clip]");
  for (const el of scrubClipElements) {
    if (!(el instanceof HTMLElement)) continue;
    const styleSnapshot = saveInlineStyles(el, ["clipPath", "opacity"]);
    restoreCallbacks.push(() => restoreInlineStyles(el, styleSnapshot));

    const tween = gsap.fromTo(
      el,
      { clipPath: "inset(8% 3% 8% 3%)", opacity: 0.85 },
      {
        clipPath: "inset(0% 0% 0% 0%)",
        opacity: 1,
        ease: "none",
        scrollTrigger: {
          trigger: el,
          start: "top 92%",
          end: "top 38%",
          scrub: 0.5,
        },
      }
    );
    tweens.push(tween);
    if (tween.scrollTrigger) triggers.push(tween.scrollTrigger);
  }

  // Refresh ScrollTrigger measurements once layout/fonts settle.
  refreshRafId = window.requestAnimationFrame(() => {
    refreshRafId = null;
    if (!destroyed) ScrollTrigger.refresh();
  });

  if (document.fonts && typeof document.fonts.ready?.then === "function") {
    document.fonts.ready.then(() => {
      if (!destroyed) {
        for (const item of marquees) {
          const span = item.secondGroup.offsetLeft - item.firstGroup.offsetLeft;
          const fallback = item.firstGroup.getBoundingClientRect().width;
          item.groupWidth = span > 1 ? span : fallback;
        }
        ScrollTrigger.refresh();
      }
    });
  }

  // Tear down immediately if the user toggles reduced motion on at runtime.
  let motionMediaQuery = null;
  const handleMotionChange = (event) => {
    if (event.matches) {
      destroy();
      revealAllImmediately();
    }
  };
  if (typeof window.matchMedia === "function") {
    motionMediaQuery = window.matchMedia(REDUCED_MOTION_QUERY);
    if (typeof motionMediaQuery.addEventListener === "function") {
      motionMediaQuery.addEventListener("change", handleMotionChange);
    } else if (typeof motionMediaQuery.addListener === "function") {
      motionMediaQuery.addListener(handleMotionChange);
    }
  }

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;

    if (refreshRafId !== null) {
      window.cancelAnimationFrame(refreshRafId);
      refreshRafId = null;
    }

    if (motionMediaQuery) {
      if (typeof motionMediaQuery.removeEventListener === "function") {
        motionMediaQuery.removeEventListener("change", handleMotionChange);
      } else if (typeof motionMediaQuery.removeListener === "function") {
        motionMediaQuery.removeListener(handleMotionChange);
      }
      motionMediaQuery = null;
    }

    gsap.ticker.remove(tickerCallback);

    for (const cleanup of resizeCleanups) {
      cleanup();
    }
    resizeCleanups.length = 0;

    for (const tween of tweens) {
      tween.kill();
    }
    tweens.length = 0;

    for (const st of triggers) {
      st.kill();
    }
    triggers.length = 0;

    ScrollTrigger.getAll().forEach((st) => st.kill());

    for (const restore of restoreCallbacks.reverse()) {
      restore();
    }
    restoreCallbacks.length = 0;

    if (typeof lenis.off === "function") {
      lenis.off("scroll", handleLenisScroll);
    }
    lenis.destroy();

    root.classList.remove(MOTION_READY_CLASS);
    if (previousScrollHue) {
      root.style.setProperty("--scroll-hue", previousScrollHue);
    } else {
      root.style.removeProperty("--scroll-hue");
    }
  };

  return { lenis, destroy };
}
