import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAWN_WIDTH,
  DAWN_DEPTH,
  DAWN_SCALE_X,
  DAWN_SCALE_Z,
  DAWN_TERRAIN_SPAN_X,
  DAWN_TERRAIN_SPAN_Z,
  DAWN_CHUNK_COLS,
  DAWN_CHUNK_ROWS,
  DAWN_CHUNK_SEGS,
  DAWN_CELL_SIZE_X,
  DAWN_CELL_SIZE_Z,
  DAWN_HEIGHTFIELD_MIN_X,
  DAWN_HEIGHTFIELD_MIN_Z,
  DAWN_RIVER_WATER_Y,
  DAWN_ZONE_ANCHORS,
  DAWN_RIVER_SAMPLES,
  DAWN_PATH_SEGMENTS_WORLD,
  getDawnGridVertexHeight,
  getExactRenderSurfaceHeight,
  getExactRenderSurfaceNormal,
  getDawnTerrainHeight,
  getDawnTerrainNormal,
  getDawnTerrainMask,
  getDawnPathFactor,
  isInsideDawnIsland,
  getRiverInfo,
} from './dawnTerrain';

test('dimensions are exact 2400 x 1520 metric units with clean 8x5 chunk grid (64 segs)', () => {
  assert.equal(DAWN_WIDTH, 2400);
  assert.equal(DAWN_DEPTH, 1520);
  assert.equal(DAWN_CHUNK_COLS, 8);
  assert.equal(DAWN_CHUNK_ROWS, 5);
  assert.equal(DAWN_CHUNK_SEGS, 64);
  assert.equal(DAWN_TERRAIN_SPAN_X % DAWN_CHUNK_COLS, 0);
  assert.equal(DAWN_TERRAIN_SPAN_Z % DAWN_CHUNK_ROWS, 0);
  const ratio = DAWN_WIDTH / DAWN_DEPTH;
  assert.ok(ratio > 1.5 && ratio < 1.65, `expected ~1.58:1 ratio, got ${ratio}`);
});

test('all zone anchors lie inside the island and outer sea/coves lie outside', () => {
  for (const [name, anchor] of Object.entries(DAWN_ZONE_ANCHORS)) {
    assert.equal(
      isInsideDawnIsland(anchor.x, anchor.z),
      true,
      `anchor ${name} (${anchor.x}, ${anchor.z}) should be inside island`,
    );
  }
  assert.equal(isInsideDawnIsland(-1400, 0), false);
  assert.equal(isInsideDawnIsland(1400, 0), false);
  assert.equal(isInsideDawnIsland(0, -900), false);
  assert.equal(isInsideDawnIsland(0, 900), false);
  // Deep southern cove between Gray Terminal and Mt. Corvo
  assert.equal(isInsideDawnIsland(10 * DAWN_SCALE_X, 44 * DAWN_SCALE_Z), false);
});

test('Goa Kingdom has 3 crisp stepped circular terraces (~10-14, ~26-30, ~46-52 u)', () => {
  const outer = getDawnTerrainHeight(-24 * DAWN_SCALE_X, 34 * DAWN_SCALE_Z);
  const middle = getDawnTerrainHeight(-24 * DAWN_SCALE_X, 24 * DAWN_SCALE_Z);
  const peak = getDawnTerrainHeight(
    DAWN_ZONE_ANCHORS.goaRoyalPeak.x,
    DAWN_ZONE_ANCHORS.goaRoyalPeak.z,
  );
  assert.ok(outer >= 10.0 && outer <= 14.0, `outer terrace=${outer}`);
  assert.ok(middle >= 26.0 && middle <= 30.0, `middle terrace=${middle}`);
  assert.ok(peak >= 46.0 && peak <= 52.0, `royal peak=${peak}`);
});

test('West and North cliffs rise to 72..112 u', () => {
  const westCliff = getDawnTerrainHeight(-66 * DAWN_SCALE_X, 8 * DAWN_SCALE_Z);
  const northCliff = getDawnTerrainHeight(-28 * DAWN_SCALE_X, -32 * DAWN_SCALE_Z);
  const crown = getDawnTerrainHeight(-18 * DAWN_SCALE_X, -16 * DAWN_SCALE_Z);
  assert.ok(westCliff >= 72 && westCliff <= 112, `westCliff=${westCliff}`);
  assert.ok(northCliff >= 72 && northCliff <= 112, `northCliff=${northCliff}`);
  assert.ok(crown >= 72 && crown <= 112, `crown=${crown}`);
});

test('Gray Terminal is a flat depressed valley (~8..14 u)', () => {
  const c = DAWN_ZONE_ANCHORS.grayTerminalCenter;
  for (const dz of [-4, 0, 4]) {
    const h = getDawnTerrainHeight(c.x, c.z + dz * DAWN_SCALE_Z);
    assert.ok(h >= 8.0 && h <= 14.0, `grayTerminal(dz=${dz})=${h}`);
  }
});

test('Mt. Corvo reaches 62..82 u and Dadan clearing is relatively flat', () => {
  const peak = getDawnTerrainHeight(
    DAWN_ZONE_ANCHORS.mtCorvoPeak.x,
    DAWN_ZONE_ANCHORS.mtCorvoPeak.z,
  );
  assert.ok(peak >= 62 && peak <= 82, `mtCorvoPeak=${peak}`);

  const d = DAWN_ZONE_ANCHORS.dadanClearing;
  const samples = [
    getDawnTerrainHeight(d.x, d.z),
    getDawnTerrainHeight(d.x + 18, d.z),
    getDawnTerrainHeight(d.x - 18, d.z),
    getDawnTerrainHeight(d.x, d.z + 18),
    getDawnTerrainHeight(d.x, d.z - 18),
  ];
  assert.ok(
    Math.max(...samples) - Math.min(...samples) < 2.8,
    `dadan spread=${Math.max(...samples) - Math.min(...samples)}`,
  );
});

