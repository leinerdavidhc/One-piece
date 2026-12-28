import * as THREE from 'three';

export interface RedLinePlanetAssets {
  geometry: THREE.SphereGeometry;
  fieldMap: THREE.DataTexture;
  cloudMap: THREE.CanvasTexture;
}

// Fast deterministic 3D gradient noise (smooth isotropic slopes — zero grid artifacts)
const GRAD3: ReadonlyArray<[number, number, number]> = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
];

function hash3Idx(ix: number, iy: number, iz: number): number {
  let n = (ix * 374761393 + iy * 668265263 + iz * 2147483647) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = n ^ (n >>> 16);
  return (n >>> 0) % 12;
}

function hash3(ix: number, iy: number, iz: number): number {
  let n = (ix * 374761393 + iy * 668265263 + iz * 2147483647) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function dotGrad(ix: number, iy: number, iz: number, fx: number, fy: number, fz: number): number {
  const g = GRAD3[hash3Idx(ix, iy, iz)];
  return g[0] * fx + g[1] * fy + g[2] * fz;
}

function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);

  const n000 = dotGrad(ix, iy, iz, fx, fy, fz);
  const n100 = dotGrad(ix + 1, iy, iz, fx - 1, fy, fz);
  const n010 = dotGrad(ix, iy + 1, iz, fx, fy - 1, fz);
  const n110 = dotGrad(ix + 1, iy + 1, iz, fx - 1, fy - 1, fz);
  const n001 = dotGrad(ix, iy, iz + 1, fx, fy, fz - 1);
  const n101 = dotGrad(ix + 1, iy, iz + 1, fx - 1, fy, fz - 1);
  const n011 = dotGrad(ix, iy + 1, iz + 1, fx, fy - 1, fz - 1);
  const n111 = dotGrad(ix + 1, iy + 1, iz + 1, fx - 1, fy - 1, fz - 1);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return (nxy0 + (nxy1 - nxy0) * uz) * 0.65; // roughly [-0.7, 0.7]
}

// 3D rotated Fractal Brownian Motion (5 octaves for fully organic coasts & peninsulas)
function fbm3(x: number, y: number, z: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = x;
  let py = y;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    sum += noise3(px, py, pz) * amp;
    norm += amp;
    const nx = (0.8 * px + 0.36 * py - 0.48 * pz) * 2.07;
    const ny = (-0.36 * px + 0.93 * py + 0.1 * pz) * 2.07;
    const nz = (0.48 * px + 0.1 * py + 0.87 * pz) * 2.07;
    px = nx + 11.3;
    py = ny - 5.7;
    pz = nz + 3.1;
    amp *= 0.5;
  }
  return sum / norm; // signed ~[-0.5, 0.5]
}

// Ridged Multifractal Noise: sharp anime mountain crests & ridges (ZERO dusty gravel!)
function ridgedFbm3(x: number, y: number, z: number, octaves = 3, power = 1.75): number {
  let sum = 0;
  let amp = 0.58;
  let weight = 1.0;
  let norm = 0;
  let px = x;
  let py = y;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    const n = noise3(px, py, pz) * 1.4;
    let ridge = 1.0 - Math.min(1.0, Math.abs(n));
    ridge = Math.pow(ridge, power);
    ridge *= weight;
    weight = clamp01(ridge * 1.65);
    sum += ridge * amp;
    norm += amp;
    const nx = (0.8 * px - 0.48 * py + 0.36 * pz) * 2.05;
    const ny = (0.48 * px + 0.87 * py + 0.1 * pz) * 2.05;
    const nz = (-0.36 * px + 0.1 * py + 0.93 * pz) * 2.05;
    px = nx + 6.7;
    py = ny + 12.1;
    pz = nz - 4.3;
    amp *= 0.48;
  }
  return clamp01(sum / Math.max(norm, 1e-4));
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(px - ax, py - ay);
  const t = clamp01(((px - ax) * dx + (py - ay) * dy) / lenSq);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export interface RedLineSample {
  /** Signed angular-like distance from coast in degrees (>0 = land, <=0 = ocean) */
  signedDist: number;
  /** Final normalized terrain height [0..1] (0 on ocean & Reverse Mountain canal water) */
  height: number;
  /** [0..1] Reverse Mountain carved water mask (4 diagonal X + East exit + central pool) */
  canalWater: number;
  /** [0..1] Organic irregular Mary Geoise plateau mask (back equator, lon = 180°) */
  mesaMask: number;
}

