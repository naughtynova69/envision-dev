import{apiFetch as D,escapeHtml as f,getCurrentUserMeta as F,invalidateHealthCache as x,logout as z}from"./api.js";const r={menu:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>',chevronRight:'<svg class="icon icon-sm brand-trigger-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',close:'<svg class="icon icon-md" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',home:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5V21H3z"/><path d="M9 21v-6h6v6"/></svg>',student:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="4" y="14" width="6" height="6"/><path d="M14 14h2v2h-2zM18 14h2v2h-2zM14 18h6v2h-6z"/></svg>',volunteer:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M4 7V4h3M20 7V4h-3M4 17v3h3M20 17v3h-3"/><path d="M7 12h10"/></svg>',admin:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20v-4"/></svg>',reset:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 8v5l3 2"/></svg>',refresh:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',signOut:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M9 21H4V3h5"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>',shieldAlert:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M12 8v5M12 16h.01"/></svg>'},G=[{id:"home",label:"Home Page",href:"/home",roles:["admin","volunteer","student"],icon:r.home,tag:"LIVE GRAPH",cursor:"LIVE",danger:!1},{id:"student",label:"Student",href:"/student",roles:["student"],icon:r.student,tag:"QR PASS",cursor:"PASS",danger:!1},{id:"volunteer",label:"Volunteer",href:"/volunteer",roles:["volunteer"],icon:r.volunteer,tag:"SCANNER",cursor:"SCAN",danger:!1},{id:"admin",label:"Admin",href:"/admin",roles:["admin"],icon:r.admin,tag:"CONTROL",cursor:"ADMIN",danger:!1},{id:"reset",label:"Reset",href:"/reset",roles:["admin"],icon:r.reset,tag:"RECOVERY",cursor:"RESET",danger:!0}];let l=null,N=null;const P=["a[href]","button:not([disabled])","input:not([disabled])","select:not([disabled])","textarea:not([disabled])",'[tabindex]:not([tabindex="-1"])'].join(",");function X(i){return i?Array.from(i.querySelectorAll(P)).filter(c=>c.hasAttribute("disabled")||c.closest("[hidden], .hidden")||typeof window<"u"&&typeof window.getComputedStyle=="function"&&window.getComputedStyle(c).visibility==="hidden"?!1:c.getClientRects().length>0):[]}function j(){try{typeof window<"u"&&window.__ENVISION_FX__&&window.__ENVISION_FX__.interactions&&typeof window.__ENVISION_FX__.interactions.refresh=="function"&&window.__ENVISION_FX__.interactions.refresh()}catch{}}function $(i,c="info",g=4200){l||(l=document.getElementById("app-toast-region"),l||(l=document.createElement("div"),l.id="app-toast-region",l.className="toast-region",l.setAttribute("aria-live","polite"),l.setAttribute("aria-atomic","true"),document.body.appendChild(l)));const d=document.createElement("div"),E=c==="success"?"toast toast-success":c==="error"?"toast toast-error":"toast";d.className=E,d.innerHTML=`
    <span>${f(i)}</span>
    <button type="button" class="btn btn-secondary btn-sm" data-cursor="CLOSE" aria-label="Dismiss notification">Close</button>
  `;const L=d.querySelector("button"),o=()=>{d.parentNode&&d.parentNode.removeChild(d)};L.addEventListener("click",o),l.appendChild(d),g>0&&setTimeout(o,g)}function q({subtitle:i="ENVISION TELEMETRY",activePage:c="",activePath:g=typeof window<"u"?window.location.pathname:"/home",onRefresh:d=null,onAuditModeChange:E=null,showRefresh:L=!0}={}){N&&N.abort(),N=new AbortController;const{signal:o}=N,w=F()||{full_name:"Authenticated User",role:"student"},y=String(w.role||"").toLowerCase(),k=y==="admin";if(!document.querySelector(".skip-link")){const e=document.createElement("a");e.href="#main-content",e.className="skip-link",e.textContent="Skip to main content",document.body.prepend(e)}const A=document.getElementById("app-topbar")||document.querySelector("header.topbar");if(!A)throw new Error('App shell requires #app-topbar or <header class="topbar">');A.className="topbar glass-topbar",A.innerHTML=`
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
        <span class="brand-badge">${r.menu}<span>ENVISION</span></span>
        ${r.chevronRight}
        <span class="brand-subtitle">${f(i)}</span>
      </button>
    </div>
    <div class="topbar-actions">
      ${k?`<button id="audit-mode-toggle" class="audit-pill" type="button" data-magnetic data-cursor="AUDIT" aria-pressed="false" title="Toggle system Audit Mode & read-only freeze">
              <span class="audit-pill-dot" aria-hidden="true"></span>
              <span id="audit-mode-label">\u2022 AUDIT MODE: CHECKING</span>
            </button>`:`<span id="audit-mode-toggle" class="audit-pill" data-cursor="STATUS" role="status" aria-live="polite">
              <span class="audit-pill-dot" aria-hidden="true"></span>
              <span id="audit-mode-label">\u2022 AUDIT MODE: CHECKING</span>
            </span>`}
      ${L?`<button id="nav-refresh-btn" class="btn btn-secondary btn-sm" type="button" data-magnetic data-cursor="SYNC">
              ${r.refresh}<span>Refresh</span>
            </button>`:""}
      <button id="nav-logout-btn" class="btn btn-secondary btn-sm" type="button" data-magnetic data-cursor="EXIT">
        ${r.signOut}<span>Sign Out</span>
      </button>
    </div>
  `;let s=document.getElementById("audit-freeze-banner");s||(s=document.createElement("div"),s.id="audit-freeze-banner",s.className="audit-freeze-banner audit-banner hidden",s.setAttribute("role","status"),s.setAttribute("aria-live","polite"),A.insertAdjacentElement("afterend",s));let u=document.getElementById("app-nav-backdrop");u||(u=document.createElement("div"),u.id="app-nav-backdrop",u.className="nav-drawer-backdrop nav-drawer-backdrop-glass",u.setAttribute("aria-hidden","true"),document.body.appendChild(u));let t=document.getElementById("app-nav-drawer");t||(t=document.createElement("aside"),t.id="app-nav-drawer",t.className="nav-drawer nav-drawer-glass",t.setAttribute("aria-label","Primary navigation"),t.setAttribute("aria-hidden","true"),t.setAttribute("data-lenis-prevent",""),"inert"in t&&(t.inert=!0),document.body.appendChild(t));const H=G.filter(e=>e.roles.includes(y)),I=String(c||g||"/").trim().toLowerCase(),U=I.startsWith("/")?I.replace(/\/+$/,"")||"/":`/${I}`;t.innerHTML=`
    <div class="nav-drawer-header nav-drawer-header-glass">
      <div class="brand">
        <span class="brand-badge">ENVISION</span>
        <span class="brand-subtitle">NAVIGATION</span>
      </div>
      <button id="nav-drawer-close" class="nav-drawer-close" type="button" data-magnetic data-cursor="CLOSE" aria-label="Close navigation menu">
        ${r.close}
      </button>
    </div>
    <div class="nav-drawer-user nav-drawer-user-glass">
      <div class="nav-drawer-user-name">${f(w.full_name||"User")}</div>
      <div class="nav-drawer-user-meta">
        <span class="pill ${y==="admin"?"pill-winner":"pill-participated"}">${f(y||"user")}</span>
        ${w.college_name?`<span>${f(w.college_name)}</span>`:""}
      </div>
    </div>
    <div class="nav-drawer-section-label">Role Workspaces</div>
    <ul class="nav-list">
      ${H.map(e=>{const n=U===e.href||I===e.id,a=["nav-link","nav-link-glass",n?"is-active":"",e.danger?"nav-link-danger":""].filter(Boolean).join(" ");return`
            <li>
              <a
                href="${e.href}"
                class="${a}"
                data-cursor="${f(e.cursor||"OPEN")}"
                ${n?'aria-current="page"':""}
              >
                <span class="nav-link-main">${e.icon}<span>${f(e.label)}</span></span>
                <span class="nav-link-tag">${f(e.tag)}</span>
              </a>
            </li>
          `}).join("")}
    </ul>
    <div class="nav-drawer-footer nav-drawer-footer-glass">
      <button id="drawer-logout-btn" class="btn btn-danger btn-block" type="button" data-magnetic data-cursor="EXIT">
        ${r.signOut}<span>Sign Out</span>
      </button>
    </div>
  `;const C=document.getElementById("brand-drawer-trigger"),R=document.getElementById("nav-drawer-close");function V(){"inert"in t&&(t.inert=!1),t.classList.add("is-open"),t.setAttribute("aria-hidden","false"),u.classList.add("is-open"),C.setAttribute("aria-expanded","true"),R.focus()}function b(e=!1){t.classList.remove("is-open"),t.setAttribute("aria-hidden","true"),"inert"in t&&(t.inert=!0),u.classList.remove("is-open"),C.setAttribute("aria-expanded","false"),e&&C.focus()}C.addEventListener("click",()=>{t.classList.contains("is-open")?b(!0):V()},{signal:o}),R.addEventListener("click",()=>b(!0),{signal:o}),u.addEventListener("click",()=>b(!0),{signal:o}),document.addEventListener("keydown",e=>{if(t.classList.contains("is-open")){if(e.key==="Escape"){e.preventDefault(),b(!0);return}if(e.key==="Tab"){const n=X(t);if(n.length===0){e.preventDefault();return}const a=n[0],m=n[n.length-1],_=document.activeElement;e.shiftKey?(!t.contains(_)||_===a)&&(e.preventDefault(),m.focus()):(!t.contains(_)||_===m)&&(e.preventDefault(),a.focus())}}},{signal:o}),document.getElementById("nav-logout-btn").addEventListener("click",()=>z(),{signal:o}),document.getElementById("drawer-logout-btn").addEventListener("click",()=>z(),{signal:o});const v=document.getElementById("nav-refresh-btn");let O=!1;v&&v.addEventListener("click",async()=>{if(O)return;O=!0,v.disabled=!0;const e=v.querySelector("span");e&&(e.textContent="Refreshing...");try{x(),await B(!0),typeof d=="function"&&await d()}catch(n){$(n?.message||"Refresh failed","error")}finally{O=!1,v.disabled=!1,e&&(e.textContent="Refresh")}},{signal:o});const h=document.getElementById("audit-mode-toggle"),M=document.getElementById("audit-mode-label");let p={enabled:!1,read_only_freeze:!1,updated_at:null},T=!1;function S(e){const n=!!e?.enabled,a=!!e?.read_only_freeze;if(p={enabled:n,read_only_freeze:a,updated_at:e?.updated_at||null},h.classList.remove("is-enabled","is-frozen"),a?(h.classList.add("is-frozen"),M.textContent="\u2022 AUDIT MODE: FROZEN"):n?(h.classList.add("is-enabled"),M.textContent="\u2022 AUDIT MODE: ACTIVE"):M.textContent="\u2022 AUDIT MODE: OFF",k&&h.setAttribute("aria-pressed",String(n||a)),a||n?(s.classList.remove("hidden","is-monitoring"),a||s.classList.add("is-monitoring"),s.innerHTML=`
        <div class="audit-freeze-banner-inner">
          <span class="audit-freeze-banner-title">
            ${r.shieldAlert}
            <span>${a?"AUDIT MODE ACTIVE \u2014 READ-ONLY FREEZE ENGAGED":"AUDIT MODE ACTIVE \u2014 ENHANCED MONITORING"}</span>
          </span>
          <span class="muted">
            ${a?"Non-admin score submissions and registrations return 423 LOCKED until unfrozen.":"System audit telemetry is elevated."}
          </span>
        </div>
      `):(s.classList.add("hidden"),s.innerHTML=""),typeof E=="function")try{E({...p})}catch{}window.dispatchEvent(new CustomEvent("envision:audit-mode-changed",{detail:{...p}}))}async function B(e=!1){const n=!!(typeof e=="object"&&e!==null?e.force:e);try{n&&x();const a=await D("/api/health",{method:"GET",skipAuthRefresh:!0,bypassDedupe:n});if(a&&a.audit_mode)return S(a.audit_mode),a.audit_mode;if(k){const m=await D("/api/admin/system/audit-mode",{method:"GET",bypassDedupe:n});return S(m),m}return p}catch{return M.textContent="\u2022 AUDIT MODE",p}}return k&&h.addEventListener("click",async()=>{if(T)return;T=!0,h.disabled=!0;const e=!(p.enabled||p.read_only_freeze);try{const n=await D("/api/admin/system/audit-mode",{method:"POST",autoIdempotency:!0,body:JSON.stringify({enabled:e,read_only_freeze:e})});x(),S(n),$(e?"Audit Mode & Read-Only Freeze enabled.":"Audit Mode disabled; normal submissions resumed.","success")}catch(n){$(n?.toDisplayString?n.toDisplayString():n.message||"Failed to toggle Audit Mode","error")}finally{T=!1,h.disabled=!1}},{signal:o}),j(),B(),{setAuditModeUI:S,refreshAuditMode:B,openDrawer:V,closeDrawer:b,getAuditState:()=>({...p})}}function Y(i={}){return q(i)}function W(i={}){return q(i)}export{q as initAppShell,Y as initShell,W as renderShell,$ as showToast};
