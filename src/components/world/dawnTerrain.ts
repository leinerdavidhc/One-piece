/**
 * Pure procedural topography, exact polygon silhouette, river spline,
 * world-metric dirt paths, zone anchors, biome masks, anime palette,
 * and unified discrete triangle heightfield for Isla Dawn
 * (2400 x 1520 u metric scale, 1 u ≈ 1 m).
 *
 * Coordinate convention (right-handed Y-up):
 * - X: West (-1200) to East (+1200), DAWN_WIDTH = 2400 u
 * - Z: North (-760) to South (+760), DAWN_DEPTH = 1520 u
 * - Y: Elevation relative to sea level (y = 0)
 *
 * Intentionally free of Three.js imports so it stays unit-testable in Node.
 */

const BASE_WIDTH = 180;
const BASE_DEPTH = 115;

export const DAWN_WIDTH = 2400;
export const DAWN_DEPTH = 1520;
export const DAWN_SEA_LEVEL = 0;
export const DAWN_RIVER_WATER_Y = 0.25;

export const DAWN_SCALE_X = DAWN_WIDTH / BASE_WIDTH; // 13.3333333
export const DAWN_SCALE_Z = DAWN_DEPTH / BASE_DEPTH; // 13.2173913
export const DAWN_AVG_HORIZ_SCALE = 0.5 * (DAWN_SCALE_X + DAWN_SCALE_Z);

/**
 * Full submerged terrain span divisible cleanly into 8 x 5 = 40 seamless chunks:
 * - Chunk width: 2976 / 8 = 372 u  (64 segments -> cellX = 5.8125 u)
 * - Chunk depth: 2000 / 5 = 400 u  (64 segments -> cellZ = 6.25 u)
 * Total grid: 513 x 321 vertices shared identically between render meshes & physics.
 */
export const DAWN_CHUNK_COLS = 8;
export const DAWN_CHUNK_ROWS = 5;
export const DAWN_CHUNK_SEGS = 64;
export const DAWN_TERRAIN_SPAN_X = 2976;
export const DAWN_TERRAIN_SPAN_Z = 2000;

export const DAWN_HEIGHTFIELD_MIN_X = -DAWN_TERRAIN_SPAN_X / 2;
export const DAWN_HEIGHTFIELD_MAX_X = DAWN_TERRAIN_SPAN_X / 2;
export const DAWN_HEIGHTFIELD_MIN_Z = -DAWN_TERRAIN_SPAN_Z / 2;
export const DAWN_HEIGHTFIELD_MAX_Z = DAWN_TERRAIN_SPAN_Z / 2;

export const DAWN_GRID_VERTS_X = DAWN_CHUNK_COLS * DAWN_CHUNK_SEGS + 1; // 513
export const DAWN_GRID_VERTS_Z = DAWN_CHUNK_ROWS * DAWN_CHUNK_SEGS + 1; // 321
export const DAWN_CELL_SIZE_X = DAWN_TERRAIN_SPAN_X / (DAWN_GRID_VERTS_X - 1); // 5.8125
export const DAWN_CELL_SIZE_Z = DAWN_TERRAIN_SPAN_Z / (DAWN_GRID_VERTS_Z - 1); // 6.25

/** Absolute world-meter dirt road width (never scaled by DAWN_SCALE_X/Z). */
export const DAWN_ROAD_HALF_WIDTH = 3.0; // full width = 6.0 u (range ~5.5–6.5 u)
export const DAWN_ROAD_EDGE_FEATHER = 0.45;

export interface Vec2 {
  readonly x: number;
  readonly z: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface WorldPathSegment {
  readonly ax: number;
  readonly az: number;
  readonly bx: number;
  readonly bz: number;
}

export interface RiverSample {
  readonly dist: number;
  readonly t: number;
  readonly halfWidth: number;
  readonly waterY: number;
  readonly closestX: number;
  readonly closestZ: number;
}

export interface DawnTerrainMask {
  readonly coastSdf: number;
  readonly path: number;
  readonly goa: number;
  readonly gray: number;
  readonly foosha: number;
  readonly dadan: number;
  readonly goaRing: number;
  readonly riverDist: number;
  readonly riverHalfWidth: number;
  readonly isWetSand: number;
}

function scalePt(p: Vec2): Vec2 {
  return {
    x: Number((p.x * DAWN_SCALE_X).toFixed(2)),
    z: Number((p.z * DAWN_SCALE_Z).toFixed(2)),
  };
}

/**
 * Exact Dawn Island shoreline polygon (clockwise in XZ plane, derived strictly
 * from the existing silhouette — zero invented islands, bays, or ridges):
 * - SW cliff hook wrapping west of Goa Kingdom
 * - Sweeping continuous West-North cliff coast
 * - NE river mouth cove + narrow headland tip
 * - Curved SE Foosha Village beach bay
 * - South-center Mt. Corvo peninsula + deep cove separating it from Gray Terminal
 * - Semicircular Goa Kingdom southern bay opening
 */
const BASE_OUTLINE_POLY: readonly Vec2[] = [
  { x: -75, z: 52 },
  { x: -82, z: 42 },
  { x: -84, z: 24 },
  { x: -80, z: 6 },
  { x: -72, z: -12 },
  { x: -64, z: -26 },
  { x: -50, z: -37 },
  { x: -30, z: -45 },
  { x: -8, z: -46 },
  { x: 12, z: -48 },
  { x: 28, z: -46 },
  { x: 46, z: -44 },
  { x: 56, z: -42 },
  // NE river mouth notch
  { x: 59, z: -35 },
  { x: 53, z: -28 },
  { x: 57, z: -25 },
  { x: 64, z: -31 },
  { x: 66, z: -40 },
  { x: 71, z: -41 },
  // East coast descending into Foosha Bay
  { x: 74, z: -26 },
  { x: 70, z: -14 },
  { x: 78, z: -6 },
  { x: 83, z: 6 },
  { x: 86, z: 18 },
  { x: 82, z: 30 },
  // Soft curved SE Foosha Village shore
  { x: 76, z: 36 },
  { x: 67, z: 38 },
  { x: 55, z: 39 },
  { x: 44, z: 41 },
  // South-center Mt. Corvo peninsula
  { x: 34, z: 46 },
  { x: 23, z: 52 },
  { x: 18, z: 49 },
  // Deep narrow southern cove west of Mt. Corvo
  { x: 16, z: 37 },
  { x: 11, z: 33 },
  { x: 5, z: 34 },
  { x: 0, z: 33 },
  // Goa Kingdom southern bay opening
  { x: -3, z: 41 },
  { x: -10, z: 44 },
  { x: -21, z: 45 },
  { x: -32, z: 45 },
  { x: -43, z: 44 },
  { x: -53, z: 46 },
  { x: -64, z: 51 },
];

export const DAWN_OUTLINE_POLY: readonly Vec2[] = BASE_OUTLINE_POLY.map(scalePt);

const BASE_ZONE_ANCHORS = {
  goaCenter: { x: -24, z: 24 },
  goaRoyalPeak: { x: -24, z: 14 },
  goaDockShore: { x: -24, z: 42 },
  grayTerminalCenter: { x: 4, z: 22 },
  mtCorvoPeak: { x: 26, z: 18 },
  dadanClearing: { x: 27, z: 31 },
  fooshaCenter: { x: 62, z: 25 },
  fooshaDockShore: { x: 66, z: 36 },
} as const satisfies Record<string, Vec2>;

export const DAWN_ZONE_ANCHORS = {
  goaCenter: scalePt(BASE_ZONE_ANCHORS.goaCenter),
  goaRoyalPeak: scalePt(BASE_ZONE_ANCHORS.goaRoyalPeak),
  goaDockShore: scalePt(BASE_ZONE_ANCHORS.goaDockShore),
  grayTerminalCenter: scalePt(BASE_ZONE_ANCHORS.grayTerminalCenter),
  mtCorvoPeak: scalePt(BASE_ZONE_ANCHORS.mtCorvoPeak),
  dadanClearing: scalePt(BASE_ZONE_ANCHORS.dadanClearing),
  fooshaCenter: scalePt(BASE_ZONE_ANCHORS.fooshaCenter),
  fooshaDockShore: scalePt(BASE_ZONE_ANCHORS.fooshaDockShore),
} as const satisfies Record<string, Vec2>;

export const DAWN_COLORS = {
  rockLight: 0xb5c1cf,
  rockMid: 0x768292,
  rockDark: 0x3a4558,
  rockCrevice: 0x2b3444,
  grassWarm: 0x7dd448,
  grassBase: 0x4ca83a,
  grassShade: 0x2f7d3a,
  fooshaLight: 0x86db4f,
  fooshaDark: 0x4fb33a,
  goaStone: 0xd9dde2,
  goaStoneEdge: 0xaab4c0,
  grayTerminal: 0x7e8288,
  grayTerminalDark: 0x5c626b,
  sandDry: 0xe6d6ad,
  sandWet: 0x9e9278,
  pathCenter: 0xc7af7a,
  pathEdge: 0xae9868,
  riverTurquoise: 0x3de2dd,
  oceanMid: 0x1576d6,
  oceanDeep: 0x0a3c86,
  skyZenith: 0x1e66d4,
  skyMid: 0x59aef9,
  skyHorizon: 0xc8ebff,
  aerialHaze: 0xc8ebff,
  sunInscatter: 0xffe6b8,
  sunLight: 0xffeec7,
  hemiSky: 0x7ac2ff,
  hemiGround: 0x6d9144,
  shadowTint: 0x4a6ca8,
  outerShadow: 0x3c5088,
} as const;

// River originates east of the NW central peak and winds ENE out through the NE cove
const BASE_RIVER_CONTROL_POINTS: readonly Vec2[] = [
  { x: -6, z: -22 },
  { x: 6, z: -17 },
  { x: 18, z: -19 },
  { x: 30, z: -17 },
  { x: 42, z: -22 },
  { x: 52, z: -29 },
  { x: 59, z: -36 },
  { x: 63, z: -47 },
];

export const DAWN_RIVER_CONTROL_POINTS: readonly Vec2[] = BASE_RIVER_CONTROL_POINTS.map(scalePt);

// Dirt roads connecting Goa -> Mt. Corvo -> Foosha (routes scaled, width fixed at ~6.0 u!)
const BASE_PATH_SEGMENTS: readonly (readonly Vec2[])[] = [
  // Goa East exit -> Gray Terminal -> curves NE -> splits to Foosha Village
  [
    { x: -4, z: 22 },
    { x: 4, z: 22 },
    { x: 11, z: 16 },
    { x: 18, z: 10 },
    { x: 28, z: 8 },
    { x: 42, z: 7 },
    { x: 51, z: 13 },
    { x: 59, z: 23 },
    { x: 66, z: 35 },
  ],
  // Fork south up onto Mt. Corvo / Dadan clearing
  [
    { x: 28, z: 8 },
    { x: 27, z: 17 },
    { x: 27, z: 31 },
  ],
  // Goa south avenue down toward future twin piers
  [
    { x: -24, z: 22 },
    { x: -24, z: 33 },
    { x: -24, z: 42 },
  ],
];

/** Exact 12 dirt road segments in absolute world meters (shared identically with GLSL shader). */
export const DAWN_PATH_SEGMENTS_WORLD: readonly WorldPathSegment[] = (() => {
  const out: WorldPathSegment[] = [];
  for (let p = 0; p < BASE_PATH_SEGMENTS.length; p++) {
    const segs = BASE_PATH_SEGMENTS[p];
    for (let i = 0; i < segs.length - 1; i++) {
      const a = scalePt(segs[i]);
      const b = scalePt(segs[i + 1]);
      out.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z });
    }
  }
  return out;
})();

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function smin(a: number, b: number, k: number): number {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return mix(b, a, h) - k * h * (1 - h);
}

function ellipseSdf(x: number, z: number, cx: number, cz: number, rx: number, rz: number): number {
  const dx = (x - cx) / rx;
  const dz = (z - cz) / rz;
  return (Math.hypot(dx, dz) - 1) * Math.min(rx, rz);
}

function distToSegmentSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): { distSq: number; u: number; cx: number; cz: number } {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  const u = lenSq > 1e-6 ? clamp((wx * vx + wz * vz) / lenSq, 0, 1) : 0;
  const cx = ax + u * vx;
  const cz = az + u * vz;
  const dx = px - cx;
  const dz = pz - cz;
  return { distSq: dx * dx + dz * dz, u, cx, cz };
}

function trigNoise(x: number, z: number): number {
  const a = Math.sin(x * 0.085 + z * 0.041) * Math.cos(z * 0.079 - x * 0.033);
  const b = Math.sin(x * 0.173 - z * 0.149 + 1.4) * 0.5;
  const c = Math.cos(x * 0.271 + z * 0.223 - 0.8) * 0.25;
  return (a + b + c) / 1.75;
}

function ridgeNoise(x: number, z: number): number {
  const n1 = 1 - Math.abs(Math.sin(x * 0.11 + z * 0.064 + 0.35));
  const n2 = 1 - Math.abs(Math.cos(x * 0.18 - z * 0.145 - 1.1));
  return n1 * 0.65 + n2 * 0.35;
}

/** Multi-octave ridged multifractal noise for craggy Mt. Corvo & cliff crests (zero rounded domes). */
function ridgedMultifractal(x: number, z: number): number {
  let sum = 0;
  let amp = 0.54;
  let freq = 1.0;
  let weight = 1.0;
  for (let i = 0; i < 4; i++) {
    const sx = x * freq * 0.017 + i * 3.17;
    const sz = z * freq * 0.017 - i * 2.41;
    const n =
      Math.sin(sx + Math.cos(sz * 1.13)) * 0.6 +
      Math.cos(sz - Math.sin(sx * 0.91)) * 0.4;
    let r = 1.0 - Math.abs(n);
    r = r * r * weight;
    weight = clamp(r * 1.85, 0.2, 1.0);
    sum += r * amp;
    freq *= 2.08;
    amp *= 0.48;
  }
  return clamp(sum, 0, 1.35);
}

/**
 * Hard stepped terrace curve (~74% flat walkable shelf, ~26% sharp vertical cut).
 * Triggers crisp normal.y < 0.65 rock cliffs on transitions while keeping wide flat grass tops.
 */
function sharpTerraceFactor(signedDist: number, edgeWidth: number): number {
  const t = clamp(-signedDist / Math.max(0.5, edgeWidth), 0, 1);
  // Compress transition sharply into the outer ~26% lip
  const s = smoothstep(0.06, 0.54, t);
  return s * s * (3 - 2 * s);
}

export interface DawnTerraceLobe {
  readonly dx: number;
  readonly dz: number;
  readonly rx: number;
  readonly rz: number;
  readonly angle: number;
}

export interface DawnTerraceTier {
  readonly rise: number;
  readonly edgeW: number;
  readonly lobes: readonly DawnTerraceLobe[];
}

export interface DawnTerraceDef {
  readonly name: string;
  readonly x: number;
  readonly z: number;
  /** Approx outer radius covering all lobes (used for fast culling & cliff anchoring). */
  readonly rx: number;
  readonly rz: number;
  readonly angle: number;
  readonly rise: number;
  readonly edgeW: number;
  readonly seed: number;
  readonly tiers: readonly DawnTerraceTier[];
}

/**
 * 7 wide multi-lobed stepped foothill complexes whose back/upper tiers merge
 * continuously into the main mountains (Mt. Corvo, NW horseshoe cliffs, outer
 * Goa escarpment, and NE highlands). Wide walkable flat tops (22–45+ u),
 * ~75% flat shelf / ~25% crisp rock cliff drop. Zero isolated pillars or cubes.
 */
export const DAWN_TERRACE_PLATEAUS: readonly DawnTerraceDef[] = [
  // 1) Mt. Corvo East Foothill Chain (3 stepped shelves extending east into open valley)
  {
    name: 'corvo_east',
    x: 470,
    z: 255,
    rx: 120,
    rz: 96,
    angle: 0.22,
    rise: 30.0,
    edgeW: 11.5,
    seed: 1.1,
    tiers: [
      {
        rise: 9.5,
        edgeW: 11.0,
        lobes: [
          { dx: 42, dz: 14, rx: 62, rz: 46, angle: 0.18 },
          { dx: -18, dz: 34, rx: 56, rz: 42, angle: -0.25 },
          { dx: 64, dz: -26, rx: 46, rz: 36, angle: 0.42 },
        ],
      },
      {
        rise: 19.5,
        edgeW: 10.5,
        lobes: [
          { dx: 6, dz: -2, rx: 58, rz: 44, angle: 0.12 },
          { dx: -38, dz: 22, rx: 52, rz: 40, angle: -0.32 },
        ],
      },
      {
        rise: 30.0,
        edgeW: 10.5,
        lobes: [
          { dx: -48, dz: -6, rx: 52, rz: 44, angle: -0.15 },
        ],
      },
    ],
  },
  // 2) Mt. Corvo North-East Terrace Spur (2 steps fusing south into Mt. Corvo)
  {
    name: 'corvo_ne',
    x: 425,
    z: 145,
    rx: 95,
    rz: 78,
    angle: -0.34,
    rise: 19.0,
    edgeW: 11.0,
    seed: 2.3,
    tiers: [
      {
        rise: 9.0,
        edgeW: 11.0,
        lobes: [
          { dx: 26, dz: -12, rx: 52, rz: 38, angle: -0.28 },
          { dx: -24, dz: 8, rx: 48, rz: 36, angle: 0.24 },
        ],
      },
      {
        rise: 19.0,
        edgeW: 10.5,
        lobes: [
          { dx: -12, dz: 28, rx: 48, rz: 38, angle: -0.18 },
        ],
      },
    ],
  },
  // 3) Mt. Corvo West Shoulder (2 broad steps reaching toward valley east of Gray Terminal)
  {
    name: 'corvo_west',
    x: 240,
    z: 185,
    rx: 92,
    rz: 76,
    angle: 0.42,
    rise: 20.0,
    edgeW: 11.0,
    seed: 3.7,
    tiers: [
      {
        rise: 9.5,
        edgeW: 11.0,
        lobes: [
          { dx: -22, dz: 14, rx: 50, rz: 38, angle: 0.35 },
          { dx: 18, dz: -18, rx: 46, rz: 36, angle: -0.22 },
        ],
      },
      {
        rise: 20.0,
        edgeW: 10.5,
        lobes: [
          { dx: 36, dz: 22, rx: 48, rz: 38, angle: 0.16 },
        ],
      },
    ],
  },
  // 4) Central-North River Overlook Spur (3 shelves descending SE from the big NW/N cliffs)
  {
    name: 'north_spur',
    x: 195,
    z: -105,
    rx: 122,
    rz: 92,
    angle: -0.22,
    rise: 32.0,
    edgeW: 12.0,
    seed: 4.9,
    tiers: [
      {
        rise: 10.5,
        edgeW: 11.5,
        lobes: [
          { dx: 42, dz: 24, rx: 58, rz: 42, angle: -0.28 },
          { dx: -16, dz: 34, rx: 52, rz: 38, angle: 0.22 },
        ],
      },
      {
        rise: 21.5,
        edgeW: 11.0,
        lobes: [
          { dx: 8, dz: -8, rx: 62, rz: 44, angle: -0.18 },
          { dx: -38, dz: 12, rx: 48, rz: 38, angle: 0.32 },
        ],
      },
      {
        rise: 32.0,
        edgeW: 11.0,
        lobes: [
          { dx: -44, dz: -26, rx: 58, rz: 44, angle: -0.12 },
        ],
      },
    ],
  },
  // 5) Goa Outer North-East Escarpment (3 broad connected ledges wrapping north of Goa)
  {
    name: 'goa_ne_escarp',
    x: -165,
    z: 62,
    rx: 118,
    rz: 88,
    angle: 0.30,
    rise: 31.0,
    edgeW: 11.5,
    seed: 6.2,
    tiers: [
      {
        rise: 10.0,
        edgeW: 11.5,
        lobes: [
          { dx: 44, dz: 16, rx: 56, rz: 42, angle: 0.25 },
          { dx: -12, dz: -24, rx: 54, rz: 40, angle: -0.22 },
        ],
      },
      {
        rise: 20.5,
        edgeW: 11.0,
        lobes: [
          { dx: 4, dz: -4, rx: 56, rz: 42, angle: 0.14 },
          { dx: -42, dz: -32, rx: 50, rz: 38, angle: -0.35 },
        ],
      },
      {
        rise: 31.0,
        edgeW: 11.0,
        lobes: [
          { dx: -52, dz: -42, rx: 54, rz: 42, angle: 0.08 },
        ],
      },
    ],
  },
  // 6) North-East Highland Twin Ledge (2 wide shelves north of river bend)
  {
    name: 'ne_highland',
    x: 435,
    z: -185,
    rx: 110,
    rz: 84,
    angle: 0.16,
    rise: 21.0,
    edgeW: 11.5,
    seed: 7.8,
    tiers: [
      {
        rise: 10.0,
        edgeW: 11.5,
        lobes: [
          { dx: -36, dz: 12, rx: 56, rz: 42, angle: -0.24 },
          { dx: 26, dz: -10, rx: 58, rz: 44, angle: 0.22 },
        ],
      },
      {
        rise: 21.0,
        edgeW: 11.0,
        lobes: [
          { dx: -4, dz: -32, rx: 62, rz: 44, angle: 0.12 },
          { dx: 44, dz: -28, rx: 46, rz: 36, angle: -0.18 },
        ],
      },
    ],
  },
  // 7) East / Foosha Back Ridge Terraces (2 gentle-to-crisp broad ledges well behind Foosha & road)
  {
    name: 'foosha_back_ridge',
    x: 790,
    z: 25,
    rx: 108,
    rz: 82,
    angle: -0.24,
    rise: 18.5,
    edgeW: 11.5,
    seed: 9.5,
    tiers: [
      {
        rise: 9.0,
        edgeW: 11.5,
        lobes: [
          { dx: -32, dz: 28, rx: 56, rz: 42, angle: 0.28 },
          { dx: 34, dz: 18, rx: 54, rz: 40, angle: -0.22 },
        ],
      },
      {
        rise: 18.5,
        edgeW: 11.0,
        lobes: [
          { dx: 2, dz: -22, rx: 64, rz: 44, angle: -0.14 },
        ],
      },
    ],
  },
];

/** Exact signed distance to a closed 2D polygon (negative inside, positive outside). */
function polygonSdf(px: number, pz: number, poly: readonly Vec2[]): number {
  let dSq = Infinity;
  let inside = false;
  const n = poly.length;

  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const seg = distToSegmentSq(px, pz, a.x, a.z, b.x, b.z);
    if (seg.distSq < dSq) dSq = seg.distSq;

    const intersect =
      a.z > pz !== b.z > pz &&
      px < ((b.x - a.x) * (pz - a.z)) / (b.z - a.z + 1e-12) + a.x;
    if (intersect) inside = !inside;
  }

  const dist = Math.sqrt(dSq);
  return inside ? -dist : dist;
}

