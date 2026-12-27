import { initCinematicLoader } from "./loader.js";
import { initInteractions } from "./interactions.js";

const PREFETCHED_URLS = new Set();

function activateAsyncFonts() {
  document.querySelectorAll("link[data-async-font]").forEach((link) => {
    if (link.rel === "stylesheet") return;
    link.rel = "stylesheet";
    link.removeAttribute("as");
  });
}

function registerServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }
  const register = () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Ignore SW registration failures (e.g., restricted/private mode).
    });
  };
  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register, { once: true });
  }
}

function prefetchRoute(href) {
  if (!href || PREFETCHED_URLS.has(href)) return;
  try {
    const url = new URL(href, window.location.origin);
    if (url.origin !== window.location.origin || url.pathname === window.location.pathname) {
      return;
    }
    if (url.pathname.startsWith("/api/")) return;
    PREFETCHED_URLS.add(href);
    const link = document.createElement("link");
    link.rel = "prefetch";
    link.as = "document";
    link.href = url.pathname + url.search;
    document.head.appendChild(link);
  } catch {
    // Ignore malformed hrefs.
  }
}

function initRoutePrefetcher() {
  const onIntent = (event) => {
    const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!target) return;
    const href = target.getAttribute("href");
    if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("javascript:")) {
      return;
    }
    prefetchRoute(href);
  };
  document.addEventListener("pointerenter", onIntent, { capture: true, passive: true });
  document.addEventListener("focusin", onIntent, { passive: true });
  return () => {
    document.removeEventListener("pointerenter", onIntent, { capture: true });
    document.removeEventListener("focusin", onIntent);
  };
}

function scheduleDeferred(fn) {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(() => fn(), { timeout: 180 });
    return () => window.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(fn, 60);
  return () => window.clearTimeout(id);
}

function runBoot() {
  let loader = null;
  let heroScene = null;
  let motion = null;
  let interactions = null;
  let cancelDeferred = null;
  let stopPrefetch = null;
  let destroyed = false;

  activateAsyncFonts();
  registerServiceWorker();

  try {
    stopPrefetch = initRoutePrefetcher();
  } catch {
    // Keep boot resilient.
  }

  try {
    loader = initCinematicLoader();
  } catch (err) {
    console.warn("[envision-fx] loader init failed:", err);
  }

  try {
    interactions = initInteractions();
  } catch (err) {
    console.warn("[envision-fx] interactions init failed:", err);
  }

  const canvas = document.getElementById("hero-webgl-canvas");
  const mode = canvas?.dataset?.webglMode || "ambient";
  const isHeroPage = Boolean(canvas && mode === "hero");

  // Always show crisp zero-GPU CSS aurora immediately; hero WebGL fades in seamlessly once ready.
  document.documentElement.classList.add("webgl-fallback-active");

  // Only download & compile Three.js + GSAP/Lenis on the flagship "/" hero page after first paint.
  // Workspace dashboards (/home, /signup, /student, /volunteer, /admin, /reset) stay instant with 0 KB vendor bloat.
  if (isHeroPage) {
    cancelDeferred = scheduleDeferred(async () => {
      if (destroyed) return;
      const [heroMod, motionMod] = await Promise.all([
        import("./hero-scene.js").catch((err) => {
          console.warn("[envision-fx] hero scene load failed:", err);
          return null;
        }),
        import("./motion-engine.js").catch((err) => {
          console.warn("[envision-fx] motion engine load failed:", err);
          return null;
        }),
      ]);
      if (destroyed) return;

      if (heroMod?.initHeroScene) {
        try {
          heroScene = heroMod.initHeroScene(canvas, { mode: "hero" });
          if (window.__ENVISION_FX__) window.__ENVISION_FX__.heroScene = heroScene;
        } catch (err) {
          console.warn("[envision-fx] hero scene init failed:", err);
        }
      }

      if (motionMod?.initMotionEngine) {
        try {
          motion = motionMod.initMotionEngine({
            onScroll: ({ progress }) => {
              try {
                heroScene?.setScrollProgress?.(progress);
              } catch {
                // Keep scroll engine healthy if WebGL sync throws.
              }
            },
          });
          if (window.__ENVISION_FX__) window.__ENVISION_FX__.motion = motion;
        } catch (err) {
          console.warn("[envision-fx] motion engine init failed:", err);
        }
      }
    });
  }

  function cleanup() {
    if (destroyed) return;
    destroyed = true;
    cancelDeferred?.();
    stopPrefetch?.();

    const targets = [
      ["loader", loader],
      ["heroScene", heroScene],
      ["motion", motion],
      ["interactions", interactions],
    ];
    for (const [name, instance] of targets) {
      try {
        instance?.destroy?.();
      } catch (err) {
        console.warn(`[envision-fx] ${name} destroy failed:`, err);
      }
    }
  }

  window.addEventListener("pagehide", cleanup, { once: true });

  window.__ENVISION_FX__ = {
    loader,
    heroScene,
    motion,
    interactions,
    destroy: cleanup,
  };
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", runBoot, { once: true });
} else {
  runBoot();
}
