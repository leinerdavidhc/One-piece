import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GYM_QUEST_DEFINITIONS,
  acceptQuest,
  buildQuestViewList,
  claimQuestReward,
  clearQuestState,
  computeClaimedMaxHpBonus,
  createDefaultQuestState,
  hasQuestStatus,
  loadQuestState,
  recordQuestEvent,
  saveQuestState,
} from './questSystem';

describe('questSystem', () => {
  it('progresses all 3 quests through AVAILABLE -> ACTIVE -> READY_TO_TURN_IN -> COMPLETED and sums maxHpBonus', () => {
    const state = createDefaultQuestState();
    assert.equal(GYM_QUEST_DEFINITIONS.length, 3);
    assert.equal(hasQuestStatus(state, 'AVAILABLE'), true);
    assert.equal(hasQuestStatus(state, 'ACTIVE'), false);
    assert.equal(computeClaimedMaxHpBonus(state), 0);

    // Events before accepting must not advance progress
    const early = recordQuestEvent(state, 'HIT_DUMMY', 1);
    assert.equal(early.changed, false);

    // Accept all 3 quests
    assert.equal(acceptQuest(state, 'q_bag_training'), true);
    assert.equal(acceptQuest(state, 'q_bag_training'), false); // already active
    assert.equal(acceptQuest(state, 'q_teleport_jump'), true);
    assert.equal(acceptQuest(state, 'q_combat_trial'), true);
    assert.equal(hasQuestStatus(state, 'AVAILABLE'), false);
    assert.equal(hasQuestStatus(state, 'ACTIVE'), true);

    // 1. Bag training: 3 hits
    const h1 = recordQuestEvent(state, 'HIT_DUMMY', 1);
    assert.equal(h1.changed, true);
    assert.deepEqual(h1.newlyReadyIds, []);
    const h2 = recordQuestEvent(state, 'HIT_DUMMY', 1);
    assert.deepEqual(h2.newlyReadyIds, []);
    const h3 = recordQuestEvent(state, 'HIT_DUMMY', 1);
    assert.deepEqual(h3.newlyReadyIds, ['q_bag_training']);

    // 2. Teleporter jump: 1 use
    const tp = recordQuestEvent(state, 'USE_TELEPORTER', 1);
    assert.deepEqual(tp.newlyReadyIds, ['q_teleport_jump']);

    // 3. Combat trial: 1 defeat
    const ko = recordQuestEvent(state, 'DEFEAT_NPC', 1);
    assert.deepEqual(ko.newlyReadyIds, ['q_combat_trial']);
    assert.equal(hasQuestStatus(state, 'READY_TO_TURN_IN'), true);

    // Claim rewards once each
    const r1 = claimQuestReward(state, 'q_bag_training');
    assert.equal(r1.claimed, true);
    assert.equal(r1.reward?.maxHpBonus, 10);
    assert.equal(claimQuestReward(state, 'q_bag_training').claimed, false);

    const r2 = claimQuestReward(state, 'q_teleport_jump');
    assert.equal(r2.claimed, true);
    assert.equal(r2.reward?.maxHpBonus, 15);

    const r3 = claimQuestReward(state, 'q_combat_trial');
    assert.equal(r3.claimed, true);
    assert.equal(r3.reward?.maxHpBonus, 20);

    assert.equal(computeClaimedMaxHpBonus(state), 45);
    assert.equal(hasQuestStatus(state, 'READY_TO_TURN_IN'), false);
    assert.equal(hasQuestStatus(state, 'COMPLETED'), true);

    const view = buildQuestViewList(state);
    assert.equal(view.length, 3);
    assert.ok(view.every((v) => v.status === 'COMPLETED' && v.progress === v.targetCount));
  });

  it('persists and reloads quest progress safely via localStorage', () => {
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
    const testKey = 'animation_gym_quests_unit_test';
    try {
      const s = createDefaultQuestState();
      acceptQuest(s, 'q_bag_training');
      recordQuestEvent(s, 'HIT_DUMMY', 2);
      saveQuestState(s, testKey);

      const loaded = loadQuestState(testKey);
      assert.equal(loaded.quests.q_bag_training.status, 'ACTIVE');
      assert.equal(loaded.quests.q_bag_training.progress, 2);
      assert.equal(loaded.quests.q_teleport_jump.status, 'AVAILABLE');

      clearQuestState(testKey);
      const afterClear = loadQuestState(testKey);
      assert.equal(afterClear.quests.q_bag_training.status, 'AVAILABLE');
      assert.equal(afterClear.quests.q_bag_training.progress, 0);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
