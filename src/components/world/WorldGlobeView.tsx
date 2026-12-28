import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { Pause, Play } from 'lucide-react';
import type { SeaId } from '../../game/data/worldMap';
import { createSoftRadialTexture } from './worldTextures';
import { createDawnIslandGroup } from './DawnIslandView';

interface WorldGlobeViewProps {
  isPaused: boolean;
  onPauseToggle: () => void;
  onEnterSea?: (seaId: SeaId) => void;
  onEnterDawnTerrain?: () => void;
  initialFocusDawn?: boolean;
  initialAltitude?: number;
}

const GLOBE_RADIUS = 1.66;
const DISPLACEMENT_SCALE = 0.14;
const SEG_W = 192;
const SEG_H = 128;
const CAM_START_Z = 5.45;
const CAM_MIN_Z = GLOBE_RADIUS + 0.08;
const CAM_MAX_Z = 6.9;
const GAMEPLAY_ENTER_ALTITUDE = 0.25;

const LABEL_RADIUS = GLOBE_RADIUS * 1.04;

// Canonical Dawn Island placement in East Blue (open water south of EAST BLUE label at 46°, 34°)
const DAWN_LON_DEG = 42;
const DAWN_LAT_DEG = 24;
const DAWN_LON_RAD = (DAWN_LON_DEG * Math.PI) / 180;
const DAWN_LAT_RAD = (DAWN_LAT_DEG * Math.PI) / 180;

// Pre-allocated math helpers outside render loop (zero GC)
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _qYaw = new THREE.Quaternion();
const _qPitch = new THREE.Quaternion();
const _qFocusX = new THREE.Quaternion().setFromAxisAngle(_axisX, DAWN_LAT_RAD);
const _qFocusY = new THREE.Quaternion().setFromAxisAngle(_axisY, -DAWN_LON_RAD);
const _qFocus = new THREE.Quaternion().multiplyQuaternions(_qFocusX, _qFocusY).normalize();
const _lightDir = new THREE.Vector3(-0.72, 0.42, 0.56).normalize();
const _labelWorldPos = new THREE.Vector3();
const _labelProjPos = new THREE.Vector3();
const _zAxis = new THREE.Vector3(0, 0, 1);

const _dawnNormal = new THREE.Vector3(
  Math.sin(DAWN_LON_RAD) * Math.cos(DAWN_LAT_RAD),
  Math.sin(DAWN_LAT_RAD),
  Math.cos(DAWN_LON_RAD) * Math.cos(DAWN_LAT_RAD)
).normalize();
const _dawnEast = new THREE.Vector3(Math.cos(DAWN_LON_RAD), 0, -Math.sin(DAWN_LON_RAD)).normalize();
const _dawnSouth = new THREE.Vector3().crossVectors(_dawnEast, _dawnNormal).normalize();
const _dawnBasisMat = new THREE.Matrix4().makeBasis(_dawnEast, _dawnNormal, _dawnSouth);
const _dawnQuat = new THREE.Quaternion().setFromRotationMatrix(_dawnBasisMat);
const _dawnMacroAnchor = _dawnNormal.clone().multiplyScalar(GLOBE_RADIUS * 1.035);
const _dawnWorldNormal = new THREE.Vector3();
const _dawnWorldPos = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();

const SEA_KING_SHEET_URL = '/assets/aistudio/1798438258888_2b7cc959.jpg';

// Normalized [x0, y0, x1, y1] crops for the 2x4 sheet (excluding white gutters & labels)
const SEA_KING_CELLS: ReadonlyArray<{
  name: string;
  rect: readonly [number, number, number, number];
}> = [
  { name: 'mottled', rect: [0.006, 0.025, 0.340, 0.432] },
  { name: 'birdy', rect: [0.342, 0.012, 0.556, 0.434] },
  { name: 'underbite', rect: [0.556, 0.028, 0.785, 0.436] },
  { name: 'topknot', rect: [0.788, 0.012, 0.994, 0.436] },
  { name: 'googly_eyed', rect: [0.012, 0.578, 0.285, 0.906] },
  { name: 'striped_long_nose', rect: [0.284, 0.515, 0.498, 0.908] },
  { name: 'lord_of_the_coast', rect: [0.502, 0.495, 0.730, 0.906] },
  { name: 'momoo', rect: [0.725, 0.538, 0.992, 0.906] },
];

// 16 specimens distributed across North (+10..+13.5 deg) & South (-10..-13.5 deg) Calm Belts
// All longitudes keep >= 22 deg clearance from Reverse Mountain (0 deg) & Mary Geoise (180 deg)
const CALM_BELT_SPECIMENS: ReadonlyArray<{
  kind: number;
  lonDeg: number;
  latDeg: number;
  size: number;
  phase: number;
  flipX: boolean;
}> = [
  // North Calm Belt
  { kind: 0, lonDeg: 38, latDeg: 11.4, size: 0.108, phase: 0.2, flipX: false },
  { kind: 1, lonDeg: 68, latDeg: 12.6, size: 0.102, phase: 1.1, flipX: false },
  { kind: 2, lonDeg: 102, latDeg: 10.8, size: 0.098, phase: 2.0, flipX: true },
  { kind: 3, lonDeg: 136, latDeg: 12.9, size: 0.105, phase: 2.9, flipX: false },
  { kind: 4, lonDeg: 224, latDeg: 11.2, size: 0.090, phase: 3.7, flipX: false },
  { kind: 5, lonDeg: 256, latDeg: 12.8, size: 0.100, phase: 4.5, flipX: true },
  { kind: 6, lonDeg: 290, latDeg: 10.9, size: 0.108, phase: 5.3, flipX: false },
  { kind: 7, lonDeg: 322, latDeg: 12.4, size: 0.104, phase: 0.8, flipX: true },
  // South Calm Belt
  { kind: 6, lonDeg: 46, latDeg: -11.6, size: 0.106, phase: 1.7, flipX: true },
  { kind: 7, lonDeg: 82, latDeg: -12.8, size: 0.104, phase: 2.6, flipX: false },
  { kind: 0, lonDeg: 116, latDeg: -10.9, size: 0.108, phase: 3.4, flipX: true },
  { kind: 1, lonDeg: 146, latDeg: -12.5, size: 0.096, phase: 4.2, flipX: true },
  { kind: 2, lonDeg: 214, latDeg: -11.3, size: 0.098, phase: 5.0, flipX: false },
  { kind: 3, lonDeg: 246, latDeg: -12.7, size: 0.104, phase: 5.8, flipX: true },
  { kind: 4, lonDeg: 278, latDeg: -10.8, size: 0.090, phase: 0.5, flipX: true },
  { kind: 5, lonDeg: 314, latDeg: -12.2, size: 0.102, phase: 1.4, flipX: false },
];

interface SeaKingTextureEntry {
  texture: THREE.CanvasTexture;
  aspect: number;
}

interface SeaKingInstance {
  sprite: THREE.Sprite;
  ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  normal: THREE.Vector3;
  baseRadius: number;
  phase: number;
}

/**
 * Extracts one cropped monster cell and removes ONLY the exterior white studio
 * background via border BFS flood-fill (preserving white body markings, feathers & eyes).
 */
