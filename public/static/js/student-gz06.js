(()=>{if(document.getElementById("gz06-bg"))return;const e=document.createElement("div");e.id="gz06-bg",e.setAttribute("aria-hidden","true");const s="\u25B2 CAUTION // LIVE ZONE &nbsp; \u25B2 VIP ACCESS // SCAN ONLY &nbsp; \u25B2 CAUTION // LIVE ZONE &nbsp; \u25B2 VIP ACCESS // SCAN ONLY &nbsp;",a="\u2605 ENVISION 2026 &nbsp; \u2605 +10 WINNER &nbsp; \u2605 CSI \xD7 TSDC &nbsp; \u2605 ENVISION 2026 &nbsp; \u2605 +10 WINNER &nbsp; \u2605 CSI \xD7 TSDC &nbsp;";if(e.innerHTML=`
    <div class="gz06-halftone"></div>
    <div class="gz06-typo-wall" id="gz06-typo-wall">
      <div class="gz06-typo-line gz06-typo-line--1">CSI \xD7 TSDC &nbsp; // &nbsp; CSI \xD7 TSDC &nbsp; // &nbsp; CSI \xD7 TSDC</div>
      <div class="gz06-typo-line gz06-typo-line--2">ENVISION &nbsp; 2026 &nbsp; ENVISION &nbsp; 2026</div>
      <div class="gz06-typo-line gz06-typo-line--3">2026 ARENA &nbsp; \u2605 &nbsp; SCAN PASS &nbsp; \u2605 &nbsp; 2026 ARENA</div>
    </div>

    <div class="gz06-cross gz06-cross--a"></div>
    <div class="gz06-cross gz06-cross--b"></div>

    <div class="gz06-tape gz06-tape--tr">
      <div class="gz06-tape-hazard"></div>
      <div class="gz06-tape-band">
        <span class="gz06-tape-track">${s}${s}</span>
      </div>
    </div>

    <div class="gz06-tape gz06-tape--bl">
      <div class="gz06-tape-hazard"></div>
      <div class="gz06-tape-band">
        <span class="gz06-tape-track">${s}${s}</span>
      </div>
    </div>

    <div class="gz06-tape gz06-tape--br">
      <div class="gz06-tape-hazard"></div>
      <div class="gz06-tape-band">
        <span class="gz06-tape-track gz06-tape-track--rev">${s}${s}</span>
      </div>
    </div>

    <div class="gz06-tape gz06-tape--br-cross">
      <div class="gz06-tape-hazard--red"></div>
      <div class="gz06-tape-band gz06-tape-band--blaze">
        <span class="gz06-tape-track gz06-tape-track--rev">${a}${a}</span>
      </div>
    </div>
  `,document.body.prepend(e),window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches)return;const t=document.getElementById("gz06-typo-wall");window.addEventListener("pointermove",d=>{const n=(d.clientX/window.innerWidth-.5)*-18,p=(d.clientY/window.innerHeight-.5)*-14;t.style.setProperty("--gz-px",`${n.toFixed(1)}px`),t.style.setProperty("--gz-py",`${p.toFixed(1)}px`)},{passive:!0})})();
