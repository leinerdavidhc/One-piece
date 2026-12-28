/**
 * Lightweight 24-hour anime day/night cycle model (pure TS, zero GC inside tick).
 * 6 phases matching exact requested time windows:
 *   05:30–07:00 AMANECER  (preset 06:15)
 *   07:00–11:30 MAÑANA    (preset 09:30)
 *   11:30–16:30 DÍA       (preset 13:30)
 *   16:30–18:30 ATARDECER (preset 17:30)
 *   18:30–03:30 NOCHE     (preset 22:00)
 *   03:30–05:30 MADRUGADA (preset 04:30)
 */

export type DayPhaseId = 'dawn' | 'morning' | 'day' | 'sunset' | 'night' | 'predawn';

export interface DayPhaseDefinition {
  readonly id: DayPhaseId;
  readonly label: string;
  readonly shortLabel: string;
  readonly presetHour: number;
  readonly timeLabel: string;
}

export const DAY_PHASES: ReadonlyArray<DayPhaseDefinition> = [
  { id: 'dawn', label: 'AMANECER', shortLabel: 'Amanecer', presetHour: 6.25, timeLabel: '06:15' },
  { id: 'morning', label: 'MAÑANA', shortLabel: 'Mañana', presetHour: 9.5, timeLabel: '09:30' },
  { id: 'day', label: 'DÍA', shortLabel: 'Día', presetHour: 13.5, timeLabel: '13:30' },
  { id: 'sunset', label: 'ATARDECER', shortLabel: 'Atardecer', presetHour: 17.5, timeLabel: '17:30' },
  { id: 'night', label: 'NOCHE', shortLabel: 'Noche', presetHour: 22.0, timeLabel: '22:00' },
  { id: 'predawn', label: 'MADRUGADA', shortLabel: 'Madrugada', presetHour: 4.5, timeLabel: '04:30' },
];

/** Default initial hour matches the radiant DÍA framing (~36° elev, -128° azimuth). */
export const DEFAULT_DAY_HOUR = 13.5;

/** Calm cycle rate: 1 full 24h cycle every 5 minutes (24 / 300 h/s). */
export const DEFAULT_DAY_HOURS_PER_SEC = 24 / 300;

export interface RgbLinear {
  r: number;
  g: number;
  b: number;
}

export interface Vec3Plain {
  x: number;
  y: number;
  z: number;
}

export interface DayNightState {
  hour: number;
  phaseIndex: number;
  phaseId: DayPhaseId;
  phaseLabel: string;
  sunDir: Vec3Plain;
  moonDir: Vec3Plain;
  /** Active shadow-casting key light direction (Sun by day, Moon by night). */
  keyLightDir: Vec3Plain;
  sunColor: RgbLinear;
  sunIntensity: number;
  sunVisualAlpha: number;
  moonFactor: number;
  keyLightColor: RgbLinear;
  keyLightIntensity: number;
  hemiSky: RgbLinear;
  hemiGround: RgbLinear;
  hemiIntensity: number;
  rimColor: RgbLinear;
  rimIntensity: number;
  skyZenith: RgbLinear;
  skyMid: RgbLinear;
  skyHorizon: RgbLinear;
  hazeHorizon: RgbLinear;
  inscatterColor: RgbLinear;
  cloudLit: RgbLinear;
  cloudMid: RgbLinear;
  cloudShade: RgbLinear;
  waterTurquoise: RgbLinear;
  waterMid: RgbLinear;
  waterDeep: RgbLinear;
  exposure: number;
  mannequinEmissive: number;
}

interface PaletteKeyframe {
  readonly hour: number;
  readonly sunElevDeg: number;
  readonly sunAzimDeg: number;
  readonly sunColor: number;
  readonly sunIntensity: number;
  readonly keyLightColor: number;
  readonly keyLightIntensity: number;
  readonly hemiSky: number;
  readonly hemiGround: number;
  readonly hemiIntensity: number;
  readonly rimColor: number;
  readonly rimIntensity: number;
  readonly skyZenith: number;
  readonly skyMid: number;
  readonly skyHorizon: number;
  readonly hazeHorizon: number;
  readonly inscatterColor: number;
  readonly cloudLit: number;
  readonly cloudMid: number;
  readonly cloudShade: number;
  readonly waterTurquoise: number;
  readonly waterMid: number;
  readonly waterDeep: number;
  readonly exposure: number;
  readonly mannequinEmissive: number;
  readonly moonFactor: number;
}

