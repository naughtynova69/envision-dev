(()=>{if(document.getElementById("gz06-bg"))return;const a=document.createElement("div");a.id="gz06-bg",a.setAttribute("aria-hidden","true");const e="\u25B2 CAUTION // LIVE ZONE &nbsp; \u25B2 VIP ACCESS // SCAN ONLY &nbsp; \u25B2 CAUTION // LIVE ZONE &nbsp; \u25B2 VIP ACCESS // SCAN ONLY &nbsp;",i="\u2605 ENVISION 2026 &nbsp; \u2605 +10 WINNER &nbsp; \u2605 CSI \xD7 TSDC &nbsp; \u2605 ENVISION 2026 &nbsp; \u2605 +10 WINNER &nbsp; \u2605 CSI \xD7 TSDC &nbsp;";a.innerHTML=`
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
        <span class="gz06-tape-track">${e}${e}</span>
      </div>
    </div>

    <div class="gz06-tape gz06-tape--bl">
      <div class="gz06-tape-hazard"></div>
      <div class="gz06-tape-band">
        <span class="gz06-tape-track">${e}${e}</span>
      </div>
    </div>

    <div class="gz06-tape gz06-tape--br">
      <div class="gz06-tape-hazard"></div>
      <div class="gz06-tape-band">
        <span class="gz06-tape-track gz06-tape-track--rev">${e}${e}</span>
      </div>
    </div>

    <div class="gz06-tape gz06-tape--br-cross">
      <div class="gz06-tape-hazard--red"></div>
      <div class="gz06-tape-band gz06-tape-band--blaze">
        <span class="gz06-tape-track gz06-tape-track--rev">${i}${i}</span>
      </div>
    </div>
  `;const n=document.querySelector(".webgl-fallback-bg");if(n&&n.parentNode?n.insertAdjacentElement("afterend",a):document.body.prepend(a),window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches)return;const d=document.getElementById("gz06-typo-wall");if(!d)return;let t=0,p=window.innerWidth*.5,c=window.innerHeight*.5;const l=()=>{t=0;const s=(p/window.innerWidth-.5)*-18,g=(c/window.innerHeight-.5)*-14;d.style.setProperty("--gz-px",`${s.toFixed(1)}px`),d.style.setProperty("--gz-py",`${g.toFixed(1)}px`)},r=s=>{p=s.clientX,c=s.clientY,t===0&&(t=window.requestAnimationFrame(l))},o=()=>{t!==0&&(window.cancelAnimationFrame(t),t=0),window.removeEventListener("pointermove",r)};window.addEventListener("pointermove",r,{passive:!0}),window.addEventListener("pagehide",o,{once:!0})})();
