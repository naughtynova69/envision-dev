import{apiFetch as tt,escapeHtml as b,formatTimestamp as et,getToken as ct,readSwrCache as dt,requireAuthPage as ut,writeSwrCache as mt}from"./api.js";import{initShell as gt,showToast as pt}from"./nav.js";let v=null,j="points",F=null,M=null,N=!1,T=!1;const D=document.getElementById("home-error"),nt=document.getElementById("sse-status-pill"),ot=document.getElementById("last-updated-text"),W=document.getElementById("winner-banner"),J=document.getElementById("winner-title"),V=document.getElementById("winner-subtitle"),z=document.getElementById("winner-score"),O=document.getElementById("leaderboard-chart-container"),ft=document.getElementById("leaderboard-readout"),rt=document.getElementById("leaderboard-table-tbody"),U=document.getElementById("velocity-chart-container"),$t=document.getElementById("velocity-readout"),it=document.getElementById("velocity-table-tbody"),ht=document.getElementById("velocity-legend-label"),I=document.getElementById("vel-metric-points"),A=document.getElementById("vel-metric-count"),K=document.getElementById("turnout-chart-container"),bt=document.getElementById("turnout-readout"),at=document.getElementById("turnout-table-tbody");function E(e,t){nt.textContent=e,nt.className=`pill pill-${t}`}function xt(e){D.textContent=e,D.classList.remove("hidden")}function yt(){D.classList.add("hidden")}function st(e,t=18){const n=String(e||"");return n.length>t?`${n.slice(0,t-1)}\u2026`:n}function P(e){const t=new Date(e);return Number.isNaN(t.getTime())?String(e||""):t.toLocaleTimeString(void 0,{hour:"2-digit",minute:"2-digit"})}function _t(e){const t=e.summary_kpis||{};document.getElementById("kpi-colleges").textContent=Number(t.total_participating_colleges||0).toLocaleString(),document.getElementById("kpi-students").textContent=Number(t.total_registered_students||0).toLocaleString(),document.getElementById("kpi-games").textContent=Number(t.total_games||0).toLocaleString(),document.getElementById("kpi-participations").textContent=Number(t.total_participation_records||0).toLocaleString(),document.getElementById("kpi-points").textContent=Number(t.total_points_distributed||0).toLocaleString(),document.getElementById("kpi-subscribers").textContent=Number(t.active_subscribers||0).toLocaleString(),ot.textContent=et(e.generated_at)}function vt(e){const t=e||{};if(W.classList.remove("is-tie","is-empty"),t.status==="winner_declared"&&t.winning_college){const n=t.winning_college;J.textContent=`${n.college_name} (${n.college_code}) \u2014 Rank #${n.rank}`,V.textContent=`${n.total_participating_students} participating students across ${n.total_game_participations} validated game entries.`,z.textContent=`${Number(t.highest_points||0).toLocaleString()} PTS`;return}if(t.status==="tie"){W.classList.add("is-tie");const n=(t.tied_colleges||[]).map(a=>`${a.college_name} (${a.college_code})`).join(" vs ");J.textContent=`Tie at #1: ${n||"Multiple Colleges"}`,V.textContent=`${t.message||"Colleges are tied."} ${t.tie_breaking_rule||""}`.trim(),z.textContent=`${Number(t.highest_points||0).toLocaleString()} PTS`;return}W.classList.add("is-empty"),J.textContent="No College Points Recorded Yet",V.textContent=t.message||"Points appear here live as volunteers verify student QR passes.",z.textContent="0 PTS"}function Ft(e){const t=Array.isArray(e)?e:[];if(t.length===0){O.innerHTML='<div class="chart-empty">No colleges registered yet.</div>',rt.innerHTML='<tr><td colspan="6" class="muted">No colleges registered.</td></tr>';return}rt.innerHTML=t.map(i=>`
      <tr>
        <td><strong>#${Number(i.rank)}</strong></td>
        <td>${b(i.college_name)}</td>
        <td><code>${b(i.college_code)}</code></td>
        <td><strong>${Number(i.total_points).toLocaleString()}</strong></td>
        <td>${Number(i.total_participating_students).toLocaleString()}</td>
        <td>${Number(i.total_game_participations).toLocaleString()}</td>
      </tr>
    `).join("");const n=Math.max(10,...t.map(i=>Number(i.total_points||0))),a=Math.max(0,...t.map(i=>Number(i.total_points||0))),o=760,p=186,u=450,m=38,x=18,$=24,C=x+t.length*m+$,L=4,y=Array.from({length:L+1},(i,s)=>{const d=s/L,l=p+d*u,g=Math.round(n*d);return`
      <line x1="${l.toFixed(1)}" y1="${x-6}" x2="${l.toFixed(1)}" y2="${C-$}" stroke="rgba(255, 255, 255, 0.08)" stroke-dasharray="3 4" />
      <text x="${l.toFixed(1)}" y="${C-6}" fill="#9CA3AF" font-family="'JetBrains Mono', monospace" font-size="11" text-anchor="middle">${g}</text>
    `}).join(""),c=t.map((i,s)=>{const d=Number(i.total_points||0),l=a>0&&d===a,g=x+s*m,h=d>0?Math.max(8,d/n*u):2,_=l?"url(#lb-grad-leader)":"url(#lb-grad-contender)",k=l?"#CCFF00":"#F4F4F8",S=l?"#CCFF00":"#00F0FF",H=l&&d>0?' filter="url(#lb-glow-leader)"':"",f=`${l?`#${i.rank} [LEAD]`:`#${i.rank}`} ${st(i.college_code||i.college_name,14)}`,w=`Rank ${i.rank}, ${i.college_name}, ${d} points, ${i.total_participating_students} students, ${i.total_game_participations} participations`;return`
        <g
          class="chart-bar-group"
          role="listitem"
          tabindex="0"
          data-chart="leaderboard"
          data-index="${s}"
          aria-label="${b(w)}"
        >
          <text x="${p-10}" y="${g+18}" fill="${k}" font-family="'JetBrains Mono', monospace" font-size="12" font-weight="${l?"700":"500"}" text-anchor="end">${b(f)}</text>
          <rect x="${p}" y="${g+4}" width="${u}" height="22" rx="3" fill="#0B0B12" stroke="${l?"rgba(204, 255, 0, 0.32)":"rgba(255, 255, 255, 0.1)"}" />
          <rect x="${p}" y="${g+4}" width="${h.toFixed(1)}" height="22" rx="3" fill="${_}"${H} />
          <text x="${(p+u+10).toFixed(1)}" y="${g+19}" fill="${S}" font-family="'JetBrains Mono', monospace" font-size="12" font-weight="700">${d} pts</text>
        </g>
      `}).join("");O.innerHTML=`
    <svg
      class="chart-svg"
      viewBox="0 0 ${o} ${C}"
      role="list"
      aria-label="College leaderboard horizontal bar chart"
    >
      <defs>
        <linearGradient id="lb-grad-leader" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#CCFF00" />
          <stop offset="78%" stop-color="#CCFF00" />
          <stop offset="100%" stop-color="#7C3AED" />
        </linearGradient>
        <linearGradient id="lb-grad-contender" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#00F0FF" />
          <stop offset="100%" stop-color="#7C3AED" />
        </linearGradient>
        <filter id="lb-glow-leader" x="-10%" y="-40%" width="120%" height="180%">
          <feGaussianBlur stdDeviation="3" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <rect x="0" y="0" width="${o}" height="${C}" rx="6" fill="#050507" />
      ${y}
      ${c}
    </svg>
  `}function X(e){const t=Array.isArray(e)?e:[];if(t.length===0){U.innerHTML='<div class="chart-empty">No timestamped participation buckets yet.</div>',it.innerHTML='<tr><td colspan="3" class="muted">No velocity buckets recorded yet.</td></tr>';return}it.innerHTML=t.map(r=>`
      <tr>
        <td>${b(P(r.bucket))}</td>
        <td>${Number(r.count).toLocaleString()}</td>
        <td><strong>${Number(r.points).toLocaleString()}</strong></td>
      </tr>
    `).join("");const n=j==="points";ht.textContent=n?"Points Awarded per 5-Minute Bucket":"Participation Entries per 5-Minute Bucket";const a=t.map(r=>Number(n?r.points:r.count)||0),o=Math.max(5,...a),p=560,u=230,m=44,x=18,$=18,C=34,L=p-m-x,y=u-$-C,c=3,i=Array.from({length:c+1},(r,f)=>{const w=f/c,B=$+y-w*y,R=Math.round(o*w);return`
      <line x1="${m}" y1="${B.toFixed(1)}" x2="${p-x}" y2="${B.toFixed(1)}" stroke="rgba(255, 255, 255, 0.08)" stroke-dasharray="3 4" />
      <text x="${m-8}" y="${(B+4).toFixed(1)}" fill="#9CA3AF" font-family="'JetBrains Mono', monospace" font-size="11" text-anchor="end">${R}</text>
    `}).join(""),s=t.map((r,f)=>{const w=t.length===1?m+L/2:m+f/(t.length-1)*L,B=Number(n?r.points:r.count)||0,R=$+y-B/o*y;return{x:w,y:R,val:B,item:r,idx:f}}),d=s.map(r=>`${r.x.toFixed(1)},${r.y.toFixed(1)}`).join(" "),l=$+y,g=s.length>1?`${s[0].x.toFixed(1)},${l} ${d} ${s[s.length-1].x.toFixed(1)},${l}`:"",h=Math.max(1,Math.ceil(s.length/5)),_=s.filter((r,f)=>f===0||f===s.length-1||f%h===0).map(r=>`<text x="${r.x.toFixed(1)}" y="${u-8}" fill="#9CA3AF" font-family="'JetBrains Mono', monospace" font-size="10" text-anchor="middle">${b(P(r.item.bucket))}</text>`).join(""),k=n?"#CCFF00":"#00F0FF",S=n?"rgba(124, 58, 237, 0.34)":"rgba(0, 240, 255, 0.24)",H=s.map(r=>{const w=`${P(r.item.bucket)}: ${r.item.count} entries, ${r.item.points} points`;return`
        <g
          class="chart-bar-group"
          role="listitem"
          tabindex="0"
          data-chart="velocity"
          data-index="${r.idx}"
          aria-label="${b(w)}"
        >
          <circle cx="${r.x.toFixed(1)}" cy="${r.y.toFixed(1)}" r="12" fill="transparent" />
          <circle cx="${r.x.toFixed(1)}" cy="${r.y.toFixed(1)}" r="7.5" fill="${S}" />
          <circle cx="${r.x.toFixed(1)}" cy="${r.y.toFixed(1)}" r="4.5" fill="${k}" stroke="#050507" stroke-width="1.5" />
        </g>
      `}).join("");U.innerHTML=`
    <svg
      class="chart-svg"
      viewBox="0 0 ${p} ${u}"
      role="list"
      aria-label="Participation velocity line chart"
    >
      <defs>
        <linearGradient id="vel-grad-line" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#00F0FF" />
          <stop offset="52%" stop-color="#7C3AED" />
          <stop offset="100%" stop-color="#CCFF00" />
        </linearGradient>
        <linearGradient id="vel-grad-area" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="${n?"#CCFF00":"#00F0FF"}" stop-opacity="0.24" />
          <stop offset="55%" stop-color="#7C3AED" stop-opacity="0.16" />
          <stop offset="100%" stop-color="#050507" stop-opacity="0.02" />
        </linearGradient>
        <filter id="vel-glow-line" x="-8%" y="-20%" width="116%" height="140%">
          <feGaussianBlur stdDeviation="2.5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <rect x="0" y="0" width="${p}" height="${u}" rx="6" fill="#050507" />
      ${i}
      ${g?`<polygon points="${g}" fill="url(#vel-grad-area)" />`:""}
      ${s.length>1?`<polyline points="${d}" fill="none" stroke="url(#vel-grad-line)" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round" filter="url(#vel-glow-line)" />`:""}
      ${_}
      ${H}
    </svg>
  `}function Lt(e,t){const n=t||{};document.getElementById("sb-valid").textContent=Number(n.valid_count||0).toLocaleString(),document.getElementById("sb-reversed").textContent=Number(n.reversed_count||0).toLocaleString(),document.getElementById("sb-winners").textContent=Number(n.winner_count||0).toLocaleString(),document.getElementById("sb-participants").textContent=Number(n.participant_count||0).toLocaleString();const a=Array.isArray(e)?e:[];if(a.length===0){K.innerHTML='<div class="chart-empty">No games configured yet.</div>',at.innerHTML='<tr><td colspan="4" class="muted">No games found.</td></tr>';return}at.innerHTML=a.map(c=>`
      <tr>
        <td>${b(c.game_name)}</td>
        <td>${Number(c.winner_count).toLocaleString()}</td>
        <td>${Number(c.participant_count).toLocaleString()}</td>
        <td><strong>${Number(c.total_count).toLocaleString()}</strong></td>
      </tr>
    `).join("");const o=Math.max(4,...a.map(c=>Number(c.total_count||0))),p=560,u=148,m=330,x=34,$=14,L=$+a.length*x+20,y=a.map((c,i)=>{const s=Number(c.winner_count||0),d=Number(c.participant_count||0),l=Number(c.total_count||0),g=$+i*x;let h=s>0?Math.max(6,s/o*m):0,_=d>0?Math.max(6,d/o*m):0;if(h+_>m){const S=m/(h+_);h*=S,_*=S}const k=`${c.game_name}: ${s} winners, ${d} participants, ${l} total`;return`
        <g
          class="chart-bar-group"
          role="listitem"
          tabindex="0"
          data-chart="turnout"
          data-index="${i}"
          aria-label="${b(k)}"
        >
          <text x="${u-8}" y="${g+16}" fill="#F4F4F8" font-family="'JetBrains Mono', monospace" font-size="11" text-anchor="end">${b(st(c.game_name,16))}</text>
          <rect x="${u}" y="${g+4}" width="${m}" height="18" rx="3" fill="#0B0B12" stroke="rgba(255, 255, 255, 0.1)" />
          ${h>0?`<rect x="${u}" y="${g+4}" width="${h.toFixed(1)}" height="18" rx="2" fill="url(#to-grad-winner)" />`:""}
          ${_>0?`<rect x="${(u+h).toFixed(1)}" y="${g+4}" width="${_.toFixed(1)}" height="18" rx="2" fill="url(#to-grad-participant)" />`:""}
          <text x="${(u+m+8).toFixed(1)}" y="${g+17}" fill="${l>0?"#CCFF00":"#9CA3AF"}" font-family="'JetBrains Mono', monospace" font-size="11" font-weight="700">${l}</text>
        </g>
      `}).join("");K.innerHTML=`
    <svg
      class="chart-svg"
      viewBox="0 0 ${p} ${L}"
      role="list"
      aria-label="Game turnout stacked bar chart"
    >
      <defs>
        <linearGradient id="to-grad-winner" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#CCFF00" />
          <stop offset="100%" stop-color="#9BE600" />
        </linearGradient>
        <linearGradient id="to-grad-participant" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#00F0FF" />
          <stop offset="100%" stop-color="#7C3AED" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="${p}" height="${L}" rx="6" fill="#050507" />
      ${y}
    </svg>
  `}function Y(e){e&&(v=e,yt(),_t(e),vt(e.winner_status),Ft(e.college_leaderboard),X(e.participation_velocity),Lt(e.game_turnout,e.status_breakdown))}function q(e){const t=e.target.closest("[data-chart]");if(!t||!v)return;const n=t.getAttribute("data-chart"),a=Number(t.getAttribute("data-index"));if(n==="leaderboard"){const o=v.college_leaderboard?.[a];o&&(ft.textContent=`#${o.rank} ${o.college_name} (${o.college_code}) \u2014 ${o.total_points} pts | ${o.total_participating_students} students | ${o.total_game_participations} participations`)}else if(n==="velocity"){const o=v.participation_velocity?.[a];o&&($t.textContent=`${P(o.bucket)} \u2014 ${o.count} participations (+${o.points} pts)`)}else if(n==="turnout"){const o=v.game_turnout?.[a];o&&(bt.textContent=`${o.game_name} \u2014 ${o.winner_count} winners, ${o.participant_count} participants (${o.total_count} total)`)}}[O,U,K].forEach(e=>{e.addEventListener("mouseover",q),e.addEventListener("focusin",q),e.addEventListener("click",q)}),I.addEventListener("click",()=>{j="points",I.className="btn btn-primary btn-sm",I.setAttribute("aria-pressed","true"),A.className="btn btn-secondary btn-sm",A.setAttribute("aria-pressed","false"),v&&X(v.participation_velocity)}),A.addEventListener("click",()=>{j="count",A.className="btn btn-primary btn-sm",A.setAttribute("aria-pressed","true"),I.className="btn btn-secondary btn-sm",I.setAttribute("aria-pressed","false"),v&&X(v.participation_velocity)});async function Q(e=!1){try{const t=await tt("/api/live/graph-snapshot",{method:"GET"});mt("envision_swr_live_graph",t),Y(t),e&&pt("Live Graph snapshot refreshed.","success",2500)}catch(t){xt(t?.toDisplayString?t.toDisplayString():t.message||"Failed to load Live Graph snapshot.")}}function Z(){M&&(clearInterval(M),M=null)}function G(){T||M||(M=setInterval(()=>{T||Q(!1)},1e4))}function lt(){Z(),F&&(F.close(),F=null)}function wt(){F&&(F.close(),F=null);const e=ct();if(!e)return;if(typeof window.EventSource!="function"){E("SNAPSHOT MODE","neutral"),G();return}const t=`/api/live/graph-stream?token=${encodeURIComponent(e)}`,n=new EventSource(t,{withCredentials:!0});F=n,n.addEventListener("open",()=>{N||(Z(),E("STREAM LIVE","winner"))}),n.addEventListener("graph_update",a=>{if(!N){Z(),E("STREAM LIVE","winner");try{const o=JSON.parse(a.data);Y(o)}catch{}}}),n.addEventListener("heartbeat",a=>{if(!N){E("STREAM LIVE","winner");try{const o=JSON.parse(a.data);o?.ts&&(ot.textContent=et(o.ts))}catch{}}}),n.addEventListener("serverless_polling",()=>{N=!0,lt(),E("LIVE POLLING","winner"),G()}),n.addEventListener("error",()=>{n.close(),F===n&&(F=null),!(T||N)&&(E("SNAPSHOT FALLBACK","warning"),G())})}window.addEventListener("pagehide",()=>{T=!0,lt()});async function Ct(){if(!await ut(["admin","volunteer","student"]))return;gt({activePage:"home",subtitle:"HOME // LIVE GRAPH",activePath:"/home",onRefresh:()=>Q(!0)});const t=dt("envision_swr_live_graph",6e4);t&&Y(t);const[n]=await Promise.all([tt("/api/health",{skipAuthRefresh:!0}).catch(()=>null),Q(!1)]);if(n?.serverless_polling===!0){N=!0,E("LIVE POLLING","winner"),G();return}wt()}Ct();
