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
  shadowTint: RgbLinear;
  cloudLit: RgbLinear;
  cloudMid: RgbLinear;
  cloudShade: RgbLinear;
  cloudRim: RgbLinear;
  waterTurquoise: RgbLinear;
  waterMid: RgbLinear;
  waterDeep: RgbLinear;
  waterHorizonTint: RgbLinear;
  waterGlintColor: RgbLinear;
  exposure: number;
  mannequinEmissive: number;
  mannequinEmissiveColor: RgbLinear;
  bloomThreshold: number;
  bloomStrength: number;
  bloomRadius: number;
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
  readonly shadowTint: number;
  readonly cloudLit: number;
  readonly cloudMid: number;
  readonly cloudShade: number;
  readonly cloudRim: number;
  readonly waterTurquoise: number;
  readonly waterMid: number;
  readonly waterDeep: number;
  readonly waterHorizonTint: number;
  readonly waterGlintColor: number;
  readonly exposure: number;
  readonly mannequinEmissive: number;
  readonly mannequinEmissiveColor: number;
  readonly bloomThreshold: number;
  readonly bloomStrength: number;
  readonly bloomRadius: number;
  readonly moonFactor: number;
}

const KEYFRAMES: ReadonlyArray<PaletteKeyframe> = [
  {
    // 00:00 — NOCHE wrap anchor (exact sapphire night matching 22:00 for seamless 23:59 -> 00:00 loop)
    hour: 0.0,
    sunElevDeg: -42,
    sunAzimDeg: 52,
    sunColor: 0x9ecaff,
    sunIntensity: 0.0,
    keyLightColor: 0xcbe5ff,
    keyLightIntensity: 1.30,
    hemiSky: 0x3e73c4,
    hemiGround: 0x163052,
    hemiIntensity: 0.85,
    rimColor: 0x7cbaff,
    rimIntensity: 0.64,
    skyZenith: 0x081648,
    skyMid: 0x143686,
    skyHorizon: 0x2a64b0,
    hazeHorizon: 0x1e4380,
    inscatterColor: 0x6cb6ff,
    shadowTint: 0x173268,
    cloudLit: 0x89c2fa,
    cloudMid: 0x31589e,
    cloudShade: 0x102454,
    cloudRim: 0xcbe8ff,
    waterTurquoise: 0x185f87,
    waterMid: 0x0f3769,
    waterDeep: 0x071d44,
    waterHorizonTint: 0x27579b,
    waterGlintColor: 0xdcf0ff,
    exposure: 1.05,
    mannequinEmissive: 0.045,
    mannequinEmissiveColor: 0x8fb8ee,
    bloomThreshold: 0.88,
    bloomStrength: 0.26,
    bloomRadius: 0.52,
    moonFactor: 1.0,
  },
  {
    // 04:30 — MADRUGADA (serene deep indigo pre-dawn)
    hour: 4.5,
    sunElevDeg: -14,
    sunAzimDeg: -172,
    sunColor: 0xaabef5,
    sunIntensity: 0.06,
    keyLightColor: 0xb2cef4,
    keyLightIntensity: 1.02,
    hemiSky: 0x3963aa,
    hemiGround: 0x152a47,
    hemiIntensity: 0.78,
    rimColor: 0x84abea,
    rimIntensity: 0.58,
    skyZenith: 0x09153d,
    skyMid: 0x17316e,
    skyHorizon: 0x2e4e8b,
    hazeHorizon: 0x243f73,
    inscatterColor: 0x8aa5e6,
    shadowTint: 0x172d5c,
    cloudLit: 0x7b9ed4,
    cloudMid: 0x2e467e,
    cloudShade: 0x122048,
    cloudRim: 0xc4d9fa,
    waterTurquoise: 0x1a557d,
    waterMid: 0x103262,
    waterDeep: 0x081c40,
    waterHorizonTint: 0x28457a,
    waterGlintColor: 0xc9e0fa,
    exposure: 1.02,
    mannequinEmissive: 0.055,
    mannequinEmissiveColor: 0x9ab9eb,
    bloomThreshold: 0.89,
    bloomStrength: 0.24,
    bloomRadius: 0.50,
    moonFactor: 0.78,
  },
  {
    // 05:10 — Pre-alba bridge stop (anti-grey lavender blush #8D78B2 in east before AMANECER)
    hour: 5.17,
    sunElevDeg: -4,
    sunAzimDeg: -164,
    sunColor: 0xe6b5d4,
    sunIntensity: 0.30,
    keyLightColor: 0xcab6eb,
    keyLightIntensity: 1.32,
    hemiSky: 0x586db5,
    hemiGround: 0x2b395c,
    hemiIntensity: 0.84,
    rimColor: 0xc4b0eb,
    rimIntensity: 0.65,
    skyZenith: 0x11225e,
    skyMid: 0x3a4d94,
    skyHorizon: 0x8d78b2,
    hazeHorizon: 0x675f99,
    inscatterColor: 0xd9a8cf,
    shadowTint: 0x2c396e,
    cloudLit: 0xccb8e3,
    cloudMid: 0x70679c,
    cloudShade: 0x293261,
    cloudRim: 0xedd6f5,
    waterTurquoise: 0x24628c,
    waterMid: 0x183d6e,
    waterDeep: 0x0e234d,
    waterHorizonTint: 0x7668a1,
    waterGlintColor: 0xe3d1f0,
    exposure: 1.04,
    mannequinEmissive: 0.07,
    mannequinEmissiveColor: 0xcbbde8,
    bloomThreshold: 0.91,
    bloomStrength: 0.26,
    bloomRadius: 0.50,
    moonFactor: 0.34,
  },
  {
    // 06:15 — AMANECER (fresh golden-peach horizon + lavender-blue shadow)
    hour: 6.25,
    sunElevDeg: 11,
    sunAzimDeg: -156,
    sunColor: 0xffd699,
    sunIntensity: 1.08,
    keyLightColor: 0xffd699,
    keyLightIntensity: 2.50,
    hemiSky: 0x8cb8f5,
    hemiGround: 0x5ea156,
    hemiIntensity: 0.98,
    rimColor: 0xffe4bd,
    rimIntensity: 0.78,
    skyZenith: 0x2f58b4,
    skyMid: 0x74b0ec,
    skyHorizon: 0xffd190,
    hazeHorizon: 0xebc3a4,
    inscatterColor: 0xffe4b0,
    shadowTint: 0x496baa,
    cloudLit: 0xffebcc,
    cloudMid: 0xe6c4da,
    cloudShade: 0x6b78b5,
    cloudRim: 0xfff6df,
    waterTurquoise: 0x25b8b8,
    waterMid: 0x1676b0,
    waterDeep: 0x0e3f7a,
    waterHorizonTint: 0xf0c4a0,
    waterGlintColor: 0xffe2a0,
    exposure: 1.06,
    mannequinEmissive: 0.10,
    mannequinEmissiveColor: 0xffe9cc,
    bloomThreshold: 0.92,
    bloomStrength: 0.27,
    bloomRadius: 0.50,
    moonFactor: 0.04,
  },
  {
    // 09:30 — MAÑANA (clean cobalt sky blue + vibrant solar water path)
    hour: 9.5,
    sunElevDeg: 28,
    sunAzimDeg: -140,
    sunColor: 0xfff3cf,
    sunIntensity: 1.22,
    keyLightColor: 0xfff3cf,
    keyLightIntensity: 2.88,
    hemiSky: 0x7bc8ff,
    hemiGround: 0x73bc4e,
    hemiIntensity: 1.04,
    rimColor: 0xbee6ff,
    rimIntensity: 0.82,
    skyZenith: 0x1466e8,
    skyMid: 0x4cb1ff,
    skyHorizon: 0xd6f3ff,
    hazeHorizon: 0xa6dcff,
    inscatterColor: 0xfff5d1,
    shadowTint: 0x3d7fbf,
    cloudLit: 0xffffff,
    cloudMid: 0xdfeeff,
    cloudShade: 0x7faee3,
    cloudRim: 0xfffbe6,
    waterTurquoise: 0x2dc2c9,
    waterMid: 0x136ba6,
    waterDeep: 0x0d4b8a,
    waterHorizonTint: 0x8ed0ff,
    waterGlintColor: 0xfff6cf,
    exposure: 1.09,
    mannequinEmissive: 0.13,
    mannequinEmissiveColor: 0xeff7ff,
    bloomThreshold: 0.94,
    bloomStrength: 0.20,
    bloomRadius: 0.48,
    moonFactor: 0.0,
  },
  {
    // 13:30 — DÍA (deep cobalt midday + rich turquoise shadows, zero beige wash)
    hour: 13.5,
    sunElevDeg: 36,
    sunAzimDeg: -128,
    sunColor: 0xfff7df,
    sunIntensity: 1.28,
    keyLightColor: 0xfff7df,
    keyLightIntensity: 3.32,
    hemiSky: 0x6ec1ff,
    hemiGround: 0x70ba4c,
    hemiIntensity: 1.04,
    rimColor: 0xb2e3ff,
    rimIntensity: 0.86,
    skyZenith: 0x0d56de,
    skyMid: 0x329eff,
    skyHorizon: 0xccf1ff,
    hazeHorizon: 0x8ecdfd,
    inscatterColor: 0xd2f2ff,
    shadowTint: 0x3173ae,
    cloudLit: 0xffffff,
    cloudMid: 0xdceeff,
    cloudShade: 0x7aaae0,
    cloudRim: 0xfffdf0,
    waterTurquoise: 0x33c2c9,
    waterMid: 0x1369a4,
    waterDeep: 0x0e4d88,
    waterHorizonTint: 0x7ec6fa,
    waterGlintColor: 0xffffff,
    exposure: 1.11,
    mannequinEmissive: 0.14,
    mannequinEmissiveColor: 0xf2f8ff,
    bloomThreshold: 0.95,
    bloomStrength: 0.20,
    bloomRadius: 0.48,
    moonFactor: 0.0,
  },
  {
    // 16:15 — Hora dorada bridge stop (zenith still vivid blue #246AD6 + horizon #F8DDA8)
    hour: 16.25,
    sunElevDeg: 21,
    sunAzimDeg: -108,
    sunColor: 0xffe1a3,
    sunIntensity: 1.20,
    keyLightColor: 0xffe1a3,
    keyLightIntensity: 2.95,
    hemiSky: 0x77b4f5,
    hemiGround: 0x6ca847,
    hemiIntensity: 0.98,
    rimColor: 0xffe6b8,
    rimIntensity: 0.84,
    skyZenith: 0x246ad6,
    skyMid: 0x64adef,
    skyHorizon: 0xf8dda8,
    hazeHorizon: 0xe3d1ae,
    inscatterColor: 0xffe8b0,
    shadowTint: 0x3e65a3,
    cloudLit: 0xfff4d6,
    cloudMid: 0xe2ddf0,
    cloudShade: 0x6889c7,
    cloudRim: 0xfff6d1,
    waterTurquoise: 0x28b8bc,
    waterMid: 0x1465a3,
    waterDeep: 0x0c3c7d,
    waterHorizonTint: 0xe6cfa8,
    waterGlintColor: 0xffeab8,
    exposure: 1.09,
    mannequinEmissive: 0.12,
    mannequinEmissiveColor: 0xfff2dc,
    bloomThreshold: 0.94,
    bloomStrength: 0.24,
    bloomRadius: 0.49,
    moonFactor: 0.0,
  },
  {
    // 17:30 — ATARDECER (burning amber vs deep violet-indigo shadows)
    hour: 17.5,
    sunElevDeg: 10,
    sunAzimDeg: -92,
    sunColor: 0xffb566,
    sunIntensity: 1.14,
    keyLightColor: 0xffb566,
    keyLightIntensity: 2.72,
    hemiSky: 0x8575c2,
    hemiGround: 0x645946,
    hemiIntensity: 0.91,
    rimColor: 0xffcc8f,
    rimIntensity: 0.84,
    skyZenith: 0x2e398a,
    skyMid: 0xd87268,
    skyHorizon: 0xff9134,
    hazeHorizon: 0xea9d6e,
    inscatterColor: 0xffcd78,
    shadowTint: 0x3e3a7a,
    cloudLit: 0xffd682,
    cloudMid: 0xe68b78,
    cloudShade: 0x4f4785,
    cloudRim: 0xffecab,
    waterTurquoise: 0x26899d,
    waterMid: 0x174b8a,
    waterDeep: 0x0d2558,
    waterHorizonTint: 0xf2955a,
    waterGlintColor: 0xffd078,
    exposure: 1.08,
    mannequinEmissive: 0.10,
    mannequinEmissiveColor: 0xffdfc2,
    bloomThreshold: 0.92,
    bloomStrength: 0.28,
    bloomRadius: 0.52,
    moonFactor: 0.08,
  },
  {
    // 19:00 — Crepúsculo / Hora magenta bridge stop (zenith #1A266A, mid mauve #6E4E8F)
    hour: 19.0,
    sunElevDeg: -8,
    sunAzimDeg: -74,
    sunColor: 0xeb9aa3,
    sunIntensity: 0.24,
    keyLightColor: 0xc2b2f5,
    keyLightIntensity: 1.44,
    hemiSky: 0x5659a8,
    hemiGround: 0x232a52,
    hemiIntensity: 0.84,
    rimColor: 0xb0a6eb,
    rimIntensity: 0.68,
    skyZenith: 0x1a266a,
    skyMid: 0x6e4e8f,
    skyHorizon: 0xd67882,
    hazeHorizon: 0x6a5591,
    inscatterColor: 0xeba1b0,
    shadowTint: 0x282b5e,
    cloudLit: 0xe3a8c4,
    cloudMid: 0x6e5691,
    cloudShade: 0x24295c,
    cloudRim: 0xf2c9db,
    waterTurquoise: 0x205d8a,
    waterMid: 0x153770,
    waterDeep: 0x0b1d47,
    waterHorizonTint: 0x825e96,
    waterGlintColor: 0xe0c4e8,
    exposure: 1.05,
    mannequinEmissive: 0.06,
    mannequinEmissiveColor: 0xb5b0e8,
    bloomThreshold: 0.90,
    bloomStrength: 0.27,
    bloomRadius: 0.52,
    moonFactor: 0.62,
  },
  {
    // 22:00 — Peak readable NOCHE (luminous sapphire night + radiant moon, zero dull grey)
    hour: 22.0,
    sunElevDeg: -38,
    sunAzimDeg: 52,
    sunColor: 0x9ecaff,
    sunIntensity: 0.0,
    keyLightColor: 0xcbe5ff,
    keyLightIntensity: 1.30,
    hemiSky: 0x3e73c4,
    hemiGround: 0x163052,
    hemiIntensity: 0.85,
    rimColor: 0x7cbaff,
    rimIntensity: 0.64,
    skyZenith: 0x081648,
    skyMid: 0x143686,
    skyHorizon: 0x2a64b0,
    hazeHorizon: 0x1e4380,
    inscatterColor: 0x6cb6ff,
    shadowTint: 0x173268,
    cloudLit: 0x89c2fa,
    cloudMid: 0x31589e,
    cloudShade: 0x102454,
    cloudRim: 0xcbe8ff,
    waterTurquoise: 0x185f87,
    waterMid: 0x0f3769,
    waterDeep: 0x071d44,
    waterHorizonTint: 0x27579b,
    waterGlintColor: 0xdcf0ff,
    exposure: 1.05,
    mannequinEmissive: 0.045,
    mannequinEmissiveColor: 0x8fb8ee,
    bloomThreshold: 0.88,
    bloomStrength: 0.26,
    bloomRadius: 0.52,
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
    sunIntensity: 1.28,
    sunVisualAlpha: 1.0,
    moonFactor: 0.0,
    keyLightColor: zero(),
    keyLightIntensity: 3.32,
    hemiSky: zero(),
    hemiGround: zero(),
    hemiIntensity: 1.04,
    rimColor: zero(),
    rimIntensity: 0.86,
    skyZenith: zero(),
    skyMid: zero(),
    skyHorizon: zero(),
    hazeHorizon: zero(),
    inscatterColor: zero(),
    shadowTint: zero(),
    cloudLit: zero(),
    cloudMid: zero(),
    cloudShade: zero(),
    cloudRim: zero(),
    waterTurquoise: zero(),
    waterMid: zero(),
    waterDeep: zero(),
    waterHorizonTint: zero(),
    waterGlintColor: zero(),
    exposure: 1.11,
    mannequinEmissive: 0.14,
    mannequinEmissiveColor: zero(),
    bloomThreshold: 0.95,
    bloomStrength: 0.20,
    bloomRadius: 0.48,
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
  lerpHexToLinear(a.shadowTint, b.shadowTint, t, out.shadowTint);

  lerpHexToLinear(a.cloudLit, b.cloudLit, t, out.cloudLit);
  lerpHexToLinear(a.cloudMid, b.cloudMid, t, out.cloudMid);
  lerpHexToLinear(a.cloudShade, b.cloudShade, t, out.cloudShade);
  lerpHexToLinear(a.cloudRim, b.cloudRim, t, out.cloudRim);

  lerpHexToLinear(a.waterTurquoise, b.waterTurquoise, t, out.waterTurquoise);
  lerpHexToLinear(a.waterMid, b.waterMid, t, out.waterMid);
  lerpHexToLinear(a.waterDeep, b.waterDeep, t, out.waterDeep);
  lerpHexToLinear(a.waterHorizonTint, b.waterHorizonTint, t, out.waterHorizonTint);
  lerpHexToLinear(a.waterGlintColor, b.waterGlintColor, t, out.waterGlintColor);

  out.exposure = lerp(a.exposure, b.exposure, t);
  out.mannequinEmissive = lerp(a.mannequinEmissive, b.mannequinEmissive, t);
  lerpHexToLinear(a.mannequinEmissiveColor, b.mannequinEmissiveColor, t, out.mannequinEmissiveColor);
  out.bloomThreshold = lerp(a.bloomThreshold, b.bloomThreshold, t);
  out.bloomStrength = lerp(a.bloomStrength, b.bloomStrength, t);
  out.bloomRadius = lerp(a.bloomRadius, b.bloomRadius, t);

  return out;
}
