import * as THREE from 'three';

export type DawnAreaId = 'goa_kingdom' | 'mt_corvo' | 'foosha_village';

export interface DawnLabelAnchor {
  id: DawnAreaId;
  label: string;
  /** Local position inside the returned dawnIslandGroup (scaled to globe units) */
  localPos: THREE.Vector3;
}

export interface DawnIslandHandle {
  group: THREE.Group;
  lodFar: THREE.Group;
  lodMid: THREE.Group;
  lodNear: THREE.Group;
  labels: ReadonlyArray<DawnLabelAnchor>;
  disposables: Array<{ dispose: () => void }>;
  update: (simTime: number, dt: number, paused: boolean) => void;
}

// Target island width on the globe sphere (~0.275 units across on R=1.66)
const RAW_ISLAND_WIDTH = 43.6;
const TARGET_GLOBE_WIDTH = 0.275;
const ISLAND_SCALE = TARGET_GLOBE_WIDTH / RAW_ISLAND_WIDTH;
// Sunken skirt depth in local unscaled units (~ -0.025 world units inside sphere)
const SUNKEN_BASE_Y = -0.025 / ISLAND_SCALE;

// Master silhouette contour extracted from clean zenithal Dawn Island map (Image A)
// Local space: X = West(-) -> East(+), Z = North(-) -> South(+), Y = outward normal
const ISLAND_OUTLINE: ReadonlyArray<readonly [number, number]> = [
  [-21.2, 8.4],
  [-20.6, 13.2],
  [-17.8, 14.2],
  [-14.2, 12.6],
  [-11.8, 11.4],
  [-8.8, 11.6],
  [-4.8, 11.6],
  [-1.8, 11.2],
  [-0.2, 8.8],
  [2.2, 8.6],
  [3.6, 11.6],
  [5.2, 13.6],
  [7.4, 12.0],
  [9.2, 9.6],
  [12.0, 9.6],
  [14.8, 10.6],
  [17.6, 10.4],
  [20.2, 8.2],
  [22.4, 4.6],
  [22.2, 0.4],
  [20.4, -3.2],
  [18.8, -5.8],
  [16.8, -8.4],
  [16.2, -11.6],
  [14.2, -12.8],
  [12.0, -10.8],
  [9.6, -11.8],
  [5.8, -12.8],
  [1.4, -12.6],
  [-3.8, -13.2],
  [-8.8, -12.4],
  [-13.4, -10.2],
  [-16.4, -8.4],
  [-18.8, -3.2],
  [-20.4, 2.8],
];

// Slightly expanded outline for coastal surf foam skirt
const FOAM_OUTLINE: ReadonlyArray<readonly [number, number]> = ISLAND_OUTLINE.map(([x, z]) => {
  const len = Math.hypot(x, z) || 1;
  return [x + (x / len) * 1.65, z + (z / len) * 1.65] as const;
});

// Stepped brown cliff walls framing West, North & Central-North (Image A)
const CLIFF_TIER_1: ReadonlyArray<readonly [number, number]> = [
  [-18.8, 11.4],
  [-17.2, 12.2],
  [-14.4, 9.8],
  [-12.6, 2.6],
  [-9.8, -0.4],
  [-4.2, -1.6],
  [-0.6, 0.6],
  [2.2, 2.4],
  [7.8, 2.2],
  [13.4, 2.2],
  [17.4, 2.8],
  [16.6, -2.0],
  [13.6, -4.6],
  [11.2, -7.8],
  [12.2, -10.2],
  [6.4, -11.2],
  [-2.6, -12.0],
  [-11.0, -9.6],
  [-16.6, -5.6],
  [-18.6, 2.4],
];

const CLIFF_TIER_2: ReadonlyArray<readonly [number, number]> = [
  [-16.8, 7.6],
  [-14.6, 3.2],
  [-11.8, -1.6],
  [-6.2, -2.6],
  [-1.2, -2.0],
  [1.4, -1.2],
  [-0.4, -6.2],
  [-4.8, -9.8],
  [-11.2, -8.4],
  [-15.6, -4.0],
  [-16.8, 2.2],
];

const CLIFF_TIER_3: ReadonlyArray<readonly [number, number]> = [
  [-9.2, -5.6],
  [-6.2, -4.4],
  [-2.8, -5.4],
  [-3.2, -7.8],
  [-7.2, -8.4],
  [-9.8, -7.2],
];

// Mt. Corvo ridge (south-center)
const MT_CORVO_RIDGE: ReadonlyArray<readonly [number, number]> = [
  [3.0, 7.4],
  [4.0, 11.4],
  [5.8, 12.2],
  [7.6, 10.6],
  [8.4, 7.4],
  [6.8, 5.2],
  [4.2, 5.6],
];

// Winding river path in 3D (cascades across northern terrace into northeast cove)
const RIVER_POINTS: ReadonlyArray<readonly [number, number, number]> = [
  [-2.6, 3.30, -6.2],
  [-0.2, 2.12, -5.2],
  [2.2, 2.06, -3.6],
  [4.8, 2.06, -4.6],
  [7.4, 2.06, -4.4],
  [10.2, 2.06, -5.6],
  [12.4, 1.85, -7.8],
  [14.2, 0.76, -10.4],
  [15.0, 0.72, -12.6],
];