/**
 * Evaluates the exact Reverse Mountain canyon SDF on the front hemisphere (+Z).
 * 4 crisp diagonal channels in "X" + 1 straight eastern exit canal + rounded central summit pool.
 */
export function sampleReverseMountainSdf(lonDeg: number, latDeg: number): number {
  const x = lonDeg;
  const y = latDeg;
  // Slightly soft organic rock-hewn variation (< 0.25 deg) so channels look carved, never laser-sterile
  const rCenter = Math.hypot(x * 0.96, y * 1.04) - 2.15;
  const dNW = distToSegment(x, y, -0.9, 0.9, -28.0, 25.5) - 0.82;
  const dNE = distToSegment(x, y, 0.9, 0.9, 28.0, 25.5) - 0.82;
  const dSW = distToSegment(x, y, -0.9, -0.9, -28.0, -25.5) - 0.82;
  const dSE = distToSegment(x, y, 0.9, -0.9, 28.0, -25.5) - 0.82;
  const dEast = distToSegment(x, y, 1.0, 0.0, 32.0, 0.0) - 0.92;
  return Math.min(rCenter, dNW, dNE, dSW, dSE, dEast);
}

/**
 * Pure fractal Red Line continent sampler on unit sphere direction (sx, sy, sz):
 * - ZERO Math.sin zigzags! Centerline meander and coast width are 100% 5-octave 3D FBM.
 * - Mountain relief uses Ridged Multifractal Noise (pow 1.75) multiplied by coast distance.
 * - Reverse Mountain (front equator, lon=0°) carves 4 diagonal X-canals + East exit down to 0.
 * - Mary Geoise (back equator, lon=180°) forms an organic FBM-warped elevated plateau (NO rectangle!).
 */
