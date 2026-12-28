import * as THREE from "/static/vendor/three.esm.min.js";

const PALETTE = Object.freeze({
  obsidian: 0x050507,
  obsidianGlass: 0x0b0b12,
  lime: 0xccff00,
  violet: 0x7c3aed,
  cyan: 0x00f0ff,
  ice: 0xe6ecff,
});

const COLOR_LIME = new THREE.Color(PALETTE.lime);
const COLOR_CYAN = new THREE.Color(PALETTE.cyan);
const COLOR_VIOLET = new THREE.Color(PALETTE.violet);
const COLOR_OBSIDIAN = new THREE.Color(PALETTE.obsidian);
const COLOR_ICE = new THREE.Color(PALETTE.ice);

const HERO_VERTEX_SHADER = /* glsl */ `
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
`;

const HERO_FRAGMENT_SHADER = /* glsl */ `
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
`;

const PARTICLE_VERTEX_SHADER = /* glsl */ `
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
`;

const PARTICLE_FRAGMENT_SHADER = /* glsl */ `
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
`;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function createNoopHandle() {
  return {
    destroy() {},
    setScrollProgress() {},
  };
}

function activateFallbackClass() {
  try {
    document.documentElement?.classList?.add("webgl-fallback-active");
  } catch {
    // Ignore DOM access issues in restricted environments.
  }
}