// Beige dirt roads linking Gray Terminal, Mt. Corvo & Foosha Village
const ROAD_GRAY_TO_FOOSHA: ReadonlyArray<readonly [number, number, number]> = [
  [1.6, 0.72, 6.4],
  [3.0, 0.72, 3.8],
  [5.2, 0.72, 2.2],
  [8.4, 0.72, 2.5],
  [11.4, 0.80, 4.2],
  [13.4, 0.80, 6.2],
  [15.4, 0.80, 7.6],
  [16.0, 0.78, 10.1],
];

const ROAD_CORVO_BRANCH: ReadonlyArray<readonly [number, number, number]> = [
  [8.0, 0.74, 2.6],
  [7.0, 0.74, 4.6],
  [5.8, 1.18, 6.6],
  [5.2, 1.38, 8.6],
];

const ROAD_FOOSHA_NORTH: ReadonlyArray<readonly [number, number, number]> = [
  [15.4, 0.80, 7.6],
  [15.6, 0.86, 5.8],
  [16.4, 1.08, 4.2],
  [18.8, 1.08, 4.6],
];

const ROAD_FOOSHA_WEST: ReadonlyArray<readonly [number, number, number]> = [
  [13.4, 0.80, 6.2],
  [12.0, 0.80, 7.6],
  [11.2, 0.80, 8.9],
];

const _dummy = new THREE.Object3D();

function createToonGradientMap(): THREE.DataTexture {
  const data = new Uint8Array([
    110, 110, 110, 255,
    188, 188, 188, 255,
    255, 255, 255, 255,
  ]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function createSmoothShape(pts: ReadonlyArray<readonly [number, number]>): THREE.Shape {
  const shape = new THREE.Shape();
  shape.moveTo(pts[0][0], -pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    shape.lineTo(pts[i][0], -pts[i][1]);
  }
  shape.closePath();
  return shape;
}

function pointInPoly(
  px: number,
  pz: number,
  poly: ReadonlyArray<readonly [number, number]>
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    const intersect =
      zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToPolyEdge(
  px: number,
  pz: number,
  poly: ReadonlyArray<readonly [number, number]>
): number {
  let minD = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0];
    const az = poly[j][1];
    const bx = poly[i][0];
    const bz = poly[i][1];
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
    const d = Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
    if (d < minD) minD = d;
  }
  return minD;
}

function seededRand(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s * 1664525 + 1013904223) | 0;
    return ((s >>> 0) % 100000) / 100000;
  };
}

function buildExtrudedLayer(
  pts: ReadonlyArray<readonly [number, number]>,
  depth: number,
  yBase: number,
  bevelSize: number,
  bevelThickness: number,
  material: THREE.Material,
  disposables: Array<{ dispose: () => void }>
): THREE.Mesh {
  const shape = createSmoothShape(pts);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 2,
    curveSegments: 8,
  });
  geo.rotateX(-Math.PI / 2);
  geo.computeVertexNormals();
  disposables.push(geo);
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.y = yBase;
  return mesh;
}

function buildRoadRibbon(
  pts: ReadonlyArray<readonly [number, number, number]>,
  width: number,
  yOffset: number,
  material: THREE.Material,
  disposables: Array<{ dispose: () => void }>
): THREE.Mesh {
  const curve = new THREE.CatmullRomCurve3(
    pts.map(([x, y, z]) => new THREE.Vector3(x, y + yOffset, z))
  );
  const segs = Math.max(24, pts.length * 10);
  const positions: number[] = [];
  const indices: number[] = [];
  const up = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = curve.getPoint(t);
    const tangent = curve.getTangent(t).normalize();
    const right = new THREE.Vector3().crossVectors(tangent, up).normalize();
    const half = width * 0.5;
    positions.push(p.x - right.x * half, p.y, p.z - right.z * half);
    positions.push(p.x + right.x * half, p.y, p.z + right.z * half);
    if (i < segs) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  disposables.push(geo);
  return new THREE.Mesh(geo, material);
}

/**
 * Curves horizontal coastal vertices downward to hug the planet sphere curvature
 * so foam edges and submerged skirts never float above the curved ocean.
 */
function curveGeometryToSphere(
  geo: THREE.BufferGeometry,
  globeRadius: number,
  extraOffsetLocal = 0
) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const rSq = globeRadius * globeRadius;
  for (let i = 0; i < pos.count; i++) {
    const lx = pos.getX(i);
    const ly = pos.getY(i);
    const lz = pos.getZ(i);
    const wx = lx * ISLAND_SCALE;
    const wz = lz * ISLAND_SCALE;
    const radSq = wx * wx + wz * wz;
    const dropWorld = globeRadius - Math.sqrt(Math.max(0.01, rSq - radSq));
    pos.setY(i, ly - dropWorld / ISLAND_SCALE + extraOffsetLocal);
  }
  pos.needsUpdate = true;
}

function buildAnimeHouse(
  w: number,
  h: number,
  d: number,
  wallMat: THREE.Material,
  roofMat: THREE.Material,
  trimMat: THREE.Material,
  disposables: Array<{ dispose: () => void }>
): THREE.Group {
  const g = new THREE.Group();
  const bodyGeo = new THREE.BoxGeometry(w, h, d);
  const body = new THREE.Mesh(bodyGeo, wallMat);
  body.position.y = h * 0.5;
  g.add(body);

  const roofH = h * 0.62;
  const roofGeo = new THREE.ConeGeometry(Math.max(w, d) * 0.78, roofH, 4);
  roofGeo.rotateY(Math.PI / 4);
  const roof = new THREE.Mesh(roofGeo, roofMat);
  roof.scale.set(w / Math.max(w, d) + 0.14, 1, d / Math.max(w, d) + 0.14);
  roof.position.y = h + roofH * 0.45;
  g.add(roof);

  const doorGeo = new THREE.BoxGeometry(w * 0.24, h * 0.44, 0.06);
  const door = new THREE.Mesh(doorGeo, trimMat);
  door.position.set(0, h * 0.22, d * 0.51);
  g.add(door);

  disposables.push(bodyGeo, roofGeo, doorGeo);
  return g;
}