export function sampleRedLineSphere(sx: number, sy: number, sz: number): RedLineSample {
  const isFront = sz >= 0;
  const latDeg = Math.asin(Math.max(-1, Math.min(1, sy))) * (180 / Math.PI);
  const absLat = Math.abs(latDeg);
  const lonFromZ = Math.atan2(sx, sz) * (180 / Math.PI);
  const signedLon = isFront
    ? lonFromZ
    : lonFromZ >= 0
      ? 180 - lonFromZ
      : -180 - lonFromZ;

  // Quick early-out for mid-ocean vertices far from the meridian band and poles
  if (Math.abs(signedLon) > 48 && absLat < 62) {
    return { signedDist: -20, height: 0, canalWater: 0, mesaMask: 0 };
  }

  // Organic 5-octave FBM centerline drift (zero Math.sin repetition!)
  const spineDrift = fbm3(sx * 1.9 + 3.1, sy * 1.7 - 1.4, sz * 1.9 + 5.2, 4) * 10.5;
  const polarFade = 1 - smoothstep(64, 84, absLat);
  const centerOffset = signedLon - spineDrift * polarFade;

  // Organic asymmetric 5-octave FBM coast width creating bold peninsulas, capes & bays
  const coastFbmWide = fbm3(sx * 2.35 - 2.3, sy * 2.25 + 4.1, sz * 2.35 - 1.7, 5);
  const coastFbmDetail = fbm3(sx * 5.8 + 7.2, sy * 5.5 - 3.5, sz * 5.8 + 2.1, 4);

  // Subtle widening toward high latitudes so poles connect as a natural solid rock belt
  const polarShelf = smoothstep(66, 87, absLat) * 26.0;
  let halfWidth =
    13.0 +
    coastFbmWide * 28.0 +
    coastFbmDetail * 10.2 +
    polarShelf;

  // Enforce a believable narrow-ish neck near Reverse Mountain so all 4 X-canals reach the sea clearly
  if (isFront) {
    const rmPinch = Math.exp(-(latDeg * latDeg) / 260);
    halfWidth = lerp(halfWidth, Math.min(halfWidth, 16.5) + coastFbmWide * 5.0, rmPinch * 0.48);
    halfWidth = Math.max(halfWidth, 8.6 + coastFbmDetail * 2.4);
  }

  // Organic FBM-warped irregular Mary Geoise plateau mask on back equator (lon = 180°, lat = 0°)
  let mesaMask = 0;
  if (!isFront) {
    const warpA = fbm3(sx * 4.2 + 5.1, sy * 4.2 - 2.8, sz * 4.2 + 1.9, 4);
    const warpB = fbm3(sx * 8.1 - 1.7, sy * 8.1 + 3.4, sz * 8.1 - 4.2, 3);
    const dLat = (latDeg + warpA * 7.5 + warpB * 2.4) / 10.5;
    const dLon = (centerOffset + warpA * 8.2 + warpB * 2.6) / 13.0;
    const radial = Math.hypot(dLon, dLat);
    mesaMask = 1 - smoothstep(0.68, 1.06, radial);
    if (mesaMask > 0.01) {
      // Gently swell continent around the organic mesa so cliffs plunge dramatically into the sea
      halfWidth = Math.max(halfWidth, 14.5 + coastFbmWide * 4.0 + warpA * 3.5);
    }
  }

  // Signed distance from shoreline (>0 land, <=0 ocean)
  const rawDist = halfWidth - Math.abs(centerOffset);
  const signedDist = lerp(rawDist, Math.max(rawDist, 18.0), smoothstep(79, 89.2, absLat));

  if (signedDist <= -0.15) {
    return { signedDist, height: 0, canalWater: 0, mesaMask: 0 };
  }

  const landMask = smoothstep(-0.15, 0.35, signedDist);
  const coastRise = smoothstep(0.0, 2.2, signedDist);
  const inlandDist = smoothstep(0.2, 9.5, signedDist);

  // Ridged Multifractal Noise (pow 1.75) for sharp stylized anime mountain cordillera!
  const macroNoise = ridgedFbm3(sx * 3.8 + 1.7, sy * 3.8 - 2.4, sz * 3.8 + 0.9, 3, 1.75);
  const ridgeDetail = ridgedFbm3(sx * 7.8 - 3.6, sy * 7.8 + 1.8, sz * 7.8 - 2.2, 2, 1.65);

  // Central mountain spine following the warped continental centerline
  const spineDist = Math.abs(centerOffset + coastFbmDetail * 2.8);
  const spineEnvelope = Math.exp(-(spineDist * spineDist) / 48.0);

  let h =
    0.22 * coastRise +
    inlandDist * (0.24 * macroNoise + 0.14 * ridgeDetail) +
    spineEnvelope * inlandDist * (0.36 * macroNoise + 0.22);

  // Mary Geoise: organic irregular elevated plateau formed by smoothly clamping fractal mountain peaks
  if (!isFront && mesaMask > 0.01) {
    const cliffRamp = smoothstep(0.05, 0.38, mesaMask);
    const flatTop = Math.min(h, 0.72) * 0.18 + 0.72; // soft organic cap (~0.78–0.85)
    h = lerp(h, flatTop + coastFbmDetail * 0.06, cliffRamp);
  }

  // Reverse Mountain: carve 4 diagonal X-canals + eastern exit down to sea level 0
  let canalWater = 0;
  if (isFront && Math.abs(latDeg) < 34 && Math.abs(lonFromZ) < 34) {
    const sdf = sampleReverseMountainSdf(lonFromZ, latDeg);
    canalWater = 1 - smoothstep(-0.12, 0.28, sdf);
    // Boost flanking mountain shoulders slightly so canyon walls look deep & dramatic
    const rmShoulders = Math.exp(-(lonFromZ * lonFromZ + latDeg * latDeg) / 210);
    h = clamp01(h + rmShoulders * (0.14 * macroNoise + 0.08) * (1 - canalWater));
    // Carve canyon floor cleanly to 0 with steep sloping canyon walls
    const carve = 1 - smoothstep(-0.08, 0.85, sdf);
    h = lerp(h, 0.0, carve);
  }

  return {
    signedDist,
    height: clamp01(h) * landMask,
    canalWater: isFront ? canalWater : 0,
    mesaMask,
  };
}

