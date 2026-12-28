// Envision 2026 — Student Portal GZ-06 // Hazard X-Tape & Typo Zine Background
// Scoped strictly to frontend/student.html. Never touches QR code rendering or API logic.

(() => {
  if (document.getElementById("gz06-bg")) return;

  const layer = document.createElement("div");
  layer.id = "gz06-bg";
  layer.setAttribute("aria-hidden", "true");

  const yellowText =
    "▲ CAUTION // LIVE ZONE &nbsp; ▲ VIP ACCESS // SCAN ONLY &nbsp; ▲ CAUTION // LIVE ZONE &nbsp; ▲ VIP ACCESS // SCAN ONLY &nbsp;";
  const redText =
    "★ ENVISION 2026 &nbsp; ★ +10 WINNER &nbsp; ★ CSI × TSDC &nbsp; ★ ENVISION 2026 &nbsp; ★ +10 WINNER &nbsp; ★ CSI × TSDC &nbsp;";

  layer.innerHTML = `
    <div class="gz06-halftone"></div>
    <div class="gz06-typo-wall" id="gz06-typo-wall">
      <div class="gz06-typo-line gz06-typo-line--1">CSI × TSDC &nbsp; // &nbsp; CSI × TSDC &nbsp; // &nbsp; CSI × TSDC</div>
      <div class="gz06-typo-line gz06-typo-line--2">ENVISION &nbsp; 2026 &nbsp; ENVISION &nbsp; 2026</div>
      <div class="gz06-typo-line gz06-typo-line--3">2026 ARENA &nbsp; ★ &nbsp; SCAN PASS &nbsp; ★ &nbsp; 2026 ARENA</div>
    </div>

    <div class="gz06-cross gz06-cross--a"></div>
    <div class="gz06-cross gz06-cross--b"></div>

    <div class="gz06-tape gz06-tape--tr">
      <div class="gz06-tape-hazard"></div>
      <div class="gz06-tape-band">
        <span class="gz06-tape-track">${yellowText}${yellowText}</span>
      </div>
    </div>

    <div class="gz06-tape gz06-tape--bl">
      <div class="gz06-tape-hazard"></div>
      <div class="gz06-tape-band">
        <span class="gz06-tape-track">${yellowText}${yellowText}</span>
      </div>
    </div>

    <div class="gz06-tape gz06-tape--br">
      <div class="gz06-tape-hazard"></div>
      <div class="gz06-tape-band">
        <span class="gz06-tape-track gz06-tape-track--rev">${yellowText}${yellowText}</span>
      </div>
    </div>

    <div class="gz06-tape gz06-tape--br-cross">
      <div class="gz06-tape-hazard--red"></div>
      <div class="gz06-tape-band gz06-tape-band--blaze">
        <span class="gz06-tape-track gz06-tape-track--rev">${redText}${redText}</span>
      </div>
    </div>
  `;

  const fallbackBg = document.querySelector(".webgl-fallback-bg");
  if (fallbackBg && fallbackBg.parentNode) {
    fallbackBg.insertAdjacentElement("afterend", layer);
  } else {
    document.body.prepend(layer);
  }

  const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) return;

  const wall = document.getElementById("gz06-typo-wall");
  if (!wall) return;

  let rafId = 0;
  let lastX = window.innerWidth * 0.5;
  let lastY = window.innerHeight * 0.5;

  const updateParallax = () => {
    rafId = 0;
    const px = ((lastX / window.innerWidth) - 0.5) * -18;
    const py = ((lastY / window.innerHeight) - 0.5) * -14;
    wall.style.setProperty("--gz-px", `${px.toFixed(1)}px`);
    wall.style.setProperty("--gz-py", `${py.toFixed(1)}px`);
  };

  const onPointerMove = (e) => {
    lastX = e.clientX;
    lastY = e.clientY;
    if (rafId === 0) {
      rafId = window.requestAnimationFrame(updateParallax);
    }
  };

  const cleanup = () => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    window.removeEventListener("pointermove", onPointerMove);
  };

  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pagehide", cleanup, { once: true });
})();