function buildBaseRiverPolyline(): readonly {
  x: number;
  z: number;
  t: number;
  halfWidth: number;
  waterY: number;
}[] {
  const pts = BASE_RIVER_CONTROL_POINTS;
  const samples: { x: number; z: number; t: number; halfWidth: number; waterY: number }[] = [];
  const segsPerSpan = 14;
  const spans = pts.length - 1;

  for (let i = 0; i < spans; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const steps = i === spans - 1 ? segsPerSpan + 1 : segsPerSpan;
    for (let s = 0; s < steps; s++) {
      const u = s / segsPerSpan;
      const u2 = u * u;
      const u3 = u2 * u;
      const x =
        0.5 *
        (2 * p1.x +
          (-p0.x + p2.x) * u +
          (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * u2 +
          (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * u3);
      const z =
        0.5 *
        (2 * p1.z +
          (-p0.z + p2.z) * u +
          (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * u2 +
          (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * u3);
      const t = (i + u) / spans;
      const sourcePool = Math.exp(-t * t * 90) * 0.7;
      const halfWidth =
        mix(1.45, 3.0, Math.pow(t, 1.35)) + Math.sin(t * Math.PI) * 0.22 + sourcePool;
      samples.push({ x, z, t, halfWidth, waterY: DAWN_RIVER_WATER_Y });
    }
  }
  return samples;
}

const BASE_RIVER_SAMPLES = buildBaseRiverPolyline();

/** River centerline samples directly in 2400 x 1520 world coordinates. */
export const DAWN_RIVER_SAMPLES = BASE_RIVER_SAMPLES.map((s) => ({
  x: s.x * DAWN_SCALE_X,
  z: s.z * DAWN_SCALE_Z,
  t: s.t,
  halfWidth: s.halfWidth * DAWN_AVG_HORIZ_SCALE,
  waterY: s.waterY,
}));

function getBaseRiverInfo(bx: number, bz: number): RiverSample {
  const samples = BASE_RIVER_SAMPLES;
  let bestDistSq = Infinity;
  let bestT = 0;
  let bestHalfWidth = 1.45;
  let bestX = samples[0].x;
  let bestZ = samples[0].z;

  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const seg = distToSegmentSq(bx, bz, a.x, a.z, b.x, b.z);
    if (seg.distSq < bestDistSq) {
      bestDistSq = seg.distSq;
      bestT = mix(a.t, b.t, seg.u);
      bestHalfWidth = mix(a.halfWidth, b.halfWidth, seg.u);
      bestX = seg.cx;
      bestZ = seg.cz;
    }
  }

  return {
    dist: Math.sqrt(bestDistSq),
    t: bestT,
    halfWidth: bestHalfWidth,
    waterY: DAWN_RIVER_WATER_Y,
    closestX: bestX,
    closestZ: bestZ,
  };
}

export function getRiverInfo(x: number, z: number): RiverSample {
  const base = getBaseRiverInfo(x / DAWN_SCALE_X, z / DAWN_SCALE_Z);
  return {
    dist: base.dist * DAWN_AVG_HORIZ_SCALE,
    t: base.t,
    halfWidth: base.halfWidth * DAWN_AVG_HORIZ_SCALE,
    waterY: base.waterY,
    closestX: base.closestX * DAWN_SCALE_X,
    closestZ: base.closestZ * DAWN_SCALE_Z,
  };
}

function getBaseCoastSignedDistance(bx: number, bz: number): number {
  const base = polygonSdf(bx, bz, BASE_OUTLINE_POLY);
  const wobble =
    Math.sin(bx * 0.095 + 0.5) * Math.cos(bz * 0.09 - 0.3) * 0.85 +
    Math.sin(bx * 0.21 - bz * 0.18) * 0.35;
  return base + wobble;
}

/** Signed distance to the exact Dawn Island silhouette polygon (negative = land, positive = ocean). */
export function getDawnCoastSignedDistance(x: number, z: number): number {
  return getBaseCoastSignedDistance(x / DAWN_SCALE_X, z / DAWN_SCALE_Z) * DAWN_AVG_HORIZ_SCALE;
}

export function isInsideDawnIsland(x: number, z: number): boolean {
  return getBaseCoastSignedDistance(x / DAWN_SCALE_X, z / DAWN_SCALE_Z) < 0;
}

/**
 * Exact distance (in absolute world meters) to the dirt road centerlines.
 * NEVER multiplied by DAWN_SCALE_X/Z so roads stay true human width (~5.5–6.5 u).
 */
export function getDawnPathWorldDistance(x: number, z: number): number {
  let minDistSq = Infinity;
  for (let i = 0; i < DAWN_PATH_SEGMENTS_WORLD.length; i++) {
    const s = DAWN_PATH_SEGMENTS_WORLD[i];
    const d = distToSegmentSq(x, z, s.ax, s.az, s.bx, s.bz).distSq;
    if (d < minDistSq) minDistSq = d;
  }
  return Math.sqrt(minDistSq);
}

/** Dirt path SDF factor (0..1) connecting Goa -> Mt. Corvo -> Foosha (~6.0 u real world width). */
export function getDawnPathFactor(x: number, z: number): number {
  const dist = getDawnPathWorldDistance(x, z);
  return 1 - smoothstep(DAWN_ROAD_HALF_WIDTH - DAWN_ROAD_EDGE_FEATHER, DAWN_ROAD_HALF_WIDTH + DAWN_ROAD_EDGE_FEATHER, dist);
}

function getBaseGoaMask(bx: number, bz: number): number {
  const d = Math.hypot(bx - BASE_ZONE_ANCHORS.goaCenter.x, bz - BASE_ZONE_ANCHORS.goaCenter.z);
  return 1 - smoothstep(19.0, 23.0, d);
}

export function getGoaMask(x: number, z: number): number {
  return getBaseGoaMask(x / DAWN_SCALE_X, z / DAWN_SCALE_Z);
}

function getBaseGrayTerminalMask(bx: number, bz: number): number {
  const d = ellipseSdf(
    bx,
    bz,
    BASE_ZONE_ANCHORS.grayTerminalCenter.x,
    BASE_ZONE_ANCHORS.grayTerminalCenter.z,
    7.8,
    11.5,
  );
  return 1 - smoothstep(-2.0, 4.2, d);
}

export function getGrayTerminalMask(x: number, z: number): number {
  return getBaseGrayTerminalMask(x / DAWN_SCALE_X, z / DAWN_SCALE_Z);
}

function getBaseFooshaMask(bx: number, bz: number): number {
  const d = ellipseSdf(bx, bz, 63, 22, 23, 20);
  return 1 - smoothstep(-4, 10, d);
}

export function getFooshaMask(x: number, z: number): number {
  return getBaseFooshaMask(x / DAWN_SCALE_X, z / DAWN_SCALE_Z);
}

/**
 * Deterministic real-metric elevation field for Isla Dawn (2400 x 1520 u, sea level y = 0):
 * - Beaches / coastal shelf: 0..4 u
 * - Gray Terminal valley:    ~8..14 u
 * - Goa 3 crisp terraces:    ~10..14 u, ~26..30 u, ~46..52 u
 * - Foosha Village slopes:   ~5..28 u
 * - Mt. Corvo ridge peak:    ~62..82 u (Dadan clearing ~26..30 u)
 * - West–North cliffs:       ~72..112 u
 * - Carved riverbed:         down to y ≈ -2.6 u (water surface at y = 0.25)
 *
 * Macro silhouette/zoning uses normalized (bx, bz); micro-relief uses world meters (x, z).
 */
export function getDawnTerrainHeight(x: number, z: number): number {
  const bx = x / DAWN_SCALE_X;
  const bz = z / DAWN_SCALE_Z;
  const sdf = getBaseCoastSignedDistance(bx, bz);

  // Outside coastline: strictly monotonic underwater shelf down to -22 u
  if (sdf >= 0) {
    const seaDepth = smoothstep(0, 14, sdf);
    return -0.5 - seaDepth * 21.5;
  }

  const inland = -sdf;
  const coastBlend = smoothstep(0, 5.0, inland);

  // Subtle world-meter micro-relief (never stretched by DAWN_SCALE_X/Z)
  const microRoll =
    (Math.sin(x * 0.031 + z * 0.019) * Math.cos(z * 0.029 - x * 0.017) * 0.55 +
      Math.sin(x * 0.072 - z * 0.058 + 1.2) * 0.2) *
    coastBlend;

  // 1) Base green island terrain (~6..22 u rolling inland hills)
  let h =
    5.8 + coastBlend * 11.2 + trigNoise(bx * 0.72, bz * 0.72) * 4.4 * coastBlend + microRoll;

  // 2) Sweeping West–North stepped horseshoe cliffs wrapping around Goa (~72..112 u)
  const gx = BASE_ZONE_ANCHORS.goaCenter.x;
  const gz = BASE_ZONE_ANCHORS.goaCenter.z;
  const westHook = smoothstep(-44, -62, bx) * smoothstep(56, 38, bz);
  const northArc = smoothstep(-6, -24, bz) * smoothstep(28, 4, bx);
  const innerHorseshoeDist = Math.hypot((bx - -18) * 0.88, (bz - -14) * 1.15);
  const centralCrown = 1 - smoothstep(10, 22, innerHorseshoeDist);

  // Carve valley clearance along the river so it doesn't slice through a 100 u cliff wall
  const river = getBaseRiverInfo(bx, bz);
  const riverCorridorCut = smoothstep(river.halfWidth + 4.4, river.halfWidth + 13.5, river.dist);

  const outerCliff = clamp(-smin(-westHook, -northArc, 0.25), 0, 1);
  const cliffEdge = smoothstep(1.2, 4.6, inland);
  const cliffMask = clamp(outerCliff * mix(0.22, 1.0, riverCorridorCut) * cliffEdge, 0, 1);

  const plateauNoise = trigNoise(bx * 0.42 + 2.4, bz * 0.42 - 1.5) * 5.8;
  const outerCliffHeight =
    82.0 + plateauNoise + ridgeNoise(bx * 0.6, bz * 0.6) * 9.5 + smoothstep(-10, -40, bz) * 12.0;
  const steppedCliff = mix(
    smoothstep(0.1, 0.36, cliffMask) * 52.0,
    outerCliffHeight,
    smoothstep(0.42, 0.76, cliffMask),
  );
  h = Math.max(h, mix(h, steppedCliff, smoothstep(0.05, 0.28, cliffMask)));

  // Elevated NW central rocky oval plateau (~78..108 u)
  if (centralCrown > 0.001) {
    const crownTarget = 78.0 + centralCrown * 26.5 + plateauNoise * 0.55;
    h = Math.max(h, mix(h, crownTarget, smoothstep(0.05, 0.92, centralCrown) * riverCorridorCut));
  }

  // Keep NE highlands softly elevated (~18..34 u) flanking the river valley
  const neHighland = smoothstep(10, 32, bx) * smoothstep(-6, -24, bz) * smoothstep(1.5, 6.0, inland);
  h = mix(h, Math.max(h, 23.0 + trigNoise(bx, bz) * 4.0), neHighland * 0.45 * riverCorridorCut);

  // 3) Foosha Village warm green rolling slopes (SE: ~5..28 u descending to sandy bay)
  const fooshaMask = getBaseFooshaMask(bx, bz);
  if (fooshaMask > 0.001) {
    const backSlope = smoothstep(34, 6, bz) * 16.0;
    const roll =
      Math.sin(bx * 0.14 - 0.5) * Math.cos(bz * 0.16 + 0.3) * 2.8 +
      trigNoise(bx * 0.85, bz * 0.85) * 1.5;
    const shoreSlope = smoothstep(0.25, 10.5, inland);
    const fooshaTarget = 4.6 + (5.8 + backSlope + roll) * shoreSlope + microRoll * 0.65;
    const dockDist = Math.hypot(
      bx - BASE_ZONE_ANCHORS.fooshaDockShore.x,
      bz - BASE_ZONE_ANCHORS.fooshaDockShore.z,
    );
    const dockFlat = 1 - smoothstep(4, 12, dockDist);
    const blended = mix(fooshaTarget, 1.5 + smoothstep(0, 7, inland) * 2.6, dockFlat * 0.72);
    h = mix(h, clamp(blended, 0.4, 27.8), fooshaMask * 0.95);
  }

  // 4) Mt. Corvo / Monte Colubo (rugged ridged multifractal peak + perimeter cliff cut: ~62..81 u)
  const cx = BASE_ZONE_ANCHORS.mtCorvoPeak.x;
  const cz = BASE_ZONE_ANCHORS.mtCorvoPeak.z;
  const corvoDist = Math.hypot((bx - cx) * 1.12, (bz - (cz + 6)) * 0.68);
  if (corvoDist < 24) {
    const cone = Math.pow(clamp(1 - corvoDist / 22.0, 0, 1), 1.28);
    // Hard stepped outer skirt (paredón) separating Mt. Corvo from surrounding meadow
    const corvoShelf = cone < 0.26 ? sharpTerraceFactor(corvoDist - 18.0, 3.2) * 0.24 : cone;
    const rawRidged = ridgedMultifractal(x + 31.0, z - 19.0);
    const crestMask = smoothstep(0.18, 0.72, cone) * (1 - smoothstep(0.0, 1.8, corvoDist));
    const ridges =
      (ridgeNoise(bx * 0.9, bz * 0.9) - 0.34) * 9.5 * smoothstep(2.0, 10.5, corvoDist) +
      (rawRidged - 0.42) * 15.5 * crestMask;
    const corvoTarget = 11.0 + corvoShelf * 69.0 + ridges;
    const corvoBlend = 1 - smoothstep(13.5, 23.5, corvoDist);
    h = mix(h, Math.max(h, Math.min(81.2, corvoTarget)), corvoBlend);

    // Wide smooth clearing on mid-south slope for future Dadan's house (~27–29 u)
    const dx = bx - BASE_ZONE_ANCHORS.dadanClearing.x;
    const dz = bz - BASE_ZONE_ANCHORS.dadanClearing.z;
    const dadanDist = Math.hypot(dx, dz);
    const dadanFlat = 1 - smoothstep(2.8, 9.0, dadanDist);
    const localBase = 28.0 + trigNoise(bx * 0.6, bz * 0.6) * 0.5;
    h = mix(h, localBase, dadanFlat * 0.9);
  }

  // 5) Goa Kingdom semicircular basin: 3 crisp concentric terraces (~12, ~28, ~49 u, no walls)
  const goaDist = Math.hypot(bx - gx, bz - gz);
  const goaPeakDist = Math.hypot(
    bx - BASE_ZONE_ANCHORS.goaRoyalPeak.x,
    bz - BASE_ZONE_ANCHORS.goaRoyalPeak.z,
  );
  const goaBlend = 1 - smoothstep(19.0, 23.2, goaDist);
  if (goaBlend > 0.001) {
    const outerHeight = mix(2.4, 12.0, smoothstep(0.0, 4.8, inland));
    const midStep = smoothstep(13.2, 11.4, Math.hypot(bx - gx, bz - (gz - 5.2)));
    const royalStep = smoothstep(6.7, 5.1, goaPeakDist);

    let goaHeight = outerHeight;
    goaHeight = mix(goaHeight, 28.0, midStep);
    goaHeight = mix(goaHeight, 49.0, royalStep);
    h = mix(h, goaHeight, goaBlend);
  }

  // 5b) 7 wide multi-lobed connected foothill terrace complexes (2–3 crisp levels merging into mountains!)
  // Protected by smoothstep against coast, river, main road (9–22 u), spawn, Goa upper flat, Gray Terminal & Dadan.
  const spawnX = 62.5 * DAWN_SCALE_X;
  const spawnZ = 29.0 * DAWN_SCALE_Z;
  const spawnSafe = smoothstep(32.0, 62.0, Math.hypot(x - spawnX, z - spawnZ));
  if (spawnSafe > 0.001 && inland > 3.8 && goaBlend < 0.08) {
    // Low-frequency organic domain warp (~60–90 u) for natural promontories and bays (never boxes/circles)
    const warpX =
      Math.sin(z * 0.0115 + x * 0.0068) * 14.5 +
      Math.cos(x * 0.019 - z * 0.013) * 6.5;
    const warpZ =
      Math.cos(x * 0.0112 - z * 0.0074) * 14.5 +
      Math.sin(z * 0.0185 + x * 0.012) * 6.5;
    const wx = x + warpX;
    const wz = z + warpZ;
    let terraceBoost = 0;

    for (let i = 0; i < DAWN_TERRACE_PLATEAUS.length; i++) {
      const tp = DAWN_TERRACE_PLATEAUS[i];
      if (Math.abs(wx - tp.x) > tp.rx + 80 || Math.abs(wz - tp.z) > tp.rz + 80) continue;

      for (let ti = 0; ti < tp.tiers.length; ti++) {
        const tier = tp.tiers[ti];
        let bestSdf = Infinity;
        for (let li = 0; li < tier.lobes.length; li++) {
          const lobe = tier.lobes[li];
          const dx = wx - (tp.x + lobe.dx);
          const dz = wz - (tp.z + lobe.dz);
          const cA = Math.cos(lobe.angle);
          const sA = Math.sin(lobe.angle);
          const lx = dx * cA + dz * sA;
          const lz = -dx * sA + dz * cA;
          const normDist = Math.hypot(lx / lobe.rx, lz / lobe.rz);
          const sdfL = (normDist - 1.0) * Math.min(lobe.rx, lobe.rz);
          // Smooth-union lobes inside the same tier so promontories fuse organically
          bestSdf = li === 0 ? sdfL : smin(bestSdf, sdfL, 12.0);
        }
        const f = sharpTerraceFactor(bestSdf, tier.edgeW);
        if (f > 0.001) {
          terraceBoost = Math.max(terraceBoost, f * tier.rise);
        }
      }
    }

    if (terraceBoost > 0.001) {
      const roadSafe = smoothstep(9.5, 24.0, getDawnPathWorldDistance(x, z));
      const coastSafe = smoothstep(4.2, 8.2, inland);
      const graySafe = 1 - smoothstep(0.05, 0.36, getBaseGrayTerminalMask(bx, bz));
      const dadanSafe = smoothstep(
        3.8,
        9.0,
        Math.hypot(bx - BASE_ZONE_ANCHORS.dadanClearing.x, bz - BASE_ZONE_ANCHORS.dadanClearing.z),
      );
      const goaSafe = 1 - smoothstep(0.02, 0.16, goaBlend);
      const fooshaClamp = mix(1.0, 0.62, getBaseFooshaMask(bx, bz));
      const tMask = spawnSafe * roadSafe * coastSafe * riverCorridorCut * graySafe * dadanSafe * goaSafe * fooshaClamp;
      // Blend continuously so upper/rear foothill shelves merge cleanly into parent mountain height
      h = Math.max(h, mix(h, h + terraceBoost, tMask));
    }
  }

  // 6) Gray Terminal depressed flat valley immediately east of Goa (~8..14 u)
  const grayMask = getBaseGrayTerminalMask(bx, bz);
  if (grayMask > 0.001) {
    const gtTarget =
      11.2 +
      trigNoise(bx * 0.75 + 5, bz * 0.75 - 3) * 1.35 +
      microRoll * 0.35 -
      smoothstep(24, 34, bz) * 1.4;
    h = mix(h, clamp(gtTarget, 8.2, 13.8), grayMask * 0.96);
  }

  // 7) Gentle sandy beach taper on low southern/SE coasts (preserving steep west/north cliffs)
  const isCliffCoast = smoothstep(0.28, 0.7, cliffMask);
  const beachTaper = mix(smoothstep(0, 5.6, inland), 1.0, isCliffCoast);
  const lowCoastFloor = mix(0.6, h, beachTaper);
  h = isCliffCoast > 0.45 ? h : Math.min(h, Math.max(lowCoastFloor, h * beachTaper));

  if (inland < 1.15) {
    h *= smoothstep(0, 1.15, inland);
  }

  // 8) Carved meandering river trench strictly below sea level down to y ≈ -2.6 u
  const bankOuter = river.halfWidth + 5.2;
  if (river.dist < bankOuter) {
    const bedMask = 1 - smoothstep(river.halfWidth * 0.58, river.halfWidth + 0.85, river.dist);
    const bankMask = 1 - smoothstep(river.halfWidth + 0.45, bankOuter, river.dist);
    const naturalBank = Math.min(h, mix(6.8, 16.0, 1 - smoothstep(0.0, 0.55, river.t)));
    h = mix(h, Math.max(1.3, naturalBank), bankMask * 0.72);
    h = mix(h, -2.6, bedMask);
  }

  return clamp(h, -22.5, 112.0);
}

// ============================================================================
// UNIFIED DISCRETE HEIGHTFIELD (EXACT SAME DIAGONAL AS RENDERED MESHES)
// Cell (ix, iz) with v00=(ix,iz), v10=(ix+1,iz), v01=(ix,iz+1), v11=(ix+1,iz+1)
// Winding +Y:
//   Triangle A (u + v <= 1): (v00, v01, v10)
//   Triangle B (u + v >  1): (v10, v01, v11)
// ============================================================================

let cachedHeightGrid: Float32Array | null = null;

function ensureHeightGrid(): Float32Array {
  if (cachedHeightGrid) return cachedHeightGrid;
  const grid = new Float32Array(DAWN_GRID_VERTS_X * DAWN_GRID_VERTS_Z);
  for (let iz = 0; iz < DAWN_GRID_VERTS_Z; iz++) {
    const wz = DAWN_HEIGHTFIELD_MIN_Z + iz * DAWN_CELL_SIZE_Z;
    const rowOff = iz * DAWN_GRID_VERTS_X;
    for (let ix = 0; ix < DAWN_GRID_VERTS_X; ix++) {
      const wx = DAWN_HEIGHTFIELD_MIN_X + ix * DAWN_CELL_SIZE_X;
      grid[rowOff + ix] = getDawnTerrainHeight(wx, wz);
    }
  }
  cachedHeightGrid = grid;
  return grid;
}

/** Exact vertex height used by both terrain chunk meshes and physics triangle queries. */
export function getDawnGridVertexHeight(globalIx: number, globalIz: number): number {
  const grid = ensureHeightGrid();
  const ix = clamp(globalIx | 0, 0, DAWN_GRID_VERTS_X - 1);
  const iz = clamp(globalIz | 0, 0, DAWN_GRID_VERTS_Z - 1);
  return grid[iz * DAWN_GRID_VERTS_X + ix];
}

/**
 * Exact barycentric surface height of the rendered terrain triangle at (x, z).
 * Matches winding Tri A = (v00, v01, v10) and Tri B = (v10, v01, v11) bit-for-bit.
 */
export function getExactRenderSurfaceHeight(x: number, z: number): number {
  const grid = ensureHeightGrid();
  const fx = clamp((x - DAWN_HEIGHTFIELD_MIN_X) / DAWN_CELL_SIZE_X, 0, DAWN_GRID_VERTS_X - 1.0001);
  const fz = clamp((z - DAWN_HEIGHTFIELD_MIN_Z) / DAWN_CELL_SIZE_Z, 0, DAWN_GRID_VERTS_Z - 1.0001);
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const u = fx - ix;
  const v = fz - iz;

  const row0 = iz * DAWN_GRID_VERTS_X + ix;
  const row1 = row0 + DAWN_GRID_VERTS_X;
  const h00 = grid[row0];
  const h10 = grid[row0 + 1];
  const h01 = grid[row1];
  const h11 = grid[row1 + 1];

  if (u + v <= 1) {
    return h00 + (h10 - h00) * u + (h01 - h00) * v;
  }
  return h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
}

/**
 * Exact geometric normal of the rendered terrain triangle at (x, z).
 * Used to align the contact shadow disc and steep-slope foot placement with zero offset.
 */
export function getExactRenderSurfaceNormal<T extends Vec3Like = Vec3Like>(
  x: number,
  z: number,
  out?: T,
): T {
  const grid = ensureHeightGrid();
  const fx = clamp((x - DAWN_HEIGHTFIELD_MIN_X) / DAWN_CELL_SIZE_X, 0, DAWN_GRID_VERTS_X - 1.0001);
  const fz = clamp((z - DAWN_HEIGHTFIELD_MIN_Z) / DAWN_CELL_SIZE_Z, 0, DAWN_GRID_VERTS_Z - 1.0001);
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const u = fx - ix;
  const v = fz - iz;

  const row0 = iz * DAWN_GRID_VERTS_X + ix;
  const row1 = row0 + DAWN_GRID_VERTS_X;
  const h00 = grid[row0];
  const h10 = grid[row0 + 1];
  const h01 = grid[row1];
  const h11 = grid[row1 + 1];

  let dhdx: number;
  let dhdz: number;
  if (u + v <= 1) {
    dhdx = (h10 - h00) / DAWN_CELL_SIZE_X;
    dhdz = (h01 - h00) / DAWN_CELL_SIZE_Z;
  } else {
    dhdx = (h11 - h01) / DAWN_CELL_SIZE_X;
    dhdz = (h11 - h10) / DAWN_CELL_SIZE_Z;
  }

  const nx = -dhdx;
  const ny = 1;
  const nz = -dhdz;
  const invLen = 1 / (Math.hypot(nx, ny, nz) || 1);
  if (out) {
    out.x = nx * invLen;
    out.y = ny * invLen;
    out.z = nz * invLen;
    return out;
  }
  return { x: nx * invLen, y: ny * invLen, z: nz * invLen } as T;
}

/**
 * Smooth finite-difference surface normal for terrain chunk shading.
 */
export function getDawnTerrainNormal<T extends Vec3Like = Vec3Like>(
  x: number,
  z: number,
  target?: T,
): T {
  const eps = 1.6;
  const hx = getDawnTerrainHeight(x + eps, z) - getDawnTerrainHeight(x - eps, z);
  const hz = getDawnTerrainHeight(x, z + eps) - getDawnTerrainHeight(x, z - eps);
  const nx = -hx;
  const ny = 2 * eps;
  const nz = -hz;
  const len = Math.hypot(nx, ny, nz) || 1;
  if (target) {
    target.x = nx / len;
    target.y = ny / len;
    target.z = nz / len;
    return target;
  }
  return { x: nx / len, y: ny / len, z: nz / len } as T;
}

/**
 * Crisp continuous world-space terrain normal (eps = 1.05 u) shared seamlessly
 * across chunk borders so sunlight carves sharp edges along every stepped cliff rim.
 */
export function getDawnTerrainSmoothNormal<T extends Vec3Like = Vec3Like>(
  x: number,
  z: number,
  target?: T,
): T {
  const eps = 1.05;
  const hx = getDawnTerrainHeight(x + eps, z) - getDawnTerrainHeight(x - eps, z);
  const hz = getDawnTerrainHeight(x, z + eps) - getDawnTerrainHeight(x, z - eps);
  const nx = -hx;
  const ny = 2 * eps;
  const nz = -hz;
  const len = Math.hypot(nx, ny, nz) || 1;
  if (target) {
    target.x = nx / len;
    target.y = ny / len;
    target.z = nz / len;
    return target;
  }
  return { x: nx / len, y: ny / len, z: nz / len } as T;
}

export interface MountainSurfaceInfo {
  slopeAngleDeg: number;
  surfaceType: 'grass' | 'earth' | 'rock';
  climbable: boolean;
}

/**
 * Pure helper classifying slope steepness & dominant surface at (x, z)
 * for future climbing integration (zero movement/UI changes here).
 */
export function getMountainSurfaceInfo(x: number, z: number): MountainSurfaceInfo {
  const n = getDawnTerrainSmoothNormal(x, z);
  const ny = clamp(n.y, -1, 1);
  const slopeAngleDeg = (Math.acos(ny) * 180) / Math.PI;
  const mask = getDawnTerrainMask(x, z);

  let surfaceType: 'grass' | 'earth' | 'rock';
  if (ny < 0.80) {
    surfaceType = 'rock';
  } else if (mask.path > 0.45 || mask.gray > 0.5) {
    surfaceType = 'earth';
  } else {
    surfaceType = 'grass';
  }

  const climbable =
    (surfaceType === 'rock' && slopeAngleDeg >= 34 && slopeAngleDeg <= 88) ||
    (surfaceType === 'earth' && slopeAngleDeg >= 38 && slopeAngleDeg <= 88);

  return { slopeAngleDeg, surfaceType, climbable };
}

/** Pack SDF/biome/path/river masks at world coordinate (x, z) for shader baking or gameplay queries. */
export function getDawnTerrainMask(x: number, z: number): DawnTerrainMask {
  const bx = x / DAWN_SCALE_X;
  const bz = z / DAWN_SCALE_Z;
  const coastSdf = getBaseCoastSignedDistance(bx, bz) * DAWN_AVG_HORIZ_SCALE;
  const path = getDawnPathFactor(x, z);
  const goa = getBaseGoaMask(bx, bz);
  const gray = getBaseGrayTerminalMask(bx, bz);
  const foosha = getBaseFooshaMask(bx, bz);
  const river = getBaseRiverInfo(bx, bz);

  const dadanDist = Math.hypot(
    bx - BASE_ZONE_ANCHORS.dadanClearing.x,
    bz - BASE_ZONE_ANCHORS.dadanClearing.z,
  );
  const dadan = 1 - smoothstep(2.4, 5.2, dadanDist);

  const midDist = Math.hypot(
    bx - BASE_ZONE_ANCHORS.goaCenter.x,
    bz - (BASE_ZONE_ANCHORS.goaCenter.z - 5.2),
  );
  const peakDist = Math.hypot(
    bx - BASE_ZONE_ANCHORS.goaRoyalPeak.x,
    bz - BASE_ZONE_ANCHORS.goaRoyalPeak.z,
  );
  const goaRing = clamp(
    (Math.abs(midDist - 12.2) < 1.15 ? 0.85 : 0) + (Math.abs(peakDist - 5.9) < 1.0 ? 0.95 : 0),
    0,
    1,
  );

  const y = getDawnTerrainHeight(x, z);
  const isWetSand = 1 - smoothstep(0.0, 0.95, Math.max(0, y));

  return {
    coastSdf,
    path,
    goa,
    gray,
    foosha,
    dadan,
    goaRing,
    riverDist: river.dist * DAWN_AVG_HORIZ_SCALE,
    riverHalfWidth: river.halfWidth * DAWN_AVG_HORIZ_SCALE,
    isWetSand,
  };
}

// ============================================================================
// DETERMINISTIC NATURAL TREE & GROVE DISTRIBUTION (SEEDED, ZERO Math.random())
// Pure TypeScript / zero Three.js imports so placement stays unit-testable.
// ============================================================================

export const DAWN_TREE_SEED = 19970722;

export const DAWN_TREE_PALETTE = {
  deepForest: 0x2f7f42,
  meadow: 0x5fb344,
  warmOlive: 0x84b33d,
  goldenAccent: 0xd6ae3e,
} as const;

export type IslandBiomeId = 'dawn' | 'drum_winter' | 'tropical' | 'autumn';

export type TreeSpeciesId =
  | 'oak'
  | 'tallOval'
  | 'birch'
  | 'palm'
  | 'weepingOrUmbrella'
  | 'deadTree'
  | 'stump'
  | 'pine'
  | 'snowPine'
  | 'sakura'
  | 'bareFrostedTree'
  | 'bamboo';

export type TreeZoneTag =
  | 'meadow'
  | 'valley'
  | 'corvo'
  | 'road'
  | 'coastHigh'
  | 'highLedge'
  | 'ridge'
  | 'river'
  | 'goaEdge'
  | 'beach'
  | 'clearing'
  | 'grayTerminal'
  | 'forestEdge';

export interface IslandTreeSpeciesConfig {
  readonly weight: number;
  readonly foliageHexes: readonly number[];
  readonly barkHex: number;
  readonly allowedZones: readonly TreeZoneTag[];
}

export interface IslandTreeBiomePreset {
  readonly id: IslandBiomeId;
  readonly label: string;
  readonly weights: Readonly<Record<TreeSpeciesId, number>>;
  readonly species: Readonly<Partial<Record<TreeSpeciesId, IslandTreeSpeciesConfig>>>;
}

/** Active biome for the current island scene (Isla Dawn = East Blue temperate/coastal). */
export const ACTIVE_ISLAND_BIOME: IslandBiomeId = 'dawn';

/**
 * Reusable biome-driven tree registry for Isla Dawn & future One Piece islands.
 * Any species with weight === 0 is completely skipped during InstancedMesh & impostor creation.
 */
export const ISLAND_TREE_BIOMES: Readonly<Record<IslandBiomeId, IslandTreeBiomePreset>> = {
  dawn: {
    id: 'dawn',
    label: 'Isla Dawn (East Blue templada/costera)',
    weights: {
      oak: 0.38,
      tallOval: 0.23,
      birch: 0.14,
      palm: 0.10,
      weepingOrUmbrella: 0.07,
      deadTree: 0.05,
      stump: 0.03,
      pine: 0,
      snowPine: 0,
      sakura: 0,
      bareFrostedTree: 0,
      bamboo: 0,
    },
    species: {
      oak: {
        weight: 0.38,
        foliageHexes: [0x267d47, 0x3fa441, 0x74bf3a, 0xdf9b30, 0xc9553b],
        barkHex: 0x9e7856,
        allowedZones: ['meadow', 'valley', 'corvo', 'road', 'coastHigh'],
      },
      tallOval: {
        weight: 0.23,
        foliageHexes: [0x3b8a49, 0x5aa33c, 0x7fa638],
        barkHex: 0x8f6b4b,
        allowedZones: ['meadow', 'valley', 'corvo', 'highLedge', 'ridge'],
      },
      birch: {
        weight: 0.14,
        foliageHexes: [0xb8db36, 0xcee642, 0xefc432],
        barkHex: 0xeceae2,
        allowedZones: ['river', 'goaEdge', 'meadow', 'highLedge'],
      },
      palm: {
        weight: 0.10,
        foliageHexes: [0x3d9e42, 0x5cb342],
        barkHex: 0x9e8d76,
        allowedZones: ['beach'],
      },
      weepingOrUmbrella: {
        weight: 0.07,
        foliageHexes: [0x35964e, 0x68b645],
        barkHex: 0x947052,
        allowedZones: ['river', 'clearing', 'meadow'],
      },
      deadTree: {
        weight: 0.05,
        foliageHexes: [],
        barkHex: 0x6e6359,
        allowedZones: ['grayTerminal'],
      },
      stump: {
        weight: 0.03,
        foliageHexes: [0xa48460],
        barkHex: 0x7a634d,
        allowedZones: ['grayTerminal', 'forestEdge'],
      },
      bamboo: {
        weight: 0, // Placed strictly as 1 scenic grove flanking Mt. Corvo shaded corridor
        foliageHexes: [0x3f8c4f, 0x5ca858],
        barkHex: 0x69904b,
        allowedZones: ['corvo', 'road'],
      },
    },
  },
  drum_winter: {
    id: 'drum_winter',
    label: 'Isla Drum (invierno/alpina)',
    weights: {
      oak: 0,
      tallOval: 0,
      birch: 0,
      palm: 0,
      weepingOrUmbrella: 0,
      deadTree: 0,
      stump: 0.04,
      pine: 0,
      snowPine: 0.54,
      sakura: 0.16,
      bareFrostedTree: 0.26,
      bamboo: 0,
    },
    species: {
      snowPine: {
        weight: 0.54,
        foliageHexes: [0x265950, 0x3b6e62, 0xd9e8ee],
        barkHex: 0x7b5c49,
        allowedZones: ['meadow', 'corvo', 'highLedge', 'ridge'],
      },
      bareFrostedTree: {
        weight: 0.26,
        foliageHexes: [],
        barkHex: 0x94a3b8,
        allowedZones: ['valley', 'corvo', 'highLedge', 'ridge'],
      },
      sakura: {
        weight: 0.16,
        foliageHexes: [0xf4b6c8, 0xfad8e2],
        barkHex: 0x7f655c,
        allowedZones: ['clearing', 'highLedge', 'ridge'],
      },
      stump: {
        weight: 0.04,
        foliageHexes: [0xa48460],
        barkHex: 0x7a634d,
        allowedZones: ['forestEdge'],
      },
    },
  },
  tropical: {
    id: 'tropical',
    label: 'Archipiélago tropical',
    weights: {
      oak: 0.16,
      tallOval: 0.08,
      birch: 0,
      palm: 0.52,
      weepingOrUmbrella: 0.24,
      deadTree: 0,
      stump: 0,
      pine: 0,
      snowPine: 0,
      sakura: 0,
      bareFrostedTree: 0,
      bamboo: 0,
    },
    species: {
      palm: {
        weight: 0.52,
        foliageHexes: [0x349b3c, 0x56b640, 0x77c43c],
        barkHex: 0xa29076,
        allowedZones: ['beach', 'coastHigh', 'meadow'],
      },
      weepingOrUmbrella: {
        weight: 0.24,
        foliageHexes: [0x2d8d47, 0x59b044],
        barkHex: 0x8e6b4f,
        allowedZones: ['valley', 'river', 'clearing'],
      },
      oak: {
        weight: 0.16,
        foliageHexes: [0x2f8a48, 0x54b442],
        barkHex: 0x947052,
        allowedZones: ['meadow', 'corvo'],
      },
      tallOval: {
        weight: 0.08,
        foliageHexes: [0x3b9249, 0x62aa3c],
        barkHex: 0x8b684b,
        allowedZones: ['highLedge', 'ridge'],
      },
    },
  },
  autumn: {
    id: 'autumn',
    label: 'Bosque otoñal templado',
    weights: {
      oak: 0.42,
      tallOval: 0.22,
      birch: 0.28,
      palm: 0,
      weepingOrUmbrella: 0.05,
      deadTree: 0,
      stump: 0.03,
      pine: 0,
      snowPine: 0,
      sakura: 0,
      bareFrostedTree: 0,
      bamboo: 0,
    },
    species: {
      oak: {
        weight: 0.42,
        foliageHexes: [0xc9553b, 0xdf822c, 0x3b8a49],
        barkHex: 0x8c684a,
        allowedZones: ['meadow', 'valley', 'corvo', 'road'],
      },
      birch: {
        weight: 0.28,
        foliageHexes: [0xe5ba30, 0xf2d154, 0xd99028],
        barkHex: 0xd4ccc0,
        allowedZones: ['river', 'goaEdge', 'meadow'],
      },
      tallOval: {
        weight: 0.22,
        foliageHexes: [0xb8662c, 0xd69632, 0x5d8c3a],
        barkHex: 0x846247,
        allowedZones: ['highLedge', 'ridge', 'corvo'],
      },
      weepingOrUmbrella: {
        weight: 0.05,
        foliageHexes: [0xd99e2d, 0x8f9e38],
        barkHex: 0x8d694d,
        allowedZones: ['river', 'clearing'],
      },
      stump: {
        weight: 0.03,
        foliageHexes: [0xa48460],
        barkHex: 0x7a634d,
        allowedZones: ['forestEdge'],
      },
    },
  },
};

export interface DawnTreePlacement {
  x: number;
  y: number;
  z: number;
  scaleXZ: number;
  scaleY: number;
  rotY: number;
  radius: number;
  kind: 0 | 1; // 0 = temperate broadleaf, 1 = conifer/dry legacy slot
  speciesHint?: TreeSpeciesId;
  tintHex: number;
  isHero?: boolean;
}

/** Deterministic PRNG (mulberry32). Never uses Math.random(). */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededHash2d(ix: number, iz: number, seed: number): number {
  let h =
    (Math.imul(ix, 374761393) +
      Math.imul(iz, 668265263) +
      Math.imul(seed, 1442695041)) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function seededValueNoise2d(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = seededHash2d(ix, iz, seed);
  const b = seededHash2d(ix + 1, iz, seed);
  const c = seededHash2d(ix, iz + 1, seed);
  const d = seededHash2d(ix + 1, iz + 1, seed);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/**
 * Low-frequency deterministic grove field (~128 u macro + ~68 u secondary)
 * used to cluster trees into distinct bosquecillos separated by wide open meadows.
 */
export function getDawnGroveDensity(
  x: number,
  z: number,
  seed: number = DAWN_TREE_SEED,
): number {
  const macro = seededValueNoise2d(x / 132, z / 132, seed + 11);
  const detail = seededValueNoise2d(x / 64 + 13.7, z / 64 - 9.2, seed + 37);
  const fine = seededValueNoise2d(x / 48 - 7.3, z / 48 + 11.4, seed + 131);
  return macro * 0.50 + detail * 0.32 + fine * 0.18;
}

export type DawnRoadArchetype = 'meadow' | 'forest' | 'slope';

export interface DawnRoadArchetypeWeights {
  meadow: number;
  forest: number;
  slope: number;
}

const _roadArchNormScratch: Vec3Like = { x: 0, y: 1, z: 0 };

/**
 * Deterministic smooth weights for the 3 organic dirt-road archetypes along Isla Dawn:
 * - A (`meadow`, ~40%): open sunlit meadows, clear sightlines, grass biting edges & flowers
 * - B (`forest`, ~35%): shaded forest corridor (lanterns, rock clusters, low blue-green shrubs)
 * - C (`slope`, ~25%): hillside/riverbank stretch with embedded slate slabs & retaining rocks
 */
export function getDawnRoadArchetypeWeights(
  x: number,
  z: number,
  seed: number = DAWN_TREE_SEED,
): DawnRoadArchetypeWeights {
  const y = getExactRenderSurfaceHeight(x, z);
  getExactRenderSurfaceNormal(x, z, _roadArchNormScratch);
  const ny = _roadArchNormScratch.y;
  const mask = getDawnTerrainMask(x, z);
  const grove = getDawnGroveDensity(x, z, seed);
  const riverClr = mask.riverDist - mask.riverHalfWidth;
  const roadNoise = seededValueNoise2d(x / 92 + 31.7, z / 92 - 19.3, seed + 613);
  const microNoise = seededValueNoise2d(x / 44 - 8.2, z / 44 + 14.9, seed + 641);
  const bandNoise = roadNoise * 0.72 + microNoise * 0.28;

  // Slope/hillside affinity (Archetype C — ~25%, naturally tracks actual climbs & retaining terrain)
  const steepScore = smoothstep(0.996, 0.94, ny);
  const elevScore = smoothstep(20, 42, y);
  const riverScore = 1 - smoothstep(10, 42, riverClr);
  const slopeRaw = clamp(Math.max(steepScore, elevScore, riverScore) + (bandNoise - 0.5) * 0.14, 0, 1);

  // Shaded forest corridor affinity (Archetype B — ~35%, tracks dense groves & inland Corvo road)
  const dCorvo = Math.hypot(x - DAWN_ZONE_ANCHORS.mtCorvoPeak.x, z - DAWN_ZONE_ANCHORS.mtCorvoPeak.z);
  const corvoBias = (1 - smoothstep(180, 420, dCorvo)) * 0.04;
  const forestScore = clamp(grove + corvoBias + (bandNoise - 0.5) * 0.06, 0, 1);

  // Smooth continuous weights calibrated to actual Isla Dawn road percentiles (~40% A, ~35% B, ~25% C)
  const sW = smoothstep(0.72, 0.96, slopeRaw) * 2.2;
  const fW = (1 - smoothstep(0.78, 0.98, slopeRaw)) * smoothstep(0.41, 0.54, forestScore) * 1.45;
  const mW = (1 - smoothstep(0.78, 0.98, slopeRaw)) * (1 - smoothstep(0.43, 0.56, forestScore)) * 1.25 + 0.08;
  const sum = sW + fW + mW || 1;
  return {
    meadow: mW / sum,
    forest: fW / sum,
    slope: sW / sum,
  };
}

export function getDawnRoadArchetype(
  x: number,
  z: number,
  seed: number = DAWN_TREE_SEED,
): DawnRoadArchetype {
  const w = getDawnRoadArchetypeWeights(x, z, seed);
  if (w.slope >= w.forest && w.slope >= w.meadow) return 'slope';
  if (w.forest >= w.meadow) return 'forest';
  return 'meadow';
}

function getForestClearingMask(x: number, z: number, seed: number): number {
  // Medium-scale (~54 u) glade carving noise so dense forest zones open into 18–38 u clearings
  return seededValueNoise2d(x / 54 + 21.1, z / 54 - 16.4, seed + 251);
}

function getRiverClearanceAt(x: number, z: number, seed: number): number {
  // Irregular 10–20 u cleared corridor along the water edge
  return 10.0 + seededValueNoise2d(x / 72, z / 72, seed + 77) * 10.0;
}

/** 5 scenic golden-accent clusters across valley bends & eastern/Foosha meadows (~6–8% total). */
const GOLDEN_ACCENT_CENTERS: readonly { readonly x: number; readonly z: number; readonly r: number }[] = [
  { x: 470, z: -155, r: 95 },
  { x: 245, z: -115, r: 85 },
  { x: 520, z: 45, r: 72 },
  { x: 745, z: 165, r: 76 },
  { x: 860, z: 225, r: 68 },
];

/** 2 monumental hero broadleaf landmark trees (~2.85–3.05×) on open valley knolls. */
export const HERO_LANDMARK_SPOTS: readonly {
  readonly x: number;
  readonly z: number;
  readonly scale: number;
  readonly rotY: number;
  readonly tintHex: number;
}[] = [
  { x: 650, z: 220, scale: 2.86, rotY: 0.72, tintHex: DAWN_TREE_PALETTE.meadow },
  { x: 525, z: -155, scale: 3.05, rotY: 2.15, tintHex: 0xf4ae3c },
];

/** Single small scenic bamboo grove flanking Mt. Corvo shaded forest corridor (far from coast, Goa & Gray Terminal). */
export const DAWN_BAMBOO_GROVE_CENTER = {
  x: 467,
  z: 99,
  radius: 15.5,
  targetCount: 62,
} as const;

/**
 * Generates the single authoritative deterministic tree catalog shared across
 * LOD 0, LOD 1, LOD 2 (hemi-octahedral impostors), and trunk collision cylinders.
 */
export function generateDawnTreePlacements(
  spawnX: number,
  spawnZ: number,
  seed: number = DAWN_TREE_SEED,
): DawnTreePlacement[] {
  const rng = createSeededRng(seed);
  const trees: DawnTreePlacement[] = [];

  // Spatial bucket index for O(1) minimum trunk spacing checks
  const BUCKET = 16;
  const buckets = new Map<string, DawnTreePlacement[]>();
  const canFit = (x: number, z: number, minDist: number): boolean => {
    const bx = Math.floor(x / BUCKET);
    const bz = Math.floor(z / BUCKET);
    const cellSpan = Math.ceil(minDist / BUCKET);
    const minSq = minDist * minDist;
    for (let dz = -cellSpan; dz <= cellSpan; dz++) {
      for (let dx = -cellSpan; dx <= cellSpan; dx++) {
        const list = buckets.get(`${bx + dx},${bz + dz}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const t = list[i];
          const ddx = t.x - x;
          const ddz = t.z - z;
          if (ddx * ddx + ddz * ddz < minSq) return false;
        }
      }
    }
    return true;
  };
  const pushTree = (p: DawnTreePlacement) => {
    trees.push(p);
    const key = `${Math.floor(p.x / BUCKET)},${Math.floor(p.z / BUCKET)}`;
    let list = buckets.get(key);
    if (!list) {
      list = [];
      buckets.set(key, list);
    }
    list.push(p);
  };

  const nTmp: Vec3Like = { x: 0, y: 1, z: 0 };
  const evalSite = (x: number, z: number) => {
    if (!isInsideDawnIsland(x, z)) return null;
    // Keep exact spawn clearing free (~16 u), while allowing framing trees beyond
    if (Math.hypot(x - spawnX, z - spawnZ) < 16.0) return null;
    const roadDist = getDawnPathWorldDistance(x, z);
    // Roadbed (~3 u half-width) + ~6.5 u clear lateral margin = 100% open path
    if (roadDist < 9.5) return null;

    const mask = getDawnTerrainMask(x, z);
    // Goa flat upper plateau & Dadan clearing strictly cleared
    if (mask.goa > 0.14 || mask.dadan > 0.28) return null;

    const riverClr = mask.riverDist - mask.riverHalfWidth;
    if (riverClr < getRiverClearanceAt(x, z, seed)) return null;

    const y = getExactRenderSurfaceHeight(x, z);
    // Exclude low sandy beach & extreme rock summits
    if (y < 4.2 || y > 99) return null;

    getExactRenderSurfaceNormal(x, z, nTmp);
    // Strictly 0% trees on steep slopes / rock walls
    if (nTmp.y < 0.78) return null;

    return { y, ny: nTmp.y, mask, roadDist, riverClr };
  };

  // 1) Hero landmark trees in open meadow / river-valley vistas
  for (let i = 0; i < HERO_LANDMARK_SPOTS.length; i++) {
    const hs = HERO_LANDMARK_SPOTS[i];
    const site = evalSite(hs.x, hs.z);
    if (site && site.ny >= 0.90) {
      const scaleXZ = hs.scale * 1.04;
      pushTree({
        x: hs.x,
        y: site.y,
        z: hs.z,
        scaleXZ,
        scaleY: hs.scale,
        rotY: hs.rotY,
        radius: 0.44 * scaleXZ,
        kind: 0,
        tintHex: hs.tintHex,
        isHero: true,
      });
    }
  }

  const pickGroveTint = (
    x: number,
    z: number,
    groveVal: number,
    isForestZone: boolean,
    isFoosha: boolean,
  ): number => {
    for (let i = 0; i < GOLDEN_ACCENT_CENTERS.length; i++) {
      const gc = GOLDEN_ACCENT_CENTERS[i];
      if (Math.hypot(x - gc.x, z - gc.z) < gc.r) {
        return DAWN_TREE_PALETTE.goldenAccent;
      }
    }
    const n = seededValueNoise2d(x / 110, z / 110, seed + 509);
    if (isForestZone && n < 0.56) return DAWN_TREE_PALETTE.deepForest;
    if (isFoosha) return n < 0.58 ? DAWN_TREE_PALETTE.meadow : DAWN_TREE_PALETTE.warmOlive;
    if (groveVal > 0.60 && n < 0.46) return DAWN_TREE_PALETTE.deepForest;
    if (n > 0.72) return DAWN_TREE_PALETTE.warmOlive;
    return DAWN_TREE_PALETTE.meadow;
  };

  const activeBiome = ISLAND_TREE_BIOMES[ACTIVE_ISLAND_BIOME];
  const allowAlpinePine = activeBiome.weights.pine > 0;
  const allowDeadTree = activeBiome.weights.deadTree > 0;
  const allowStump = activeBiome.weights.stump > 0;
  const allowPalm = activeBiome.weights.palm > 0;

  const pickTreeKind = (
    y: number,
    ny: number,
    coastSdf: number,
    isForestZone: boolean,
    parentKind: 0 | 1 | null,
  ): 0 | 1 => {
    if (!allowAlpinePine) return 0;
    if (y > 38 || ny < 0.85) return rng() < 0.62 ? 1 : 0;
    if (y > 24 || coastSdf > -40) return rng() < 0.30 ? 1 : 0;
    if (parentKind === 1) return rng() < 0.58 ? 1 : 0;
    if (isForestZone && rng() < 0.12) return 1;
    return rng() < 0.08 ? 1 : 0;
  };

  const corvoX = DAWN_ZONE_ANCHORS.mtCorvoPeak.x;
  const corvoZ = DAWN_ZONE_ANCHORS.mtCorvoPeak.z;

  // 2) Balanced zone-masked grove centers with natural 18–38 u clearings inside forests
  const step = 30;
  for (let z = DAWN_HEIGHTFIELD_MIN_Z + 110; z <= DAWN_HEIGHTFIELD_MAX_Z - 110; z += step) {
    for (let x = DAWN_HEIGHTFIELD_MIN_X + 110; x <= DAWN_HEIGHTFIELD_MAX_X - 110; x += step) {
      const jx = x + (rng() - 0.5) * step * 0.84;
      const jz = z + (rng() - 0.5) * step * 0.84;
      const site = evalSite(jx, jz);
      if (!site) continue;

      // Gray Terminal: barren waste — gnarled leafless dead trees & rooted stumps ONLY (zero lush pines!)
      if (site.mask.gray > 0.16) {
        if (!allowDeadTree && !allowStump) continue;
        const density = site.mask.gray > 0.50 ? 0.52 : 0.62;
        if (rng() > density) continue;
        if (!canFit(jx, jz, 10.5)) continue;
        const isStump = allowStump && (!allowDeadTree || rng() < 0.34);
        if (isStump) {
          const sBase = 1.05 + rng() * 0.55;
          pushTree({
            x: jx,
            y: site.y,
            z: jz,
            scaleXZ: sBase * (0.94 + rng() * 0.22),
            scaleY: sBase * (0.85 + rng() * 0.30),
            rotY: rng() * Math.PI * 2,
            radius: 0.56 * sBase,
            kind: 0,
            speciesHint: 'stump',
            tintHex: 0x7a634d,
          });
        } else {
          const base = 1.08 + rng() * 0.54;
          const scaleXZ = base * (0.92 + rng() * 0.18);
          const scaleY = base * (0.96 + rng() * 0.24);
          pushTree({
            x: jx,
            y: site.y,
            z: jz,
            scaleXZ,
            scaleY,
            rotY: rng() * Math.PI * 2,
            radius: 0.42 * scaleXZ,
            kind: 0,
            speciesHint: 'deadTree',
            tintHex: 0x6e6359,
          });
        }
        continue;
      }

      const dCorvo = Math.hypot(jx - corvoX, jz - corvoZ);
      const isCorvoSlope = dCorvo > 55 && dCorvo < 340 && site.y >= 12 && site.y <= 66;
      const isHighLedge = site.y > 54;
      const isFoosha = site.mask.foosha > 0.18;
      const isNearCoast = site.mask.coastSdf > -58;
      const isNearMainRoad = site.roadDist < 42;
      const isNearRiver = site.riverClr < 36;
      const isCliffFoot =
        site.y >= 14 &&
        site.y <= 52 &&
        site.mask.coastSdf < -55 &&
        !isFoosha &&
        !isNearMainRoad;

      const groveVal = getDawnGroveDensity(jx, jz, seed);
      const clearingVal = getForestClearingMask(jx, jz, seed);
      const isTrueForestZone = isCorvoSlope || isCliffFoot;

      let groveChance = 0;
      let motherMin = 1;
      let motherMax = 1;
      let satMin = 1;
      let satMax = 3;

      if (isHighLedge) {
        // Windswept pine & transitional clusters on upper plateaus/crests with airy gaps
        groveChance = clearingVal < 0.27 ? 0.04 : groveVal > 0.42 ? 0.46 : 0.14;
        motherMin = 1;
        motherMax = 1;
        satMin = 0;
        satMax = 2;
      } else if (isNearMainRoad) {
        // Alternating shade trees & pairs hugging road margins (roadbed + 6.5 u kept 100% open!)
        groveChance = groveVal > 0.45 ? 0.52 : groveVal > 0.24 ? 0.30 : 0.14;
        motherMin = 1;
        motherMax = 1;
        satMin = 1;
        satMax = 2;
      } else if (isFoosha || isNearCoast) {
        // Open Mondstadt-style coastal meadows with micro-groves (2–4) & lone shade trees (~18–30% visual cover)
        groveChance = groveVal > 0.48 ? 0.48 : groveVal > 0.28 ? 0.28 : 0.12;
        motherMin = 1;
        motherMax = 1;
        satMin = 1;
        satMax = 2;
      } else if (isNearRiver) {
        // Clean readable river corridor with picturesque 2–4 tree bend clusters
        groveChance = groveVal > 0.40 ? 0.58 : groveVal > 0.26 ? 0.30 : 0.08;
        motherMin = 1;
        motherMax = 1;
        satMin = 1;
        satMax = 3;
      } else if (isTrueForestZone) {
        // True forests broken up by natural 18–38 u green clearings (frees ~30% for empty plains!)
        if (clearingVal < 0.29) {
          groveChance = 0.0;
        } else {
          groveChance = groveVal > 0.43 ? 0.72 : groveVal > 0.36 ? 0.30 : 0.0;
        }
        motherMin = 1;
        motherMax = 2;
        satMin = 1;
        satMax = 4;
      } else {
        // Rolling valley plains: balanced groves alternating with open grass corridors
        groveChance = groveVal > 0.42 ? 0.68 : groveVal > 0.26 ? 0.40 : 0.18;
        motherMin = 1;
        motherMax = 1;
        satMin = 1;
        satMax = 3;
      }

      if (rng() > groveChance) continue;
      if (HERO_LANDMARK_SPOTS.some((hs) => Math.hypot(jx - hs.x, jz - hs.z) < 28)) continue;

      const groveTint = pickGroveTint(jx, jz, groveVal, isTrueForestZone, isFoosha);
      const numMothers =
        motherMax > motherMin && rng() < 0.48 ? motherMax : motherMin;

      for (let m = 0; m < numMothers; m++) {
        const mAng = rng() * Math.PI * 2;
        const mDist = m === 0 ? 0 : 7.0 + rng() * 6.5;
        const mx = jx + Math.cos(mAng) * mDist;
        const mz = jz + Math.sin(mAng) * mDist;
        const ms = evalSite(mx, mz);
        if (!ms || ms.mask.gray > 0.20) continue;
        if (HERO_LANDMARK_SPOTS.some((hs) => Math.hypot(mx - hs.x, mz - hs.z) < 24)) continue;
        if (!canFit(mx, mz, 5.6)) continue;

        const kind = pickTreeKind(ms.y, ms.ny, ms.mask.coastSdf, isTrueForestZone, null);
        const base = isNearMainRoad || isFoosha ? 1.28 + rng() * 0.60 : 1.62 + rng() * 0.60;
        const tallPineBoost = kind === 1 && ms.y > 26 ? 1.18 : 1.0;
        const scaleY = base * tallPineBoost * (0.96 + rng() * 0.16);
        const scaleXZ = base * (0.92 + rng() * 0.12);
        const tintHex =
          groveTint === DAWN_TREE_PALETTE.goldenAccent
            ? rng() < 0.85
              ? DAWN_TREE_PALETTE.goldenAccent
              : DAWN_TREE_PALETTE.warmOlive
            : rng() < 0.80
              ? groveTint
              : groveTint === DAWN_TREE_PALETTE.deepForest
                ? DAWN_TREE_PALETTE.meadow
                : DAWN_TREE_PALETTE.warmOlive;

        pushTree({
          x: mx,
          y: ms.y,
          z: mz,
          scaleXZ,
          scaleY,
          rotY: rng() * Math.PI * 2,
          radius: 0.44 * scaleXZ,
          kind,
          tintHex,
        });

        // Satellite younger trees gathered loosely around each mother tree
        const numSats = satMin + Math.floor(rng() * (satMax - satMin + 1));
        for (let s = 0; s < numSats; s++) {
          const sAng = (s / Math.max(1, numSats)) * Math.PI * 2 + (rng() - 0.5) * 0.85;
          const sDist = 7.8 + rng() * 13.0;
          const sx = mx + Math.cos(sAng) * sDist;
          const sz = mz + Math.sin(sAng) * sDist;
          const ss = evalSite(sx, sz);
          if (!ss || ss.mask.gray > 0.20) continue;
          if (isTrueForestZone && getForestClearingMask(sx, sz, seed) < 0.25) continue;
          if (HERO_LANDMARK_SPOTS.some((hs) => Math.hypot(sx - hs.x, sz - hs.z) < 24)) continue;
          if (!canFit(sx, sz, 5.6)) continue;

          const sKind = pickTreeKind(ss.y, ss.ny, ss.mask.coastSdf, isTrueForestZone, kind);
          const sBase = isNearMainRoad || isFoosha ? 0.78 + rng() * 0.52 : 0.90 + rng() * 0.52;
          const sTallBoost = sKind === 1 && ss.y > 26 ? 1.15 : 1.0;
          const sScaleY = sBase * sTallBoost * (0.94 + rng() * 0.16);
          const sScaleXZ = sBase * (0.92 + rng() * 0.12);
          const sTintHex =
            tintHex === DAWN_TREE_PALETTE.goldenAccent
              ? rng() < 0.78
                ? DAWN_TREE_PALETTE.goldenAccent
                : DAWN_TREE_PALETTE.warmOlive
              : rng() < 0.76
                ? groveTint
                : DAWN_TREE_PALETTE.meadow;

          pushTree({
            x: sx,
            y: ss.y,
            z: sz,
            scaleXZ: sScaleXZ,
            scaleY: sScaleY,
            rotY: rng() * Math.PI * 2,
            radius: 0.42 * sScaleXZ,
            kind: sKind,
            tintHex: sTintHex,
          });
        }
      }
    }
  }

  // 3) Secondary deterministic micro-grove & lone-tree layer ONLY inside genuinely bare plains/coast
  //    (eliminates empty green "deserts" every ~35–58 u while keeping carved forest clearings & roads clean!)
  const meadowStep = 38;
  for (let z = DAWN_HEIGHTFIELD_MIN_Z + 120; z <= DAWN_HEIGHTFIELD_MAX_Z - 120; z += meadowStep) {
    for (let x = DAWN_HEIGHTFIELD_MIN_X + 120; x <= DAWN_HEIGHTFIELD_MAX_X - 120; x += meadowStep) {
      const fx = x + (rng() - 0.5) * meadowStep * 0.76;
      const fz = z + (rng() - 0.5) * meadowStep * 0.76;
      const site = evalSite(fx, fz);
      if (!site || site.mask.gray > 0.18) continue;

      // Skip carved glades inside Mt. Corvo/cliff-foot forests so intentional clearings breathe
      const dCorvo = Math.hypot(fx - corvoX, fz - corvoZ);
      const inForestZone =
        (dCorvo > 55 && dCorvo < 340 && site.y >= 12 && site.y <= 66) ||
        (site.y >= 14 && site.y <= 52 && site.mask.coastSdf < -55 && site.mask.foosha <= 0.18 && site.roadDist >= 42);
      if (inForestZone) continue;

      const isRoadside = site.roadDist < 36;
      // Only populate empty patches with zero trees within ~22–25 u
      if (!canFit(fx, fz, isRoadside ? 22.0 : 25.0)) continue;
      if (rng() > 0.85) continue;

      const microTint = pickGroveTint(fx, fz, 0.52, false, site.mask.foosha > 0.18);
      const adultKind = pickTreeKind(site.y, site.ny, site.mask.coastSdf, false, null);
      // Mix medium-large adults (1.15–1.55×) with younger companions (0.70–0.95×)
      const aBase = 1.15 + rng() * 0.40;
      const aScaleY = aBase * (adultKind === 1 && site.y > 22 ? 1.14 : 1.0) * (0.95 + rng() * 0.12);
      const aScaleXZ = aBase * (0.93 + rng() * 0.11);
      pushTree({
        x: fx,
        y: site.y,
        z: fz,
        scaleXZ: aScaleXZ,
        scaleY: aScaleY,
        rotY: rng() * Math.PI * 2,
        radius: 0.43 * aScaleXZ,
        kind: adultKind,
        tintHex: microTint,
      });

      // Add 1–3 young/medium companions on open meadows (0–1 near road margins)
      const compCount = isRoadside ? (rng() < 0.55 ? 1 : 0) : 1 + Math.floor(rng() * 3);
      for (let c = 0; c < compCount; c++) {
        const ca = (c / Math.max(1, compCount)) * Math.PI * 2 + (rng() - 0.5) * 0.9;
        const cd = 7.2 + rng() * 10.5;
        const cx = fx + Math.cos(ca) * cd;
        const cz = fz + Math.sin(ca) * cd;
        const cs = evalSite(cx, cz);
        if (!cs || cs.mask.gray > 0.18 || !canFit(cx, cz, 6.0)) continue;
        const cKind = pickTreeKind(cs.y, cs.ny, cs.mask.coastSdf, false, adultKind);
        const cBase = 0.70 + rng() * 0.28;
        pushTree({
          x: cx,
          y: cs.y,
          z: cz,
          scaleXZ: cBase * (0.94 + rng() * 0.10),
          scaleY: cBase * (cKind === 1 && cs.y > 22 ? 1.12 : 1.0) * (0.95 + rng() * 0.12),
          rotY: rng() * Math.PI * 2,
          radius: 0.41 * cBase,
          kind: cKind,
          tintHex: rng() < 0.75 ? microTint : DAWN_TREE_PALETTE.meadow,
        });
      }
    }
  }

  // 4) Dedicated coastal palm pass — organic clusters (2–4) + lone palms leaning toward the sea
  // Strictly dry sandy beach belt (waterLevel + 0.6 .. + 6.5 u, normal.y >= 0.78, 0 on cliffs/Goa/Gray)
  if (allowPalm) {
    const computeSeaYaw = (px: number, pz: number, jitterRad: number): number => {
      // Finite-difference gradient of coastSdf points downhill directly toward the ocean (coastSdf -> 0)
      const eps = 2.0;
      const gx = getDawnTerrainMask(px + eps, pz).coastSdf - getDawnTerrainMask(px - eps, pz).coastSdf;
      const gz = getDawnTerrainMask(px, pz + eps).coastSdf - getDawnTerrainMask(px, pz - eps).coastSdf;
      const seaLen = Math.hypot(gx, gz);
      const seaAng = seaLen > 1e-4 ? Math.atan2(gz / seaLen, gx / seaLen) : Math.atan2(pz, px);
      // Local PALM_CROWN_CENTER leans toward (1.36, 0.28) -> local lean angle atan2(0.28, 1.36)
      const localLeanAng = Math.atan2(0.28, 1.36);
      // Three.js Y rotation transforms (x, z) by angle -rotY in the XZ plane
      return localLeanAng - seaAng + jitterRad;
    };

    const pickPalmTint = (): number => {
      const r = rng();
      if (r < 0.12) return 0x91ab3c; // ~12% warm olive-gold accent
      if (r < 0.46) return 0x43a63b; // bright tropical green
      if (r < 0.76) return 0x2e8c48; // lush wet emerald
      return 0x6fb83a; // sunlit lime
    };

    const isValidPalmSpot = (px: number, pz: number): { y: number; coastSdf: number; foosha: number } | null => {
      if (!isInsideDawnIsland(px, pz)) return null;
      if (Math.hypot(px - spawnX, pz - spawnZ) < 18.0) return null;
      if (getDawnPathWorldDistance(px, pz) < 8.5) return null;
      const m = getDawnTerrainMask(px, pz);
      if (m.goa > 0.08 || m.gray > 0.08 || m.dadan > 0.18) return null;
      // Keep strictly on dry beach just behind surf line (never submerged or deep inland)
      if (m.coastSdf < -38.0 || m.coastSdf > -5.0) return null;
      if (m.riverDist - m.riverHalfWidth < 11.0) return null;
      const y = getExactRenderSurfaceHeight(px, pz);
      if (y < DAWN_SEA_LEVEL + 0.6 || y > DAWN_SEA_LEVEL + 6.5) return null;
      getExactRenderSurfaceNormal(px, pz, nTmp);
      if (nTmp.y < 0.78) return null;
      return { y, coastSdf: m.coastSdf, foosha: m.foosha };
    };

    // Collect valid sandy shoreline anchors, prioritizing closer-to-water beach spots & visible bays
    const palmCandidates: Array<{ x: number; z: number; y: number; priority: number }> = [];
    const palmScanStep = 14;
    for (let z = DAWN_HEIGHTFIELD_MIN_Z + 70; z <= DAWN_HEIGHTFIELD_MAX_Z - 70; z += palmScanStep) {
      for (let x = DAWN_HEIGHTFIELD_MIN_X + 70; x <= DAWN_HEIGHTFIELD_MAX_X - 70; x += palmScanStep) {
        const px = x + (rng() - 0.5) * palmScanStep * 0.78;
        const pz = z + (rng() - 0.5) * palmScanStep * 0.78;
        const info = isValidPalmSpot(px, pz);
        if (!info) continue;
        // Prefer closer-to-water beach rim + Foosha/eastern visible bays, keeping organic open stretches
        const shoreScore = 0.55 + smoothstep(-36.0, -7.0, Math.min(-7.0, info.coastSdf)) * 0.45;
        const bayBoost = info.foosha > 0.15 ? 0.35 : px > 0 ? 0.18 : 0.0;
        const waveGap = Math.sin(px * 0.011 + pz * 0.013) * 0.5 + 0.5;
        if (waveGap < 0.24 && info.foosha < 0.2) continue;
        palmCandidates.push({
          x: px,
          z: pz,
          y: info.y,
          priority: shoreScore + bayBoost + rng() * 0.55,
        });
      }
    }
    // Sort deterministically by shoreline priority so we get balanced iconic groves across bays
    palmCandidates.sort((a, b) => b.priority - a.priority);

    const TARGET_PALMS = 74;
    let placedPalms = 0;
    const minGroupSpacing = 38.0;
    const placedCenters: Array<[number, number]> = [];

    for (let ci = 0; ci < palmCandidates.length && placedPalms < TARGET_PALMS; ci++) {
      const cand = palmCandidates[ci];
      // Leave wide open sandy beach stretches between palm clusters (~38 u apart)
      let tooCloseCluster = false;
      for (let k = 0; k < placedCenters.length; k++) {
        if (Math.hypot(cand.x - placedCenters[k][0], cand.z - placedCenters[k][1]) < minGroupSpacing) {
          tooCloseCluster = true;
          break;
        }
      }
      if (tooCloseCluster) continue;
      if (!canFit(cand.x, cand.z, 6.2)) continue;

      placedCenters.push([cand.x, cand.z]);
      // Alternate natural clusters of 2–4 fanned palms (~72%) with dramatic lone palms (~28%)
      const roll = rng();
      const clusterSize = roll < 0.28 ? 1 : roll < 0.58 ? 2 : roll < 0.86 ? 3 : 4;
      const baseScaleY = 0.92 + rng() * 0.62; // ~7.6..12.7 u (tall coastal hero palm)
      const baseScaleXZ = 0.88 + rng() * 0.34;
      const baseJitter = (rng() - 0.5) * 1.15; // +/- ~33 deg natural lateral lean around seaward vector
      pushTree({
        x: cand.x,
        y: cand.y,
        z: cand.z,
        scaleXZ: baseScaleXZ,
        scaleY: baseScaleY,
        rotY: computeSeaYaw(cand.x, cand.z, baseJitter),
        radius: 0.35 * baseScaleXZ,
        kind: 0,
        speciesHint: 'palm',
        tintHex: pickPalmTint(),
      });
      placedPalms++;

      for (let si = 1; si < clusterSize && placedPalms < TARGET_PALMS; si++) {
        // Fan companions out naturally away from the primary trunk (3.2..7.2 u apart)
        const ang = (si / Math.max(1, clusterSize - 1)) * Math.PI * 1.45 + rng() * 0.95;
        const dist = 3.2 + rng() * 4.0;
        const cx = cand.x + Math.cos(ang) * dist;
        const cz = cand.z + Math.sin(ang) * dist;
        const cInfo = isValidPalmSpot(cx, cz);
        if (!cInfo || !canFit(cx, cz, 2.9)) continue;
        // Fan lean angle slightly outward from cluster center while still biasing seaward
        const fanBias = (si % 2 === 0 ? 1 : -1) * (0.44 + rng() * 0.28); // +/-25..41 deg fan
        const cScaleY = 0.92 + rng() * 0.72; // ~7.6..13.5 u height variation
        const cScaleXZ = 0.85 + rng() * 0.38;
        pushTree({
          x: cx,
          y: cInfo.y,
          z: cz,
          scaleXZ: cScaleXZ,
          scaleY: cScaleY,
          rotY: computeSeaYaw(cx, cz, fanBias),
          radius: 0.33 * cScaleXZ,
          kind: 0,
          speciesHint: 'palm',
          tintHex: pickPalmTint(),
        });
        placedPalms++;
      }
    }
  }

  // 5) Rare forest-edge rooted stumps (strictly away from roads/beaches/Goa)
  if (allowStump) {
    const stumpStep = 92;
    for (let z = DAWN_HEIGHTFIELD_MIN_Z + 140; z <= DAWN_HEIGHTFIELD_MAX_Z - 140; z += stumpStep) {
      for (let x = DAWN_HEIGHTFIELD_MIN_X + 140; x <= DAWN_HEIGHTFIELD_MAX_X - 140; x += stumpStep) {
        const sx = x + (rng() - 0.5) * 62;
        const sz = z + (rng() - 0.5) * 62;
        const site = evalSite(sx, sz);
        if (!site || site.mask.gray > 0.16 || site.y < 8.5 || site.mask.coastSdf > -46) continue;
        if (rng() > 0.28 || !canFit(sx, sz, 7.5)) continue;
        const sBase = 0.96 + rng() * 0.42;
        pushTree({
          x: sx,
          y: site.y,
          z: sz,
          scaleXZ: sBase * (0.94 + rng() * 0.18),
          scaleY: sBase * (0.86 + rng() * 0.24),
          rotY: rng() * Math.PI * 2,
          radius: 0.54 * sBase,
          kind: 0,
          speciesHint: 'stump',
          tintHex: 0x7a634d,
        });
      }
    }
  }

  return trees;
}