/**
 * Builds the real 3D displaced high-resolution SphereGeometry(R, 192, 128)
 * with recomputed smooth vertex normals (`computeVertexNormals()`), plus a
 * continuous RGBA DataTexture for razor-sharp per-pixel coastal/canal shading in GLSL.
 */
export function buildRedLinePlanetAssets(
  radius: number,
  displacementScale: number,
  isSoftwareGl: boolean
): RedLinePlanetAssets {
  const segW = isSoftwareGl ? 160 : 192;
  const segH = isSoftwareGl ? 112 : 128;
  const geometry = new THREE.SphereGeometry(radius, segW, segH);

  const posAttr = geometry.attributes.position as THREE.BufferAttribute;
  const vertCount = posAttr.count;
  const heights = new Float32Array(vertCount);
  const canals = new Float32Array(vertCount);
  const mesas = new Float32Array(vertCount);
  const signedDists = new Float32Array(vertCount);

  for (let i = 0; i < vertCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const len = Math.sqrt(x * x + y * y + z * z) || 1;
    const sx = x / len;
    const sy = y / len;
    const sz = z / len;

    const sample = sampleRedLineSphere(sx, sy, sz);
    const disp = sample.height * displacementScale;
    const nr = radius + disp;
    posAttr.setXYZ(i, sx * nr, sy * nr, sz * nr);

    heights[i] = sample.height;
    canals[i] = sample.canalWater;
    mesas[i] = sample.mesaMask;
    signedDists[i] = sample.signedDist;
  }

  posAttr.needsUpdate = true;
  // Real 3D mountain face normals calculated directly from displaced geometry!
  geometry.computeVertexNormals();

  // Pass height, canal, mesa, and signedDist as vertex attributes for GLSL shader
  geometry.setAttribute('aHeight', new THREE.BufferAttribute(heights, 1));
  geometry.setAttribute('aCanal', new THREE.BufferAttribute(canals, 1));
  geometry.setAttribute('aMesa', new THREE.BufferAttribute(mesas, 1));
  geometry.setAttribute('aSignedDist', new THREE.BufferAttribute(signedDists, 1));

  // Crisp equirectangular DataTexture (LinearFilter) for razor-sharp per-pixel shoreline,
  // shallow blue rim, foam, and organic mesa lip at ANY zoom level (zero blocky vertex bleed!)
  const mw = isSoftwareGl ? 768 : 1024;
  const mh = isSoftwareGl ? 384 : 512;
  const fieldData = new Uint8Array(mw * mh * 4);

  for (let py = 0; py < mh; py++) {
    const theta = (py / (mh - 1)) * Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let px = 0; px < mw; px++) {
      const u = px / mw;
      const phi = u * Math.PI * 2;
      const sx = -Math.cos(phi) * sinT;
      const sy = cosT;
      const sz = Math.sin(phi) * sinT;

      const s = sampleRedLineSphere(sx, sy, sz);
      const p4 = (py * mw + px) * 4;
      // R: signedDist remapped [-10..+10] -> [0..255]
      fieldData[p4] = Math.round(clamp01((s.signedDist + 10.0) / 20.0) * 255);
      // G: normalized elevation [0..1]
      fieldData[p4 + 1] = Math.round(clamp01(s.height) * 255);
      // B: Reverse Mountain carved canal water [0..1]
      fieldData[p4 + 2] = Math.round(clamp01(s.canalWater) * 255);
      // A: organic Mary Geoise plateau mask [0..1]
      fieldData[p4 + 3] = Math.round(clamp01(s.mesaMask) * 255);
    }
  }

  const fieldMap = new THREE.DataTexture(fieldData, mw, mh, THREE.RGBAFormat);
  fieldMap.flipY = true;
  fieldMap.minFilter = THREE.LinearFilter;
  fieldMap.magFilter = THREE.LinearFilter;
  fieldMap.wrapS = THREE.RepeatWrapping;
  fieldMap.wrapT = THREE.ClampToEdgeWrapping;
  fieldMap.generateMipmaps = false;
  fieldMap.needsUpdate = true;

  // Sparse, sleek, flat white anime cloud wisps drifting over open ocean sides
  const cw = 1024;
  const ch = 512;
  const cloudCanvas = document.createElement('canvas');
  cloudCanvas.width = cw;
  cloudCanvas.height = ch;
  const cloudCtx = cloudCanvas.getContext('2d')!;
  const cloudImg = cloudCtx.createImageData(cw, ch);
  const clData = cloudImg.data;
  for (let py = 0; py < ch; py++) {
    const theta = (py / (ch - 1)) * Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let px = 0; px < cw; px++) {
      const phi = (px / cw) * Math.PI * 2;
      const sx = -Math.cos(phi) * sinT;
      const sy = cosT;
      const sz = Math.sin(phi) * sinT;

      const oceanBand =
        smoothstep(0.32, 0.56, Math.abs(sx)) * (1 - smoothstep(0.75, 0.94, Math.abs(sy)));
      const n1 = fbm3(sx * 2.4 + 8.4, sy * 4.6 - 2.1, sz * 2.4 + 6.2, 3);
      const n2 = fbm3(sx * 5.2 - 3.2, sy * 8.2 + 1.8, sz * 5.2 - 4.7, 2);
      const val = (n1 + 0.5) * 0.72 + (n2 + 0.5) * 0.28;
      const masked = val * oceanBand;
      const alpha = smoothstep(0.56, 0.59, masked);
      const inner = smoothstep(0.59, 0.64, masked);
      const p4 = (py * cw + px) * 4;
      clData[p4] = Math.round(lerp(222, 255, inner));
      clData[p4 + 1] = Math.round(lerp(240, 255, inner));
      clData[p4 + 2] = 255;
      clData[p4 + 3] = Math.round(alpha * 200);
    }
  }
  cloudCtx.putImageData(cloudImg, 0, 0);

  const cloudMap = new THREE.CanvasTexture(cloudCanvas);
  cloudMap.colorSpace = THREE.SRGBColorSpace;
  cloudMap.wrapS = THREE.RepeatWrapping;
  cloudMap.wrapT = THREE.ClampToEdgeWrapping;
  cloudMap.needsUpdate = true;

  return { geometry, fieldMap, cloudMap };
}

/** Soft radial glow texture for crisp distant space stars. */
export function createSoftRadialTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(220,242,255,0.6)');
  grad.addColorStop(1, 'rgba(220,242,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Preserved procedural tileable ocean ripple texture used by SeaView.tsx. */
export function createSeaSurfaceTexture(maxAnisotropy = 4): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0c639c';
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 560; i++) {
    const x = hash3(i, 4, 7) * size;
    const y = hash3(2, i, 9) * size;
    const rw = 10 + hash3(i, 9, 2) * 24;
    const rh = 1.8 + hash3(5, i, 1) * 2.6;
    const bright = hash3(i, i, 3) > 0.48;
    ctx.fillStyle = bright ? 'rgba(186, 230, 253, 0.22)' : 'rgba(6, 38, 62, 0.20)';
    ctx.beginPath();
    ctx.ellipse(x, y, rw * 0.5, rh * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(22, 22);
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}