function buildWindmill(
  scale: number,
  wallMat: THREE.Material,
  roofMat: THREE.Material,
  bladeMat: THREE.Material,
  woodMat: THREE.Material,
  disposables: Array<{ dispose: () => void }>
): { group: THREE.Group; rotor: THREE.Group } {
  const group = new THREE.Group();
  const towerH = 2.0 * scale;
  const towerGeo = new THREE.CylinderGeometry(0.42 * scale, 0.62 * scale, towerH, 12);
  const tower = new THREE.Mesh(towerGeo, wallMat);
  tower.position.y = towerH * 0.5;
  group.add(tower);

  const collarGeo = new THREE.CylinderGeometry(0.46 * scale, 0.46 * scale, 0.14 * scale, 12);
  const collar = new THREE.Mesh(collarGeo, woodMat);
  collar.position.y = towerH * 0.96;
  group.add(collar);

  const capH = 0.92 * scale;
  const capGeo = new THREE.ConeGeometry(0.58 * scale, capH, 12);
  const cap = new THREE.Mesh(capGeo, roofMat);
  cap.position.y = towerH + capH * 0.48;
  group.add(cap);

  const rotor = new THREE.Group();
  rotor.position.set(0, towerH * 0.88, 0.52 * scale);

  const hubGeo = new THREE.CylinderGeometry(0.12 * scale, 0.12 * scale, 0.2 * scale, 8);
  const hub = new THREE.Mesh(hubGeo, woodMat);
  hub.rotation.x = Math.PI / 2;
  rotor.add(hub);

  const sparGeo = new THREE.BoxGeometry(0.08 * scale, 1.35 * scale, 0.05 * scale);
  const sailGeo = new THREE.BoxGeometry(0.28 * scale, 1.05 * scale, 0.03 * scale);
  disposables.push(towerGeo, collarGeo, capGeo, hubGeo, sparGeo, sailGeo);

  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Group();
    arm.rotation.z = (i * Math.PI) / 2;
    const spar = new THREE.Mesh(sparGeo, woodMat);
    spar.position.y = 0.68 * scale;
    arm.add(spar);

    const sail = new THREE.Mesh(sailGeo, bladeMat);
    sail.position.set(0.14 * scale, 0.72 * scale, 0.03 * scale);
    arm.add(sail);
    rotor.add(arm);
  }
  group.add(rotor);
  return { group, rotor };
}

/**
 * Reusable pure Three.js builder for Dawn Island mounted directly onto the planet globe.
 * Contains zero React state, zero canvas/camera/UI, and 3 explicit distance LOD groups:
 * - lodFar  (always visible): silhouette, stepped cliffs, Goa base patch, sunken skirt & coastal foam
 * - lodMid  (altitude < 1.35): river, InstancedMesh forests, Goa concentric walls/palace, Gray Terminal, Mt. Corvo
 * - lodNear (altitude < 0.45): Foosha Village 4 spinning windmills, Partys Bar, houses, fences, pier & rowboat
 */
