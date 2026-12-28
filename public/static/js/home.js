import{apiFetch as ct,escapeHtml as x,formatTimestamp as dt,getToken as vt,readSwrCache as Nt,requireAuthPage as Ct,writeSwrCache as Lt}from"./api.js";import{initShell as Et,showToast as wt}from"./nav.js";let b=null,z="points",_=null,T=null,H=!1,G=null,k=0,ut=0,v=!1,E=!1;const Ft=1e4,St=2e3,U=3e4,K=document.getElementById("home-error"),mt=document.getElementById("sse-status-pill"),gt=document.getElementById("last-updated-text"),X=document.getElementById("winner-banner"),Y=document.getElementById("winner-title"),q=document.getElementById("winner-subtitle"),Q=document.getElementById("winner-score"),Z=document.getElementById("leaderboard-chart-container"),Mt=document.getElementById("leaderboard-readout"),pt=document.getElementById("leaderboard-table-tbody"),w=document.getElementById("leaderboard-leader-pill"),tt=document.getElementById("velocity-chart-container"),Bt=document.getElementById("velocity-readout"),ft=document.getElementById("velocity-table-tbody"),At=document.getElementById("velocity-legend-label"),D=document.getElementById("vel-metric-points"),j=document.getElementById("vel-metric-count"),et=document.getElementById("turnout-chart-container"),Tt=document.getElementById("turnout-readout"),ht=document.getElementById("turnout-table-tbody");function I(e,t){mt.textContent=e,mt.className=`pill pill-${t}`}function kt(e){K.textContent=e,K.classList.remove("hidden")}function It(){K.classList.add("hidden")}function bt(e,t=18){const n=String(e||"");return n.length>t?`${n.slice(0,t-1)}\u2026`:n}function O(e){const t=new Date(e);return Number.isNaN(t.getTime())?String(e||""):t.toLocaleTimeString(void 0,{hour:"2-digit",minute:"2-digit"})}function Pt(e){const t=e.summary_kpis||{};document.getElementById("kpi-colleges").textContent=Number(t.total_participating_colleges||0).toLocaleString(),document.getElementById("kpi-students").textContent=Number(t.total_registered_students||0).toLocaleString(),document.getElementById("kpi-games").textContent=Number(t.total_games||0).toLocaleString(),document.getElementById("kpi-participations").textContent=Number(t.total_participation_records||0).toLocaleString(),document.getElementById("kpi-points").textContent=Number(t.total_points_distributed||0).toLocaleString(),document.getElementById("kpi-subscribers").textContent=Number(t.active_subscribers||0).toLocaleString(),gt.textContent=dt(e.generated_at)}function Gt(e){const t=e||{};if(X.classList.remove("is-tie","is-empty"),t.status==="winner_declared"&&t.winning_college){const n=t.winning_college,i=n.college_code||n.college_name||"LEADER",o=Number(t.highest_points||0);Y.textContent=`${n.college_name} (${n.college_code}) \u2014 Rank #${Number(n.rank)}`,q.textContent=`${Number(n.total_participating_students||0)} participating students across ${Number(n.total_game_participations||0)} validated game entries.`,Q.textContent=`${o.toLocaleString()} PTS`,w&&(w.className="pill pill-winner",w.textContent=`RANK #1 // ${i} (${o.toLocaleString()} PTS)`);return}if(t.status==="tie"){X.classList.add("is-tie");const n=Array.isArray(t.tied_colleges)?t.tied_colleges:[],i=n.map(d=>`${d.college_name} (${d.college_code})`).join(" vs "),o=Number(t.highest_points||0);Y.textContent=`Tie at #1: ${i||"Multiple Colleges"}`,q.textContent=`${t.message||"Colleges are tied."} ${t.tie_breaking_rule||""}`.trim(),Q.textContent=`${o.toLocaleString()} PTS`,w&&(w.className="pill pill-warning",w.textContent=n.length>1?`TIE AT #1 (${n.length} COLLEGES)`:"TIE AT #1");return}X.classList.add("is-empty"),Y.textContent="No College Points Recorded Yet",q.textContent=t.message||"Points appear here live as volunteers verify student QR passes.",Q.textContent="0 PTS",w&&(w.className="pill pill-neutral",w.textContent="AWAITING POINTS")}function Rt(e){const t=Array.isArray(e)?e:[];if(t.length===0){Z.innerHTML='<div class="chart-empty">No colleges registered yet.</div>',pt.innerHTML='<tr><td colspan="6" class="muted">No colleges registered.</td></tr>';return}pt.innerHTML=t.map(a=>`
      <tr>
        <td><strong>#${Number(a.rank)}</strong></td>
        <td>${x(a.college_name)}</td>
        <td><code>${x(a.college_code)}</code></td>
        <td><strong>${Number(a.total_points).toLocaleString()}</strong></td>
        <td>${Number(a.total_participating_students).toLocaleString()}</td>
        <td>${Number(a.total_game_participations).toLocaleString()}</td>
      </tr>
    `).join("");const n=Math.max(10,...t.map(a=>Number(a.total_points||0))),i=Math.max(0,...t.map(a=>Number(a.total_points||0))),o=760,d=186,u=450,m=38,N=18,$=24,B=N+t.length*m+$,F=4,C=Array.from({length:F+1},(a,s)=>{const p=s/F,c=d+p*u,f=Math.round(n*p);return`
      <line x1="${c.toFixed(1)}" y1="${N-6}" x2="${c.toFixed(1)}" y2="${B-$}" stroke="rgba(255, 255, 255, 0.08)" stroke-dasharray="3 4" />
      <text x="${c.toFixed(1)}" y="${B-6}" fill="#9CA3AF" font-family="'JetBrains Mono', monospace" font-size="11" text-anchor="middle">${f}</text>
    `}).join(""),l=t.map((a,s)=>{const p=Number(a.rank||s+1),c=Number(a.total_points||0),f=Number(a.total_participating_students||0),y=Number(a.total_game_participations||0),g=i>0&&c===i,S=N+s*m,P=c>0?Math.max(8,c/n*u):2,J=g?"url(#lb-grad-leader)":"url(#lb-grad-contender)",r=g?"#CCFF00":"#F4F4F8",h=g?"#CCFF00":"#00F0FF",M=g&&c>0?' filter="url(#lb-glow-leader)"':"",A=`${g?`#${p} [LEAD]`:`#${p}`} ${bt(a.college_code||a.college_name,14)}`,_t=`Rank ${p}, ${a.college_name}, ${c} points, ${f} students, ${y} participations`;return`
        <g
          class="chart-bar-group"
          role="listitem"
          tabindex="0"
          data-chart="leaderboard"
          data-index="${Number(s)}"
          aria-label="${x(_t)}"
        >
          <text x="${d-10}" y="${S+18}" fill="${r}" font-family="'JetBrains Mono', monospace" font-size="12" font-weight="${g?"700":"500"}" text-anchor="end">${x(A)}</text>
          <rect x="${d}" y="${S+4}" width="${u}" height="22" rx="3" fill="#0B0B12" stroke="${g?"rgba(204, 255, 0, 0.32)":"rgba(255, 255, 255, 0.1)"}" />
          <rect x="${d}" y="${S+4}" width="${P.toFixed(1)}" height="22" rx="3" fill="${J}"${M} />
          <text x="${(d+u+10).toFixed(1)}" y="${S+19}" fill="${h}" font-family="'JetBrains Mono', monospace" font-size="12" font-weight="700">${c} pts</text>
        </g>
      `}).join("");Z.innerHTML=`
    <svg
      class="chart-svg"
      viewBox="0 0 ${o} ${B}"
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
      <rect x="0" y="0" width="${o}" height="${B}" rx="6" fill="#050507" />
      ${C}
      ${l}
    </svg>
  `}function nt(e){const t=Array.isArray(e)?e:[];if(t.length===0){tt.innerHTML='<div class="chart-empty">No timestamped participation buckets yet.</div>',ft.innerHTML='<tr><td colspan="3" class="muted">No velocity buckets recorded yet.</td></tr>';return}ft.innerHTML=t.map(r=>`
      <tr>
        <td>${x(O(r.bucket))}</td>
        <td>${Number(r.count).toLocaleString()}</td>
        <td><strong>${Number(r.points).toLocaleString()}</strong></td>
      </tr>
    `).join("");const n=z==="points";At.textContent=n?"Points Awarded per 5-Minute Bucket":"Participation Entries per 5-Minute Bucket";const i=t.map(r=>Number(n?r.points:r.count)||0),o=Math.max(5,...i),d=560,u=230,m=44,N=18,$=18,B=34,F=d-m-N,C=u-$-B,l=3,a=Array.from({length:l+1},(r,h)=>{const M=h/l,L=$+C-M*C,A=Math.round(o*M);return`
      <line x1="${m}" y1="${L.toFixed(1)}" x2="${d-N}" y2="${L.toFixed(1)}" stroke="rgba(255, 255, 255, 0.08)" stroke-dasharray="3 4" />
      <text x="${m-8}" y="${(L+4).toFixed(1)}" fill="#9CA3AF" font-family="'JetBrains Mono', monospace" font-size="11" text-anchor="end">${A}</text>
    `}).join(""),s=t.map((r,h)=>{const M=t.length===1?m+F/2:m+h/(t.length-1)*F,L=Number(n?r.points:r.count)||0,A=$+C-L/o*C;return{x:M,y:A,val:L,item:r,idx:h}}),p=s.map(r=>`${r.x.toFixed(1)},${r.y.toFixed(1)}`).join(" "),c=$+C,f=s.length>1?`${s[0].x.toFixed(1)},${c} ${p} ${s[s.length-1].x.toFixed(1)},${c}`:"",y=Math.max(1,Math.ceil(s.length/5)),g=s.filter((r,h)=>h===0||h===s.length-1||h%y===0).map(r=>`<text x="${r.x.toFixed(1)}" y="${u-8}" fill="#9CA3AF" font-family="'JetBrains Mono', monospace" font-size="10" text-anchor="middle">${x(O(r.item.bucket))}</text>`).join(""),S=n?"#CCFF00":"#00F0FF",P=n?"rgba(124, 58, 237, 0.34)":"rgba(0, 240, 255, 0.24)",J=s.map(r=>{const h=O(r.item.bucket),M=Number(r.item.count||0),L=Number(r.item.points||0),A=`${h}: ${M} entries, ${L} points`;return`
        <g
          class="chart-bar-group"
          role="listitem"
          tabindex="0"
          data-chart="velocity"
          data-index="${Number(r.idx)}"
          aria-label="${x(A)}"
        >
          <circle cx="${r.x.toFixed(1)}" cy="${r.y.toFixed(1)}" r="12" fill="transparent" />
          <circle cx="${r.x.toFixed(1)}" cy="${r.y.toFixed(1)}" r="7.5" fill="${P}" />
          <circle cx="${r.x.toFixed(1)}" cy="${r.y.toFixed(1)}" r="4.5" fill="${S}" stroke="#050507" stroke-width="1.5" />
        </g>
      `}).join("");tt.innerHTML=`
    <svg
      class="chart-svg"
      viewBox="0 0 ${d} ${u}"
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
      <rect x="0" y="0" width="${d}" height="${u}" rx="6" fill="#050507" />
      ${a}
      ${f?`<polygon points="${f}" fill="url(#vel-grad-area)" />`:""}
      ${s.length>1?`<polyline points="${p}" fill="none" stroke="url(#vel-grad-line)" stroke-width="2.75" stroke-linecap="round" stroke-linejoin="round" filter="url(#vel-glow-line)" />`:""}
      ${g}
      ${J}
    </svg>
  `}function Ht(e,t){const n=t||{};document.getElementById("sb-valid").textContent=Number(n.valid_count||0).toLocaleString(),document.getElementById("sb-reversed").textContent=Number(n.reversed_count||0).toLocaleString(),document.getElementById("sb-winners").textContent=Number(n.winner_count||0).toLocaleString(),document.getElementById("sb-participants").textContent=Number(n.participant_count||0).toLocaleString();const i=Array.isArray(e)?e:[];if(i.length===0){et.innerHTML='<div class="chart-empty">No games configured yet.</div>',ht.innerHTML='<tr><td colspan="4" class="muted">No games found.</td></tr>';return}ht.innerHTML=i.map(l=>`
      <tr>
        <td>${x(l.game_name)}</td>
        <td>${Number(l.winner_count).toLocaleString()}</td>
        <td>${Number(l.participant_count).toLocaleString()}</td>
        <td><strong>${Number(l.total_count).toLocaleString()}</strong></td>
      </tr>
    `).join("");const o=Math.max(4,...i.map(l=>Number(l.total_count||0))),d=560,u=148,m=330,N=34,$=14,F=$+i.length*N+20,C=i.map((l,a)=>{const s=Number(l.winner_count||0),p=Number(l.participant_count||0),c=Number(l.total_count||0),f=$+a*N;let y=s>0?Math.max(6,s/o*m):0,g=p>0?Math.max(6,p/o*m):0;if(y+g>m){const P=m/(y+g);y*=P,g*=P}const S=`${l.game_name}: ${s} winners, ${p} participants, ${c} total`;return`
        <g
          class="chart-bar-group"
          role="listitem"
          tabindex="0"
          data-chart="turnout"
          data-index="${Number(a)}"
          aria-label="${x(S)}"
        >
          <text x="${u-8}" y="${f+16}" fill="#F4F4F8" font-family="'JetBrains Mono', monospace" font-size="11" text-anchor="end">${x(bt(l.game_name,16))}</text>
          <rect x="${u}" y="${f+4}" width="${m}" height="18" rx="3" fill="#0B0B12" stroke="rgba(255, 255, 255, 0.1)" />
          ${y>0?`<rect x="${u}" y="${f+4}" width="${y.toFixed(1)}" height="18" rx="2" fill="url(#to-grad-winner)" />`:""}
          ${g>0?`<rect x="${(u+y).toFixed(1)}" y="${f+4}" width="${g.toFixed(1)}" height="18" rx="2" fill="url(#to-grad-participant)" />`:""}
          <text x="${(u+m+8).toFixed(1)}" y="${f+17}" fill="${c>0?"#CCFF00":"#9CA3AF"}" font-family="'JetBrains Mono', monospace" font-size="11" font-weight="700">${c}</text>
        </g>
      `}).join("");et.innerHTML=`
    <svg
      class="chart-svg"
      viewBox="0 0 ${d} ${F}"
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
      <rect x="0" y="0" width="${d}" height="${F}" rx="6" fill="#050507" />
      ${C}
    </svg>
  `}function ot(e){if(e){if(b?.generated_at&&e.generated_at){const t=Date.parse(b.generated_at),n=Date.parse(e.generated_at);if(!Number.isNaN(t)&&!Number.isNaN(n)&&n<t)return}b=e,It(),Pt(e),Gt(e.winner_status),Rt(e.college_leaderboard),nt(e.participation_velocity),Ht(e.game_turnout,e.status_breakdown)}}function rt(e){const t=e.target.closest("[data-chart]");if(!t||!b)return;const n=t.getAttribute("data-chart"),i=Number(t.getAttribute("data-index"));if(n==="leaderboard"){const o=b.college_leaderboard?.[i];o&&(Mt.textContent=`#${o.rank} ${o.college_name} (${o.college_code}) \u2014 ${o.total_points} pts | ${o.total_participating_students} students | ${o.total_game_participations} participations`)}else if(n==="velocity"){const o=b.participation_velocity?.[i];o&&(Bt.textContent=`${O(o.bucket)} \u2014 ${o.count} participations (+${o.points} pts)`)}else if(n==="turnout"){const o=b.game_turnout?.[i];o&&(Tt.textContent=`${o.game_name} \u2014 ${o.winner_count} winners, ${o.participant_count} participants (${o.total_count} total)`)}}[Z,tt,et].forEach(e=>{e.addEventListener("mouseover",rt),e.addEventListener("focusin",rt),e.addEventListener("click",rt)}),D.addEventListener("click",()=>{z="points",D.className="btn btn-primary btn-sm",D.setAttribute("aria-pressed","true"),j.className="btn btn-secondary btn-sm",j.setAttribute("aria-pressed","false"),b&&nt(b.participation_velocity)}),j.addEventListener("click",()=>{z="count",j.className="btn btn-primary btn-sm",j.setAttribute("aria-pressed","true"),D.className="btn btn-secondary btn-sm",D.setAttribute("aria-pressed","false"),b&&nt(b.participation_velocity)});async function W(e=!1){try{const t=await ct("/api/live/graph-snapshot",{method:"GET"});Lt("envision_swr_live_graph",t),ot(t),e&&wt("Live Graph snapshot refreshed.","success",2500)}catch(t){kt(t?.toDisplayString?t.toDisplayString():t.message||"Failed to load Live Graph snapshot.")}}function $t(e,t=.2,n=1/0){const i=1-t+Math.random()*(t*2);return Math.min(n,Math.max(500,Math.round(e*i)))}function it(){T&&(clearTimeout(T),T=null)}function at(){H=!1,it()}function st(){if(it(),E||!H||document.hidden)return;const e=$t(Ft,.2);T=setTimeout(async()=>{T=null,!(E||!H||document.hidden)&&(await W(!1),st())},e)}function V(){E||(H=!0,!(document.hidden||T)&&st())}function R(){G&&(clearTimeout(G),G=null)}function yt(){at(),R(),_&&(_.close(),_=null)}function xt(){if(R(),E||v||(I("SNAPSHOT FALLBACK","warning"),V(),document.hidden))return;const e=Math.min(U,St*Math.pow(2,k));k+=1;const t=$t(e,.2,U);G=setTimeout(()=>{G=null,!(E||v||document.hidden)&&lt()},t)}function lt(){if(R(),_&&(_.close(),_=null),E||v||document.hidden)return;const e=vt();if(!e)return;if(typeof window.EventSource!="function"){I("SNAPSHOT MODE","neutral"),V();return}ut=Date.now();const t=`/api/live/graph-stream?token=${encodeURIComponent(e)}`,n=new EventSource(t,{withCredentials:!0});_=n,n.addEventListener("open",()=>{v||(k=0,R(),at(),I("STREAM LIVE","winner"))}),n.addEventListener("graph_update",i=>{if(!v){k=0,R(),at(),I("STREAM LIVE","winner");try{const o=JSON.parse(i.data);ot(o)}catch{}}}),n.addEventListener("heartbeat",i=>{if(!v){k=0,I("STREAM LIVE","winner");try{const o=JSON.parse(i.data);o?.ts&&(gt.textContent=dt(o.ts))}catch{}}}),n.addEventListener("serverless_polling",()=>{v=!0,k=0,yt(),I("LIVE POLLING","winner"),V()}),n.addEventListener("error",()=>{n.close(),_===n&&(_=null),!(E||v)&&xt()})}document.addEventListener("visibilitychange",()=>{if(!E){if(document.hidden){it(),R();return}H&&!T&&W(!1).finally(()=>{st()}),!v&&!_&&!G&&(k===0||Date.now()-ut>=U?lt():xt())}}),window.addEventListener("pagehide",()=>{E=!0,yt()});async function Dt(){if(!await Ct(["admin","volunteer","student"]))return;Et({activePage:"home",subtitle:"HOME // LIVE GRAPH",activePath:"/home",onRefresh:()=>W(!0)});const t=Nt("envision_swr_live_graph",6e4);t&&ot(t);const n=W(!1);if((await ct("/api/health",{skipAuthRefresh:!0}).catch(()=>null))?.serverless_polling===!0){v=!0,I("LIVE POLLING","winner"),V(),await n;return}lt(),await n}Dt();
