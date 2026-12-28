import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dirToHemiOctGrid,
  hemiOctGridToDir,
  sampleHemiOctBarycentric,
} from './octahedralImpostor';

test('hemiOctGridToDir and dirToHemiOctGrid round-trip upper hemisphere including zenith', () => {
  const dirs: Array<[number, number, number]> = [
    [0, 1, 0], // exact top-down zenith (90 deg flight view)
    [1, 0.2, 0],
    [-1, 0.35, 0.2],
    [0.3, 0.5, 0.8],
    [-0.6, 0.6, -0.5],
    [0, 0.707, -0.707],
  ];

  for (const [dx, dy, dz] of dirs) {
    const len = Math.hypot(dx, dy, dz);
    const nx = dx / len;
    const ny = dy / len;
    const nz = dz / len;

    const [u, v] = dirToHemiOctGrid(nx, ny, nz);
    assert.ok(u >= 0 && u <= 1 && v >= 0 && v <= 1, `uv out of range: ${u},${v}`);

    const [rx, ry, rz] = hemiOctGridToDir(u, v);
    assert.ok(Math.abs(rx - nx) < 1e-4, `x mismatch: ${rx} vs ${nx}`);
    assert.ok(Math.abs(ry - ny) < 1e-4, `y mismatch: ${ry} vs ${ny}`);
    assert.ok(Math.abs(rz - nz) < 1e-4, `z mismatch: ${rz} vs ${nz}`);
  }
});

test('sampleHemiOctBarycentric produces normalized valid weights inside atlas grid', () => {
  const samples = [
    [0.0, 0.0],
    [0.5, 0.5],
    [0.18, 0.73],
    [0.84, 0.62],
    [1.0, 1.0],
  ];

  for (const [u, v] of samples) {
    const res = sampleHemiOctBarycentric(u, v, 6);
    const sum = res.w0 + res.w1 + res.w2;
    assert.ok(Math.abs(sum - 1.0) < 1e-6, `weights sum != 1: ${sum}`);
    assert.ok(res.w0 >= -1e-6 && res.w1 >= -1e-6 && res.w2 >= -1e-6);
    for (const [cx, cy] of [res.c0, res.c1, res.c2]) {
      assert.ok(cx >= 0 && cx < 6 && cy >= 0 && cy < 6, `cell index out of bounds: ${cx},${cy}`);
    }
  }
});
