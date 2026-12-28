import*as o from"/static/vendor/three.esm.min.js";const b=Object.freeze({obsidian:328967,obsidianGlass:723730,lime:13434624,violet:8141549,cyan:61695,ice:15133951}),H=new o.Color(b.lime),Y=new o.Color(b.cyan),X=new o.Color(b.violet),Oe=new o.Color(b.obsidian),We=new o.Color(b.ice),qe=`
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
`,ke=`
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
`,He=`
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
`,Ye=`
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
`;function j(i,r,e){return Math.min(e,Math.max(r,i))}function ce(){return{destroy(){},setScrollProgress(){}}}function de(){try{document.documentElement?.classList?.add("webgl-fallback-active")}catch{}}function Fe(){try{document.documentElement?.classList?.remove("webgl-fallback-active")}catch{}}function Xe(i){let r=i>>>0;return()=>(r=r*1664525+1013904223>>>0,r/4294967296)}function Ve(i){const r=i.getBoundingClientRect?i.getBoundingClientRect():null,e=Math.max(1,Math.floor(i.clientWidth||r?.width||window.innerWidth||1)),l=Math.max(1,Math.floor(i.clientHeight||r?.height||window.innerHeight||1));return{width:e,height:l}}function Ke(i,r,e,l){if(i<=.5){const s=i*2,f=s*s*(3-2*s);r.copy(H).lerp(Y,f),e.copy(Y).lerp(X,f),l.copy(X).lerp(H,f)}else{const s=(i-.5)*2,f=s*s*(3-2*s);r.copy(Y).lerp(X,f),e.copy(X).lerp(H,f),l.copy(H).lerp(Y,f)}}function je({count:i,isAmbient:r,rand:e,trackGeometry:l,trackMaterial:s}){const f=new o.Group,M=[],m=[b.lime,b.cyan,b.violet],C=l(new o.BoxGeometry(.46,.92,.16)),L=l(new o.BoxGeometry(.44,.44,.44)),V=l(new o.OctahedronGeometry(.36,0)),E=l(new o.OctahedronGeometry(.42,0));V.scale(.82,1.38,.82);const S=new Map,B=a=>(S.has(a)||S.set(a,l(new o.EdgesGeometry(a))),S.get(a)),_=[V,C,E,L];for(let a=0;a<i;a++){const d=new o.Group,O=_[a%_.length],h=m[a%m.length],y=s(new o.MeshStandardMaterial({color:b.obsidianGlass,emissive:h,emissiveIntensity:r?.12:.22,metalness:.92,roughness:.14,transparent:!0,opacity:r?.28:.56})),u=s(new o.LineBasicMaterial({color:h,transparent:!0,opacity:r?.34:.78,blending:o.AdditiveBlending,depthWrite:!1})),x=new o.Mesh(O,y),z=new o.LineSegments(B(O),u);z.scale.setScalar(1.015),d.add(x),d.add(z);const N=a/i*Math.PI*2+(e()-.5)*.42,W=r?3.8+a%3*1.15+e()*.55:2.75+a%5*.52+e()*.42,v=r?(e()-.5)*4.4:(a%2===0?1:-1)*(.45+e()*1.45),w=r?.72+e()*.65:.62+e()*.72,T=new o.Vector3(Math.cos(N),(e()-.45)*.85,Math.sin(N)).normalize();d.scale.setScalar(w),d.rotation.set(e()*Math.PI,e()*Math.PI,e()*Math.PI),d.position.set(Math.cos(N)*W,v,Math.sin(N)*W),f.add(d),M.push({mesh:d,coreMat:y,wireMat:u,angle:N,baseRadius:W,baseY:v,baseScale:w,orbitSpeed:(a%2===0?1:-1)*(.08+e()*.14)*(r?.5:1),bobSpeed:.45+e()*.55,bobAmp:.12+e()*.24,bobPhase:e()*Math.PI*2,rotSpeedX:(e()-.5)*.45*(r?.45:1),rotSpeedY:(e()-.5)*.55*(r?.45:1),rotSpeedZ:(e()-.5)*.35*(r?.45:1),explodeDistance:r?1.15+e()*1:2.3+e()*2.1,explodeDir:T,accentIndex:a%3,initRotX:d.rotation.x,initRotY:d.rotation.y,initRotZ:d.rotation.z})}return{group:f,shards:M}}function Ze({count:i,isAmbient:r,pixelRatio:e,rand:l,trackGeometry:s,trackMaterial:f}){const M=s(new o.BufferGeometry),m=new Float32Array(i*3),C=new Float32Array(i*3),L=new Float32Array(i),V=new Float32Array(i),E=new Float32Array(i),S=[H,Y,X,We];for(let a=0;a<i;a++){const d=a*3;if(a%3===0){const u=r?5:8,x=a%u,z=r?4.2+x*.95:2.8+x*.68,N=a/i*Math.PI*2*(r?6:12)+l()*.22;m[d]=Math.cos(N)*z,m[d+1]=(x/(u-1||1)-.5)*(r?7.5:5.4)+(l()-.5)*.32,m[d+2]=Math.sin(N)*z,E[a]=.72+l()*.28,L[a]=1.45+l()*1.9}else{const u=r?4.4+l()*7.8:3.1+l()*8.2,x=l()*Math.PI*2,z=Math.acos(2*l()-1);m[d]=u*Math.sin(z)*Math.cos(x),m[d+1]=u*Math.cos(z)*.78,m[d+2]=u*Math.sin(z)*Math.sin(x),E[a]=.18+l()*.62,L[a]=.95+l()*2.05}V[a]=l();const h=l();let y;h<.34?y=S[0]:h<.66?y=S[1]:h<.88?y=S[2]:y=S[3],C[d]=y.r,C[d+1]=y.g,C[d+2]=y.b}M.setAttribute("position",new o.BufferAttribute(m,3)),M.setAttribute("aColor",new o.BufferAttribute(C,3)),M.setAttribute("aSize",new o.BufferAttribute(L,1)),M.setAttribute("aPhase",new o.BufferAttribute(V,1)),M.setAttribute("aLayer",new o.BufferAttribute(E,1));const B=f(new o.ShaderMaterial({uniforms:{uTime:{value:0},uPixelRatio:{value:e},uScrollProgress:{value:0},uPointer:{value:new o.Vector2(0,0)},uVelocity:{value:new o.Vector2(0,0)},uAmbient:{value:r?1:0}},vertexShader:He,fragmentShader:Ye,transparent:!0,depthWrite:!1,blending:o.AdditiveBlending})),_=new o.Points(M,B);return _.frustumCulled=!1,{points:_,material:B}}function Ue(i,{mode:r="hero"}={}){if(!i||typeof window>"u"||typeof document>"u")return ce();const e=r==="ambient",l=(window.innerWidth||1024)<=768;let s;try{s=new o.WebGLRenderer({canvas:i,alpha:!0,antialias:!l,powerPreference:e?"default":"high-performance",stencil:!1,depth:!0});const t=s.getContext?.();if(!t||t.isContextLost?.())return s.dispose?.(),de(),ce()}catch{return de(),ce()}const f=Math.min(window.devicePixelRatio||1,1.5);s.setPixelRatio(f),s.setClearColor(b.obsidian,0),"outputColorSpace"in s&&o.SRGBColorSpace&&(s.outputColorSpace=o.SRGBColorSpace);const{width:M,height:m}=Ve(i);s.setSize(M,m,!1);const C=new o.Scene,L=new o.PerspectiveCamera(e?50:45,M/m,.1,100);L.position.set(0,.2,e?8.2:l?7.6:6.4);const V=new Set,E=new Set,S=t=>(V.add(t),t),B=t=>(E.add(t),t),_=new o.AmbientLight(2040368,e?.85:1.05),a=new o.PointLight(b.lime,e?1.8:3.2,24,1.4);a.position.set(5.2,4.4,4.8);const d=new o.PointLight(b.cyan,e?1.5:2.8,24,1.4);d.position.set(-5.6,-2.5,4.2);const O=new o.PointLight(b.violet,e?1.4:2.6,24,1.4);O.position.set(.4,3.6,-5.2),C.add(_,a,d,O);const h=new o.Group;C.add(h);const y=Xe(e?2107041:2107105);let u=null,x=null;if(!e){const t=S(l?new o.IcosahedronGeometry(1.55,12):new o.IcosahedronGeometry(1.65,18));x=B(new o.ShaderMaterial({uniforms:{uTime:{value:0},uNoiseAmp:{value:.28},uNoiseFreq:{value:.92},uPointer:{value:new o.Vector2(0,0)},uVelocity:{value:new o.Vector2(0,0)},uScrollProgress:{value:0},uColorObsidian:{value:Oe.clone()},uColorPrimary:{value:H.clone()},uColorSecondary:{value:Y.clone()},uColorAccent:{value:X.clone()}},vertexShader:qe,fragmentShader:ke,transparent:!0,depthWrite:!0})),u=new o.Mesh(t,x),u.position.set(0,0,0),h.add(u)}const z=je({count:e?5:10,isAmbient:e,rand:y,trackGeometry:S,trackMaterial:B});h.add(z.group);const W=Ze({count:e?l?90:180:l?180:420,isAmbient:e,pixelRatio:f,rand:y,trackGeometry:S,trackMaterial:B});h.add(W.points);let v=!1,w=!1,T=null,he=0,ue=performance.now(),$=0,Z=0,ve=0,fe=0,D=0,I=0,ye=0,xe=0,U=0,Q=0,q=0,k=0;const ee=H.clone(),te=Y.clone(),oe=X.clone(),Ne=[ee,te,oe],we=new o.Vector3(0,0,0),F=typeof window.matchMedia=="function"?window.matchMedia("(prefers-reduced-motion: reduce)"):null;let R=!!F?.matches;function Te(t){const n=Z;if(Ke(n,ee,te,oe),x&&u){const P=x.uniforms;P.uTime.value=t,P.uNoiseAmp.value=.26+Math.sin(n*Math.PI)*.28+n*.1,P.uNoiseFreq.value=.9+n*.42,P.uPointer.value.set(D,I),P.uVelocity.value.set(q,k),P.uScrollProgress.value=n,P.uColorPrimary.value.copy(ee),P.uColorSecondary.value.copy(te),P.uColorAccent.value.copy(oe),u.rotation.y=t*.16+n*Math.PI*.85+D*.35,u.rotation.x=Math.sin(t*.24)*.12-I*.26+n*.24,u.position.y=n*.35+Math.sin(t*.45)*.08;const c=1-n*.12;u.scale.setScalar(c)}const g=z.shards,p=n*n*(3-2*n);for(let P=0;P<g.length;P++){const c=g[P],Re=c.angle+t*c.orbitSpeed+n*(e?.55:1.45),Ae=c.baseRadius*(1+p*(e?.25:.65)),Be=Math.cos(Re)*Ae+c.explodeDir.x*c.explodeDistance*p+D*(e?.12:.28),Ge=c.baseY+Math.sin(t*c.bobSpeed+c.bobPhase)*c.bobAmp+c.explodeDir.y*c.explodeDistance*p*.85-I*(e?.1:.22),_e=Math.sin(Re)*Ae+c.explodeDir.z*c.explodeDistance*p*.72;c.mesh.position.set(Be,Ge,_e),c.mesh.rotation.set(c.initRotX+t*c.rotSpeedX+n*1.15+k*.45,c.initRotY+t*c.rotSpeedY+n*1.45+q*.45,c.initRotZ+t*c.rotSpeedZ+n*.6);const Ee=Ne[c.accentIndex];c.wireMat.color.copy(Ee),c.coreMat.emissive.copy(Ee)}const A=W.material.uniforms;A.uTime.value=t,A.uScrollProgress.value=n,A.uPointer.value.set(D,I),A.uVelocity.value.set(q,k),a.color.copy(ee),d.color.copy(te),O.color.copy(oe);const me=e?8.2:l?7.6:6.4,se=n*(e?.45:1.18)+D*(e?.08:.18),ze=me+Math.sin(n*Math.PI)*(e?.8:1.85),Ie=(e?.35:.2)+Math.sin(n*Math.PI*1.1)*(e?.55:1.15)-I*(e?.14:.36);L.position.set(Math.sin(se)*ze,Ie,Math.cos(se)*ze),we.set(D*(e?.08:.18),n*(e?.06:.18)-I*.06,0),L.lookAt(we),h.rotation.z=q*(e?-.02:-.045),h.rotation.x=k*(e?.015:.035)}function K(){v||w||(Te(he),s.render(C,L))}function ne(){T!==null&&(window.cancelAnimationFrame(T),T=null)}function ge(t){if(T=null,v||w||document.hidden||R)return;const n=j((t-ue)/1e3,.001,.05);ue=t,he+=n;const g=1-Math.exp(-7.5*n),p=1-Math.exp(-9*n),A=1-Math.exp(-6.5*n);D+=(ve-D)*g,I+=(fe-I)*g,U*=Math.exp(-10*n),Q*=Math.exp(-10*n),q+=(U-q)*p,k+=(Q-k)*p,Z+=($-Z)*A,K(),T=window.requestAnimationFrame(ge)}function Pe(){v||w||document.hidden||R||T!==null||(ue=performance.now(),T=window.requestAnimationFrame(ge))}let G=null;function ie(){if(v||w||document.hidden||R||G)return;const t=document.getElementById("env-intro");if(!!!(t&&!t.classList.contains("is-done")&&document.body?.classList?.contains("env-intro-active"))){Pe();return}let g=!1;const p=()=>{g||(g=!0,G&&(G(),G=null),!v&&!w&&!document.hidden&&!R&&Pe())},A=window.setTimeout(p,4500);window.addEventListener("envision:intro-done",p,{once:!0}),G=()=>{window.clearTimeout(A),window.removeEventListener("envision:intro-done",p)}}function re(){if(v||w)return;const{width:t,height:n}=Ve(i),g=Math.min(window.devicePixelRatio||1,1.5);s.setPixelRatio(g),s.setSize(t,n,!1),L.aspect=t/n,L.updateProjectionMatrix(),W.material.uniforms.uPixelRatio.value=g,(R||document.hidden)&&K()}function be(t){if(v||R)return;const n=Math.max(1,window.innerWidth||1),g=Math.max(1,window.innerHeight||1),p=j(t.clientX/n*2-1,-1,1),A=j(-(t.clientY/g*2-1),-1,1),me=p-ye,se=A-xe;ye=p,xe=A,ve=p,fe=A,U=j(U+me*4.5,-1.6,1.6),Q=j(Q+se*4.5,-1.6,1.6)}function ae(){ve=0,fe=0,U=0,Q=0}function Me(){v||(document.hidden?ne():!R&&!w&&ie())}function Ce(t){t.preventDefault(),w=!0,ne(),de()}function Le(){v||(w=!1,Fe(),re(),R?K():document.hidden||ie())}function le(t){v||(R=!!t.matches,R?(ne(),D=0,I=0,q=0,k=0,Z=$,K()):!document.hidden&&!w&&ie())}let J=null;typeof window.ResizeObserver=="function"?(J=new window.ResizeObserver(re),J.observe(i)):window.addEventListener("resize",re,{passive:!0}),window.addEventListener("pointermove",be,{passive:!0}),window.addEventListener("blur",ae),document.addEventListener("pointerleave",ae),document.addEventListener("visibilitychange",Me),i.addEventListener("webglcontextlost",Ce),i.addEventListener("webglcontextrestored",Le),F&&(typeof F.addEventListener=="function"?F.addEventListener("change",le):typeof F.addListener=="function"&&F.addListener(le));function De(t){if(v)return;const n=Number(t);Number.isFinite(n)&&($=j(n,0,1),R&&(Z=$,K()))}function pe(){if(!v){v=!0,ne(),G&&(G(),G=null),J?(J.disconnect(),J=null):window.removeEventListener("resize",re),window.removeEventListener("pointermove",be),window.removeEventListener("blur",ae),document.removeEventListener("pointerleave",ae),document.removeEventListener("visibilitychange",Me),window.removeEventListener("pagehide",Se),i.removeEventListener("webglcontextlost",Ce),i.removeEventListener("webglcontextrestored",Le),F&&(typeof F.removeEventListener=="function"?F.removeEventListener("change",le):typeof F.removeListener=="function"&&F.removeListener(le)),C.traverse(t=>{t.geometry&&V.add(t.geometry),t.material&&(Array.isArray(t.material)?t.material.forEach(n=>E.add(n)):E.add(t.material))});for(const t of E){for(const n of Object.values(t))n&&typeof n=="object"&&typeof n.dispose=="function"&&n.isTexture&&n.dispose();typeof t.dispose=="function"&&t.dispose()}E.clear();for(const t of V)typeof t.dispose=="function"&&t.dispose();V.clear(),C.clear();try{s.renderLists?.dispose?.(),s.dispose(),s.forceContextLoss?.()}catch{}}}function Se(){pe()}window.addEventListener("pagehide",Se,{once:!0});try{K(),Fe()}catch{return de(),pe(),ce()}return!R&&!document.hidden&&ie(),{destroy:pe,setScrollProgress:De}}export{Ue as initHeroScene};
