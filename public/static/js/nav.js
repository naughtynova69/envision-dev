import{apiFetch as L,escapeHtml as u,getCurrentUserMeta as z,invalidateHealthCache as R,logout as x}from"./api.js";const s={menu:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>',chevronRight:'<svg class="icon icon-sm brand-trigger-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',close:'<svg class="icon icon-md" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',home:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M3 10.5L12 3l9 7.5V21H3z"/><path d="M9 21v-6h6v6"/></svg>',student:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="4" y="14" width="6" height="6"/><path d="M14 14h2v2h-2zM18 14h2v2h-2zM14 18h6v2h-6z"/></svg>',volunteer:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M4 7V4h3M20 7V4h-3M4 17v3h3M20 17v3h-3"/><path d="M7 12h10"/></svg>',admin:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M4 20V10M10 20V4M16 20v-7M22 20v-4"/></svg>',reset:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 8v5l3 2"/></svg>',refresh:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',signOut:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M9 21H4V3h5"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>',shieldAlert:'<svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M12 8v5M12 16h.01"/></svg>'},q=[{id:"home",label:"Home Page",href:"/home",roles:["admin","volunteer","student"],icon:s.home,tag:"LIVE GRAPH",cursor:"LIVE",danger:!1},{id:"student",label:"Student",href:"/student",roles:["student"],icon:s.student,tag:"QR PASS",cursor:"PASS",danger:!1},{id:"volunteer",label:"Volunteer",href:"/volunteer",roles:["volunteer"],icon:s.volunteer,tag:"SCANNER",cursor:"SCAN",danger:!1},{id:"admin",label:"Admin",href:"/admin",roles:["admin"],icon:s.admin,tag:"CONTROL",cursor:"ADMIN",danger:!1},{id:"reset",label:"Reset",href:"/reset",roles:["admin"],icon:s.reset,tag:"RECOVERY",cursor:"RESET",danger:!0}];let i=null;function H(){try{typeof window<"u"&&window.__ENVISION_FX__&&window.__ENVISION_FX__.interactions&&typeof window.__ENVISION_FX__.interactions.refresh=="function"&&window.__ENVISION_FX__.interactions.refresh()}catch{}}function O(l,f="info",g=4200){i||(i=document.getElementById("app-toast-region"),i||(i=document.createElement("div"),i.id="app-toast-region",i.className="toast-region",i.setAttribute("aria-live","polite"),i.setAttribute("aria-atomic","true"),document.body.appendChild(i)));const r=document.createElement("div"),b=f==="success"?"toast toast-success":f==="error"?"toast toast-error":"toast";r.className=b,r.innerHTML=`
    <span>${u(l)}</span>
    <button type="button" class="btn btn-secondary btn-sm" data-cursor="CLOSE" aria-label="Dismiss notification">Close</button>
  `;const C=r.querySelector("button"),p=()=>{r.parentNode&&r.parentNode.removeChild(r)};C.addEventListener("click",p),i.appendChild(r),g>0&&setTimeout(p,g)}function D({subtitle:l="ENVISION TELEMETRY",activePage:f="",activePath:g=typeof window<"u"?window.location.pathname:"/home",onRefresh:r=null,onAuditModeChange:b=null,showRefresh:C=!0}={}){const p=z()||{full_name:"Authenticated User",role:"student"},E=String(p.role||"").toLowerCase(),w=E==="admin";if(!document.querySelector(".skip-link")){const e=document.createElement("a");e.href="#main-content",e.className="skip-link",e.textContent="Skip to main content",document.body.prepend(e)}const y=document.getElementById("app-topbar")||document.querySelector("header.topbar");if(!y)throw new Error('App shell requires #app-topbar or <header class="topbar">');y.className="topbar glass-topbar",y.innerHTML=`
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
        <span class="brand-badge">${s.menu}<span>ENVISION</span></span>
        ${s.chevronRight}
        <span class="brand-subtitle">${u(l)}</span>
      </button>
    </div>
    <div class="topbar-actions">
      ${w?`<button id="audit-mode-toggle" class="audit-pill" type="button" data-magnetic data-cursor="AUDIT" aria-pressed="false" title="Toggle system Audit Mode & read-only freeze">
              <span class="audit-pill-dot" aria-hidden="true"></span>
              <span id="audit-mode-label">\u2022 AUDIT MODE: CHECKING</span>
            </button>`:`<span id="audit-mode-toggle" class="audit-pill" data-cursor="STATUS" role="status" aria-live="polite">
              <span class="audit-pill-dot" aria-hidden="true"></span>
              <span id="audit-mode-label">\u2022 AUDIT MODE: CHECKING</span>
            </span>`}
      ${C?`<button id="nav-refresh-btn" class="btn btn-secondary btn-sm" type="button" data-magnetic data-cursor="SYNC">
              ${s.refresh}<span>Refresh</span>
            </button>`:""}
      <button id="nav-logout-btn" class="btn btn-secondary btn-sm" type="button" data-magnetic data-cursor="EXIT">
        ${s.signOut}<span>Sign Out</span>
      </button>
    </div>
  `;let n=document.getElementById("audit-freeze-banner");n||(n=document.createElement("div"),n.id="audit-freeze-banner",n.className="audit-freeze-banner audit-banner hidden",n.setAttribute("role","status"),n.setAttribute("aria-live","polite"),y.insertAdjacentElement("afterend",n));let o=document.getElementById("app-nav-backdrop");o||(o=document.createElement("div"),o.id="app-nav-backdrop",o.className="nav-drawer-backdrop nav-drawer-backdrop-glass",o.setAttribute("aria-hidden","true"),document.body.appendChild(o));let t=document.getElementById("app-nav-drawer");t||(t=document.createElement("aside"),t.id="app-nav-drawer",t.className="nav-drawer nav-drawer-glass",t.setAttribute("aria-label","Primary navigation"),t.setAttribute("aria-hidden","true"),t.setAttribute("data-lenis-prevent",""),"inert"in t&&(t.inert=!0),document.body.appendChild(t));const $=q.filter(e=>e.roles.includes(E)),k=String(f||g||"/").trim().toLowerCase(),V=k.startsWith("/")?k.replace(/\/+$/,"")||"/":`/${k}`;t.innerHTML=`
    <div class="nav-drawer-header nav-drawer-header-glass">
      <div class="brand">
        <span class="brand-badge">ENVISION</span>
        <span class="brand-subtitle">NAVIGATION</span>
      </div>
      <button id="nav-drawer-close" class="nav-drawer-close" type="button" data-magnetic data-cursor="CLOSE" aria-label="Close navigation menu">
        ${s.close}
      </button>
    </div>
    <div class="nav-drawer-user nav-drawer-user-glass">
      <div class="nav-drawer-user-name">${u(p.full_name||"User")}</div>
      <div class="nav-drawer-user-meta">
        <span class="pill ${E==="admin"?"pill-winner":"pill-participated"}">${u(E||"user")}</span>
        ${p.college_name?`<span>${u(p.college_name)}</span>`:""}
      </div>
    </div>
    <div class="nav-drawer-section-label">Role Workspaces</div>
    <ul class="nav-list">
      ${$.map(e=>{const a=V===e.href||k===e.id,d=["nav-link","nav-link-glass",a?"is-active":"",e.danger?"nav-link-danger":""].filter(Boolean).join(" ");return`
            <li>
              <a
                href="${e.href}"
                class="${d}"
                data-cursor="${u(e.cursor||"OPEN")}"
                ${a?'aria-current="page"':""}
              >
                <span class="nav-link-main">${e.icon}<span>${u(e.label)}</span></span>
                <span class="nav-link-tag">${u(e.tag)}</span>
              </a>
            </li>
          `}).join("")}
    </ul>
    <div class="nav-drawer-footer nav-drawer-footer-glass">
      <button id="drawer-logout-btn" class="btn btn-danger btn-block" type="button" data-magnetic data-cursor="EXIT">
        ${s.signOut}<span>Sign Out</span>
      </button>
    </div>
  `;const I=document.getElementById("brand-drawer-trigger"),T=document.getElementById("nav-drawer-close");function B(){"inert"in t&&(t.inert=!1),t.classList.add("is-open"),t.setAttribute("aria-hidden","false"),o.classList.add("is-open"),I.setAttribute("aria-expanded","true"),T.focus()}function m(e=!1){t.classList.remove("is-open"),t.setAttribute("aria-hidden","true"),"inert"in t&&(t.inert=!0),o.classList.remove("is-open"),I.setAttribute("aria-expanded","false"),e&&I.focus()}I.addEventListener("click",()=>{t.classList.contains("is-open")?m(!0):B()}),T.addEventListener("click",()=>m(!0)),o.addEventListener("click",()=>m(!0)),document.addEventListener("keydown",e=>{e.key==="Escape"&&t.classList.contains("is-open")&&(e.preventDefault(),m(!0))}),document.getElementById("nav-logout-btn").addEventListener("click",()=>x()),document.getElementById("drawer-logout-btn").addEventListener("click",()=>x());const v=document.getElementById("nav-refresh-btn");let N=!1;v&&v.addEventListener("click",async()=>{if(N)return;N=!0,v.disabled=!0;const e=v.querySelector("span");e&&(e.textContent="Refreshing...");try{await S(),typeof r=="function"&&await r()}catch(a){O(a?.message||"Refresh failed","error")}finally{N=!1,v.disabled=!1,e&&(e.textContent="Refresh")}});const h=document.getElementById("audit-mode-toggle"),A=document.getElementById("audit-mode-label");let c={enabled:!1,read_only_freeze:!1,updated_at:null},_=!1;function M(e){const a=!!e?.enabled,d=!!e?.read_only_freeze;if(c={enabled:a,read_only_freeze:d,updated_at:e?.updated_at||null},h.classList.remove("is-enabled","is-frozen"),d?(h.classList.add("is-frozen"),A.textContent="\u2022 AUDIT MODE: FROZEN"):a?(h.classList.add("is-enabled"),A.textContent="\u2022 AUDIT MODE: ACTIVE"):A.textContent="\u2022 AUDIT MODE: OFF",w&&h.setAttribute("aria-pressed",String(a||d)),d||a?(n.classList.remove("hidden","is-monitoring"),d||n.classList.add("is-monitoring"),n.innerHTML=`
        <div class="audit-freeze-banner-inner">
          <span class="audit-freeze-banner-title">
            ${s.shieldAlert}
            <span>${d?"AUDIT MODE ACTIVE \u2014 READ-ONLY FREEZE ENGAGED":"AUDIT MODE ACTIVE \u2014 ENHANCED MONITORING"}</span>
          </span>
          <span class="muted">
            ${d?"Non-admin score submissions and registrations return 423 LOCKED until unfrozen.":"System audit telemetry is elevated."}
          </span>
        </div>
      `):(n.classList.add("hidden"),n.innerHTML=""),typeof b=="function")try{b({...c})}catch{}window.dispatchEvent(new CustomEvent("envision:audit-mode-changed",{detail:{...c}}))}async function S(){try{const e=await L("/api/health",{method:"GET",skipAuthRefresh:!0});if(e&&e.audit_mode)return M(e.audit_mode),e.audit_mode;if(w){const a=await L("/api/admin/system/audit-mode",{method:"GET"});return M(a),a}return c}catch{return A.textContent="\u2022 AUDIT MODE",c}}return w&&h.addEventListener("click",async()=>{if(_)return;_=!0,h.disabled=!0;const e=!(c.enabled||c.read_only_freeze);try{const a=await L("/api/admin/system/audit-mode",{method:"POST",autoIdempotency:!0,body:JSON.stringify({enabled:e,read_only_freeze:e})});R(),M(a),O(e?"Audit Mode & Read-Only Freeze enabled.":"Audit Mode disabled; normal submissions resumed.","success")}catch(a){O(a?.toDisplayString?a.toDisplayString():a.message||"Failed to toggle Audit Mode","error")}finally{_=!1,h.disabled=!1}}),H(),S(),{setAuditModeUI:M,refreshAuditMode:S,openDrawer:B,closeDrawer:m,getAuditState:()=>({...c})}}function G(l={}){return D(l)}function P(l={}){return D(l)}export{D as initAppShell,G as initShell,P as renderShell,O as showToast};
