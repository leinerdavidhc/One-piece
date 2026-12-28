import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EAST_BLUE_ISLANDS,
  SEA_REGIONS,
  WORLD_BAND_ANGLES,
  getIslandsForSea,
  latLonToCartesian,
} from './worldMap';

describe('worldMap', () => {
  it('defines the 4 Blues with only East Blue unlocked initially', () => {
    assert.equal(SEA_REGIONS.length, 4);
    const unlocked = SEA_REGIONS.filter((s) => s.unlocked);
    assert.equal(unlocked.length, 1);
    assert.equal(unlocked[0].id, 'EAST_BLUE');
    assert.deepEqual(
      SEA_REGIONS.map((s) => s.id).sort(),
      ['EAST_BLUE', 'NORTH_BLUE', 'SOUTH_BLUE', 'WEST_BLUE']
    );
  });

  it('places Grand Line perpendicular to Red Line and Calm Belt outside Grand Line', () => {
    assert.ok(WORLD_BAND_ANGLES.grandLineHalfLatDeg > 0);
    assert.ok(WORLD_BAND_ANGLES.calmBeltOuterLatDeg > WORLD_BAND_ANGLES.grandLineHalfLatDeg);

    // Red Line points (lon 0, lon 180) lie on the YZ plane (x ~= 0)
    const rlNorth = latLonToCartesian(90, 0, 1);
    const rlEquator = latLonToCartesian(0, 0, 1);
    const rlBack = latLonToCartesian(0, 180, 1);
    assert.ok(Math.abs(rlNorth.x) < 1e-6);
    assert.ok(Math.abs(rlEquator.x) < 1e-6);
    assert.ok(Math.abs(rlBack.x) < 1e-6);

    // East Blue center is strictly in the +X, +Y hemisphere
    const eb = latLonToCartesian(38, 90, 1);
    assert.ok(eb.x > 0.5 && eb.y > 0.5);
  });

  it('exposes exactly 1 playable island inside East Blue', () => {
    assert.equal(EAST_BLUE_ISLANDS.length, 1);
    assert.equal(getIslandsForSea('EAST_BLUE').length, 1);
    assert.equal(getIslandsForSea('NORTH_BLUE').length, 0);
    assert.match(EAST_BLUE_ISLANDS[0].name, /Base de la Marina/i);
  });
});
