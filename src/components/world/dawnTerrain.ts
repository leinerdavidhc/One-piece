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
  rockLight: 0x9a6d44,
  rockMid: 0x774f30,
  rockDark: 0x543620,
  rockCrevice: 0x3d3138,
  grassWarm: 0x76ca48,
  grassBase: 0x4ca83a,
  grassShade: 0x337f38,
  fooshaLight: 0x80d650,
  fooshaDark: 0x54b23c,
  goaStone: 0xe3dac8,
  goaStoneEdge: 0xc2b69f,
  grayTerminal: 0x857d73,
  grayTerminalDark: 0x676058,
  sandDry: 0xedd6a6,
  sandWet: 0xae8f5f,
  pathCenter: 0xe2c38a,
  pathEdge: 0xc49f66,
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

  // 4) Mt. Corvo / Monte Colubo (south-center rugged ridge peninsula: ~62..82 u)
  const cx = BASE_ZONE_ANCHORS.mtCorvoPeak.x;
  const cz = BASE_ZONE_ANCHORS.mtCorvoPeak.z;
  const corvoDist = Math.hypot((bx - cx) * 1.12, (bz - (cz + 6)) * 0.68);
  if (corvoDist < 24) {
    const cone = Math.pow(clamp(1 - corvoDist / 22.0, 0, 1), 1.36);
    const ridges = (ridgeNoise(bx * 0.85, bz * 0.85) - 0.35) * 10.5 * smoothstep(2.5, 11, corvoDist);
    const corvoTarget = 11.0 + cone * 72.0 + ridges * (1 - smoothstep(0, 3.6, corvoDist));
    const corvoBlend = 1 - smoothstep(12, 23.5, corvoDist);
    h = mix(h, Math.max(h, corvoTarget), corvoBlend);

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
    const midStep = smoothstep(13.2, 11.2, Math.hypot(bx - gx, bz - (gz - 5.2)));
    const royalStep = smoothstep(6.8, 5.0, goaPeakDist);

    let goaHeight = outerHeight;
    goaHeight = mix(goaHeight, 28.0, midStep);
    goaHeight = mix(goaHeight, 49.0, royalStep);
    h = mix(h, goaHeight, goaBlend);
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
 * Extra-smooth continuous world-space terrain normal (eps = 2.1 u) shared seamlessly
 * across chunk borders so cliff faces never show faceted triangle edges or seams.
 */
export function getDawnTerrainSmoothNormal<T extends Vec3Like = Vec3Like>(
  x: number,
  z: number,
  target?: T,
): T {
  const eps = 2.1;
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
  if (ny < 0.75) {
    surfaceType = 'rock';
  } else if (ny < 0.86 || mask.path > 0.45 || mask.gray > 0.5) {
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