const KEYFRAMES: ReadonlyArray<PaletteKeyframe> = [
  {
    // 00:00 — Deep readable silver-blue anime night (never pitch black)
    hour: 0.0,
    sunElevDeg: -42,
    sunAzimDeg: 52,
    sunColor: 0x7ea6e8,
    sunIntensity: 0.0,
    keyLightColor: 0xa6c8ff,
    keyLightIntensity: 1.05,
    hemiSky: 0x4b6ea8,
    hemiGround: 0x26324d,
    hemiIntensity: 0.72,
    rimColor: 0x7daeff,
    rimIntensity: 0.55,
    skyZenith: 0x0b1636,
    skyMid: 0x162958,
    skyHorizon: 0x2c467a,
    hazeHorizon: 0x2a4270,
    inscatterColor: 0x4f74b5,
    cloudLit: 0x7f97c4,
    cloudMid: 0x4b628f,
    cloudShade: 0x263657,
    waterTurquoise: 0x1a5678,
    waterMid: 0x133863,
    waterDeep: 0x0b1f40,
    exposure: 0.94,
    mannequinEmissive: 0.10,
    moonFactor: 1.0,
  },
  {
    // 04:30 — MADRUGADA (indigo-periwinkle twilight waking toward dawn)
    hour: 4.5,
    sunElevDeg: -12,
    sunAzimDeg: -168,
    sunColor: 0xaab8f0,
    sunIntensity: 0.12,
    keyLightColor: 0x9ab8f2,
    keyLightIntensity: 0.95,
    hemiSky: 0x5d78b5,
    hemiGround: 0x2d3550,
    hemiIntensity: 0.74,
    rimColor: 0x92b4f2,
    rimIntensity: 0.58,
    skyZenith: 0x172554,
    skyMid: 0x2f4482,
    skyHorizon: 0x6f7cb5,
    hazeHorizon: 0x5d6ea3,
    inscatterColor: 0x9e8ec2,
    cloudLit: 0xb2b8de,
    cloudMid: 0x6f7ba8,
    cloudShade: 0x3b4870,
    waterTurquoise: 0x266587,
    waterMid: 0x1b4270,
    waterDeep: 0x10284d,
    exposure: 0.96,
    mannequinEmissive: 0.14,
    moonFactor: 0.65,
  },
  {
    // 06:15 — AMANECER (golden-peach sunrise)
    hour: 6.25,
    sunElevDeg: 11,
    sunAzimDeg: -156,
    sunColor: 0xffcfa0,
    sunIntensity: 0.98,
    keyLightColor: 0xffc88f,
    keyLightIntensity: 2.05,
    hemiSky: 0xffd7c2,
    hemiGround: 0x6f6858,
    hemiIntensity: 0.92,
    rimColor: 0xffdfb8,
    rimIntensity: 0.78,
    skyZenith: 0x2e5fb3,
    skyMid: 0x7aa6e0,
    skyHorizon: 0xffcfa8,
    hazeHorizon: 0xf7caa3,
    inscatterColor: 0xffb37d,
    cloudLit: 0xfff0d9,
    cloudMid: 0xf0c7b4,
    cloudShade: 0x8f8eb8,
    waterTurquoise: 0x35b3b0,
    waterMid: 0x2679ab,
    waterDeep: 0x164475,
    exposure: 1.03,
    mannequinEmissive: 0.19,
    moonFactor: 0.08,
  },
  {
    // 09:30 — MAÑANA (crisp bright morning sky)
    hour: 9.5,
    sunElevDeg: 28,
    sunAzimDeg: -140,
    sunColor: 0xfff3d6,
    sunIntensity: 1.12,
    keyLightColor: 0xfff0cc,
    keyLightIntensity: 2.45,
    hemiSky: 0x9bd2ff,
    hemiGround: 0x6a8052,
    hemiIntensity: 1.0,
    rimColor: 0xc9e5ff,
    rimIntensity: 0.82,
    skyZenith: 0x1d68d8,
    skyMid: 0x5ab2fa,
    skyHorizon: 0xcceeff,
    hazeHorizon: 0xc5e8ff,
    inscatterColor: 0xffe8bd,
    cloudLit: 0xfffdf5,
    cloudMid: 0xdff2ff,
    cloudShade: 0xa2c0e6,
    waterTurquoise: 0x1fd0c4,
    waterMid: 0x1680d4,
    waterDeep: 0x0b4899,
    exposure: 1.07,
    mannequinEmissive: 0.26,
    moonFactor: 0.0,
  },
  {
    // 13:30 — DÍA (canonical radiant daytime matching verified framing)
    hour: 13.5,
    sunElevDeg: 36,
    sunAzimDeg: -128,
    sunColor: 0xfff4da,
    sunIntensity: 1.15,
    keyLightColor: 0xfff3d6,
    keyLightIntensity: 2.55,
    hemiSky: 0x9ed4ff,
    hemiGround: 0x6e8554,
    hemiIntensity: 1.02,
    rimColor: 0xc2e2ff,
    rimIntensity: 0.85,
    skyZenith: 0x1e66d4,
    skyMid: 0x59aef9,
    skyHorizon: 0xc8ebff,
    hazeHorizon: 0xc8ebff,
    inscatterColor: 0xffe6b8,
    cloudLit: 0xfffdf5,
    cloudMid: 0xddf1ff,
    cloudShade: 0xa2c1e8,
    waterTurquoise: 0x1ed4c8,
    waterMid: 0x137fd6,
    waterDeep: 0x0b4594,
    exposure: 1.08,
    mannequinEmissive: 0.29,
    moonFactor: 0.0,
  },
  {
    // 17:30 — ATARDECER (warm amber-coral sunset)
    hour: 17.5,
    sunElevDeg: 10,
    sunAzimDeg: -92,
    sunColor: 0xffb36b,
    sunIntensity: 1.08,
    keyLightColor: 0xffae66,
    keyLightIntensity: 2.15,
    hemiSky: 0xe6989b,
    hemiGround: 0x5c4c47,
    hemiIntensity: 0.88,
    rimColor: 0xffc696,
    rimIntensity: 0.88,
    skyZenith: 0x2f3b85,
    skyMid: 0xb56d8c,
    skyHorizon: 0xffad6e,
    hazeHorizon: 0xf7aa72,
    inscatterColor: 0xff9452,
    cloudLit: 0xffd7a6,
    cloudMid: 0xe88e88,
    cloudShade: 0x715a85,
    waterTurquoise: 0x2d8d9e,
    waterMid: 0x25568f,
    waterDeep: 0x142c5c,
    exposure: 1.02,
    mannequinEmissive: 0.18,
    moonFactor: 0.12,
  },
  {
    // 19:30 — Early NOCHE dusk transition into silver-blue moon
    hour: 19.5,
    sunElevDeg: -16,
    sunAzimDeg: -68,
    sunColor: 0x8ea0db,
    sunIntensity: 0.05,
    keyLightColor: 0xa2c2ff,
    keyLightIntensity: 1.05,
    hemiSky: 0x4b6ca6,
    hemiGround: 0x28334e,
    hemiIntensity: 0.72,
    rimColor: 0x7daeff,
    rimIntensity: 0.56,
    skyZenith: 0x101c42,
    skyMid: 0x1e3266,
    skyHorizon: 0x3f548c,
    hazeHorizon: 0x344a7d,
    inscatterColor: 0x6176b0,
    cloudLit: 0x8ba0cc,
    cloudMid: 0x51648f,
    cloudShade: 0x283759,
    waterTurquoise: 0x1d5a7d,
    waterMid: 0x153a66,
    waterDeep: 0x0c2142,
    exposure: 0.94,
    mannequinEmissive: 0.11,
    moonFactor: 0.88,
  },
  {
    // 22:00 — Peak readable NOCHE (silver moonlit night)
    hour: 22.0,
    sunElevDeg: -38,
    sunAzimDeg: 52,
    sunColor: 0x8ab2f0,
    sunIntensity: 0.0,
    keyLightColor: 0xa6c8ff,
    keyLightIntensity: 1.08,
    hemiSky: 0x4d72ad,
    hemiGround: 0x273452,
    hemiIntensity: 0.74,
    rimColor: 0x82b2ff,
    rimIntensity: 0.58,
    skyZenith: 0x0b1636,
    skyMid: 0x162a59,
    skyHorizon: 0x2f4b80,
    hazeHorizon: 0x2c4575,
    inscatterColor: 0x5278ba,
    cloudLit: 0x87a0cf,
    cloudMid: 0x4f6794,
    cloudShade: 0x273759,
    waterTurquoise: 0x1b597c,
    waterMid: 0x143a66,
    waterDeep: 0x0c2042,
    exposure: 0.95,
    mannequinEmissive: 0.10,
    moonFactor: 1.0,
  },
];

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function lerpHexToLinear(hexA: number, hexB: number, t: number, out: RgbLinear): void {
  const ar = srgbToLinear(((hexA >> 16) & 255) / 255);
  const ag = srgbToLinear(((hexA >> 8) & 255) / 255);
  const ab = srgbToLinear((hexA & 255) / 255);
  const br = srgbToLinear(((hexB >> 16) & 255) / 255);
  const bg = srgbToLinear(((hexB >> 8) & 255) / 255);
  const bb = srgbToLinear((hexB & 255) / 255);
  out.r = ar + (br - ar) * t;
  out.g = ag + (bg - ag) * t;
  out.b = ab + (bb - ab) * t;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smooth01(t: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  return x * x * (3 - 2 * x);
}

export function normalizeHour24(hour: number): number {
  const m = hour % 24;
  return m < 0 ? m + 24 : m;
}

/** Returns exact phase index (0..5) matching requested 24-hour ranges. */
export function getDayPhaseIndex(hour24: number): number {
  const h = normalizeHour24(hour24);
  if (h >= 5.5 && h < 7.0) return 0; // AMANECER
  if (h >= 7.0 && h < 11.5) return 1; // MAÑANA
  if (h >= 11.5 && h < 16.5) return 2; // DÍA
  if (h >= 16.5 && h < 18.5) return 3; // ATARDECER
  if (h >= 3.5 && h < 5.5) return 5; // MADRUGADA
  return 4; // NOCHE (18:30–03:30)
}

export function createDayNightState(initialHour = DEFAULT_DAY_HOUR): DayNightState {
  const zero = (): RgbLinear => ({ r: 1, g: 1, b: 1 });
  const state: DayNightState = {
    hour: normalizeHour24(initialHour),
    phaseIndex: 2,
    phaseId: 'day',
    phaseLabel: 'DÍA',
    sunDir: { x: 0, y: 1, z: 0 },
    moonDir: { x: 0, y: 1, z: 0 },
    keyLightDir: { x: 0, y: 1, z: 0 },
    sunColor: zero(),
    sunIntensity: 1.15,
    sunVisualAlpha: 1.0,
    moonFactor: 0.0,
    keyLightColor: zero(),
    keyLightIntensity: 2.55,
    hemiSky: zero(),
    hemiGround: zero(),
    hemiIntensity: 1.02,
    rimColor: zero(),
    rimIntensity: 0.85,
    skyZenith: zero(),
    skyMid: zero(),
    skyHorizon: zero(),
    hazeHorizon: zero(),
    inscatterColor: zero(),
    cloudLit: zero(),
    cloudMid: zero(),
    cloudShade: zero(),
    waterTurquoise: zero(),
    waterMid: zero(),
    waterDeep: zero(),
    exposure: 1.08,
    mannequinEmissive: 0.29,
  };
  evaluateDayNightCycle(initialHour, state);
  return state;
}

/** Smoothly writes the full interpolated lighting/atmosphere state into `out` (zero GC). */
export function evaluateDayNightCycle(hourRaw: number, out: DayNightState): DayNightState {
  const h = normalizeHour24(hourRaw);
  out.hour = h;

  const pIdx = getDayPhaseIndex(h);
  const phase = DAY_PHASES[pIdx];
  out.phaseIndex = pIdx;
  out.phaseId = phase.id;
  out.phaseLabel = phase.label;

  // Locate surrounding keyframes across midnight wrap-around
  let a = KEYFRAMES[KEYFRAMES.length - 1];
  let b = KEYFRAMES[0];
  let span = 24 - a.hour + b.hour;
  let dist = h >= a.hour ? h - a.hour : 24 - a.hour + h;

  for (let i = 0; i < KEYFRAMES.length - 1; i++) {
    const k0 = KEYFRAMES[i];
    const k1 = KEYFRAMES[i + 1];
    if (h >= k0.hour && h <= k1.hour) {
      a = k0;
      b = k1;
      span = k1.hour - k0.hour;
      dist = h - k0.hour;
      break;
    }
  }

  const t = span > 1e-4 ? smooth01(dist / span) : 0;

  // Interpolate solar arc (shortest angular delta for smooth azimuth sweep)
  let dAz = b.sunAzimDeg - a.sunAzimDeg;
  if (dAz > 180) dAz -= 360;
  if (dAz < -180) dAz += 360;
  const sunElevRad = (lerp(a.sunElevDeg, b.sunElevDeg, t) * Math.PI) / 180;
  const sunAzimRad = ((a.sunAzimDeg + dAz * t) * Math.PI) / 180;

  const cosE = Math.cos(sunElevRad);
  out.sunDir.x = cosE * Math.sin(sunAzimRad);
  out.sunDir.y = Math.sin(sunElevRad);
  out.sunDir.z = cosE * Math.cos(sunAzimRad);

  // Serene high silver moon opposite the solar azimuth so night scenes stay richly lit
  const moonElevDeg = 18 + 26 * Math.max(0, Math.sin(((h >= 18 ? h - 18 : h + 6) / 12) * Math.PI));
  const moonElevRad = (moonElevDeg * Math.PI) / 180;
  const moonAzimRad = sunAzimRad + Math.PI;
  const cosME = Math.cos(moonElevRad);
  out.moonDir.x = cosME * Math.sin(moonAzimRad);
  out.moonDir.y = Math.sin(moonElevRad);
  out.moonDir.z = cosME * Math.cos(moonAzimRad);

  // Keep DirectionalLight above the horizon smoothly (use Sun during day, Moon during night)
  const useMoon = out.sunDir.y < 0.04;
  if (useMoon) {
    out.keyLightDir.x = out.moonDir.x;
    out.keyLightDir.y = Math.max(0.28, out.moonDir.y);
    out.keyLightDir.z = out.moonDir.z;
    const len = Math.hypot(out.keyLightDir.x, out.keyLightDir.y, out.keyLightDir.z) || 1;
    out.keyLightDir.x /= len;
    out.keyLightDir.y /= len;
    out.keyLightDir.z /= len;
  } else {
    out.keyLightDir.x = out.sunDir.x;
    out.keyLightDir.y = Math.max(0.18, out.sunDir.y);
    out.keyLightDir.z = out.sunDir.z;
    const len = Math.hypot(out.keyLightDir.x, out.keyLightDir.y, out.keyLightDir.z) || 1;
    out.keyLightDir.x /= len;
    out.keyLightDir.y /= len;
    out.keyLightDir.z /= len;
  }

  lerpHexToLinear(a.sunColor, b.sunColor, t, out.sunColor);
  out.sunIntensity = lerp(a.sunIntensity, b.sunIntensity, t);
  out.sunVisualAlpha = smooth01((out.sunDir.y + 0.02) / 0.16) * (out.sunIntensity / 1.15);
  out.moonFactor = lerp(a.moonFactor, b.moonFactor, t);

  lerpHexToLinear(a.keyLightColor, b.keyLightColor, t, out.keyLightColor);
  out.keyLightIntensity = lerp(a.keyLightIntensity, b.keyLightIntensity, t);

  lerpHexToLinear(a.hemiSky, b.hemiSky, t, out.hemiSky);
  lerpHexToLinear(a.hemiGround, b.hemiGround, t, out.hemiGround);
  out.hemiIntensity = lerp(a.hemiIntensity, b.hemiIntensity, t);

  lerpHexToLinear(a.rimColor, b.rimColor, t, out.rimColor);
  out.rimIntensity = lerp(a.rimIntensity, b.rimIntensity, t);

  lerpHexToLinear(a.skyZenith, b.skyZenith, t, out.skyZenith);
  lerpHexToLinear(a.skyMid, b.skyMid, t, out.skyMid);
  lerpHexToLinear(a.skyHorizon, b.skyHorizon, t, out.skyHorizon);
  lerpHexToLinear(a.hazeHorizon, b.hazeHorizon, t, out.hazeHorizon);
  lerpHexToLinear(a.inscatterColor, b.inscatterColor, t, out.inscatterColor);

  lerpHexToLinear(a.cloudLit, b.cloudLit, t, out.cloudLit);
  lerpHexToLinear(a.cloudMid, b.cloudMid, t, out.cloudMid);
  lerpHexToLinear(a.cloudShade, b.cloudShade, t, out.cloudShade);

  lerpHexToLinear(a.waterTurquoise, b.waterTurquoise, t, out.waterTurquoise);
  lerpHexToLinear(a.waterMid, b.waterMid, t, out.waterMid);
  lerpHexToLinear(a.waterDeep, b.waterDeep, t, out.waterDeep);

  out.exposure = lerp(a.exposure, b.exposure, t);
  out.mannequinEmissive = lerp(a.mannequinEmissive, b.mannequinEmissive, t);

  return out;
}