function deactivateFallbackClass() {
  try {
    document.documentElement?.classList?.remove("webgl-fallback-active");
  } catch {
    // Ignore DOM access issues in restricted environments.
  }
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function getViewportSize(canvasEl) {
  const rect = canvasEl.getBoundingClientRect ? canvasEl.getBoundingClientRect() : null;
  const width = Math.max(
    1,
    Math.floor(canvasEl.clientWidth || rect?.width || window.innerWidth || 1)
  );
  const height = Math.max(
    1,
    Math.floor(canvasEl.clientHeight || rect?.height || window.innerHeight || 1)
  );
  return { width, height };
}

function updatePaletteForScroll(progress, outPrimary, outSecondary, outAccent) {
  // Smooth lime <-> cyan <-> violet choreography across 0..1
  if (progress <= 0.5) {
    const t = progress * 2.0;
    const s = t * t * (3.0 - 2.0 * t);
    outPrimary.copy(COLOR_LIME).lerp(COLOR_CYAN, s);
    outSecondary.copy(COLOR_CYAN).lerp(COLOR_VIOLET, s);
    outAccent.copy(COLOR_VIOLET).lerp(COLOR_LIME, s);
  } else {
    const t = (progress - 0.5) * 2.0;
    const s = t * t * (3.0 - 2.0 * t);
    outPrimary.copy(COLOR_CYAN).lerp(COLOR_VIOLET, s);
    outSecondary.copy(COLOR_VIOLET).lerp(COLOR_LIME, s);
    outAccent.copy(COLOR_LIME).lerp(COLOR_CYAN, s);
  }
}

function buildShardRig({ count, isAmbient, rand, trackGeometry, trackMaterial }) {
  const group = new THREE.Group();
  const shards = [];
  const accentPalette = [PALETTE.lime, PALETTE.cyan, PALETTE.violet];

  // Shared neo-brutalist monolith geometries
  const boxSlabGeo = trackGeometry(new THREE.BoxGeometry(0.46, 0.92, 0.16));
  const boxCubeGeo = trackGeometry(new THREE.BoxGeometry(0.44, 0.44, 0.44));
  const octaTallGeo = trackGeometry(new THREE.OctahedronGeometry(0.36, 0));
  const octaWideGeo = trackGeometry(new THREE.OctahedronGeometry(0.42, 0));
  octaTallGeo.scale(0.82, 1.38, 0.82);

  const edgeMap = new Map();
  const getEdgeGeo = (geo) => {
    if (!edgeMap.has(geo)) {
      edgeMap.set(geo, trackGeometry(new THREE.EdgesGeometry(geo)));
    }
    return edgeMap.get(geo);
  };

  const geometries = [octaTallGeo, boxSlabGeo, octaWideGeo, boxCubeGeo];

  for (let i = 0; i < count; i++) {
    const shardGroup = new THREE.Group();
    const geo = geometries[i % geometries.length];
    const accentHex = accentPalette[i % accentPalette.length];

    const coreMat = trackMaterial(
      new THREE.MeshStandardMaterial({
        color: PALETTE.obsidianGlass,
        emissive: accentHex,
        emissiveIntensity: isAmbient ? 0.12 : 0.22,
        metalness: 0.92,
        roughness: 0.14,
        transparent: true,
        opacity: isAmbient ? 0.28 : 0.56,
      })
    );

    const wireMat = trackMaterial(
      new THREE.LineBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: isAmbient ? 0.34 : 0.78,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );

    const coreMesh = new THREE.Mesh(geo, coreMat);
    const wireMesh = new THREE.LineSegments(getEdgeGeo(geo), wireMat);
    wireMesh.scale.setScalar(1.015);

    shardGroup.add(coreMesh);
    shardGroup.add(wireMesh);

    const angle = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.42;
    const baseRadius = isAmbient
      ? 3.8 + (i % 3) * 1.15 + rand() * 0.55
      : 2.75 + (i % 5) * 0.52 + rand() * 0.42;
    const baseY = isAmbient
      ? (rand() - 0.5) * 4.4
      : (i % 2 === 0 ? 1 : -1) * (0.45 + rand() * 1.45);
    const baseScale = isAmbient ? 0.72 + rand() * 0.65 : 0.62 + rand() * 0.72;

    const explodeDir = new THREE.Vector3(
      Math.cos(angle),
      (rand() - 0.45) * 0.85,
      Math.sin(angle)
    ).normalize();

    shardGroup.scale.setScalar(baseScale);
    shardGroup.rotation.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI);
    shardGroup.position.set(
      Math.cos(angle) * baseRadius,
      baseY,
      Math.sin(angle) * baseRadius
    );

    group.add(shardGroup);
    shards.push({
      mesh: shardGroup,
      coreMat,
      wireMat,
      angle,
      baseRadius,
      baseY,
      baseScale,
      orbitSpeed: (i % 2 === 0 ? 1 : -1) * (0.08 + rand() * 0.14) * (isAmbient ? 0.5 : 1.0),
      bobSpeed: 0.45 + rand() * 0.55,
      bobAmp: 0.12 + rand() * 0.24,
      bobPhase: rand() * Math.PI * 2,
      rotSpeedX: (rand() - 0.5) * 0.45 * (isAmbient ? 0.45 : 1.0),
      rotSpeedY: (rand() - 0.5) * 0.55 * (isAmbient ? 0.45 : 1.0),
      rotSpeedZ: (rand() - 0.5) * 0.35 * (isAmbient ? 0.45 : 1.0),
      explodeDistance: isAmbient ? 1.15 + rand() * 1.0 : 2.3 + rand() * 2.1,
      explodeDir,
      accentIndex: i % 3,
      initRotX: shardGroup.rotation.x,
      initRotY: shardGroup.rotation.y,
      initRotZ: shardGroup.rotation.z,
    });
  }

  return { group, shards };
}