export function createDawnIslandGroup(globeRadius: number): DawnIslandHandle {
  const disposables: Array<{ dispose: () => void }> = [];

  const root = new THREE.Group();
  root.name = 'dawn_island_root';
  root.scale.setScalar(ISLAND_SCALE);

  const lodFar = new THREE.Group();
  lodFar.name = 'dawn_lod_far';
  const lodMid = new THREE.Group();
  lodMid.name = 'dawn_lod_mid';
  const lodNear = new THREE.Group();
  lodNear.name = 'dawn_lod_near';
  root.add(lodFar, lodMid, lodNear);

  const toonGrad = createToonGradientMap();
  disposables.push(toonGrad);

  const mkToon = (color: number, extra?: Partial<THREE.MeshToonMaterialParameters>) => {
    const m = new THREE.MeshToonMaterial({ color, gradientMap: toonGrad, ...extra });
    disposables.push(m);
    return m;
  };

  // 100% matte cel-shaded anime palette (zero plastic specular)
  const grassMainMat = mkToon(0x56a83e);
  const grassBrightMat = mkToon(0x62bc44);
  const grassDeepMat = mkToon(0x3b8532);
  const cliffMat = mkToon(0x916d4d);
  const cliffDarkMat = mkToon(0x6d4f37);
  const roadMat = mkToon(0xe4cca0);
  const wallLightMat = mkToon(0xf4efe2);
  const cityGroundMat = mkToon(0xe2ddd0);
  const cityWallMat = mkToon(0xc7bfae);
  const palaceMat = mkToon(0xfaf6ec);
  const roofRedMat = mkToon(0xdd4e32);
  const roofOchreMat = mkToon(0xe1ae44);
  const roofGreenMat = mkToon(0x2f7a4d);
  const palaceRoofMat = mkToon(0x6c8094);
  const townCenterGreenMat = mkToon(0x73b17a);
  const townCenterCoralMat = mkToon(0xd47d6b);
  const woodMat = mkToon(0x8a5f3b);
  const darkWoodMat = mkToon(0x543924);
  const sailMat = mkToon(0xf9f5e8);
  const trashGroundMat = mkToon(0x584c40);
  const trashRustMat = mkToon(0x7a4e39);
  const trashMetalMat = mkToon(0x6e7379);
  const trashCharcoalMat = mkToon(0x413c38);
  const treeDarkMat = mkToon(0x2c6427);
  const treeMidMat = mkToon(0x3e8233);
  const treeLightMat = mkToon(0x52a13e);
  const rockCoastMat = mkToon(0x9c927d);

  // -------------------------------------------------------------------------
  // LOD FAR (always visible on the globe — lightweight silhouette + foam)
  // -------------------------------------------------------------------------
  // Coastal foam collar hugging sphere curvature with polygonOffset (zero z-fighting)
  const foamShape = createSmoothShape(FOAM_OUTLINE);
  const foamGeo = new THREE.ShapeGeometry(foamShape, 10);
  foamGeo.rotateX(-Math.PI / 2);
  curveGeometryToSphere(foamGeo, globeRadius * 1.001, 0.48);
  foamGeo.computeVertexNormals();
  const foamMat = new THREE.MeshBasicMaterial({
    color: 0xf0faff,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const foamMesh = new THREE.Mesh(foamGeo, foamMat);
  foamMesh.renderOrder = 1;
  lodFar.add(foamMesh);
  disposables.push(foamGeo, foamMat);

  // Sunken base rock skirt extending -0.025 world units inside sphere (anti-gap!)
  const skirtShape = createSmoothShape(ISLAND_OUTLINE);
  const skirtDepth = Math.abs(SUNKEN_BASE_Y) + 0.35;
  const skirtGeo = new THREE.ExtrudeGeometry(skirtShape, {
    depth: skirtDepth,
    bevelEnabled: false,
    curveSegments: 8,
  });
  skirtGeo.rotateX(-Math.PI / 2);
  skirtGeo.computeVertexNormals();
  const skirtMesh = new THREE.Mesh(skirtGeo, cliffDarkMat);
  skirtMesh.position.y = SUNKEN_BASE_Y;
  lodFar.add(skirtMesh);
  disposables.push(skirtGeo);

  // Main island terrain silhouette
  const baseLand = buildExtrudedLayer(
    ISLAND_OUTLINE,
    0.55,
    -0.05,
    0.35,
    0.14,
    grassMainMat,
    disposables
  );
  lodFar.add(baseLand);

  // Bright Foosha hillside patch + upper hill behind windmills
  const fooshaHill = buildExtrudedLayer(
    [
      [9.8, 9.6],
      [15.2, 10.6],
      [19.2, 9.2],
      [21.6, 5.2],
      [20.2, 2.2],
      [16.2, 2.0],
      [11.6, 3.0],
      [9.2, 5.8],
    ],
    0.10,
    0.52,
    0.45,
    0.08,
    grassBrightMat,
    disposables
  );
  const fooshaUpperHill = buildExtrudedLayer(
    [
      [10.8, 5.4],
      [14.2, 5.8],
      [18.2, 5.2],
      [20.4, 3.4],
      [18.8, 1.8],
      [13.4, 1.6],
      [10.6, 3.2],
    ],
    0.28,
    0.60,
    0.4,
    0.12,
    grassDeepMat,
    disposables
  );
  lodFar.add(fooshaHill, fooshaUpperHill);

  // Stepped brown cliff walls framing West, North & Central-North
  const cliff1 = buildExtrudedLayer(CLIFF_TIER_1, 1.15, 0.50, 0.45, 0.16, cliffMat, disposables);
  const cliff1Top = buildExtrudedLayer(CLIFF_TIER_1, 0.16, 1.72, 0.18, 0.08, grassMainMat, disposables);
  const cliff2 = buildExtrudedLayer(CLIFF_TIER_2, 1.10, 1.82, 0.4, 0.14, cliffDarkMat, disposables);
  const cliff2Top = buildExtrudedLayer(CLIFF_TIER_2, 0.14, 2.98, 0.14, 0.06, grassMainMat, disposables);
  const cliff3 = buildExtrudedLayer(CLIFF_TIER_3, 0.90, 3.08, 0.35, 0.14, cliffMat, disposables);
  lodFar.add(cliff1, cliff1Top, cliff2, cliff2Top, cliff3);

  // Goa Kingdom white circular base patch (always visible at global distance)
  const goaFloorGeo = new THREE.CylinderGeometry(5.25, 5.4, 0.24, 36);
  const goaFloor = new THREE.Mesh(goaFloorGeo, cityGroundMat);
  goaFloor.position.set(-6.8, 0.74, 6.4);
  lodFar.add(goaFloor);
  disposables.push(goaFloorGeo);

  const goaRimFarGeo = new THREE.TorusGeometry(5.46, 0.24, 8, 36);
  const goaRimFar = new THREE.Mesh(goaRimFarGeo, cityWallMat);
  goaRimFar.rotation.x = Math.PI / 2;
  goaRimFar.position.set(-6.8, 1.02, 6.4);
  lodFar.add(goaRimFar);
  disposables.push(goaRimFarGeo);

  // -------------------------------------------------------------------------
  // LOD MID (altitude < 1.35 — river, roads, forests, Goa citadel, Gray Terminal, Mt. Corvo)
  // -------------------------------------------------------------------------
  const riverMat = new THREE.MeshBasicMaterial({
    color: 0x268ef0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const riverFoamMat = new THREE.MeshBasicMaterial({
    color: 0xbde8ff,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  disposables.push(riverMat, riverFoamMat);

  lodMid.add(
    buildRoadRibbon(RIVER_POINTS, 1.25, 0.04, riverMat, disposables),
    buildRoadRibbon(RIVER_POINTS, 0.38, 0.07, riverFoamMat, disposables),
    buildRoadRibbon(ROAD_GRAY_TO_FOOSHA, 0.96, 0.02, roadMat, disposables),
    buildRoadRibbon(ROAD_CORVO_BRANCH, 0.68, 0.02, roadMat, disposables),
    buildRoadRibbon(ROAD_FOOSHA_NORTH, 0.64, 0.02, roadMat, disposables),
    buildRoadRibbon(ROAD_FOOSHA_WEST, 0.58, 0.02, roadMat, disposables)
  );

  // Goa Kingdom concentric walls, twin piers, town blocks, High Town & Royal Palace
  const goaGroup = new THREE.Group();
  goaGroup.position.set(-6.8, 0.66, 6.4);
  lodMid.add(goaGroup);

  const outerWallGeo = new THREE.CylinderGeometry(5.45, 5.55, 0.85, 40, 1, true);
  const outerWallMat = new THREE.MeshToonMaterial({
    color: 0xc8c0ae,
    gradientMap: toonGrad,
    side: THREE.DoubleSide,
  });
  const outerWall = new THREE.Mesh(outerWallGeo, outerWallMat);
  outerWall.position.y = 0.42;
  goaGroup.add(outerWall);

  const wallRimGeo = new THREE.TorusGeometry(5.46, 0.22, 8, 40);
  const wallRim = new THREE.Mesh(wallRimGeo, cityWallMat);
  wallRim.rotation.x = Math.PI / 2;
  wallRim.position.y = 0.86;
  goaGroup.add(wallRim);
  disposables.push(outerWallGeo, outerWallMat, wallRimGeo);

  // Twin south piers angled slightly downward to stay firmly anchored in the curved sea
  const pierGeo = new THREE.BoxGeometry(0.62, 0.55, 3.2);
  disposables.push(pierGeo);
  for (const px of [-1.45, 1.35]) {
    const pier = new THREE.Mesh(pierGeo, cityWallMat);
    pier.position.set(px, -0.34, 6.6);
    pier.rotation.x = 0.08;
    goaGroup.add(pier);
  }

  // Plaza fountain
  const fountainBaseGeo = new THREE.CylinderGeometry(0.58, 0.66, 0.2, 16);
  const fountainWaterGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.22, 16);
  const fountainBase = new THREE.Mesh(fountainBaseGeo, cityWallMat);
  fountainBase.position.set(0, 0.22, 1.5);
  const fountainWater = new THREE.Mesh(fountainWaterGeo, riverMat);
  fountainWater.position.set(0, 0.24, 1.5);
  goaGroup.add(fountainBase, fountainWater);
  disposables.push(fountainBaseGeo, fountainWaterGeo);

  // Edge Town & Town Center blocks
  const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  disposables.push(unitBoxGeo);
  const goaRng = seededRand(404);
  for (let i = 0; i < 42; i++) {
    const ang = (i / 42) * Math.PI * 2 + goaRng() * 0.14;
    const rad = 2.6 + goaRng() * 2.1;
    const bx = Math.cos(ang) * rad;
    const bz = Math.sin(ang) * rad + 0.35;
    if (Math.hypot(bx, bz - 1.5) < 1.15) continue;
    if (Math.hypot(bx, bz + 1.55) < 2.2) continue;
    const bw = 0.44 + goaRng() * 0.48;
    const bd = 0.4 + goaRng() * 0.45;
    const bh = 0.36 + goaRng() * 0.44;
    const rChoice = goaRng();
    const bRoof =
      rChoice < 0.42
        ? roofRedMat
        : rChoice < 0.72
          ? roofOchreMat
          : rChoice < 0.88
            ? townCenterGreenMat
            : townCenterCoralMat;
    const block = new THREE.Group();
    const bMesh = new THREE.Mesh(unitBoxGeo, wallLightMat);
    bMesh.scale.set(bw, bh, bd);
    bMesh.position.y = bh * 0.5;
    const rCap = new THREE.Mesh(unitBoxGeo, bRoof);
    rCap.scale.set(bw + 0.08, 0.12, bd + 0.08);
    rCap.position.y = bh + 0.05;
    block.add(bMesh, rCap);
    block.position.set(bx, 0.18, bz);
    block.rotation.y = ang + Math.PI * 0.5;
    goaGroup.add(block);
  }

  // Elevated High Town mound & Royal Palace concentric citadel
  const highTownGeo = new THREE.CylinderGeometry(2.05, 2.55, 1.35, 24);
  const highTownTopGeo = new THREE.CylinderGeometry(1.98, 2.02, 0.18, 24);
  const innerWallGeo = new THREE.TorusGeometry(1.96, 0.14, 8, 28);
  const palaceCoreGeo = new THREE.CylinderGeometry(0.92, 1.04, 2.05, 14);
  const palaceDomeGeo = new THREE.ConeGeometry(1.04, 0.92, 14);
  const spireGeo = new THREE.CylinderGeometry(0.24, 0.28, 1.72, 10);
  const spireCapGeo = new THREE.ConeGeometry(0.32, 0.55, 10);
  disposables.push(
    highTownGeo,
    highTownTopGeo,
    innerWallGeo,
    palaceCoreGeo,
    palaceDomeGeo,
    spireGeo,
    spireCapGeo
  );

  const highTown = new THREE.Mesh(highTownGeo, cliffMat);
  highTown.position.set(0, 0.82, -1.55);
  const highTownTop = new THREE.Mesh(highTownTopGeo, cityGroundMat);
  highTownTop.position.set(0, 1.52, -1.55);
  const innerWall = new THREE.Mesh(innerWallGeo, cityWallMat);
  innerWall.rotation.x = Math.PI / 2;
  innerWall.position.set(0, 1.72, -1.55);
  const palaceCore = new THREE.Mesh(palaceCoreGeo, palaceMat);
  palaceCore.position.set(0, 2.62, -1.55);
  const palaceDome = new THREE.Mesh(palaceDomeGeo, palaceRoofMat);
  palaceDome.position.set(0, 4.02, -1.55);
  goaGroup.add(highTown, highTownTop, innerWall, palaceCore, palaceDome);

  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const sx = Math.cos(a) * 1.18;
    const sz = -1.55 + Math.sin(a) * 1.18;
    const spire = new THREE.Mesh(spireGeo, palaceMat);
    spire.position.set(sx, 2.44, sz);
    const spireCap = new THREE.Mesh(spireCapGeo, palaceRoofMat);
    spireCap.position.set(sx, 3.52, sz);
    goaGroup.add(spire, spireCap);
  }

  // Gray Terminal outside east wall of Goa
  const grayGroup = new THREE.Group();
  grayGroup.position.set(0.35, 0.56, 6.2);
  lodMid.add(grayGroup);

  const graySoilGeo = new THREE.CylinderGeometry(2.15, 2.35, 0.2, 16);
  const graySoil = new THREE.Mesh(graySoilGeo, trashGroundMat);
  graySoil.scale.set(1.0, 1.0, 1.28);
  grayGroup.add(graySoil);

  const trashGeo = new THREE.DodecahedronGeometry(0.38, 0);
  disposables.push(graySoilGeo, trashGeo);
  const trashRng = seededRand(909);
  for (let i = 0; i < 24; i++) {
    const tx = (trashRng() - 0.5) * 3.1;
    const tz = (trashRng() - 0.5) * 4.2;
    const tMat = i % 3 === 0 ? trashRustMat : i % 3 === 1 ? trashMetalMat : trashCharcoalMat;
    const mound = new THREE.Mesh(trashGeo, tMat);
    const sc = 0.65 + trashRng() * 0.7;
    mound.scale.set(sc * 1.2, sc * (0.55 + trashRng() * 0.4), sc * 1.1);
    mound.position.set(tx, 0.14 + trashRng() * 0.12, tz);
    mound.rotation.set(trashRng(), trashRng(), trashRng());
    grayGroup.add(mound);
  }

  // Mt. Corvo ridge & Dadan's red-roof house
  const corvoMound = buildExtrudedLayer(
    MT_CORVO_RIDGE,
    0.68,
    0.50,
    0.35,
    0.14,
    grassDeepMat,
    disposables
  );
  lodMid.add(corvoMound);

  const dadanHouse = buildAnimeHouse(1.25, 0.72, 0.92, woodMat, roofRedMat, darkWoodMat, disposables);
  dadanHouse.position.set(5.2, 1.32, 8.6);
  dadanHouse.rotation.y = -0.35;
  const chimneyGeo = new THREE.BoxGeometry(0.2, 0.5, 0.2);
  const chimney = new THREE.Mesh(chimneyGeo, cliffDarkMat);
  chimney.position.set(0.32, 0.98, -0.18);
  dadanHouse.add(chimney);
  lodMid.add(dadanHouse);
  disposables.push(chimneyGeo);

  // InstancedMesh anime forests (high mobile FPS!)
  const windmillCoords: ReadonlyArray<readonly [number, number, number, number]> = [
    [13.4, 1.05, 4.1, 0.88],
    [16.2, 1.15, 3.8, 0.92],
    [18.8, 1.08, 4.9, 0.85],
    [12.5, 0.85, 6.7, 0.84],
  ];

  const treePlacements: Array<{ x: number; y: number; z: number; s: number; shade: number }> = [];
  const treeRng = seededRand(1337);
  for (let i = 0; i < 400; i++) {
    const tx = -19.5 + treeRng() * 40.5;
    const tz = -12.4 + treeRng() * 25.0;
    if (!pointInPoly(tx, tz, ISLAND_OUTLINE)) continue;
    if (distToPolyEdge(tx, tz, ISLAND_OUTLINE) < 1.1) continue;
    if (Math.hypot(tx + 6.8, tz - 6.4) < 6.0) continue;
    if (tx > -1.8 && tx < 2.4 && tz > 4.0 && tz < 8.4) continue;
    if (Math.hypot(tx - 5.2, tz - 8.6) < 1.9) continue;
    if (tx > 11.0 && tx < 19.6 && tz > 5.4 && tz < 10.2) continue;

    let nearWindmill = false;
    for (const [wx, , wz] of windmillCoords) {
      if (Math.hypot(tx - wx, tz - wz) < 1.45) nearWindmill = true;
    }
    if (nearWindmill) continue;

    let ty = 0.64;
    if (pointInPoly(tx, tz, CLIFF_TIER_3)) ty = 4.18;
    else if (pointInPoly(tx, tz, CLIFF_TIER_2)) ty = 3.16;
    else if (pointInPoly(tx, tz, CLIFF_TIER_1)) ty = 1.92;
    else if (pointInPoly(tx, tz, MT_CORVO_RIDGE)) ty = 1.38;

    treePlacements.push({ x: tx, y: ty, z: tz, s: 0.72 + treeRng() * 0.62, shade: treeRng() });
  }

  const trunkGeo = new THREE.CylinderGeometry(0.1, 0.14, 0.56, 6);
  const canopyGeo = new THREE.IcosahedronGeometry(0.58, 1);
  disposables.push(trunkGeo, canopyGeo);

  const trunks = new THREE.InstancedMesh(trunkGeo, darkWoodMat, Math.max(1, treePlacements.length));
  const darkCount = treePlacements.filter((t) => t.shade < 0.42).length;
  const midCount = treePlacements.filter((t) => t.shade >= 0.42 && t.shade < 0.78).length;
  const lightCount = treePlacements.filter((t) => t.shade >= 0.78).length;

  const canopyDark = new THREE.InstancedMesh(canopyGeo, treeDarkMat, Math.max(1, darkCount));
  const canopyMid = new THREE.InstancedMesh(canopyGeo, treeMidMat, Math.max(1, midCount));
  const canopyLight = new THREE.InstancedMesh(canopyGeo, treeLightMat, Math.max(1, lightCount));

  let di = 0;
  let mi = 0;
  let li = 0;
  for (let i = 0; i < treePlacements.length; i++) {
    const t = treePlacements[i];
    _dummy.position.set(t.x, t.y + 0.24 * t.s, t.z);
    _dummy.scale.setScalar(t.s);
    _dummy.rotation.set(0, i * 0.7, 0);
    _dummy.updateMatrix();
    trunks.setMatrixAt(i, _dummy.matrix);

    _dummy.position.set(t.x, t.y + 0.72 * t.s, t.z);
    _dummy.scale.set(t.s * 1.05, t.s * 0.88, t.s * 1.05);
    _dummy.updateMatrix();
    if (t.shade < 0.42) canopyDark.setMatrixAt(di++, _dummy.matrix);
    else if (t.shade < 0.78) canopyMid.setMatrixAt(mi++, _dummy.matrix);
    else canopyLight.setMatrixAt(li++, _dummy.matrix);
  }
  trunks.count = treePlacements.length;
  canopyDark.count = di;
  canopyMid.count = mi;
  canopyLight.count = li;
  trunks.instanceMatrix.needsUpdate = true;
  canopyDark.instanceMatrix.needsUpdate = true;
  canopyMid.instanceMatrix.needsUpdate = true;
  canopyLight.instanceMatrix.needsUpdate = true;
  lodMid.add(trunks, canopyDark, canopyMid, canopyLight);
  disposables.push(trunks, canopyDark, canopyMid, canopyLight);

  // -------------------------------------------------------------------------
  // LOD NEAR (altitude < 0.45 — Villa Foosha close-up: windmills, Partys Bar, houses, fences, pier, rowboat)
  // -------------------------------------------------------------------------
  const windmillRotors: THREE.Group[] = [];
  for (const [wx, wy, wz, sc] of windmillCoords) {
    const { group, rotor } = buildWindmill(
      sc,
      wallLightMat,
      roofGreenMat,
      sailMat,
      woodMat,
      disposables
    );
    group.position.set(wx, wy, wz);
    group.rotation.y = -0.18;
    lodNear.add(group);
    windmillRotors.push(rotor);
  }

  // Partys Bar
  const partysBar = buildAnimeHouse(1.38, 0.76, 1.02, wallLightMat, roofRedMat, darkWoodMat, disposables);
  partysBar.position.set(14.8, 0.72, 7.6);
  partysBar.rotation.y = 0.08;
  const barSignGeo = new THREE.BoxGeometry(0.95, 0.22, 0.08);
  const barSign = new THREE.Mesh(barSignGeo, darkWoodMat);
  barSign.position.set(0, 0.56, 0.56);
  partysBar.add(barSign);
  lodNear.add(partysBar);
  disposables.push(barSignGeo);

  // Foosha cream houses with red-orange & ochre roofs
  const fooshaHouses: ReadonlyArray<
    readonly [number, number, number, number, number, number, boolean]
  > = [
    [13.0, 0.74, 8.2, 0.95, 0.6, 0.75, false],
    [13.9, 0.74, 9.2, 0.88, 0.56, 0.7, true],
    [16.8, 0.76, 8.3, 0.96, 0.58, 0.78, false],
    [17.6, 0.76, 7.2, 0.92, 0.54, 0.72, true],
    [17.8, 0.82, 5.9, 0.82, 0.52, 0.68, false],
    [15.4, 0.82, 5.9, 0.85, 0.55, 0.72, true],
    [11.6, 0.74, 8.7, 0.78, 0.5, 0.66, false],
    [19.2, 0.78, 6.7, 0.84, 0.54, 0.68, false],
  ];
  for (const [hx, hy, hz, hw, hh, hd, ochre] of fooshaHouses) {
    const h = buildAnimeHouse(
      hw,
      hh,
      hd,
      wallLightMat,
      ochre ? roofOchreMat : roofRedMat,
      darkWoodMat,
      disposables
    );
    h.position.set(hx, hy, hz);
    h.rotation.y = ochre ? 0.22 : -0.14;
    lodNear.add(h);
  }

  // Wooden pier & pilings (keeping outer berth clear)
  const pierDeckGeo = new THREE.BoxGeometry(0.95, 0.14, 2.35);
  const pilingGeo = new THREE.CylinderGeometry(0.08, 0.08, 1.35, 6);
  const pierDeck = new THREE.Mesh(pierDeckGeo, woodMat);
  pierDeck.position.set(16.05, 0.28, 10.95);
  lodNear.add(pierDeck);
  for (const pz of [10.2, 11.0, 11.8]) {
    for (const px of [15.65, 16.45]) {
      const post = new THREE.Mesh(pilingGeo, darkWoodMat);
      post.position.set(px, -0.22, pz);
      lodNear.add(post);
    }
  }
  disposables.push(pierDeckGeo, pilingGeo);

  // Small bobbing rowboat moored beside pier
  const rowboat = new THREE.Group();
  const hullGeo = new THREE.BoxGeometry(0.46, 0.16, 0.96);
  const seatGeo = new THREE.BoxGeometry(0.4, 0.06, 0.16);
  const hull = new THREE.Mesh(hullGeo, woodMat);
  hull.position.y = 0.06;
  const seat = new THREE.Mesh(seatGeo, darkWoodMat);
  seat.position.y = 0.16;
  rowboat.add(hull, seat);
  rowboat.position.set(15.15, -0.18, 11.35);
  rowboat.rotation.y = 0.24;
  lodNear.add(rowboat);
  disposables.push(hullGeo, seatGeo);

  // Low 2-rail wooden fences & coastal rocks
  const postGeo = new THREE.BoxGeometry(0.09, 0.38, 0.09);
  const railTopGeo = new THREE.BoxGeometry(0.76, 0.07, 0.06);
  const railBotGeo = new THREE.BoxGeometry(0.76, 0.06, 0.06);
  const coastRockGeo = new THREE.DodecahedronGeometry(0.42, 0);
  disposables.push(postGeo, railTopGeo, railBotGeo, coastRockGeo);

  const fenceSegments: ReadonlyArray<readonly [number, number, number, number]> = [
    [13.4, 1.00, 5.1, 0], [14.1, 1.00, 5.1, 0],
    [17.0, 1.00, 5.1, 0], [17.7, 1.00, 5.1, 0], [18.4, 1.00, 5.1, 0],
    [12.0, 0.74, 7.6, 0.08], [12.7, 0.74, 7.55, 0.08],
    [14.0, 0.76, 6.45, -0.1], [14.7, 0.76, 6.52, -0.1],
    [17.0, 0.76, 9.2, 0.05], [17.7, 0.76, 9.15, 0.05],
  ];
  for (const [fx, fy, fz, rot] of fenceSegments) {
    const fGroup = new THREE.Group();
    const postA = new THREE.Mesh(postGeo, darkWoodMat);
    postA.position.set(0, 0.19, 0);
    const railTop = new THREE.Mesh(railTopGeo, woodMat);
    railTop.position.set(0.36, 0.28, 0);
    const railBot = new THREE.Mesh(railBotGeo, woodMat);
    railBot.position.set(0.36, 0.14, 0);
    fGroup.add(postA, railTop, railBot);
    fGroup.position.set(fx, fy, fz);
    fGroup.rotation.y = rot;
    lodNear.add(fGroup);
  }

  const coastRocks: ReadonlyArray<readonly [number, number, number]> = [
    [12.2, 0.02, 10.6], [13.0, 0.0, 11.0], [18.8, 0.04, 10.4], [19.4, 0.02, 9.8],
  ];
  for (const [rx, ry, rz] of coastRocks) {
    const rock = new THREE.Mesh(coastRockGeo, rockCoastMat);
    rock.scale.set(1.2, 0.65, 1.0);
    rock.position.set(rx, ry, rz);
    lodNear.add(rock);
  }

  // Informational label anchors (scaled to match root group coordinates)
  const labels: ReadonlyArray<DawnLabelAnchor> = [
    {
      id: 'goa_kingdom',
      label: 'Goa Kingdom',
      localPos: new THREE.Vector3(-6.8, 5.8, 1.2).multiplyScalar(ISLAND_SCALE),
    },
    {
      id: 'mt_corvo',
      label: 'Mt. Corvo',
      localPos: new THREE.Vector3(5.2, 2.8, 11.4).multiplyScalar(ISLAND_SCALE),
    },
    {
      id: 'foosha_village',
      label: 'Villa Foosha',
      localPos: new THREE.Vector3(16.0, 4.0, 2.2).multiplyScalar(ISLAND_SCALE),
    },
  ];

  const update = (simTime: number, dt: number, paused: boolean) => {
    if (paused) return;
    foamMat.opacity = 0.78 + 0.14 * Math.sin(simTime * 1.9);
    if (lodMid.visible) {
      riverFoamMat.opacity = 0.54 + 0.22 * Math.sin(simTime * 2.2);
    }
    if (lodNear.visible) {
      for (let i = 0; i < windmillRotors.length; i++) {
        windmillRotors[i].rotation.z -= (0.95 + i * 0.12) * dt;
      }
      rowboat.position.y = -0.18 + Math.sin(simTime * 1.8) * 0.05;
      rowboat.rotation.z = Math.sin(simTime * 1.3) * 0.05;
    }
  };

  return {
    group: root,
    lodFar,
    lodMid,
    lodNear,
    labels,
    disposables,
    update,
  };
}