test('Foosha hills lie within ~5..28 u and beach approaches sea level (0..4 u)', () => {
  const f = DAWN_ZONE_ANCHORS.fooshaCenter;
  const hCenter = getDawnTerrainHeight(f.x, f.z);
  const hBack = getDawnTerrainHeight(62 * DAWN_SCALE_X, 10 * DAWN_SCALE_Z);
  const hShore = getDawnTerrainHeight(
    DAWN_ZONE_ANCHORS.fooshaDockShore.x,
    DAWN_ZONE_ANCHORS.fooshaDockShore.z,
  );
  assert.ok(hCenter >= 5.0 && hCenter <= 28.0, `fooshaCenter=${hCenter}`);
  assert.ok(hBack >= 10.0 && hBack <= 28.0, `fooshaBack=${hBack}`);
  assert.ok(hShore >= 0 && hShore <= 4.0, `fooshaDockShore=${hShore}`);
});

test('Riverbed is carved below sea level under flat river waterY = 0.25', () => {
  assert.equal(DAWN_RIVER_WATER_Y, 0.25);
  for (let i = 4; i < DAWN_RIVER_SAMPLES.length - 6; i += 6) {
    const s = DAWN_RIVER_SAMPLES[i];
    const bedY = getDawnTerrainHeight(s.x, s.z);
    const info = getRiverInfo(s.x, s.z);
    assert.ok(
      bedY < -1.2 && bedY < info.waterY - 1.4,
      `riverbed at (${s.x.toFixed(1)}, ${s.z.toFixed(1)}) bedY=${bedY.toFixed(2)} waterY=${info.waterY.toFixed(2)}`,
    );
  }
});

test('dirt road keeps absolute human width ~5.5..6.5 u (anti-stretching)', () => {
  assert.equal(DAWN_PATH_SEGMENTS_WORLD.length, 12);
  const x = 0;
  const zCenter = 22 * DAWN_SCALE_Z;
  assert.ok(getDawnPathFactor(x, zCenter) > 0.95);
  let halfWidth = 0;
  for (let dz = 0; dz <= 6; dz += 0.05) {
    if (getDawnPathFactor(x, zCenter + dz) >= 0.5) {
      halfWidth = dz;
    }
  }
  const fullWidth = halfWidth * 2;
  assert.ok(fullWidth >= 5.5 && fullWidth <= 6.5, `expected road fullWidth ~5.5-6.5 u, got ${fullWidth.toFixed(2)}`);

  const n = getDawnTerrainNormal(x, zCenter);
  const len = Math.hypot(n.x, n.y, n.z);
  assert.ok(Math.abs(len - 1) < 1e-4 && n.y > 0.8);

  const mask = getDawnTerrainMask(x, zCenter);
  assert.ok(mask.path > 0.95 && mask.coastSdf < 0);
});

test('exact triangle heightfield & normal match grid corners and both diagonal halves', () => {
  const ix = 320;
  const iz = 190;
  const x0 = DAWN_HEIGHTFIELD_MIN_X + ix * DAWN_CELL_SIZE_X;
  const z0 = DAWN_HEIGHTFIELD_MIN_Z + iz * DAWN_CELL_SIZE_Z;
  const h00 = getDawnGridVertexHeight(ix, iz);
  const h10 = getDawnGridVertexHeight(ix + 1, iz);
  const h01 = getDawnGridVertexHeight(ix, iz + 1);
  const h11 = getDawnGridVertexHeight(ix + 1, iz + 1);

  // Corner accuracy
  assert.ok(Math.abs(getExactRenderSurfaceHeight(x0, z0) - h00) < 1e-4);
  assert.ok(Math.abs(getExactRenderSurfaceHeight(x0 + DAWN_CELL_SIZE_X, z0) - h10) < 1e-4);
  assert.ok(Math.abs(getExactRenderSurfaceHeight(x0, z0 + DAWN_CELL_SIZE_Z) - h01) < 1e-4);
  assert.ok(
    Math.abs(getExactRenderSurfaceHeight(x0 + DAWN_CELL_SIZE_X, z0 + DAWN_CELL_SIZE_Z) - h11) < 1e-4,
  );

  // Triangle A: (u=0.25, v=0.25 -> u+v = 0.5 <= 1)
  const expA = h00 + (h10 - h00) * 0.25 + (h01 - h00) * 0.25;
  assert.ok(
    Math.abs(
      getExactRenderSurfaceHeight(x0 + DAWN_CELL_SIZE_X * 0.25, z0 + DAWN_CELL_SIZE_Z * 0.25) - expA,
    ) < 1e-4,
  );

  // Triangle B: (u=0.75, v=0.75 -> u+v = 1.5 > 1)
  const expB = h11 + (h01 - h11) * 0.25 + (h10 - h11) * 0.25;
  assert.ok(
    Math.abs(
      getExactRenderSurfaceHeight(x0 + DAWN_CELL_SIZE_X * 0.75, z0 + DAWN_CELL_SIZE_Z * 0.75) - expB,
    ) < 1e-4,
  );

  const triN = getExactRenderSurfaceNormal(x0 + DAWN_CELL_SIZE_X * 0.25, z0 + DAWN_CELL_SIZE_Z * 0.25);
  assert.ok(Math.abs(Math.hypot(triN.x, triN.y, triN.z) - 1) < 1e-4);
  assert.ok(triN.y > 0);
});