function buildParticleField({
  count,
  isAmbient,
  pixelRatio,
  rand,
  trackGeometry,
  trackMaterial,
}) {
  const geometry = trackGeometry(new THREE.BufferGeometry());
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);
  const layers = new Float32Array(count);

  const palette = [COLOR_LIME, COLOR_CYAN, COLOR_VIOLET, COLOR_ICE];

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    const isLattice = i % 3 === 0;

    if (isLattice) {
      // Structured cylindrical telemetry lattice rings
      const rings = isAmbient ? 5 : 8;
      const ringIndex = i % rings;
      const ringRadius = isAmbient ? 4.2 + ringIndex * 0.95 : 2.8 + ringIndex * 0.68;
      const theta = (i / count) * Math.PI * 2 * (isAmbient ? 6.0 : 12.0) + rand() * 0.22;
      positions[i3] = Math.cos(theta) * ringRadius;
      positions[i3 + 1] = ((ringIndex / (rings - 1 || 1)) - 0.5) * (isAmbient ? 7.5 : 5.4) + (rand() - 0.5) * 0.32;
      positions[i3 + 2] = Math.sin(theta) * ringRadius;
      layers[i] = 0.72 + rand() * 0.28;
      sizes[i] = 1.45 + rand() * 1.9;
    } else {
      // Spherical starfield shell surrounding hero
      const radius = isAmbient ? 4.4 + rand() * 7.8 : 3.1 + rand() * 8.2;
      const theta = rand() * Math.PI * 2;
      const phi = Math.acos(2.0 * rand() - 1.0);
      positions[i3] = radius * Math.sin(phi) * Math.cos(theta);
      positions[i3 + 1] = radius * Math.cos(phi) * 0.78;
      positions[i3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
      layers[i] = 0.18 + rand() * 0.62;
      sizes[i] = 0.95 + rand() * 2.05;
    }

    phases[i] = rand();

    const roll = rand();
    let col;
    if (roll < 0.34) col = palette[0];
    else if (roll < 0.66) col = palette[1];
    else if (roll < 0.88) col = palette[2];
    else col = palette[3];

    colors[i3] = col.r;
    colors[i3 + 1] = col.g;
    colors[i3 + 2] = col.b;
  }

  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aColor", new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
  geometry.setAttribute("aLayer", new THREE.BufferAttribute(layers, 1));

  const material = trackMaterial(
    new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: pixelRatio },
        uScrollProgress: { value: 0 },
        uPointer: { value: new THREE.Vector2(0, 0) },
        uVelocity: { value: new THREE.Vector2(0, 0) },
        uAmbient: { value: isAmbient ? 1.0 : 0.0 },
      },
      vertexShader: PARTICLE_VERTEX_SHADER,
      fragmentShader: PARTICLE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    })
  );

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;

  return { points, material };
}

/**
 * Initialize the Envision 2026 WebGL scene on a target canvas element.
 *
 * @param {HTMLCanvasElement|null} canvasEl
 * @param {{ mode?: "hero" | "ambient" }} [options]
 * @returns {{ destroy: () => void, setScrollProgress: (p: number) => void }}
 */
