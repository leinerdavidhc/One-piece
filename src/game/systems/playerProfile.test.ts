import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MARINE_RANKS,
  MAX_MARINE_RANK,
  MIN_MARINE_RANK,
  PLAYER_PROFILE_SCHEMA_VERSION,
  addMerits,
  addSkillPoints,
  addStatPoints,
  computeProfileMaxHp,
  computeProfileMaxStamina,
  createDefaultPlayerProfile,
  enlistAsMarine,
  getMarineRankName,
  loadPlayerProfile,
  resetPlayerProfile,
  savePlayerProfile,
  setMarineRank,
  setPlayerFaction,
  setRecruitmentStatus,
} from './playerProfile';

describe('playerProfile', () => {
  it('starts as CIVILIAN with null marineRank, NONE recruitmentStatus, dual currencies, and neutral base caps', () => {
    const p = createDefaultPlayerProfile();
    assert.equal(p.schemaVersion, PLAYER_PROFILE_SCHEMA_VERSION);
    assert.equal(p.faction, 'CIVILIAN');
    assert.equal(p.marineRank, null);
    assert.equal(p.recruitmentStatus, 'NONE');
    assert.equal(p.merits, 0);
    assert.equal(p.statPoints, 0);
    assert.equal(p.skillPoints, 0);
    assert.deepEqual(p.stats, {
      strength: 1,
      stamina: 1,
      resistance: 1,
      agility: 1,
    });

    // Rank catalog applies only for Marine ranks 1..15
    assert.equal(getMarineRankName(null), null);
    assert.equal(getMarineRankName(MIN_MARINE_RANK), 'Grumete / Recluta');
    assert.equal(getMarineRankName(0), 'Grumete / Recluta');
    assert.equal(getMarineRankName(MAX_MARINE_RANK), 'Almirante de Flota');
    assert.equal(MARINE_RANKS[1], 'Grumete / Recluta');
    assert.equal(MARINE_RANKS[MAX_MARINE_RANK], 'Almirante de Flota');

    // Neutral base HP / Stamina (preserves Step 1 balance)
    assert.equal(computeProfileMaxHp(p, 100), 100);
    assert.equal(computeProfileMaxStamina(p, 100), 100);
    const boosted = {
      ...p,
      stats: { ...p.stats, resistance: 3, stamina: 4 },
    };
    assert.equal(computeProfileMaxHp(boosted, 100), 120);
    assert.equal(computeProfileMaxStamina(boosted, 100), 130);
  });

  it('transitions CIVILIAN -> IN_TRIAL -> enlistAsMarine (MARINE, rank 1, PASSED) and keeps currencies separate', () => {
    const base = createDefaultPlayerProfile();

    // While Civilian, setMarineRank keeps marineRank null
    assert.equal(setMarineRank(base, 5).marineRank, null);

    const inTrial = setRecruitmentStatus(base, 'IN_TRIAL');
    assert.equal(inTrial.recruitmentStatus, 'IN_TRIAL');
    assert.equal(inTrial.faction, 'CIVILIAN');
    assert.equal(inTrial.marineRank, null);

    const marine = enlistAsMarine(inTrial);
    assert.equal(marine.faction, 'MARINE');
    assert.equal(marine.marineRank, 1);
    assert.equal(marine.recruitmentStatus, 'PASSED');
    assert.equal(getMarineRankName(marine.marineRank), 'Grumete / Recluta');

    const progressed = addSkillPoints(addStatPoints(addMerits(marine, 50), 3), 2);
    assert.equal(base.merits, 0);
    assert.equal(base.statPoints, 0);
    assert.equal(base.skillPoints, 0);
    assert.equal(progressed.merits, 50);
    assert.equal(progressed.statPoints, 3);
    assert.equal(progressed.skillPoints, 2);

    // Clamp non-negative and Marine rank bounds
    assert.equal(addMerits(progressed, -999).merits, 0);
    assert.equal(addStatPoints(progressed, -10).statPoints, 0);
    assert.equal(addSkillPoints(progressed, -10).skillPoints, 0);
    assert.equal(setMarineRank(progressed, 999).marineRank, MAX_MARINE_RANK);

    // Switching away from MARINE clears marineRank back to null
    const pirate = setPlayerFaction(progressed, 'PIRATE');
    assert.equal(pirate.faction, 'PIRATE');
    assert.equal(pirate.marineRank, null);
  });

  it('persists safely in localStorage and falls back cleanly on corrupt JSON or old schemaVersion', () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    const mockLS: Storage = {
      get length() { return store.size; },
      clear: () => store.clear(),
      getItem: (k: string) => store.get(k) ?? null,
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      removeItem: (k: string) => { store.delete(k); },
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    (globalThis as { window?: unknown }).window = { localStorage: mockLS };
    const testKey = 'animation_gym_profile_unit_test_v2';

    try {
      const saved = addSkillPoints(
        addStatPoints(addMerits(setMarineRank(enlistAsMarine(createDefaultPlayerProfile()), 2), 120), 4),
        1
      );
      savePlayerProfile(saved, testKey);

      const loaded = loadPlayerProfile(testKey);
      assert.deepEqual(loaded, saved);

      // Corrupt JSON falls back safely to CIVILIAN default
      mockLS.setItem(testKey, '{bad-json');
      assert.deepEqual(loadPlayerProfile(testKey), createDefaultPlayerProfile());

      // Outdated v1 schemaVersion falls back safely to CIVILIAN default
      mockLS.setItem(testKey, JSON.stringify({ ...saved, schemaVersion: 1, faction: 'NONE', marineRank: 0 }));
      assert.deepEqual(loadPlayerProfile(testKey), createDefaultPlayerProfile());

      // Reset clears storage and returns default CIVILIAN profile
      savePlayerProfile(saved, testKey);
      const fresh = resetPlayerProfile(testKey);
      assert.deepEqual(fresh, createDefaultPlayerProfile());
      assert.equal(mockLS.getItem(testKey), null);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
