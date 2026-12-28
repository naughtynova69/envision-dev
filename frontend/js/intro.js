// CSI × TSDC Overdrive 4-Panel Rigid Textile Entry Sequence Controller
// Slam collision -> triple shockwave -> molten fracture cracks -> 90-shard explosion -> 4-way shatter!

(function () {
  const INTRO_SEEN_KEY = "envision_intro_seen";
  const SAFETY_TIMEOUT_MS = 4500;
  const intro = document.getElementById("env-intro");
  if (!intro) return;

  function markIntroSeen() {
    try {
      window.sessionStorage?.setItem(INTRO_SEEN_KEY, "1");
    } catch {
      // Ignore storage failures in private/restricted browsing modes.
    }
  }

  function hasSeenIntro() {
    try {
      return window.sessionStorage?.getItem(INTRO_SEEN_KEY) === "1";
    } catch {
      return false;
    }
  }

  const prefersReduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  if (prefersReduced || hasSeenIntro()) {
    intro.classList.add("is-done");
    document.body.classList.remove("env-intro-active");
    markIntroSeen();
    window.dispatchEvent(new CustomEvent("envision:intro-done"));
    return;
  }

  const pctEl = document.getElementById("env-intro-pct");
  const fillEl = document.getElementById("env-intro-meter-fill");
  const skipBtn = document.getElementById("env-intro-skip");
  const sparkCanvas = document.getElementById("env-intro-sparks");
  const inertTargets = Array.from(document.querySelectorAll("header, main"));

  let finished = false;
  let opened = false;
  let rafId = null;
  let sparkRafId = null;
  let timers = [];

  const later = (fn, ms) => {
    const id = setTimeout(fn, ms);
    timers.push(id);
    return id;
  };

  function setBackgroundInert(active) {
    for (const el of inertTargets) {
      if ("inert" in el) {
        el.inert = active;
      }
      if (active) {
        el.setAttribute("inert", "");
      } else {
        el.removeAttribute("inert");
      }
    }
  }

  // High-velocity 90-shard molten explosion + rigid debris blocks
  function burstSparks() {
    if (!sparkCanvas) return;
    const ctx = sparkCanvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    sparkCanvas.width = Math.floor(w * dpr);
    sparkCanvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cx = w / 2;
    const cy = h / 2;
    const palette = ["#FFD60A", "#FF8C00", "#FF3D00", "#FF1744", "#FFFFFF", "#FDE68A"];
    const shards = Array.from({ length: 90 }, (_, i) => {
      const angle = (Math.PI * 2 * i) / 90 + (Math.random() - 0.5) * 0.35;
      const speed = 6 + Math.random() * 20;
      const isBlock = i % 5 === 0;
      return {
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: isBlock ? 5 + Math.random() * 7 : 3 + Math.random() * 5,
        isBlock,
        rot: Math.random() * Math.PI,
        vRot: (Math.random() - 0.5) * 0.38,
        life: 1,
        decay: 0.014 + Math.random() * 0.016,
        color: palette[i % palette.length],
      };
    });

    const step = () => {
      ctx.clearRect(0, 0, w, h);
      let alive = 0;
      for (const s of shards) {
        if (s.life <= 0) continue;
        alive += 1;
        s.x += s.vx;
        s.y += s.vy;
        s.vx *= 0.945;
        s.vy *= 0.945;
        s.vy += 0.14; // slight gravity pull for physical weight
        s.rot += s.vRot;
        s.life -= s.decay;

        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.rot);
        ctx.globalAlpha = Math.max(0, s.life);
        ctx.fillStyle = s.color;
        if (s.isBlock) {
          ctx.fillRect(-s.size * 0.7, -s.size * 0.7, s.size * 1.4, s.size * 1.4);
        } else {
          ctx.fillRect(-s.size * 1.9, -s.size * 0.3, s.size * 3.8, s.size * 0.6);
        }
        ctx.restore();
      }
      if (alive > 0 && !finished) {
        sparkRafId = requestAnimationFrame(step);
      } else {
        sparkRafId = null;
        ctx.clearRect(0, 0, w, h);
      }
    };
    sparkRafId = requestAnimationFrame(step);
  }

  function onKeyDown(e) {
    if (e.key === "Escape" && !opened && !finished) {
      openPlates();
    }
  }

  function finishIntro() {
    if (finished) return;
    finished = true;
    timers.forEach(clearTimeout);
    timers = [];
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (sparkRafId !== null) {
      cancelAnimationFrame(sparkRafId);
      sparkRafId = null;
    }
    document.removeEventListener("keydown", onKeyDown);
    if (skipBtn) {
      skipBtn.removeEventListener("click", openPlates);
    }
    intro.classList.add("is-done");
    document.body.classList.remove("env-intro-active");
    document.body.classList.remove("env-intro-revealing");
    setBackgroundInert(false);
    markIntroSeen();
    window.dispatchEvent(new CustomEvent("envision:intro-done"));
  }

  function openPlates() {
    if (opened || finished) return;
    opened = true;
    markIntroSeen();
    timers.forEach(clearTimeout);
    timers = [];
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    intro.classList.add("is-opening");
    document.body.classList.add("env-intro-revealing");
    later(finishIntro, 840);
  }

  // Live 00% -> 100% power charge readout
  const chargeStart = performance.now();
  const chargeDuration = 2250;
  function tickMeter(now) {
    rafId = null;
    if (opened || finished) return;
    const progress = Math.min(1, (now - chargeStart) / chargeDuration);
    const eased = 1 - Math.pow(1 - progress, 3);
    if (fillEl) fillEl.style.transform = `scaleX(${eased.toFixed(4)})`;
    if (pctEl) pctEl.textContent = `${String(Math.round(eased * 100)).padStart(2, "0")}%`;
    if (progress < 1) {
      rafId = requestAnimationFrame(tickMeter);
    }
  }

  // Launch sequence inside try/finally so login/page is never locked if setup fails
  let setupOk = false;
  try {
    document.body.classList.add("env-intro-active");
    setBackgroundInert(true);
    markIntroSeen();

    if (skipBtn) {
      skipBtn.addEventListener("click", openPlates);
      if (typeof skipBtn.focus === "function") {
        skipBtn.focus({ preventScroll: true });
      }
    }
    document.addEventListener("keydown", onKeyDown);

    requestAnimationFrame(() => {
      if (!finished) {
        intro.classList.add("is-playing");
      }
    });

    rafId = requestAnimationFrame(tickMeter);

    // Detonate collision impact right as CSI & TSDC slam into ×
    later(() => {
      if (opened || finished) return;
      intro.classList.add("is-impact");
      try {
        burstSparks();
      } catch {
        // Keep intro sequence resilient if 2D canvas fails.
      }
    }, 820);

    // 4-panel explosive shatter into the VIP Pass site
    later(openPlates, 2550);

    // Hard safety fallback so the page can never remain blocked
    later(finishIntro, SAFETY_TIMEOUT_MS);

    setupOk = true;
  } finally {
    if (!setupOk) {
      finishIntro();
    }
  }
})();