export function initHeroScene(canvasEl, { mode = "hero" } = {}) {
  if (
    !canvasEl ||
    typeof window === "undefined" ||
    typeof document === "undefined"
  ) {
    return createNoopHandle();
  }

  const isAmbient = mode === "ambient";
  const isMobile = (window.innerWidth || 1024) <= 768;

  // Guard WebGL context creation so devices without WebGL degrade cleanly.
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas: canvasEl,
      alpha: true,
      antialias: !isMobile,
      powerPreference: isAmbient ? "default" : "high-performance",
      stencil: false,
      depth: true,
    });
    const gl = renderer.getContext?.();
    if (!gl || gl.isContextLost?.()) {
      renderer.dispose?.();
      activateFallbackClass();
      return createNoopHandle();
    }
  } catch {
    activateFallbackClass();
    return createNoopHandle();
  }

  const initialDpr = Math.min(window.devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(initialDpr);
  renderer.setClearColor(PALETTE.obsidian, 0);
  if ("outputColorSpace" in renderer && THREE.SRGBColorSpace) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
  }

  const { width: initWidth, height: initHeight } = getViewportSize(canvasEl);
  renderer.setSize(initWidth, initHeight, false);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    isAmbient ? 50 : 45,
    initWidth / initHeight,
    0.1,
    100
  );
  camera.position.set(0, 0.2, isAmbient ? 8.2 : isMobile ? 7.6 : 6.4);

  // Track every GPU resource explicitly for deterministic teardown.
  const trackedGeometries = new Set();
  const trackedMaterials = new Set();
  const trackGeometry = (geo) => {
    trackedGeometries.add(geo);
    return geo;
  };
  const trackMaterial = (mat) => {
    trackedMaterials.add(mat);
    return mat;
  };

  // Studio neon lighting for glass/obsidian monolith shards.
  const ambientLight = new THREE.AmbientLight(0x1f2230, isAmbient ? 0.85 : 1.05);
  const limeLight = new THREE.PointLight(PALETTE.lime, isAmbient ? 1.8 : 3.2, 24, 1.4);
  limeLight.position.set(5.2, 4.4, 4.8);
  const cyanLight = new THREE.PointLight(PALETTE.cyan, isAmbient ? 1.5 : 2.8, 24, 1.4);
  cyanLight.position.set(-5.6, -2.5, 4.2);
  const violetLight = new THREE.PointLight(PALETTE.violet, isAmbient ? 1.4 : 2.6, 24, 1.4);
  violetLight.position.set(0.4, 3.6, -5.2);
  scene.add(ambientLight, limeLight, cyanLight, violetLight);

  const rootGroup = new THREE.Group();
  scene.add(rootGroup);

  const rand = seededRandom(isAmbient ? 0x2026a1 : 0x2026e1);

  // Primary morphing liquid-metal / iridescent glass centerpiece (hero mode only).
  let heroMesh = null;
  let heroMaterial = null;
  if (!isAmbient) {
    const heroGeometry = trackGeometry(
      isMobile
        ? new THREE.IcosahedronGeometry(1.55, 12)
        : new THREE.IcosahedronGeometry(1.65, 18)
    );
    heroMaterial = trackMaterial(
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uNoiseAmp: { value: 0.28 },
          uNoiseFreq: { value: 0.92 },
          uPointer: { value: new THREE.Vector2(0, 0) },
          uVelocity: { value: new THREE.Vector2(0, 0) },
          uScrollProgress: { value: 0 },
          uColorObsidian: { value: COLOR_OBSIDIAN.clone() },
          uColorPrimary: { value: COLOR_LIME.clone() },
          uColorSecondary: { value: COLOR_CYAN.clone() },
          uColorAccent: { value: COLOR_VIOLET.clone() },
        },
        vertexShader: HERO_VERTEX_SHADER,
        fragmentShader: HERO_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: true,
      })
    );
    heroMesh = new THREE.Mesh(heroGeometry, heroMaterial);
    heroMesh.position.set(0, 0, 0);
    rootGroup.add(heroMesh);
  }

  // Orbiting neo-brutalist wireframe/glass monolith shards.
  const shardRig = buildShardRig({
    count: isAmbient ? 5 : 10,
    isAmbient,
    rand,
    trackGeometry,
    trackMaterial,
  });
  rootGroup.add(shardRig.group);

  // Reactive GPU Points starfield / telemetry lattice.
  const particleCount = isAmbient ? (isMobile ? 90 : 180) : isMobile ? 180 : 420;
  const particleField = buildParticleField({
    count: particleCount,
    isAmbient,
    pixelRatio: initialDpr,
    rand,
    trackGeometry,
    trackMaterial,
  });
  rootGroup.add(particleField.points);

  // Interactive spring-damped state.
  let destroyed = false;
  let contextLost = false;
  let rafId = null;
  let elapsedTime = 0;
  let lastFrameMs = performance.now();

  let targetScroll = 0;
  let smoothScroll = 0;

  let targetPtrX = 0;
  let targetPtrY = 0;
  let smoothPtrX = 0;
  let smoothPtrY = 0;
  let prevTargetPtrX = 0;
  let prevTargetPtrY = 0;
  let targetVelX = 0;
  let targetVelY = 0;
  let smoothVelX = 0;
  let smoothVelY = 0;

  const primaryColor = COLOR_LIME.clone();
  const secondaryColor = COLOR_CYAN.clone();
  const accentColor = COLOR_VIOLET.clone();
  const paletteSlots = [primaryColor, secondaryColor, accentColor];
  const lookTarget = new THREE.Vector3(0, 0, 0);

  const reducedMotionQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  let prefersReducedMotion = Boolean(reducedMotionQuery?.matches);

  function applySceneState(timeSec) {
    const p = smoothScroll;
    updatePaletteForScroll(p, primaryColor, secondaryColor, accentColor);

    if (heroMaterial && heroMesh) {
      const uniforms = heroMaterial.uniforms;
      uniforms.uTime.value = timeSec;
      uniforms.uNoiseAmp.value = 0.26 + Math.sin(p * Math.PI) * 0.28 + p * 0.10;
      uniforms.uNoiseFreq.value = 0.90 + p * 0.42;
      uniforms.uPointer.value.set(smoothPtrX, smoothPtrY);
      uniforms.uVelocity.value.set(smoothVelX, smoothVelY);
      uniforms.uScrollProgress.value = p;
      uniforms.uColorPrimary.value.copy(primaryColor);
      uniforms.uColorSecondary.value.copy(secondaryColor);
      uniforms.uColorAccent.value.copy(accentColor);

      heroMesh.rotation.y = timeSec * 0.16 + p * Math.PI * 0.85 + smoothPtrX * 0.35;
      heroMesh.rotation.x = Math.sin(timeSec * 0.24) * 0.12 - smoothPtrY * 0.26 + p * 0.24;
      heroMesh.position.y = p * 0.35 + Math.sin(timeSec * 0.45) * 0.08;
      const heroScale = 1.0 - p * 0.12;
      heroMesh.scale.setScalar(heroScale);
    }

    // Scroll-linked explosion and orbital motion for monolith shards.
    const shardList = shardRig.shards;
    const explodeEase = p * p * (3.0 - 2.0 * p);
    for (let i = 0; i < shardList.length; i++) {
      const s = shardList[i];
      const orbitAngle = s.angle + timeSec * s.orbitSpeed + p * (isAmbient ? 0.55 : 1.45);
      const radius = s.baseRadius * (1.0 + explodeEase * (isAmbient ? 0.25 : 0.65));

      const x =
        Math.cos(orbitAngle) * radius +
        s.explodeDir.x * s.explodeDistance * explodeEase +
        smoothPtrX * (isAmbient ? 0.12 : 0.28);
      const y =
        s.baseY +
        Math.sin(timeSec * s.bobSpeed + s.bobPhase) * s.bobAmp +
        s.explodeDir.y * s.explodeDistance * explodeEase * 0.85 -
        smoothPtrY * (isAmbient ? 0.10 : 0.22);
      const z =
        Math.sin(orbitAngle) * radius +
        s.explodeDir.z * s.explodeDistance * explodeEase * 0.72;

      s.mesh.position.set(x, y, z);
      s.mesh.rotation.set(
        s.initRotX + timeSec * s.rotSpeedX + p * 1.15 + smoothVelY * 0.45,
        s.initRotY + timeSec * s.rotSpeedY + p * 1.45 + smoothVelX * 0.45,
        s.initRotZ + timeSec * s.rotSpeedZ + p * 0.6
      );

      const shardCol = paletteSlots[s.accentIndex];
      s.wireMat.color.copy(shardCol);
      s.coreMat.emissive.copy(shardCol);
    }

    // Sync particle telemetry lattice uniforms.
    const pUniforms = particleField.material.uniforms;
    pUniforms.uTime.value = timeSec;
    pUniforms.uScrollProgress.value = p;
    pUniforms.uPointer.value.set(smoothPtrX, smoothPtrY);
    pUniforms.uVelocity.value.set(smoothVelX, smoothVelY);

    // Sync studio lights with morphing palette.
    limeLight.color.copy(primaryColor);
    cyanLight.color.copy(secondaryColor);
    violetLight.color.copy(accentColor);

    // Scroll-linked 3D camera orbit choreography.
    const baseDist = isAmbient ? 8.2 : isMobile ? 7.6 : 6.4;
    const camAngle = p * (isAmbient ? 0.45 : 1.18) + smoothPtrX * (isAmbient ? 0.08 : 0.18);
    const camRadius = baseDist + Math.sin(p * Math.PI) * (isAmbient ? 0.8 : 1.85);
    const camY =
      (isAmbient ? 0.35 : 0.2) +
      Math.sin(p * Math.PI * 1.1) * (isAmbient ? 0.55 : 1.15) -
      smoothPtrY * (isAmbient ? 0.14 : 0.36);

    camera.position.set(
      Math.sin(camAngle) * camRadius,
      camY,
      Math.cos(camAngle) * camRadius
    );
    lookTarget.set(
      smoothPtrX * (isAmbient ? 0.08 : 0.18),
      p * (isAmbient ? 0.06 : 0.18) - smoothPtrY * 0.06,
      0
    );
    camera.lookAt(lookTarget);

    // Subtle overall tilt driven by pointer velocity.
    rootGroup.rotation.z = smoothVelX * (isAmbient ? -0.02 : -0.045);
    rootGroup.rotation.x = smoothVelY * (isAmbient ? 0.015 : 0.035);
  }

  function renderOnce() {
    if (destroyed || contextLost) return;
    applySceneState(elapsedTime);
    renderer.render(scene, camera);
  }

  function stopLoop() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function tick(nowMs) {
    rafId = null;
    if (destroyed || contextLost || document.hidden || prefersReducedMotion) {
      return;
    }

    const dt = clamp((nowMs - lastFrameMs) / 1000, 0.001, 0.05);
    lastFrameMs = nowMs;
    elapsedTime += dt;

    // Frame-rate-independent spring damping for pointer, velocity, and scroll.
    const ptrDamp = 1 - Math.exp(-7.5 * dt);
    const velDamp = 1 - Math.exp(-9.0 * dt);
    const scrollDamp = 1 - Math.exp(-6.5 * dt);

    smoothPtrX += (targetPtrX - smoothPtrX) * ptrDamp;
    smoothPtrY += (targetPtrY - smoothPtrY) * ptrDamp;

    targetVelX *= Math.exp(-10.0 * dt);
    targetVelY *= Math.exp(-10.0 * dt);
    smoothVelX += (targetVelX - smoothVelX) * velDamp;
    smoothVelY += (targetVelY - smoothVelY) * velDamp;

    smoothScroll += (targetScroll - smoothScroll) * scrollDamp;

    renderOnce();
    rafId = window.requestAnimationFrame(tick);
  }

  function startLoop() {
    if (destroyed || contextLost || document.hidden || prefersReducedMotion || rafId !== null) {
      return;
    }
    lastFrameMs = performance.now();
    rafId = window.requestAnimationFrame(tick);
  }

  let introWaitCleanup = null;

  function startWhenReady() {
    if (destroyed || contextLost || document.hidden || prefersReducedMotion) {
      return;
    }
    if (introWaitCleanup) {
      return;
    }
    const introEl = document.getElementById("env-intro");
    const introActive = Boolean(
      introEl &&
      !introEl.classList.contains("is-done") &&
      document.body?.classList?.contains("env-intro-active")
    );
    if (!introActive) {
      startLoop();
      return;
    }

    let settled = false;
    const begin = () => {
      if (settled) return;
      settled = true;
      if (introWaitCleanup) {
        introWaitCleanup();
        introWaitCleanup = null;
      }
      if (!destroyed && !contextLost && !document.hidden && !prefersReducedMotion) {
        startLoop();
      }
    };

    const timerId = window.setTimeout(begin, 4500);
    window.addEventListener("envision:intro-done", begin, { once: true });
    introWaitCleanup = () => {
      window.clearTimeout(timerId);
      window.removeEventListener("envision:intro-done", begin);
    };
  }

  function handleResize() {
    if (destroyed || contextLost) return;
    const { width, height } = getViewportSize(canvasEl);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    particleField.material.uniforms.uPixelRatio.value = dpr;

    if (prefersReducedMotion || document.hidden) {
      renderOnce();
    }
  }

  function handlePointerMove(event) {
    if (destroyed || prefersReducedMotion) return;
    const vw = Math.max(1, window.innerWidth || 1);
    const vh = Math.max(1, window.innerHeight || 1);
    const nx = clamp((event.clientX / vw) * 2 - 1, -1, 1);
    const ny = clamp(-((event.clientY / vh) * 2 - 1), -1, 1);

    const dx = nx - prevTargetPtrX;
    const dy = ny - prevTargetPtrY;
    prevTargetPtrX = nx;
    prevTargetPtrY = ny;

    targetPtrX = nx;
    targetPtrY = ny;
    targetVelX = clamp(targetVelX + dx * 4.5, -1.6, 1.6);
    targetVelY = clamp(targetVelY + dy * 4.5, -1.6, 1.6);
  }

  function handlePointerLeave() {
    targetPtrX = 0;
    targetPtrY = 0;
    targetVelX = 0;
    targetVelY = 0;
  }

  function handleVisibilityChange() {
    if (destroyed) return;
    if (document.hidden) {
      stopLoop();
    } else if (!prefersReducedMotion && !contextLost) {
      startWhenReady();
    }
  }

  function handleContextLost(event) {
    event.preventDefault();
    contextLost = true;
    stopLoop();
    activateFallbackClass();
  }

  function handleContextRestored() {
    if (destroyed) return;
    contextLost = false;
    deactivateFallbackClass();
    handleResize();
    if (prefersReducedMotion) {
      renderOnce();
    } else if (!document.hidden) {
      startWhenReady();
    }
  }

  function handleReducedMotionChange(event) {
    if (destroyed) return;
    prefersReducedMotion = Boolean(event.matches);
    if (prefersReducedMotion) {
      stopLoop();
      smoothPtrX = 0;
      smoothPtrY = 0;
      smoothVelX = 0;
      smoothVelY = 0;
      smoothScroll = targetScroll;
      renderOnce();
    } else if (!document.hidden && !contextLost) {
      startWhenReady();
    }
  }

  let resizeObserver = null;
  if (typeof window.ResizeObserver === "function") {
    resizeObserver = new window.ResizeObserver(handleResize);
    resizeObserver.observe(canvasEl);
  } else {
    window.addEventListener("resize", handleResize, { passive: true });
  }

  window.addEventListener("pointermove", handlePointerMove, { passive: true });
  window.addEventListener("blur", handlePointerLeave);
  document.addEventListener("pointerleave", handlePointerLeave);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  canvasEl.addEventListener("webglcontextlost", handleContextLost);
  canvasEl.addEventListener("webglcontextrestored", handleContextRestored);

  if (reducedMotionQuery) {
    if (typeof reducedMotionQuery.addEventListener === "function") {
      reducedMotionQuery.addEventListener("change", handleReducedMotionChange);
    } else if (typeof reducedMotionQuery.addListener === "function") {
      reducedMotionQuery.addListener(handleReducedMotionChange);
    }
  }

  function setScrollProgress(p) {
    if (destroyed) return;
    const numeric = Number(p);
    if (!Number.isFinite(numeric)) return;
    targetScroll = clamp(numeric, 0, 1);

    if (prefersReducedMotion) {
      smoothScroll = targetScroll;
      renderOnce();
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stopLoop();

    if (introWaitCleanup) {
      introWaitCleanup();
      introWaitCleanup = null;
    }

    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    } else {
      window.removeEventListener("resize", handleResize);
    }

    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("blur", handlePointerLeave);
    document.removeEventListener("pointerleave", handlePointerLeave);
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    window.removeEventListener("pagehide", handlePageHide);
    canvasEl.removeEventListener("webglcontextlost", handleContextLost);
    canvasEl.removeEventListener("webglcontextrestored", handleContextRestored);

    if (reducedMotionQuery) {
      if (typeof reducedMotionQuery.removeEventListener === "function") {
        reducedMotionQuery.removeEventListener("change", handleReducedMotionChange);
      } else if (typeof reducedMotionQuery.removeListener === "function") {
        reducedMotionQuery.removeListener(handleReducedMotionChange);
      }
    }

    // Dispose every geometry, material, texture, and buffer attribute.
    scene.traverse((obj) => {
      if (obj.geometry) {
        trackedGeometries.add(obj.geometry);
      }
      if (obj.material) {
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => trackedMaterials.add(m));
        } else {
          trackedMaterials.add(obj.material);
        }
      }
    });

    for (const mat of trackedMaterials) {
      for (const value of Object.values(mat)) {
        if (value && typeof value === "object" && typeof value.dispose === "function" && value.isTexture) {
          value.dispose();
        }
      }
      if (typeof mat.dispose === "function") {
        mat.dispose();
      }
    }
    trackedMaterials.clear();

    // Note: BufferGeometry.dispose() releases all attached BufferAttributes & index.
    for (const geo of trackedGeometries) {
      if (typeof geo.dispose === "function") {
        geo.dispose();
      }
    }
    trackedGeometries.clear();

    scene.clear();

    try {
      renderer.renderLists?.dispose?.();
      renderer.dispose();
      renderer.forceContextLoss?.();
    } catch {
      // Ignore teardown errors if the browser already dropped the GL context.
    }
  }

  function handlePageHide() {
    destroy();
  }

  window.addEventListener("pagehide", handlePageHide, { once: true });

  // Always render 1 crisp initial frame; reveal canvas once initial render succeeds.
  try {
    renderOnce();
    deactivateFallbackClass();
  } catch {
    activateFallbackClass();
    destroy();
    return createNoopHandle();
  }

  if (!prefersReducedMotion && !document.hidden) {
    startWhenReady();
  }

  return {
    destroy,
    setScrollProgress,
  };
}