function extractSeaKingTexture(
  img: HTMLImageElement,
  rect: readonly [number, number, number, number]
): SeaKingTextureEntry {
  const [x0, y0, x1, y1] = rect;
  const sx = Math.floor(x0 * img.naturalWidth);
  const sy = Math.floor(y0 * img.naturalHeight);
  const sw = Math.max(8, Math.floor((x1 - x0) * img.naturalWidth));
  const sh = Math.max(8, Math.floor((y1 - y0) * img.naturalHeight));

  const pad = 4;
  const cw = sw + pad * 2;
  const ch = sh + pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(img, sx, sy, sw, sh, pad, pad, sw, sh);

  const imgData = ctx.getImageData(0, 0, cw, ch);
  const d = imgData.data;
  const total = cw * ch;
  const bg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const isNearWhite = (idx: number): boolean => {
    const p = idx * 4;
    const r = d[p];
    const g = d[p + 1];
    const b = d[p + 2];
    const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
    const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
    return minC > 226 && maxC - minC < 22;
  };

  const pushIfBg = (x: number, y: number) => {
    const idx = y * cw + x;
    if (bg[idx]) return;
    if (isNearWhite(idx)) {
      bg[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < cw; x++) {
    pushIfBg(x, 0);
    pushIfBg(x, ch - 1);
  }
  for (let y = 1; y < ch - 1; y++) {
    pushIfBg(0, y);
    pushIfBg(cw - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % cw;
    const y = (idx / cw) | 0;
    if (x > 0) pushIfBg(x - 1, y);
    if (x < cw - 1) pushIfBg(x + 1, y);
    if (y > 0) pushIfBg(x, y - 1);
    if (y < ch - 1) pushIfBg(x, y + 1);
  }

  let minX = cw;
  let minY = ch;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const idx = y * cw + x;
      const p = idx * 4;
      if (bg[idx]) {
        d[p + 3] = 0;
      } else {
        // Softly feather bright fringe pixels adjacent to removed background
        const touchesBg =
          (x > 0 && bg[idx - 1]) ||
          (x < cw - 1 && bg[idx + 1]) ||
          (y > 0 && bg[idx - cw]) ||
          (y < ch - 1 && bg[idx + cw]);
        if (touchesBg) {
          const minC = Math.min(d[p], d[p + 1], d[p + 2]);
          if (minC > 195) {
            d[p + 3] = Math.round(((245 - minC) / 50) * 255);
          }
        }
        if (d[p + 3] > 20) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);

  // Tight trim around the creature so scaling & waterline anchor match cleanly
  const tw = Math.max(8, maxX - minX + 1);
  const th = Math.max(8, maxY - minY + 1);
  const out = document.createElement('canvas');
  out.width = tw;
  out.height = th;
  const octx = out.getContext('2d')!;
  octx.drawImage(canvas, minX, minY, tw, th, 0, 0, tw, th);

  const texture = new THREE.CanvasTexture(out);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;

  return { texture, aspect: tw / th };
}

function createSeaAnchor(lonDeg: number, latDeg: number): THREE.Vector3 {
  const lon = (lonDeg * Math.PI) / 180;
  const lat = (latDeg * Math.PI) / 180;
  const cosLat = Math.cos(lat);
  return new THREE.Vector3(
    Math.sin(lon) * cosLat * LABEL_RADIUS,
    Math.sin(lat) * LABEL_RADIUS,
    Math.cos(lon) * cosLat * LABEL_RADIUS
  );
}

const SEA_LABELS: ReadonlyArray<{
  id: 'east_blue' | 'north_blue' | 'south_blue' | 'west_blue';
  label: string;
  localPos: THREE.Vector3;
}> = [
  { id: 'east_blue', label: 'East Blue', localPos: createSeaAnchor(46, 34) },
  { id: 'north_blue', label: 'North Blue', localPos: createSeaAnchor(-46, 34) },
  { id: 'south_blue', label: 'South Blue', localPos: createSeaAnchor(46, -34) },
  { id: 'west_blue', label: 'West Blue', localPos: createSeaAnchor(-46, -34) },
];

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

// ---------------------------------------------------------------------------
// Clean deterministic 3D gradient noise & 4-octave FBM (zero Math.sin zigzags)
// ---------------------------------------------------------------------------
const GRAD3: ReadonlyArray<[number, number, number]> = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
];

function hashGradIdx(ix: number, iy: number, iz: number): number {
  let n = (ix * 374761393 + iy * 668265263 + iz * 2147483647) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = n ^ (n >>> 16);
  return (n >>> 0) % 12;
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

  const d = (dx: number, dy: number, dz: number) => {
    const g = GRAD3[hashGradIdx(ix + dx, iy + dy, iz + dz)];
    return g[0] * (fx - dx) + g[1] * (fy - dy) + g[2] * (fz - dz);
  };

  const nx00 = d(0, 0, 0) + (d(1, 0, 0) - d(0, 0, 0)) * ux;
  const nx10 = d(0, 1, 0) + (d(1, 1, 0) - d(0, 1, 0)) * ux;
  const nx01 = d(0, 0, 1) + (d(1, 0, 1) - d(0, 0, 1)) * ux;
  const nx11 = d(0, 1, 1) + (d(1, 1, 1) - d(0, 1, 1)) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return (nxy0 + (nxy1 - nxy0) * uz) * 0.65;
}

function fbm3(x: number, y: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let px = x;
  let py = y;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    sum += noise3(px, py, pz) * amp;
    norm += amp;
    const nx = (0.8 * px + 0.36 * py - 0.48 * pz) * 2.06;
    const ny = (-0.36 * px + 0.93 * py + 0.1 * pz) * 2.06;
    const nz = (0.48 * px + 0.1 * py + 0.87 * pz) * 2.06;
    px = nx + 11.3;
    py = ny - 5.7;
    pz = nz + 3.1;
    amp *= 0.5;
  }
  return sum / norm;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function distToSeg(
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

// Analytical Reverse Mountain SDF in degrees (4 diagonal X-canals + East exit + central pool)
function reverseMountainSdf(lonDeg: number, latDeg: number): number {
  const rCenter = Math.hypot(lonDeg * 0.96, latDeg * 1.04) - 2.15;
  const dNW = distToSeg(lonDeg, latDeg, -0.9, 0.9, -28.0, 25.5) - 0.82;
  const dNE = distToSeg(lonDeg, latDeg, 0.9, 0.9, 28.0, 25.5) - 0.82;
  const dSW = distToSeg(lonDeg, latDeg, -0.9, -0.9, -28.0, -25.5) - 0.82;
  const dSE = distToSeg(lonDeg, latDeg, 0.9, -0.9, 28.0, -25.5) - 0.82;
  const dEast = distToSeg(lonDeg, latDeg, 1.0, 0.0, 32.0, 0.0) - 0.92;
  return Math.min(rCenter, dNW, dNE, dSW, dSE, dEast);
}

interface RedLineSample {
  signedDist: number;
  height: number;
  canalWater: number;
  mesaMask: number;
}

/**
 * Pure organic Red Line sampler on unit sphere direction (sx, sy, sz):
 * - Continuous meridian pole-to-pole (0° front, 180° back) warped by 4-octave 3D FBM.
 * - Marked coastal wall step rising cleanly to an elevated continent with a smooth mountain ridge.
 * - Reverse Mountain (0°, equator): 4 X-canals + East exit carved down to 0.
 * - Mary Geoise (180°, equator): organic FBM-warped elevated flat mesa (NO rectangle).
 */
function sampleRedLine(sx: number, sy: number, sz: number): RedLineSample {
  const isFront = sz >= 0;
  const latDeg = Math.asin(Math.max(-1, Math.min(1, sy))) * (180 / Math.PI);
  const absLat = Math.abs(latDeg);
  const lonFromZ = Math.atan2(sx, sz) * (180 / Math.PI);
  const signedLon = isFront
    ? lonFromZ
    : lonFromZ >= 0
      ? 180 - lonFromZ
      : -180 - lonFromZ;

  if (Math.abs(signedLon) > 48 && absLat < 62) {
    return { signedDist: -20, height: 0, canalWater: 0, mesaMask: 0 };
  }

  // Organic 4-octave FBM centerline drift & asymmetric bays/peninsulas
  const spineDrift = fbm3(sx * 1.9 + 3.1, sy * 1.7 - 1.4, sz * 1.9 + 5.2, 4) * 10.5;
  const polarFade = 1 - smoothstep(64, 84, absLat);
  const centerOffset = signedLon - spineDrift * polarFade;

  const coastWide = fbm3(sx * 2.35 - 2.3, sy * 2.25 + 4.1, sz * 2.35 - 1.7, 4);
  const coastDetail = fbm3(sx * 5.4 + 7.2, sy * 5.1 - 3.5, sz * 5.4 + 2.1, 4);
  const polarShelf = smoothstep(66, 87, absLat) * 26.0;

  let halfWidth = 13.2 + coastWide * 27.0 + coastDetail * 9.8 + polarShelf;

  // Gentle neck near Reverse Mountain so all 4 X-canals open clearly to the oceans
  if (isFront) {
    const rmPinch = Math.exp(-(latDeg * latDeg) / 260);
    halfWidth = lerp(halfWidth, Math.min(halfWidth, 16.2) + coastWide * 4.5, rmPinch * 0.48);
    halfWidth = Math.max(halfWidth, 8.8 + coastDetail * 2.2);
  }

  // Organic FBM-warped Mary Geoise plateau on back equator (180°, 0°)
  let mesaMask = 0;
  if (!isFront) {
    const wA = fbm3(sx * 4.1 + 5.1, sy * 4.1 - 2.8, sz * 4.1 + 1.9, 4);
    const wB = fbm3(sx * 7.6 - 1.7, sy * 7.6 + 3.4, sz * 7.6 - 4.2, 3);
    const dLat = (latDeg + wA * 7.2 + wB * 2.2) / 10.5;
    const dLon = (centerOffset + wA * 8.0 + wB * 2.5) / 13.0;
    mesaMask = 1 - smoothstep(0.68, 1.06, Math.hypot(dLon, dLat));
    if (mesaMask > 0.01) {
      halfWidth = Math.max(halfWidth, 14.5 + coastWide * 4.0 + wA * 3.2);
    }
  }

  const rawDist = halfWidth - Math.abs(centerOffset);
  const signedDist = lerp(rawDist, Math.max(rawDist, 18.0), smoothstep(79, 89.2, absLat));

  if (signedDist <= -0.15) {
    return { signedDist, height: 0, canalWater: 0, mesaMask: 0 };
  }

  // Marked coastal wall step rising cleanly to the elevated continental shelf
  const wallRise = smoothstep(0.0, 0.72, signedDist);
  const inland = smoothstep(0.72, 6.2, signedDist);

  // Smooth, readable mountain cordillera running along the interior spine
  const spineDist = Math.abs(centerOffset + coastDetail * 2.4);
  const spineEnv = Math.exp(-(spineDist * spineDist) / 56.0);
  const ridgeA = 1 - Math.abs(fbm3(sx * 3.4 + 1.2, sy * 3.4 - 2.1, sz * 3.4 + 0.7, 3) * 1.9);
  const ridgeB = 0.5 + fbm3(sx * 6.2 - 2.8, sy * 6.2 + 1.5, sz * 6.2 - 1.9, 2);

  let h =
    0.28 * wallRise +
    inland * (0.20 * clamp01(ridgeA) + 0.10 * clamp01(ridgeB)) +
    spineEnv * inland * (0.28 * clamp01(ridgeA) + 0.12);

  // Mary Geoise: elevated gently flattened organic mesa with steep cliffs around it
  if (!isFront && mesaMask > 0.01) {
    const ramp = smoothstep(0.06, 0.36, mesaMask);
    const mesaTop = 0.76 + 0.03 * coastDetail;
    h = lerp(h, mesaTop, ramp);
  }

  // Reverse Mountain: carve X-canals & eastern exit cleanly down to sea level 0
  let canalWater = 0;
  if (isFront && Math.abs(latDeg) < 34 && Math.abs(lonFromZ) < 34) {
    const sdf = reverseMountainSdf(lonFromZ, latDeg);
    canalWater = 1 - smoothstep(-0.10, 0.24, sdf);
    const shoulders = Math.exp(-(lonFromZ * lonFromZ + latDeg * latDeg) / 210);
    h = clamp01(h + shoulders * 0.18 * (1 - canalWater));
    const carve = 1 - smoothstep(-0.06, 0.58, sdf);
    h = lerp(h, 0.0, carve);
  }

  return {
    signedDist,
    height: clamp01(h),
    canalWater: isFront ? canalWater : 0,
    mesaMask,
  };
}

function buildPlanetAssets(isSoftwareGl: boolean) {
  const geometry = new THREE.SphereGeometry(GLOBE_RADIUS, SEG_W, SEG_H);
  const posAttr = geometry.attributes.position as THREE.BufferAttribute;
  const vertCount = posAttr.count;

  for (let i = 0; i < vertCount; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const len = Math.sqrt(x * x + y * y + z * z) || 1;
    const sx = x / len;
    const sy = y / len;
    const sz = z / len;

    const s = sampleRedLine(sx, sy, sz);
    const nr = GLOBE_RADIUS + s.height * DISPLACEMENT_SCALE;
    posAttr.setXYZ(i, sx * nr, sy * nr, sz * nr);
  }
  posAttr.needsUpdate = true;
  geometry.computeVertexNormals();

  // Crisp equirectangular field texture for razor-sharp shoreline, foam & Reverse Mountain
  const mw = isSoftwareGl ? 768 : 1024;
  const mh = isSoftwareGl ? 384 : 512;
  const data = new Uint8Array(mw * mh * 4);

  for (let py = 0; py < mh; py++) {
    const theta = (py / (mh - 1)) * Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let px = 0; px < mw; px++) {
      const phi = (px / mw) * Math.PI * 2;
      const sx = -Math.cos(phi) * sinT;
      const sy = cosT;
      const sz = Math.sin(phi) * sinT;
      const s = sampleRedLine(sx, sy, sz);
      const p4 = (py * mw + px) * 4;
      data[p4] = Math.round(clamp01((s.signedDist + 10.0) / 20.0) * 255); // R: signedDist [-10..10]
      data[p4 + 1] = Math.round(clamp01(s.height) * 255); // G: height
      data[p4 + 2] = Math.round(clamp01(s.canalWater) * 255); // B: canalWater
      data[p4 + 3] = Math.round(clamp01(s.mesaMask) * 255); // A: mesaMask
    }
  }

  const fieldMap = new THREE.DataTexture(data, mw, mh, THREE.RGBAFormat);
  fieldMap.flipY = true;
  fieldMap.minFilter = THREE.LinearFilter;
  fieldMap.magFilter = THREE.LinearFilter;
  fieldMap.wrapS = THREE.RepeatWrapping;
  fieldMap.wrapT = THREE.ClampToEdgeWrapping;
  fieldMap.generateMipmaps = false;
  fieldMap.needsUpdate = true;

  // Flat white anime cloud wisps confined primarily to open oceans (zero hazy varnish on Red Line)
  const cw = 1024;
  const ch = 512;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(cw, ch);
  const cd = img.data;

  for (let py = 0; py < ch; py++) {
    const theta = (py / (ch - 1)) * Math.PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    for (let px = 0; px < cw; px++) {
      const phi = (px / cw) * Math.PI * 2;
      const sx = -Math.cos(phi) * sinT;
      const sy = cosT;
      const sz = Math.sin(phi) * sinT;

      const band =
        smoothstep(0.28, 0.54, Math.abs(sx)) * (1 - smoothstep(0.76, 0.94, Math.abs(sy)));
      const n1 = fbm3(sx * 2.5 + 8.1, sy * 4.5 - 2.3, sz * 2.5 + 5.7, 3);
      const n2 = fbm3(sx * 5.0 - 3.4, sy * 8.0 + 1.9, sz * 5.0 - 4.1, 2);
      const v = ((n1 + 0.5) * 0.72 + (n2 + 0.5) * 0.28) * band;
      const alpha = smoothstep(0.56, 0.585, v);
      const p4 = (py * cw + px) * 4;
      cd[p4] = 248;
      cd[p4 + 1] = 252;
      cd[p4 + 2] = 255;
      cd[p4 + 3] = Math.round(alpha * 225);
    }
  }
  ctx.putImageData(img, 0, 0);

  const cloudMap = new THREE.CanvasTexture(canvas);
  cloudMap.colorSpace = THREE.SRGBColorSpace;
  cloudMap.wrapS = THREE.RepeatWrapping;
  cloudMap.wrapT = THREE.ClampToEdgeWrapping;
  cloudMap.needsUpdate = true;

  return { geometry, fieldMap, cloudMap };
}

// ---------------------------------------------------------------------------
// Clean GLSL Anime Shaders (100% matte Red Line + vibrant living anime ocean)
// ---------------------------------------------------------------------------
const PLANET_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalDir;

  void main() {
    vUv = uv;
    vLocalDir = normalize(position);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const PLANET_FRAG = /* glsl */ `
  uniform sampler2D uFieldMap;
  uniform vec3 uLightDir;
  uniform float uTime;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying vec3 vLocalDir;

  float distToSeg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a;
    vec2 ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    return length(pa - ba * h);
  }

  float reverseMountainSdf(vec2 lonLatDeg) {
    float rCenter = length(vec2(lonLatDeg.x * 0.96, lonLatDeg.y * 1.04)) - 2.15;
    float dNW = distToSeg(lonLatDeg, vec2(-0.9, 0.9), vec2(-28.0, 25.5)) - 0.82;
    float dNE = distToSeg(lonLatDeg, vec2(0.9, 0.9), vec2(28.0, 25.5)) - 0.82;
    float dSW = distToSeg(lonLatDeg, vec2(-0.9, -0.9), vec2(-28.0, -25.5)) - 0.82;
    float dSE = distToSeg(lonLatDeg, vec2(0.9, -0.9), vec2(28.0, -25.5)) - 0.82;
    float dEast = distToSeg(lonLatDeg, vec2(1.0, 0.0), vec2(32.0, 0.0)) - 0.92;
    return min(min(min(rCenter, dNW), min(dNE, dSW)), min(dSE, dEast));
  }

  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }

  float vnoise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    vec3 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(
        mix(hash13(i), hash13(i + vec3(1.0, 0.0, 0.0)), u.x),
        mix(hash13(i + vec3(0.0, 1.0, 0.0)), hash13(i + vec3(1.0, 1.0, 0.0)), u.x),
        u.y
      ),
      mix(
        mix(hash13(i + vec3(0.0, 0.0, 1.0)), hash13(i + vec3(1.0, 0.0, 1.0)), u.x),
        mix(hash13(i + vec3(0.0, 1.0, 1.0)), hash13(i + vec3(1.0, 1.0, 1.0)), u.x),
        u.y
      ),
      u.z
    );
  }

  float ridgeHeight(vec3 p) {
    float r1 = 1.0 - abs(vnoise3(p * 7.5 + vec3(2.1, -1.3, 4.7)) * 2.0 - 1.0);
    float r2 = 1.0 - abs(vnoise3(p * 14.5 - vec3(3.4, 2.8, -1.9)) * 2.0 - 1.0);
    return r1 * r1 * 0.68 + r2 * r2 * 0.32;
  }

  // Stylized anime ocean whirlpool: deep blue center + clean rotating white spirals
  vec2 animeWhirlpool(vec3 ld, vec3 center, float radius, float spinDir, float speed, float t) {
    float d = dot(ld, center);
    if (d < 0.72) return vec2(0.0);
    float ang = acos(clamp(d, -1.0, 1.0));
    if (ang > radius) return vec2(0.0);

    vec3 upRef = abs(center.y) > 0.88 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 tx = normalize(cross(upRef, center));
    vec3 ty = normalize(cross(center, tx));
    vec3 proj = ld - center * d;
    float r = ang / radius;
    float theta = atan(dot(proj, ty), dot(proj, tx));

    float deepEye = 1.0 - smoothstep(0.0, 0.78, r);
    float fadeEnds = smoothstep(0.08, 0.22, r) * (1.0 - smoothstep(0.62, 0.96, r));

    float spA = sin(theta * 3.0 + r * 14.0 * spinDir - t * speed * spinDir);
    float arm = smoothstep(0.58, 0.80, spA) * fadeEnds;
    float spB = sin(theta * 2.0 + r * 18.0 * spinDir - t * speed * 1.35 * spinDir);
    float inner = smoothstep(0.70, 0.88, spB) * smoothstep(0.06, 0.14, r) * (1.0 - smoothstep(0.28, 0.44, r)) * 0.78;
    return vec2(deepEye, clamp(max(arm, inner), 0.0, 1.0));
  }

  void main() {
    vec4 field = texture2D(uFieldMap, vUv);
    float signedDist = field.r * 20.0 - 10.0;
    float heightVal = field.g;
    float mesaMask = field.a;

    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uLightDir);
    vec3 ld = normalize(vLocalDir);
    float NdotL = dot(N, L);

    // Reverse Mountain analytical water channels (front hemisphere equator)
    float canalWater = 0.0;
    float canalFoam = 0.0;
    float canalFlow = 0.0;
    float canalLip = 0.0;
    if (ld.z > 0.25 && abs(ld.x) < 0.6 && abs(ld.y) < 0.6) {
      float latDeg = degrees(asin(clamp(ld.y, -1.0, 1.0)));
      float lonDeg = degrees(atan(ld.x, ld.z));
      float sdf = reverseMountainSdf(vec2(lonDeg, latDeg));
      canalWater = 1.0 - smoothstep(-0.06, 0.06, sdf);
      canalFoam = (1.0 - smoothstep(-0.62, -0.34, sdf)) * smoothstep(-0.98, -0.68, sdf) * canalWater;
      canalLip = (1.0 - smoothstep(0.0, 0.28, abs(sdf - 0.18))) * (1.0 - canalWater);

      if (canalWater > 0.01) {
        float distC = length(vec2(lonDeg, latDeg));
        if (distC < 2.35) {
          float poolAng = atan(latDeg, lonDeg);
          float swirl = sin(poolAng * 3.0 + distC * 3.6 - uTime * 3.2);
          canalFlow = smoothstep(0.42, 0.80, swirl) * smoothstep(0.35, 1.0, distC) * 0.62;
        } else if (lonDeg > 1.0 && abs(latDeg) < 1.35) {
          float dash = sin(lonDeg * 1.45 - uTime * 5.0 + sin(latDeg * 3.2) * 0.5);
          canalFlow = smoothstep(0.50, 0.82, dash) * smoothstep(-0.92, -0.25, sdf) * 0.65;
        } else {
          float dash = sin(distC * 1.35 + uTime * 4.4);
          canalFlow = smoothstep(0.48, 0.82, dash) * smoothstep(-0.92, -0.22, sdf) * 0.58;
        }
      }
    }

    // --- ANIME OCEAN (vibrant #1E84E5..#3CA2F2, zero harsh shadow cuts) ---
    vec3 oceanDeep   = vec3(0.063, 0.314, 0.639); // #1050A3 whirlpool center
    vec3 oceanBase   = vec3(0.118, 0.518, 0.898); // #1E84E5
    vec3 oceanBright = vec3(0.235, 0.635, 0.949); // #3CA2F2
    vec3 oceanCoast  = vec3(0.447, 0.824, 1.000); // #72D2FF sky-blue shallow band (NO green)
    vec3 foamColor   = vec3(0.937, 0.976, 1.000); // #EFF9FF crisp anime foam

    // Grand Line & Calm Belts palette
    vec3 grandLineDark   = vec3(0.078, 0.392, 0.769); // #1464C4
    vec3 grandLineBright = vec3(0.149, 0.525, 0.902); // #2686E6
    vec3 calmBeltBase    = vec3(0.369, 0.702, 0.922); // #5EB3EB
    vec3 calmBeltLight   = vec3(0.482, 0.780, 0.961); // #7BC7F5

    float absLatDeg = abs(degrees(asin(clamp(ld.y, -1.0, 1.0))));
    float grandLineMask = 1.0 - smoothstep(8.2, 8.8, absLatDeg);
    float calmBeltMask = smoothstep(8.2, 8.8, absLatDeg) * (1.0 - smoothstep(14.2, 14.8, absLatDeg));
    float openSeaMask = smoothstep(14.2, 14.8, absLatDeg);

    vec3 baseOceanCol = mix(oceanBase, oceanBright, smoothstep(-0.6, 0.9, NdotL) * 0.92);
    vec3 grandLineCol = mix(grandLineDark, grandLineBright, smoothstep(-0.55, 0.85, NdotL) * 0.92);
    vec3 calmBeltCol  = mix(calmBeltBase, calmBeltLight, smoothstep(-0.6, 0.9, NdotL) * 0.85);

    vec3 oceanCol = mix(baseOceanCol, grandLineCol, grandLineMask);
    oceanCol = mix(oceanCol, calmBeltCol, calmBeltMask);

    if (signedDist < -0.2) {
      float lat = asin(clamp(ld.y, -1.0, 1.0));
      float latFade = 1.0 - smoothstep(0.95, 1.42, abs(lat));
      float coastFade = smoothstep(-0.6, -3.5, signedDist);

      // Subtle slowly drifting horizontal ocean currents (completely off in Calm Belts)
      vec3 fc = vec3(ld.x + uTime * 0.09, ld.y, ld.z);
      float brk = smoothstep(0.48, 0.72, vnoise3(fc * vec3(2.8, 7.6, 2.8) + vec3(1.7, 0.4, -2.1)));
      float line = smoothstep(0.80, 0.94, sin(lat * 24.0 + vnoise3(ld * 4.2 + vec3(uTime * 0.07, 0.0, 0.0)) * 2.0));
      oceanCol = mix(oceanCol, oceanCoast, line * brk * latFade * coastFade * openSeaMask * 0.28);

      // Active dynamic anime currents flowing along the Grand Line equator
      if (grandLineMask > 0.01) {
        float lon = atan(ld.x, ld.z);
        float glWave = sin(lat * 52.0 + sin(lon * 8.0 + uTime * 1.15) * 1.6);
        float glStreak = smoothstep(0.68, 0.90, glWave);
        float glBreak = smoothstep(0.38, 0.68, vnoise3(vec3(lon * 2.6 + uTime * 0.24, lat * 12.0, 1.3)));
        float glStreak2 = smoothstep(0.76, 0.94, sin(lat * 34.0 - cos(lon * 11.0 - uTime * 1.4) * 1.4));
        float glBreak2 = smoothstep(0.42, 0.72, vnoise3(vec3(lon * 3.8 - uTime * 0.19, lat * 16.0, -2.7)));
        float glCurrent = clamp(glStreak * glBreak * 0.46 + glStreak2 * glBreak2 * 0.34, 0.0, 0.62);
        oceanCol = mix(oceanCol, oceanCoast, glCurrent * coastFade * grandLineMask);
      }

      // 4 stylized anime whirlpools in open ocean (suppressed in Calm Belts & Grand Line)
      if (signedDist < -4.2 && openSeaMask > 0.01) {
        vec2 w1 = animeWhirlpool(ld, normalize(vec3(-0.78,  0.34,  0.52)), 0.20,  1.0, 1.75, uTime);
        vec2 w2 = animeWhirlpool(ld, normalize(vec3( 0.76, -0.32,  0.56)), 0.19, -1.0, 1.60, uTime + 1.4);
        vec2 w3 = animeWhirlpool(ld, normalize(vec3(-0.84, -0.28, -0.46)), 0.20,  1.0, 1.55, uTime + 2.8);
        vec2 w4 = animeWhirlpool(ld, normalize(vec3( 0.82,  0.36, -0.44)), 0.18, -1.0, 1.70, uTime + 4.1);

        float eye = clamp(w1.x + w2.x + w3.x + w4.x, 0.0, 1.0);
        float spiral = clamp(w1.y + w2.y + w3.y + w4.y, 0.0, 1.0);
        float wm = smoothstep(-4.2, -7.6, signedDist) * smoothstep(14.5, 16.5, absLatDeg);

        oceanCol = mix(oceanCol, oceanDeep, eye * 0.74 * wm);
        oceanCol = mix(oceanCol, foamColor, spiral * 0.90 * wm);
      }

      // Subtle clean anime boundary lines at 8.5 deg and 14.5 deg
      float borderInner = 1.0 - smoothstep(0.0, 0.42, abs(absLatDeg - 8.5));
      float borderOuter = 1.0 - smoothstep(0.0, 0.42, abs(absLatDeg - 14.5));
      float beltLine = max(borderInner * 0.72, borderOuter * 0.62) * smoothstep(-0.2, -1.2, signedDist);
      vec3 beltLineCol = mix(oceanCoast, foamColor, 0.58);
      oceanCol = mix(oceanCol, beltLineCol, beltLine);
    }

    // Narrow sky-blue coastal shelf (#72D2FF) + softly pulsing fine white sea foam (#EFF9FF)
    float shallowBand = smoothstep(-3.6, -0.4, signedDist);
    oceanCol = mix(oceanCol, oceanCoast, shallowBand * 0.62);

    float wavePhase = vnoise3(ld * 14.0) * 6.28;
    float pulse = 0.5 + 0.5 * sin(uTime * 1.9 + wavePhase);
    float coastFoam = 1.0 - smoothstep(0.0, 0.38 + 0.12 * pulse, abs(signedDist + 0.30 + 0.10 * pulse));
    float lapWave = (1.0 - smoothstep(0.0, 0.32, abs(signedDist + 0.85 + 0.42 * pulse))) * (1.0 - pulse) * 0.50;
    oceanCol = mix(oceanCol, foamColor, clamp(max(smoothstep(0.35, 0.72, coastFoam), lapWave), 0.0, 0.95));

    // --- RED LINE: 100% MATTE HARD-CUT CEL-SHADING (ZERO specular/Fresnel/glass/cracks!) ---
    vec3 rockLit    = vec3(0.918, 0.561, 0.420); // #EA8F6B direct warm sunlight
    vec3 rockMid    = vec3(0.800, 0.357, 0.243); // #CC5B3E warm midtone
    vec3 rockShadow = vec3(0.561, 0.188, 0.133); // #8F3022 shadow & coastal cliffs
    vec3 inkColor   = vec3(0.239, 0.086, 0.063); // #3D1610 crisp dark brown outline

    float landBlend = smoothstep(-0.04, 0.08, signedDist);
    vec3 rockCol = rockMid;

    if (landBlend > 0.01) {
      vec3 radialDir = normalize(vWorldPos);
      float slope = clamp(1.0 - dot(N, radialDir), 0.0, 1.0);

      // Hard anime cel cuts with mountain ridge shading
      float eps = 0.018;
      float rC = ridgeHeight(ld);
      float rL = ridgeHeight(normalize(ld + vec3(-0.65, 0.45, 0.35) * eps));
      float ridgeShade = clamp((rC - rL) * 7.5, -1.0, 1.0);
      float celVal = (NdotL * 0.42 + 0.22) + ridgeShade * 0.48 + (heightVal - 0.45) * 0.22;
      float band1 = smoothstep(0.02, 0.04, celVal);
      float band2 = smoothstep(0.34, 0.36, celVal);
      rockCol = mix(rockShadow, rockMid, band1);
      rockCol = mix(rockCol, rockLit, band2);

      // Steep coastal cliff wall & Mary Geoise rim in matte shadow/cliff tone (#8F3022)
      float isCliff = max(step(signedDist, 0.62), step(0.30, slope));
      rockCol = mix(rockCol, rockShadow, isCliff * (1.0 - step(0.52, mesaMask)));

      // Crisp dark brown rim for Reverse Mountain canyon walls
      rockCol = mix(rockCol, rockShadow, step(0.32, canalLip));

      // Elevated Mary Geoise plateau stays cleanly matte with cliff rim
      if (mesaMask > 0.52) {
        float mesaCut = smoothstep(0.18, 0.195, NdotL);
        rockCol = mix(rockMid, rockLit, mesaCut);
      }

      // Thin crisp ink outline (#3D1610) on coastline edge, Reverse Mountain canal lips & main ridges
      float coastInk = 1.0 - smoothstep(0.0, 0.14, abs(signedDist - 0.08));
      float canalInk = smoothstep(0.32, 0.72, canalLip) * (1.0 - step(0.45, canalWater));
      float ridgeInk = smoothstep(0.84, 0.90, rC) * smoothstep(1.2, 3.0, signedDist) * (1.0 - step(0.45, mesaMask)) * 0.55;
      float outline = clamp(max(max(coastInk, canalInk), ridgeInk), 0.0, 1.0);
      rockCol = mix(rockCol, inkColor, outline);
    }

    vec3 color = mix(oceanCol, rockCol, landBlend);

    // Reverse Mountain animated sky-blue canal water flowing inward / eastward
    if (canalWater > 0.001 && landBlend > 0.1) {
      vec3 cBase = mix(oceanBase, oceanCoast, 0.45);
      vec3 cWater = mix(cBase, foamColor, clamp(canalFoam * 0.85 + canalFlow, 0.0, 0.95));
      color = mix(color, cWater, canalWater * landBlend);
    }

    gl_FragColor = vec4(color, 1.0);
  }
`;

// ---------------------------------------------------------------------------
// Distant anime cel-shaded Moon shader (100% matte with stylized circular craters)
// ---------------------------------------------------------------------------
const MOON_VERT = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vLocalDir;
  void main() {
    vLocalDir = normalize(position);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const MOON_FRAG = /* glsl */ `
  uniform vec3 uLightDir;
  varying vec3 vWorldNormal;
  varying vec3 vLocalDir;

  float crater(vec3 ld, vec3 center, float radius) {
    float d = acos(clamp(dot(ld, center), -1.0, 1.0));
    return 1.0 - smoothstep(radius * 0.88, radius * 1.04, d);
  }

  float craterRim(vec3 ld, vec3 center, float radius) {
    float d = acos(clamp(dot(ld, center), -1.0, 1.0));
    return 1.0 - smoothstep(radius * 0.08, radius * 0.24, abs(d - radius * 0.96));
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uLightDir);
    vec3 ld = normalize(vLocalDir);
    float NdotL = dot(N, L);

    vec3 moonLit    = vec3(0.957, 0.945, 0.902); // #F4F1E6
    vec3 moonMid    = vec3(0.788, 0.773, 0.722); // #C9C5B8
    vec3 moonShadow = vec3(0.427, 0.443, 0.510); // #6D7182

    float b1 = smoothstep(-0.08, -0.05, NdotL);
    float b2 = smoothstep(0.32, 0.35, NdotL);
    vec3 col = mix(moonShadow, moonMid, b1);
    col = mix(col, moonLit, b2);

    // Stylized circular craters locked to local Moon surface (spin with the Moon)
    vec3 c1 = normalize(vec3(-0.35,  0.38,  0.86));
    vec3 c2 = normalize(vec3( 0.44, -0.22,  0.87));
    vec3 c3 = normalize(vec3(-0.56, -0.34,  0.75));
    vec3 c4 = normalize(vec3( 0.62,  0.42, -0.66));
    vec3 c5 = normalize(vec3(-0.48,  0.25, -0.84));
    vec3 c6 = normalize(vec3( 0.14, -0.62, -0.77));
    vec3 c7 = normalize(vec3( 0.78,  0.12,  0.61));

    float pit = clamp(
      crater(ld, c1, 0.26) +
      crater(ld, c2, 0.19) +
      crater(ld, c3, 0.14) +
      crater(ld, c4, 0.24) +
      crater(ld, c5, 0.21) +
      crater(ld, c6, 0.16) +
      crater(ld, c7, 0.15),
      0.0,
      1.0
    );
    float rim = clamp(
      craterRim(ld, c1, 0.26) +
      craterRim(ld, c2, 0.19) +
      craterRim(ld, c3, 0.14) +
      craterRim(ld, c4, 0.24) +
      craterRim(ld, c5, 0.21) +
      craterRim(ld, c6, 0.16) +
      craterRim(ld, c7, 0.15),
      0.0,
      1.0
    );

    vec3 craterShade = mix(moonShadow, moonMid, b1 * 0.45);
    col = mix(col, craterShade, pit * 0.58);
    col = mix(col, moonLit, rim * b1 * 0.30);

    gl_FragColor = vec4(col, 1.0);
  }
`;

export const WorldGlobeView: React.FC<WorldGlobeViewProps> = ({
  isPaused,
  onPauseToggle,
  onEnterDawnTerrain,
  initialFocusDawn = false,
  initialAltitude,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const labelRefs = useRef<Array<HTMLDivElement | null>>([null, null, null, null]);
  const dawnMacroLabelRef = useRef<HTMLDivElement | null>(null);
  const dawnZoneLabelRefs = useRef<Array<HTMLDivElement | null>>([null, null, null]);
  const pausedRef = useRef(isPaused);
  const onEnterDawnTerrainRef = useRef(onEnterDawnTerrain);
  const enterLockedRef = useRef(false);

  useEffect(() => {
    pausedRef.current = isPaused;
  }, [isPaused]);

  useEffect(() => {
    onEnterDawnTerrainRef.current = onEnterDawnTerrain;
  }, [onEnterDawnTerrain]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2)
    );
    renderer.setSize(width, height);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050914);

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.08, 140);
    let cameraZ =
      initialAltitude != null
        ? THREE.MathUtils.clamp(GLOBE_RADIUS + initialAltitude, CAM_MIN_Z, CAM_MAX_Z)
        : CAM_START_Z;
    camera.position.set(0, 0, cameraZ);
    enterLockedRef.current = false;
    let lastNear = 0.08;

    const disposables: Array<{ dispose: () => void }> = [];

    // Soft matte anime lighting for MeshToonMaterial island mounted on globe (zero impact on existing ShaderMaterials)
    const islandHemi = new THREE.HemisphereLight(0xdff4ff, 0x5c8b4f, 1.05);
    const islandSun = new THREE.DirectionalLight(0xfff5dc, 1.35);
    islandSun.position.copy(_lightDir).multiplyScalar(12);
    scene.add(islandHemi, islandSun);

    // Deep space 2-layer starfield (fine white/blue stars + bright warm/cool twinkling stars)
    const starTex = createSoftRadialTexture();
    const starCount = 1100;
    const starPos = new Float32Array(starCount * 3);
    const starCol = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const r = 26 + Math.random() * 52;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi);
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      const b = 0.55 + Math.random() * 0.45;
      const tint = Math.random();
      starCol[i * 3] = (tint > 0.7 ? 1.0 : 0.86) * b;
      starCol[i * 3 + 1] = (tint > 0.7 ? 0.96 : 0.94) * b;
      starCol[i * 3 + 2] = (tint > 0.7 ? 0.88 : 1.0) * b;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3));
    const starMat = new THREE.PointsMaterial({
      size: 0.32,
      map: starTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    const stars = new THREE.Points(starGeo, starMat);
    scene.add(stars);
    disposables.push(starGeo, starMat, starTex);

    const brightCount = 160;
    const brightPos = new Float32Array(brightCount * 3);
    const brightCol = new Float32Array(brightCount * 3);
    for (let i = 0; i < brightCount; i++) {
      const r = 28 + Math.random() * 44;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      brightPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      brightPos[i * 3 + 1] = r * Math.cos(phi);
      brightPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      const warm = Math.random() > 0.52;
      brightCol[i * 3] = warm ? 1.0 : 0.78;
      brightCol[i * 3 + 1] = warm ? 0.95 : 0.92;
      brightCol[i * 3 + 2] = warm ? 0.82 : 1.0;
    }
    const brightStarGeo = new THREE.BufferGeometry();
    brightStarGeo.setAttribute('position', new THREE.BufferAttribute(brightPos, 3));
    brightStarGeo.setAttribute('color', new THREE.BufferAttribute(brightCol, 3));
    const brightStarMat = new THREE.PointsMaterial({
      size: 0.68,
      map: starTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
    });
    const brightStars = new THREE.Points(brightStarGeo, brightStarMat);
    scene.add(brightStars);
    disposables.push(brightStarGeo, brightStarMat);

    // Distant anime cel-shaded Moon spinning on its own axis (outside globeGroup)
    const moonGeo = new THREE.SphereGeometry(0.42, 48, 36);
    const moonMat = new THREE.ShaderMaterial({
      uniforms: {
        uLightDir: { value: _lightDir.clone() },
      },
      vertexShader: MOON_VERT,
      fragmentShader: MOON_FRAG,
    });
    const moonMesh = new THREE.Mesh(moonGeo, moonMat);
    moonMesh.name = 'anime_moon';
    moonMesh.position.set(5.8, 2.55, -8.8);
    moonMesh.rotation.z = 0.12;
    scene.add(moonMesh);
    disposables.push(moonGeo, moonMat);

    // Interactive 360° quaternion globe group
    const globeGroup = new THREE.Group();
    globeGroup.name = 'red_line_planet';
    if (initialFocusDawn) {
      globeGroup.quaternion.copy(_qFocus);
    }
    scene.add(globeGroup);

    const assets = buildPlanetAssets(isSoftwareGl);
    disposables.push(assets.geometry, assets.fieldMap, assets.cloudMap);

    const planetMat = new THREE.ShaderMaterial({
      uniforms: {
        uFieldMap: { value: assets.fieldMap },
        uLightDir: { value: _lightDir.clone() },
        uTime: { value: 0 },
      },
      vertexShader: PLANET_VERT,
      fragmentShader: PLANET_FRAG,
    });
    const globeMesh = new THREE.Mesh(assets.geometry, planetMat);
    globeGroup.add(globeMesh);
    disposables.push(planetMat);

    // Physical Dawn Island mounted directly onto the East Blue ocean surface (lon=+42°, lat=+24°)
    const dawnHandle = createDawnIslandGroup(GLOBE_RADIUS);
    dawnHandle.group.position.copy(_dawnNormal).multiplyScalar(GLOBE_RADIUS * 1.001);
    dawnHandle.group.quaternion.copy(_dawnQuat);
    globeGroup.add(dawnHandle.group);
    disposables.push(...dawnHandle.disposables);

    // 16 animated Sea King billboard sprites + pulsing water foam rings in Calm Belts
    const seaKings: SeaKingInstance[] = [];
    const ringGeo = new THREE.RingGeometry(0.032, 0.046, 28);
    disposables.push(ringGeo);

    const seaKingImg = new Image();
    seaKingImg.decoding = 'async';
    seaKingImg.onload = () => {
      if (disposed) return;
      const entries = SEA_KING_CELLS.map((cell) =>
        extractSeaKingTexture(seaKingImg, cell.rect)
      );
      entries.forEach((entry) => disposables.push(entry.texture));

      for (let i = 0; i < CALM_BELT_SPECIMENS.length; i++) {
        const spec = CALM_BELT_SPECIMENS[i];
        const entry = entries[spec.kind % entries.length];
        let lonDeg = spec.lonDeg;
        const latRad = (spec.latDeg * Math.PI) / 180;
        const cosLat = Math.cos(latRad);
        const sinLat = Math.sin(latRad);

        // Ensure specimen sits cleanly on ocean water away from any protruding Red Line coast
        let nx = Math.sin((lonDeg * Math.PI) / 180) * cosLat;
        let nz = Math.cos((lonDeg * Math.PI) / 180) * cosLat;
        for (let attempt = 0; attempt < 6; attempt++) {
          if (sampleRedLine(nx, sinLat, nz).signedDist < -3.0) break;
          lonDeg += lonDeg < 180 ? (lonDeg < 90 ? 8 : -8) : lonDeg < 270 ? 8 : -8;
          nx = Math.sin((lonDeg * Math.PI) / 180) * cosLat;
          nz = Math.cos((lonDeg * Math.PI) / 180) * cosLat;
        }
        const normal = new THREE.Vector3(nx, sinLat, nz).normalize();

        const spriteMat = new THREE.SpriteMaterial({
          map: entry.texture,
          transparent: true,
          alphaTest: 0.08,
          depthWrite: false,
        });
        const sprite = new THREE.Sprite(spriteMat);
        sprite.name = `sea_king_${SEA_KING_CELLS[spec.kind].name}_${i}`;
        sprite.center.set(0.5, 0.14);
        sprite.renderOrder = 2;
        const h = spec.size;
        const w = h * entry.aspect * (spec.flipX ? -1 : 1);
        sprite.scale.set(w, h, 1);
        const baseRadius = GLOBE_RADIUS * 1.014;
        sprite.position.copy(normal).multiplyScalar(baseRadius);
        globeGroup.add(sprite);
        disposables.push(spriteMat);

        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xeff9ff,
          transparent: true,
          opacity: 0.56,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.renderOrder = 1;
        ring.position.copy(normal).multiplyScalar(GLOBE_RADIUS * 1.004);
        ring.quaternion.setFromUnitVectors(_zAxis, normal);
        globeGroup.add(ring);
        disposables.push(ringMat);

        seaKings.push({ sprite, ring, normal, baseRadius, phase: spec.phase });
      }
    };
    seaKingImg.src = SEA_KING_SHEET_URL;

    // Single flat white anime cloud sphere at R * 1.03 rotating continuously
    const cloudGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.10, 64, 48);
    const cloudMat = new THREE.ShaderMaterial({
      uniforms: {
        uCloudMap: { value: assets.cloudMap },
        uOpacity: { value: 1.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          vUv = uv;
          vNormal = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vViewDir = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform sampler2D uCloudMap;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          vec4 c = texture2D(uCloudMap, vUv);
          float rimFade = smoothstep(0.06, 0.36, dot(normalize(vNormal), normalize(vViewDir)));
          float a = c.a * rimFade * uOpacity;
          if (a < 0.02) discard;
          gl_FragColor = vec4(c.rgb, a);
        }
      `,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
    cloudMesh.rotation.y = 0.3;
    globeGroup.add(cloudMesh);
    disposables.push(cloudGeo, cloudMat);

    // Outer BackSide sky-blue atmosphere halo (#6ECBFF) — NEVER renders over the Red Line
    const atmoGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.13, 64, 48);
    const atmoMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0x6ecbff) },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mv.xyz;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          float ndv = clamp(-dot(normalize(vNormal), normalize(vViewPos)), 0.0, 1.0);
          float glow = pow(1.0 - ndv, 3.2) * 0.85;
          gl_FragColor = vec4(uColor, clamp(glow, 0.0, 0.5));
        }
      `,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthTest: true,
      depthWrite: false,
    });
    const atmosphere = new THREE.Mesh(atmoGeo, atmoMat);
    atmosphere.renderOrder = 0;
    scene.add(atmosphere);
    disposables.push(atmoGeo, atmoMat);

    // 360° drag rotation with smooth inertia + pinch/wheel zoom
    const pointers = new Map<number, { x: number; y: number }>();
    let lastPinchDist = 0;
    let isDragging = false;
    let velYaw = 0;
    let velPitch = 0;
    let hasManuallyExploredClose = false;

    const onPointerDown = (e: PointerEvent) => {
      if (pausedRef.current) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      renderer.domElement.setPointerCapture?.(e.pointerId);
      if (pointers.size === 1) {
        isDragging = true;
        velYaw = 0;
        velPitch = 0;
      } else if (pointers.size === 2) {
        isDragging = false;
        const pts = Array.from(pointers.values());
        lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (pausedRef.current || !pointers.has(e.pointerId)) return;
      const prev = pointers.get(e.pointerId)!;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      const altitude = Math.max(0.01, cameraZ - GLOBE_RADIUS);

      if (pointers.size === 2) {
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (lastPinchDist > 0) {
          const pinchStep = (lastPinchDist - dist) * 0.0055 * Math.max(0.08, altitude);
          cameraZ = THREE.MathUtils.clamp(cameraZ + pinchStep, CAM_MIN_Z, CAM_MAX_Z);
        }
        lastPinchDist = dist;
        return;
      }

      if (!isDragging) return;
      if (altitude < 1.1 && (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5)) {
        hasManuallyExploredClose = true;
      }
      const zoomScale = THREE.MathUtils.clamp(altitude / 3.8, 0.06, 1.0);
      const sens = (e.pointerType === 'touch' ? 0.0085 : 0.0062) * zoomScale;
      const dYaw = dx * sens;
      const dPitch = dy * sens;
      _qYaw.setFromAxisAngle(_axisY, dYaw);
      _qPitch.setFromAxisAngle(_axisX, dPitch);
      globeGroup.quaternion.premultiply(_qYaw).premultiply(_qPitch).normalize();
      velYaw = dYaw * 16;
      velPitch = dPitch * 16;
    };

    const onPointerUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) lastPinchDist = 0;
      if (pointers.size === 0) isDragging = false;
    };

    const onWheel = (e: WheelEvent) => {
      if (pausedRef.current) return;
      const altitude = Math.max(0.01, cameraZ - GLOBE_RADIUS);
      const zoomStep = e.deltaY * 0.0014 * Math.max(0.08, altitude);
      cameraZ = THREE.MathUtils.clamp(cameraZ + zoomStep, CAM_MIN_Z, CAM_MAX_Z);
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointercancel', onPointerUp);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: true });

    let viewW = width;
    let viewH = height;

    const resizeObserver = new ResizeObserver(() => {
      const cw = Math.max(1, container.clientWidth || window.innerWidth);
      const ch = Math.max(1, container.clientHeight || window.innerHeight);
      viewW = cw;
      viewH = ch;
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
      renderer.setSize(cw, ch);
    });
    resizeObserver.observe(container);

    let disposed = false;
    let frameId = 0;
    let lastMs = performance.now();
    let simTime = 0;

    const scheduleNext = () => {
      if (disposed) return;
      if (isSoftwareGl) {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(tick, 45);
          }
        };
        frameId = window.setTimeout(poll, 5);
      } else {
        frameId = window.requestAnimationFrame(tick);
      }
    };

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min(Math.max((now - lastMs) / 1000, 0.001), 0.05);
      lastMs = now;

      const altitude = Math.max(0.01, cameraZ - GLOBE_RADIUS);
      if (altitude > 1.25) {
        hasManuallyExploredClose = false;
      }

      // Dynamic camera.near interpolation (0.008 close -> 0.08 far, zero clipping / z-fighting)
      const nearT = clamp01(altitude / 0.35);
      const desiredNear = lerp(0.008, 0.08, nearT);
      if (Math.abs(desiredNear - lastNear) > 0.0005) {
        camera.near = desiredNear;
        camera.updateProjectionMatrix();
        lastNear = desiredNear;
      }

      // Check whether Dawn Island faces the camera
      _dawnWorldNormal.copy(_dawnNormal).applyQuaternion(globeGroup.quaternion);
      const dawnVisibleFront = _dawnWorldNormal.z > 0.35;

      // 3-tier distance LOD (zero React re-renders per frame)
      dawnHandle.lodFar.visible = true;
      dawnHandle.lodMid.visible = altitude < 1.35;
      dawnHandle.lodNear.visible = altitude < 0.45;

      // Smoothly fade cloud layer as camera dives down toward Dawn Island
      const cloudFade = smoothstep(0.18, 0.62, altitude);
      cloudMat.uniforms.uOpacity.value = cloudFade;
      cloudMesh.visible = cloudFade > 0.01;

      if (!pausedRef.current) {
        simTime += dt;
        planetMat.uniforms.uTime.value = simTime;

        const pauseAutoSpin = dawnVisibleFront && altitude < 1.1;

        if (!isDragging && pointers.size === 0) {
          const speed = Math.hypot(velYaw, velPitch);
          if (Math.abs(velYaw) > 0.002 || Math.abs(velPitch) > 0.002) {
            _qYaw.setFromAxisAngle(_axisY, velYaw * dt);
            _qPitch.setFromAxisAngle(_axisX, velPitch * dt);
            globeGroup.quaternion.premultiply(_qYaw).premultiply(_qPitch).normalize();
            const damp = Math.exp(-4.6 * dt);
            velYaw *= damp;
            velPitch *= damp;
          }

          if (pauseAutoSpin && !hasManuallyExploredClose && speed < 0.25) {
            // Smooth auto-focus centering Dawn Island with North pointing up
            const focusBlend = 1 - Math.exp(-3.2 * dt);
            globeGroup.quaternion.slerp(_qFocus, focusBlend).normalize();
          } else if (!pauseAutoSpin) {
            // Gentle continuous planet auto-spin blended cleanly as drag inertia settles
            const autoBlend = 1 - smoothstep(0.06, 0.48, speed);
            if (autoBlend > 0.001) {
              _qYaw.setFromAxisAngle(_axisY, 0.045 * autoBlend * dt);
              globeGroup.quaternion.premultiply(_qYaw).normalize();
            }
          }
        }

        cloudMesh.rotation.y += 0.052 * dt;
        moonMesh.rotation.y += 0.08 * dt;
        stars.rotation.y += 0.003 * dt;
        brightStars.rotation.y += 0.0045 * dt;
        brightStarMat.opacity = 0.78 + 0.18 * Math.sin(simTime * 1.9);

        // Animate Calm Belt Sea Kings (gentle bobbing, lateral sway, pulsing foam rings)
        for (let i = 0; i < seaKings.length; i++) {
          const sk = seaKings[i];
          const bob = Math.sin(simTime * 1.1 + sk.phase) * 0.006;
          sk.sprite.position.copy(sk.normal).multiplyScalar(sk.baseRadius + bob);
          sk.sprite.material.rotation = Math.sin(simTime * 0.6 + sk.phase) * 0.03;

          const wave = 0.5 + 0.5 * Math.sin(simTime * 1.8 + sk.phase);
          const rs = 0.85 + wave * 0.45;
          sk.ring.scale.set(rs, rs, 1);
          sk.ring.material.opacity = 0.58 * (1.0 - wave * 0.65);
        }
      }

      // Animate Dawn Island (foam pulse, river shimmer, windmills & moored rowboat)
      dawnHandle.update(simTime, dt, pausedRef.current);

      // Keep camera strictly perpendicular to the globe surface (zero oblique tilt or roll)
      camera.position.set(0, 0, cameraZ);
      camera.up.set(0, 1, 0);
      camera.lookAt(0, 0, 0);

      // Trigger one-shot transition into Dawn Island terrain at max zoom; unlock once zoomed back out
      if (altitude > 0.42 && enterLockedRef.current) {
        enterLockedRef.current = false;
      }
      if (
        !pausedRef.current &&
        dawnVisibleFront &&
        altitude <= GAMEPLAY_ENTER_ALTITUDE &&
        !enterLockedRef.current &&
        onEnterDawnTerrainRef.current
      ) {
        enterLockedRef.current = true;
        onEnterDawnTerrainRef.current();
      }

      renderer.render(scene, camera);

      // Update 4 macro sea labels directly via DOM refs (fade ALL sea labels cleanly below altitude 0.65)
      const seaLabelZoomFade = smoothstep(0.32, 0.65, altitude);
      for (let i = 0; i < SEA_LABELS.length; i++) {
        const el = labelRefs.current[i];
        if (!el) continue;
        if (seaLabelZoomFade < 0.01) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
          continue;
        }
        _labelWorldPos.copy(SEA_LABELS[i].localPos).applyQuaternion(globeGroup.quaternion);
        const nz = _labelWorldPos.z / LABEL_RADIUS;
        if (nz < 0.08) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
          continue;
        }
        const alpha = smoothstep(0.08, 0.38, nz) * seaLabelZoomFade;
        if (alpha < 0.01) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
          continue;
        }
        _labelProjPos.copy(_labelWorldPos).project(camera);
        if (_labelProjPos.z < -1 || _labelProjPos.z > 1) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
          continue;
        }
        const sx = (_labelProjPos.x * 0.5 + 0.5) * viewW;
        const sy = (-_labelProjPos.y * 0.5 + 0.5) * viewH;
        const onScreen = sx > -60 && sx < viewW + 60 && sy > -40 && sy < viewH + 40;
        if (!onScreen) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
          continue;
        }
        el.style.visibility = 'visible';
        el.style.opacity = alpha.toFixed(3);
        el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      }

      // Informational non-interactive "Isla Dawn" macro label (mid-range zoom only so global view stays clean under EAST BLUE)
      const macroEl = dawnMacroLabelRef.current;
      if (macroEl) {
        _labelWorldPos.copy(_dawnMacroAnchor).applyQuaternion(globeGroup.quaternion);
        const nz = _labelWorldPos.z / (GLOBE_RADIUS * 1.035);
        const closeFade = smoothstep(0.42, 0.62, altitude);
        const farFade = 1 - smoothstep(1.9, 2.55, altitude);
        const alpha = smoothstep(0.18, 0.45, nz) * closeFade * farFade;
        if (alpha < 0.01) {
          macroEl.style.opacity = '0';
          macroEl.style.visibility = 'hidden';
        } else {
          _labelProjPos.copy(_labelWorldPos).project(camera);
          if (_labelProjPos.z < -1 || _labelProjPos.z > 1) {
            macroEl.style.opacity = '0';
            macroEl.style.visibility = 'hidden';
          } else {
            const sx = (_labelProjPos.x * 0.5 + 0.5) * viewW;
            const sy = (-_labelProjPos.y * 0.5 + 0.5) * viewH;
            macroEl.style.visibility = 'visible';
            macroEl.style.opacity = alpha.toFixed(3);
            macroEl.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -140%)`;
          }
        }
      }

      // Informational non-interactive close-up zone labels (Goa Kingdom, Mt. Corvo, Villa Foosha)
      const zoneFade = (1 - smoothstep(0.28, 0.45, altitude)) * smoothstep(0.32, 0.58, _dawnWorldNormal.z);
      for (let i = 0; i < dawnHandle.labels.length; i++) {
        const el = dawnZoneLabelRefs.current[i];
        if (!el) continue;
        if (zoneFade < 0.01) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
          continue;
        }
        _labelWorldPos
          .copy(dawnHandle.labels[i].localPos)
          .applyQuaternion(dawnHandle.group.quaternion)
          .add(dawnHandle.group.position)
          .applyQuaternion(globeGroup.quaternion);
        _labelProjPos.copy(_labelWorldPos).project(camera);
        if (_labelProjPos.z < -1 || _labelProjPos.z > 1) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
          continue;
        }
        const sx = (_labelProjPos.x * 0.5 + 0.5) * viewW;
        const sy = (-_labelProjPos.y * 0.5 + 0.5) * viewH;
        const onScreen = sx > -40 && sx < viewW + 40 && sy > -30 && sy < viewH + 30;
        if (!onScreen) {
          el.style.opacity = '0';
          el.style.visibility = 'hidden';
          continue;
        }
        el.style.visibility = 'visible';
        el.style.opacity = zoneFade.toFixed(3);
        el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      }

      scheduleNext();
    };

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }
    tick();

    return () => {
      disposed = true;
      seaKingImg.onload = null;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
    };
  }, []);

  return (
    <div
      data-testid="globe-view"
      className="relative h-[100dvh] w-[100vw] overflow-hidden bg-[#050914] select-none touch-none"
    >
      <div ref={mountRef} className="absolute inset-0 h-full w-full" />

      <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
        {SEA_LABELS.map((sea, idx) => (
          <div
            key={sea.id}
            ref={(el) => {
              labelRefs.current[idx] = el;
            }}
            data-testid={`label-${sea.id}`}
            style={{ opacity: 0, visibility: 'hidden', willChange: 'transform, opacity' }}
            className="pointer-events-none absolute top-0 left-0 select-none rounded border border-[#E5C17B]/75 bg-[#0A1833]/78 px-2 py-0.5 text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.18em] whitespace-nowrap text-[#FFF8E7] shadow-sm [text-shadow:0_1px_2px_rgba(6,14,32,0.95),0_0_4px_rgba(6,14,32,0.85)]"
          >
            {sea.label}
          </div>
        ))}

        {/* Informational macro label for Isla Dawn (pure text, pointer-events-none) */}
        <div
          ref={dawnMacroLabelRef}
          data-testid="label-isla-dawn"
          style={{ opacity: 0, visibility: 'hidden', willChange: 'transform, opacity' }}
          className="pointer-events-none absolute top-0 left-0 select-none rounded border border-[#E5C17B]/70 bg-[#0A1833]/72 px-2 py-0.5 text-[9px] sm:text-[10px] font-bold uppercase tracking-[0.14em] whitespace-nowrap text-[#FFF8E7] shadow-sm [text-shadow:0_1px_2px_rgba(6,14,32,0.95)]"
        >
          Isla Dawn
        </div>

        {/* Informational close-up zone labels (pure text, pointer-events-none) */}
        {[
          { id: 'goa_kingdom', label: 'Goa Kingdom' },
          { id: 'mt_corvo', label: 'Mt. Corvo' },
          { id: 'foosha_village', label: 'Villa Foosha' },
        ].map((zone, idx) => (
          <div
            key={zone.id}
            ref={(el) => {
              dawnZoneLabelRefs.current[idx] = el;
            }}
            data-testid={`dawn-zone-${zone.id}`}
            style={{ opacity: 0, visibility: 'hidden', willChange: 'transform, opacity' }}
            className="pointer-events-none absolute top-0 left-0 select-none rounded border border-[#E5C17B]/80 bg-[#0A1833]/80 px-2 py-0.5 text-[9px] sm:text-[10px] font-bold uppercase tracking-[0.15em] whitespace-nowrap text-[#FFF8E7] shadow-sm [text-shadow:0_1px_2px_rgba(6,14,32,0.95)]"
          >
            {zone.label}
          </div>
        ))}
      </div>

      <div className="pointer-events-none fixed inset-0 z-20 flex items-start justify-end p-2.5 sm:p-3 [padding-top:max(0.6rem,env(safe-area-inset-top))] [padding-right:max(0.75rem,env(safe-area-inset-right))]">
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onPauseToggle}
          aria-label={isPaused ? 'Reanudar juego' : 'Pausar juego'}
          data-testid="btn-pause"
          className="pointer-events-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 text-slate-100 shadow-sm transition active:scale-95"
          style={{ backgroundColor: 'rgba(10, 18, 36, 0.72)' }}
        >
          {isPaused ? (
            <Play className="h-4 w-4 fill-current" />
          ) : (
            <Pause className="h-4 w-4 fill-current" />
          )}
        </button>
      </div>
    </div>
  );
};
