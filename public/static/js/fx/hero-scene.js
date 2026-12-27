import*as t from"/static/vendor/three.esm.min.js";const w=Object.freeze({obsidian:328967,obsidianGlass:723730,lime:13434624,violet:8141549,cyan:61695,ice:15133951}),k=new t.Color(w.lime),H=new t.Color(w.cyan),Y=new t.Color(w.violet),Be=new t.Color(w.obsidian),Ge=new t.Color(w.ice),_e=`
  uniform float uTime;
  uniform float uNoiseAmp;
  uniform float uNoiseFreq;
  uniform vec2 uPointer;
  uniform vec2 uVelocity;
  uniform float uScrollProgress;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec3 vViewDir;
  varying float vDisplacement;
  varying float vRidge;

  vec3 mod289(vec3 x) {
    return x - floor(x * (1.0 / 289.0)) * 289.0;
  }

  vec4 mod289(vec4 x) {
    return x - floor(x * (1.0 / 289.0)) * 289.0;
  }

  vec4 permute(vec4 x) {
    return mod289(((x * 34.0) + 1.0) * x);
  }

  vec4 taylorInvSqrt(vec4 r) {
    return 1.79284291400159 - 0.85373472095314 * r;
  }

  float snoise(vec3 v) {
    const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
    const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

    vec3 i = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);

    vec3 g = step(x0.yzx, x0.xyz);
    vec3 l = 1.0 - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);

    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;

    i = mod289(i);
    vec4 p = permute(
      permute(
        permute(i.z + vec4(0.0, i1.z, i2.z, 1.0))
        + i.y + vec4(0.0, i1.y, i2.y, 1.0)
      )
      + i.x + vec4(0.0, i1.x, i2.x, 1.0)
    );

    float n_ = 0.142857142857;
    vec3 ns = n_ * D.wyz - D.xzx;

    vec4 j = p - 49.0 * floor(p * ns.z * ns.z);

    vec4 x_ = floor(j * ns.z);
    vec4 y_ = floor(j - 7.0 * x_);

    vec4 x = x_ * ns.x + ns.yyyy;
    vec4 y = y_ * ns.x + ns.yyyy;
    vec4 h = 1.0 - abs(x) - abs(y);

    vec4 b0 = vec4(x.xy, y.xy);
    vec4 b1 = vec4(x.zw, y.zw);

    vec4 s0 = floor(b0) * 2.0 + 1.0;
    vec4 s1 = floor(b1) * 2.0 + 1.0;
    vec4 sh = -step(h, vec4(0.0));

    vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
    vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;

    vec3 p0 = vec3(a0.xy, h.x);
    vec3 p1 = vec3(a0.zw, h.y);
    vec3 p2 = vec3(a1.xy, h.z);
    vec3 p3 = vec3(a1.zw, h.w);

    vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
    p0 *= norm.x;
    p1 *= norm.y;
    p2 *= norm.z;
    p3 *= norm.w;

    vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
    m = m * m;
    return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
  }

  float evalField(vec3 p, float t, float freq, float amp, vec2 ptr, vec2 vel, float scrollP) {
    vec3 flow = vec3(t * 0.24 + scrollP * 1.15, -t * 0.18 + ptr.y * 0.45, t * 0.14 - ptr.x * 0.45);
    float n = snoise(p * freq + flow);
    float harmonic = sin(p.x * 3.15 + t * 0.95 + n * 1.7 + vel.x * 2.2)
                   * cos(p.y * 2.95 - t * 0.78 + n * 1.5 - vel.y * 2.2) * 0.24;
    float velBoost = min(length(vel) * 0.85, 0.32);
    float swell = sin(p.z * 2.2 - t * 0.65 + scrollP * 3.14159) * 0.11;
    return (n * 0.78 + harmonic + swell) * (amp + velBoost * 0.18);
  }

  void main() {
    float velMag = min(length(uVelocity), 1.5);
    vec3 nrm = normalize(normal);

    vec3 refAxis = abs(nrm.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 tangent = normalize(cross(refAxis, nrm));
    vec3 bitangent = normalize(cross(nrm, tangent));

    float eps = 0.045;
    float d0 = evalField(position, uTime, uNoiseFreq, uNoiseAmp, uPointer, uVelocity, uScrollProgress);
    float dt = evalField(position + tangent * eps, uTime, uNoiseFreq, uNoiseAmp, uPointer, uVelocity, uScrollProgress);
    float db = evalField(position + bitangent * eps, uTime, uNoiseFreq, uNoiseAmp, uPointer, uVelocity, uScrollProgress);

    vec3 displaced = position + nrm * d0;
    vec3 pT = (position + tangent * eps) + nrm * dt;
    vec3 pB = (position + bitangent * eps) + nrm * db;

    vec3 rawNormal = cross(pT - displaced, pB - displaced);
    float rawLen = length(rawNormal);
    vec3 pertNormal = rawLen > 0.00001 ? rawNormal / rawLen : nrm;

    // Gentle cursor-induced liquid pull
    float ptrInfluence = max(dot(nrm.xy, uPointer), 0.0);
    displaced.xy += uPointer * (0.045 + velMag * 0.05) * ptrInfluence;

    vec4 worldPosition = modelMatrix * vec4(displaced, 1.0);
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * pertNormal);
    vViewDir = normalize(cameraPosition - worldPosition.xyz);
    vDisplacement = d0;
    vRidge = clamp(abs(dt - d0) + abs(db - d0), 0.0, 1.0);

    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`,Oe=`
  uniform float uTime;
  uniform float uScrollProgress;
  uniform vec2 uPointer;
  uniform vec2 uVelocity;
  uniform vec3 uColorObsidian;
  uniform vec3 uColorPrimary;
  uniform vec3 uColorSecondary;
  uniform vec3 uColorAccent;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec3 vViewDir;
  varying float vDisplacement;
  varying float vRidge;

  vec3 thinFilm(float angle, float shift) {
    vec3 a = vec3(0.45, 0.42, 0.56);
    vec3 b = vec3(0.55, 0.52, 0.44);
    vec3 c = vec3(1.0, 1.0, 1.0);
    vec3 d = vec3(0.18 + shift * 0.35, 0.52 + shift * 0.25, 0.78 - shift * 0.20);
    return a + b * cos(6.28318 * (c * angle + d));
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(vViewDir);
    if (!gl_FrontFacing) {
      N = -N;
    }

    float ndv = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = pow(max(1.0 - ndv, 0.0001), 2.35);
    float sharpRim = pow(max(1.0 - ndv, 0.0001), 4.6);
    float velMag = clamp(length(uVelocity) * 1.4, 0.0, 1.0);

    // Subtle reflection vector for liquid obsidian chrome sheen
    vec3 R = reflect(-V, N);
    float envGrad = smoothstep(-0.7, 0.85, R.y);
    float filmAngle = (1.0 - ndv) * 1.15 + vDisplacement * 0.9 + R.x * 0.22 + uTime * 0.04;
    vec3 irid = clamp(thinFilm(filmAngle, uScrollProgress), 0.0, 1.0);

    // Deep obsidian base tinted with internal refraction tone
    vec3 base = mix(uColorObsidian, uColorObsidian * 2.2 + vec3(0.015, 0.012, 0.036), envGrad * 0.65);

    // Blend electric lime / cyan / violet palette along Fresnel rim & displacement folds
    float foldMix = smoothstep(-0.32, 0.36, vDisplacement);
    vec3 rimPalette = mix(uColorSecondary, uColorPrimary, foldMix);
    rimPalette = mix(rimPalette, uColorAccent, smoothstep(0.15, 0.95, R.x * 0.5 + 0.5) * 0.65);

    // Three specular lights for neo-brutalist studio liquid-metal contrast
    vec3 lKey = normalize(vec3(2.8 + uPointer.x * 1.5, 3.2 + uPointer.y * 1.2, 3.6));
    vec3 lFill = normalize(vec3(-3.4, -1.6, 2.2));
    vec3 lBack = normalize(vec3(-0.8, 2.4, -3.5));

    vec3 hKey = normalize(lKey + V);
    vec3 hFill = normalize(lFill + V);
    vec3 hBack = normalize(lBack + V);

    float specKey = pow(max(dot(N, hKey), 0.0001), 72.0);
    float specGlint = pow(max(dot(N, hKey), 0.0001), 128.0);
    float specBroad = pow(max(dot(N, hKey), 0.0001), 14.0);
    float specFill = pow(max(dot(N, hFill), 0.0001), 42.0);
    float specBack = pow(max(dot(N, hBack), 0.0001), 28.0);

    // Chromatic contour lines across steepest liquid folds
    float contourWave = abs(sin(vDisplacement * 19.0 - uTime * 0.85 + uScrollProgress * 4.2));
    float contour = smoothstep(0.92, 0.995, contourWave) * (0.28 + vRidge * 2.2) * (0.45 + fresnel * 0.8);

    vec3 color = base;
    color += mix(rimPalette, irid, 0.35) * fresnel * (0.78 + velMag * 0.38);
    color += uColorPrimary * sharpRim * 0.62;
    color += uColorPrimary * specKey * 1.18;
    color += uColorAccent * specBroad * 0.20;
    color += uColorSecondary * specFill * 0.82;
    color += mix(uColorAccent, uColorSecondary, 0.5) * specBack * 0.55;
    color += mix(uColorPrimary, uColorSecondary, 0.45) * contour * 0.72;
    color += vec3(0.92, 0.96, 1.0) * specGlint * 0.48;

    // Gentle shoulder tone-mapping to keep obsidian deep and highlights crisp
    color = color / (color + vec3(1.18)) * 1.62;

    float alpha = clamp(0.90 + fresnel * 0.10, 0.0, 1.0);
    gl_FragColor = vec4(color, alpha);
  }
`,We=`
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uScrollProgress;
  uniform vec2 uPointer;
  uniform vec2 uVelocity;
  uniform float uAmbient;

  attribute float aSize;
  attribute float aPhase;
  attribute float aLayer;
  attribute vec3 aColor;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec3 pos = position;

    // Subtle GPU orbital drift & breathing wave
    float speed = mix(0.14, 0.34, aLayer);
    float angle = uTime * speed * (aLayer > 0.5 ? 0.32 : -0.22) + uScrollProgress * (0.75 + aLayer * 0.65);
    float ca = cos(angle);
    float sa = sin(angle);
    pos.xz = mat2(ca, -sa, sa, ca) * pos.xz;

    pos.y += sin(uTime * (0.45 + aLayer * 0.45) + aPhase * 6.28318) * (0.14 + aLayer * 0.18);

    // Scroll expansion outward for telemetry lattice
    float expand = 1.0 + uScrollProgress * mix(0.28, 0.72, aLayer) * (1.0 - uAmbient * 0.55);
    pos *= expand;

    // Pointer velocity swirl reaction
    vec2 vel = clamp(uVelocity, vec2(-1.5), vec2(1.5));
    float pInfluence = (0.35 + aLayer * 0.65) * (1.0 - uAmbient * 0.45);
    pos.xy += uPointer * 0.38 * pInfluence + vel * 0.24 * pInfluence;

    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
    float dist = max(-mvPosition.z, 0.6);

    float twinkle = 0.68 + 0.32 * sin(uTime * (1.4 + aPhase * 1.9) + aPhase * 12.566);
    float baseSize = aSize * (28.0 / dist) * uPixelRatio;
    gl_PointSize = clamp(baseSize * (0.85 + length(vel) * 0.35), 1.2, 14.0);

    vColor = aColor;
    vAlpha = twinkle * mix(0.35, 0.92, aLayer) * mix(1.0, 0.58, uAmbient);

    gl_Position = projectionMatrix * mvPosition;
  }
`,qe=`
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d = length(uv);
    if (d > 0.5) discard;

    // Crisp neo-brutalist diamond-core + soft radial halo
    float core = smoothstep(0.28, 0.04, abs(uv.x) + abs(uv.y));
    float halo = smoothstep(0.5, 0.05, d);
    float strength = max(core * 0.95, halo * 0.55);

    gl_FragColor = vec4(vColor * (0.85 + core * 0.45), strength * vAlpha);
  }
`;function K(i,r,e){return Math.min(e,Math.max(r,i))}function ve(){return{destroy(){},setScrollProgress(){}}}function pe(){try{document.documentElement?.classList?.add("webgl-fallback-active")}catch{}}function ke(){try{document.documentElement?.classList?.remove("webgl-fallback-active")}catch{}}function He(i){let r=i>>>0;return()=>(r=r*1664525+1013904223>>>0,r/4294967296)}function Ae(i){const r=i.getBoundingClientRect?i.getBoundingClientRect():null,e=Math.max(1,Math.floor(i.clientWidth||r?.width||window.innerWidth||1)),l=Math.max(1,Math.floor(i.clientHeight||r?.height||window.innerHeight||1));return{width:e,height:l}}function Ye(i,r,e,l){if(i<=.5){const s=i*2,v=s*s*(3-2*s);r.copy(k).lerp(H,v),e.copy(H).lerp(Y,v),l.copy(Y).lerp(k,v)}else{const s=(i-.5)*2,v=s*s*(3-2*s);r.copy(H).lerp(Y,v),e.copy(Y).lerp(k,v),l.copy(k).lerp(H,v)}}function Xe({count:i,isAmbient:r,rand:e,trackGeometry:l,trackMaterial:s}){const v=new t.Group,g=[],f=[w.lime,w.cyan,w.violet],P=l(new t.BoxGeometry(.46,.92,.16)),b=l(new t.BoxGeometry(.44,.44,.44)),A=l(new t.OctahedronGeometry(.36,0)),S=l(new t.OctahedronGeometry(.42,0));A.scale(.82,1.38,.82);const M=new Map,B=a=>(M.has(a)||M.set(a,l(new t.EdgesGeometry(a))),M.get(a)),G=[A,P,S,b];for(let a=0;a<i;a++){const d=new t.Group,_=G[a%G.length],m=f[a%f.length],h=s(new t.MeshStandardMaterial({color:w.obsidianGlass,emissive:m,emissiveIntensity:r?.12:.22,metalness:.92,roughness:.14,transparent:!0,opacity:r?.28:.56})),u=s(new t.LineBasicMaterial({color:m,transparent:!0,opacity:r?.34:.78,blending:t.AdditiveBlending,depthWrite:!1})),y=new t.Mesh(_,h),C=new t.LineSegments(B(_),u);C.scale.setScalar(1.015),d.add(y),d.add(C);const E=a/i*Math.PI*2+(e()-.5)*.42,O=r?3.8+a%3*1.15+e()*.55:2.75+a%5*.52+e()*.42,p=r?(e()-.5)*4.4:(a%2===0?1:-1)*(.45+e()*1.45),L=r?.72+e()*.65:.62+e()*.72,D=new t.Vector3(Math.cos(E),(e()-.45)*.85,Math.sin(E)).normalize();d.scale.setScalar(L),d.rotation.set(e()*Math.PI,e()*Math.PI,e()*Math.PI),d.position.set(Math.cos(E)*O,p,Math.sin(E)*O),v.add(d),g.push({mesh:d,coreMat:h,wireMat:u,angle:E,baseRadius:O,baseY:p,baseScale:L,orbitSpeed:(a%2===0?1:-1)*(.08+e()*.14)*(r?.5:1),bobSpeed:.45+e()*.55,bobAmp:.12+e()*.24,bobPhase:e()*Math.PI*2,rotSpeedX:(e()-.5)*.45*(r?.45:1),rotSpeedY:(e()-.5)*.55*(r?.45:1),rotSpeedZ:(e()-.5)*.35*(r?.45:1),explodeDistance:r?1.15+e()*1:2.3+e()*2.1,explodeDir:D,accentIndex:a%3,initRotX:d.rotation.x,initRotY:d.rotation.y,initRotZ:d.rotation.z})}return{group:v,shards:g}}function Ke({count:i,isAmbient:r,pixelRatio:e,rand:l,trackGeometry:s,trackMaterial:v}){const g=s(new t.BufferGeometry),f=new Float32Array(i*3),P=new Float32Array(i*3),b=new Float32Array(i),A=new Float32Array(i),S=new Float32Array(i),M=[k,H,Y,Ge];for(let a=0;a<i;a++){const d=a*3;if(a%3===0){const u=r?5:8,y=a%u,C=r?4.2+y*.95:2.8+y*.68,E=a/i*Math.PI*2*(r?6:12)+l()*.22;f[d]=Math.cos(E)*C,f[d+1]=(y/(u-1||1)-.5)*(r?7.5:5.4)+(l()-.5)*.32,f[d+2]=Math.sin(E)*C,S[a]=.72+l()*.28,b[a]=1.45+l()*1.9}else{const u=r?4.4+l()*7.8:3.1+l()*8.2,y=l()*Math.PI*2,C=Math.acos(2*l()-1);f[d]=u*Math.sin(C)*Math.cos(y),f[d+1]=u*Math.cos(C)*.78,f[d+2]=u*Math.sin(C)*Math.sin(y),S[a]=.18+l()*.62,b[a]=.95+l()*2.05}A[a]=l();const m=l();let h;m<.34?h=M[0]:m<.66?h=M[1]:m<.88?h=M[2]:h=M[3],P[d]=h.r,P[d+1]=h.g,P[d+2]=h.b}g.setAttribute("position",new t.BufferAttribute(f,3)),g.setAttribute("aColor",new t.BufferAttribute(P,3)),g.setAttribute("aSize",new t.BufferAttribute(b,1)),g.setAttribute("aPhase",new t.BufferAttribute(A,1)),g.setAttribute("aLayer",new t.BufferAttribute(S,1));const B=v(new t.ShaderMaterial({uniforms:{uTime:{value:0},uPixelRatio:{value:e},uScrollProgress:{value:0},uPointer:{value:new t.Vector2(0,0)},uVelocity:{value:new t.Vector2(0,0)},uAmbient:{value:r?1:0}},vertexShader:We,fragmentShader:qe,transparent:!0,depthWrite:!1,blending:t.AdditiveBlending})),G=new t.Points(g,B);return G.frustumCulled=!1,{points:G,material:B}}function je(i,{mode:r="hero"}={}){if(!i||typeof window>"u"||typeof document>"u")return ve();const e=r==="ambient",l=(window.innerWidth||1024)<=768;let s;try{s=new t.WebGLRenderer({canvas:i,alpha:!0,antialias:!l,powerPreference:e?"default":"high-performance",stencil:!1,depth:!0});const o=s.getContext?.();if(!o||o.isContextLost?.())return s.dispose?.(),pe(),ve()}catch{return pe(),ve()}const v=Math.min(window.devicePixelRatio||1,1.5);s.setPixelRatio(v),s.setClearColor(w.obsidian,0),"outputColorSpace"in s&&t.SRGBColorSpace&&(s.outputColorSpace=t.SRGBColorSpace);const{width:g,height:f}=Ae(i);s.setSize(g,f,!1);const P=new t.Scene,b=new t.PerspectiveCamera(e?50:45,g/f,.1,100);b.position.set(0,.2,e?8.2:l?7.6:6.4);const A=new Set,S=new Set,M=o=>(A.add(o),o),B=o=>(S.add(o),o),G=new t.AmbientLight(2040368,e?.85:1.05),a=new t.PointLight(w.lime,e?1.8:3.2,24,1.4);a.position.set(5.2,4.4,4.8);const d=new t.PointLight(w.cyan,e?1.5:2.8,24,1.4);d.position.set(-5.6,-2.5,4.2);const _=new t.PointLight(w.violet,e?1.4:2.6,24,1.4);_.position.set(.4,3.6,-5.2),P.add(G,a,d,_);const m=new t.Group;P.add(m);const h=He(e?2107041:2107105);let u=null,y=null;if(!e){const o=M(l?new t.IcosahedronGeometry(1.55,16):new t.IcosahedronGeometry(1.65,28));y=B(new t.ShaderMaterial({uniforms:{uTime:{value:0},uNoiseAmp:{value:.28},uNoiseFreq:{value:.92},uPointer:{value:new t.Vector2(0,0)},uVelocity:{value:new t.Vector2(0,0)},uScrollProgress:{value:0},uColorObsidian:{value:Be.clone()},uColorPrimary:{value:k.clone()},uColorSecondary:{value:H.clone()},uColorAccent:{value:Y.clone()}},vertexShader:_e,fragmentShader:Oe,transparent:!0,depthWrite:!0})),u=new t.Mesh(o,y),u.position.set(0,0,0),m.add(u)}const C=Xe({count:e?5:10,isAmbient:e,rand:h,trackGeometry:M,trackMaterial:B});m.add(C.group);const O=Ke({count:e?l?90:180:l?180:420,isAmbient:e,pixelRatio:v,rand:h,trackGeometry:M,trackMaterial:B});m.add(O.points);let p=!1,L=!1,D=null,fe=0,se=performance.now(),J=0,j=0,ce=0,de=0,T=0,I=0,me=0,he=0,Z=0,U=0,W=0,q=0;const $=k.clone(),ee=H.clone(),oe=Y.clone(),Fe=[$,ee,oe],ye=new t.Vector3(0,0,0),z=typeof window.matchMedia=="function"?window.matchMedia("(prefers-reduced-motion: reduce)"):null;let F=!!z?.matches;function Ve(o){const n=j;if(Ye(n,$,ee,oe),y&&u){const x=y.uniforms;x.uTime.value=o,x.uNoiseAmp.value=.26+Math.sin(n*Math.PI)*.28+n*.1,x.uNoiseFreq.value=.9+n*.42,x.uPointer.value.set(T,I),x.uVelocity.value.set(W,q),x.uScrollProgress.value=n,x.uColorPrimary.value.copy($),x.uColorSecondary.value.copy(ee),x.uColorAccent.value.copy(oe),u.rotation.y=o*.16+n*Math.PI*.85+T*.35,u.rotation.x=Math.sin(o*.24)*.12-I*.26+n*.24,u.position.y=n*.35+Math.sin(o*.45)*.08;const c=1-n*.12;u.scale.setScalar(c)}const V=C.shards,R=n*n*(3-2*n);for(let x=0;x<V.length;x++){const c=V[x],Le=c.angle+o*c.orbitSpeed+n*(e?.55:1.45),ze=c.baseRadius*(1+R*(e?.25:.65)),De=Math.cos(Le)*ze+c.explodeDir.x*c.explodeDistance*R+T*(e?.12:.28),Te=c.baseY+Math.sin(o*c.bobSpeed+c.bobPhase)*c.bobAmp+c.explodeDir.y*c.explodeDistance*R*.85-I*(e?.1:.22),Ie=Math.sin(Le)*ze+c.explodeDir.z*c.explodeDistance*R*.72;c.mesh.position.set(De,Te,Ie),c.mesh.rotation.set(c.initRotX+o*c.rotSpeedX+n*1.15+q*.45,c.initRotY+o*c.rotSpeedY+n*1.45+W*.45,c.initRotZ+o*c.rotSpeedZ+n*.6);const Re=Fe[c.accentIndex];c.wireMat.color.copy(Re),c.coreMat.emissive.copy(Re)}const N=O.material.uniforms;N.uTime.value=o,N.uScrollProgress.value=n,N.uPointer.value.set(T,I),N.uVelocity.value.set(W,q),a.color.copy($),d.color.copy(ee),_.color.copy(oe);const ue=e?8.2:l?7.6:6.4,le=n*(e?.45:1.18)+T*(e?.08:.18),Se=ue+Math.sin(n*Math.PI)*(e?.8:1.85),Ee=(e?.35:.2)+Math.sin(n*Math.PI*1.1)*(e?.55:1.15)-I*(e?.14:.36);b.position.set(Math.sin(le)*Se,Ee,Math.cos(le)*Se),ye.set(T*(e?.08:.18),n*(e?.06:.18)-I*.06,0),b.lookAt(ye),m.rotation.z=W*(e?-.02:-.045),m.rotation.x=q*(e?.015:.035)}function X(){p||L||(Ve(fe),s.render(P,b))}function te(){D!==null&&(window.cancelAnimationFrame(D),D=null)}function xe(o){if(D=null,p||L||document.hidden||F)return;const n=K((o-se)/1e3,.001,.05);se=o,fe+=n;const V=1-Math.exp(-7.5*n),R=1-Math.exp(-9*n),N=1-Math.exp(-6.5*n);T+=(ce-T)*V,I+=(de-I)*V,Z*=Math.exp(-10*n),U*=Math.exp(-10*n),W+=(Z-W)*R,q+=(U-q)*R,j+=(J-j)*N,X(),D=window.requestAnimationFrame(xe)}function ne(){p||L||document.hidden||F||D!==null||(se=performance.now(),D=window.requestAnimationFrame(xe))}function ie(){if(p||L)return;const{width:o,height:n}=Ae(i),V=Math.min(window.devicePixelRatio||1,1.5);s.setPixelRatio(V),s.setSize(o,n,!1),b.aspect=o/n,b.updateProjectionMatrix(),O.material.uniforms.uPixelRatio.value=V,(F||document.hidden)&&X()}function we(o){if(p||F)return;const n=Math.max(1,window.innerWidth||1),V=Math.max(1,window.innerHeight||1),R=K(o.clientX/n*2-1,-1,1),N=K(-(o.clientY/V*2-1),-1,1),ue=R-me,le=N-he;me=R,he=N,ce=R,de=N,Z=K(Z+ue*4.5,-1.6,1.6),U=K(U+le*4.5,-1.6,1.6)}function re(){ce=0,de=0,Z=0,U=0}function ge(){p||(document.hidden?te():!F&&!L&&ne())}function Pe(o){o.preventDefault(),L=!0,te(),pe()}function be(){p||(L=!1,ke(),ie(),F?X():document.hidden||ne())}function ae(o){p||(F=!!o.matches,F?(te(),T=0,I=0,W=0,q=0,j=J,X()):!document.hidden&&!L&&ne())}let Q=null;typeof window.ResizeObserver=="function"&&(Q=new window.ResizeObserver(ie),Q.observe(i)),window.addEventListener("resize",ie,{passive:!0}),window.addEventListener("pointermove",we,{passive:!0}),window.addEventListener("blur",re),document.addEventListener("pointerleave",re),document.addEventListener("visibilitychange",ge),i.addEventListener("webglcontextlost",Pe),i.addEventListener("webglcontextrestored",be),z&&(typeof z.addEventListener=="function"?z.addEventListener("change",ae):typeof z.addListener=="function"&&z.addListener(ae));function Ne(o){if(p)return;const n=Number(o);Number.isFinite(n)&&(J=K(n,0,1),F&&(j=J,X()))}function Me(){if(!p){p=!0,te(),Q&&(Q.disconnect(),Q=null),window.removeEventListener("resize",ie),window.removeEventListener("pointermove",we),window.removeEventListener("blur",re),document.removeEventListener("pointerleave",re),document.removeEventListener("visibilitychange",ge),window.removeEventListener("pagehide",Ce),i.removeEventListener("webglcontextlost",Pe),i.removeEventListener("webglcontextrestored",be),z&&(typeof z.removeEventListener=="function"?z.removeEventListener("change",ae):typeof z.removeListener=="function"&&z.removeListener(ae)),P.traverse(o=>{o.geometry&&A.add(o.geometry),o.material&&(Array.isArray(o.material)?o.material.forEach(n=>S.add(n)):S.add(o.material))});for(const o of S){for(const n of Object.values(o))n&&typeof n=="object"&&typeof n.dispose=="function"&&n.isTexture&&n.dispose();typeof o.dispose=="function"&&o.dispose()}S.clear();for(const o of A)typeof o.dispose=="function"&&o.dispose();A.clear(),P.clear();try{s.renderLists?.dispose?.(),s.dispose(),s.forceContextLoss?.()}catch{}}}function Ce(){Me()}return window.addEventListener("pagehide",Ce,{once:!0}),X(),!F&&!document.hidden&&ne(),{destroy:Me,setScrollProgress:Ne}}export{je as initHeroScene};
