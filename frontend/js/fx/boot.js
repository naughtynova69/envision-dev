import { initCinematicLoader } from "./loader.js";
import { initHeroScene } from "./hero-scene.js";
import { initMotionEngine } from "./motion-engine.js";
import { initInteractions } from "./interactions.js";

function runBoot() {
  let loader = null;
  let heroScene = null;
  let motion = null;
  let interactions = null;
  let destroyed = false;

  try {
    loader = initCinematicLoader();
  } catch (err) {
    console.warn("[envision-fx] loader init failed:", err);
  }

  try {
    const canvas = document.getElementById("hero-webgl-canvas");
    if (canvas) {
      const mode = canvas.dataset?.webglMode || "ambient";
      heroScene = initHeroScene(canvas, { mode });
    }
  } catch (err) {
    console.warn("[envision-fx] hero scene init failed:", err);
  }

  try {
    motion = initMotionEngine({
      onScroll: ({ progress }) => {
        try {
          heroScene?.setScrollProgress?.(progress);
        } catch {
          // Keep scroll engine healthy if WebGL sync throws.
        }
      },
    });
  } catch (err) {
    console.warn("[envision-fx] motion engine init failed:", err);
  }

  try {
    interactions = initInteractions();
  } catch (err) {
    console.warn("[envision-fx] interactions init failed:", err);
  }

  function cleanup() {
    if (destroyed) {
      return;
    }
    destroyed = true;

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
