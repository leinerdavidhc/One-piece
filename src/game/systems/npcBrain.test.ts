import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GYM_PROPS,
  applyPlayerCombatDamage,
  createInitialGymCharacter,
  createZeroGymPose,
  stepGymCharacter,
} from './gymKinematics';
import {
  applyNpcHit,
  broadcastNpcWitnessEvent,
  buildGymNpcObstacles,
  closeNpcDialog,
  computeNpcSeatAnchorY,
  computePlayerNpcHitCheck,
  computeWitnessReactionWeights,
  createDefaultNpcs,
  createGymBenchSlots,
  createInitialNpc,
  dampYawWithDeadzone,
  evaluateNpcPose,
  interruptNpcSocialAndReact,
  loadNpcsState,
  probeEscapeDirection,
  reactNpcToWitnessEvent,
  rollWeightedWitnessReaction,
  selectAutoLockByGaze,
  selectLockOnTarget,
  serializeNpcState,
  setNpcBehaviorMode,
  stepNpcBrain,
  triggerNpcTalk,
  type NpcDialogueProvider,
  type NpcObstacleBox,
  type NpcPlayerSnapshot,
} from './npcBrain';
import {
  BAG_TRAIN_STATION,
  FARM_WORK_STATIONS,
  FRESH_AIR_SPOTS,
  NPC_ROUTINE_TIMING,
  OBSERVE_AREA_STATIONS,
  QUEST_GIVER_ANCHOR,
  MARINE_RECRUITER_ANCHOR,
  chooseNextRoutinePhase,
  createDefaultFarmState,
  stepNpcNeeds,
} from './npcSchedules';

function makePlayer(overrides?: Partial<NpcPlayerSnapshot>): NpcPlayerSnapshot {
  return {
    x: 0,
    y: 0,
    z: 2.2,
    yaw: Math.atan2(-2.2, -0.2), // facing NPC at (-2.2, 2.0)
    crouching: false,
    dead: false,
    attackMode: 'PUNCH',
    punchMove: 'JAB',
    kickMove: 'KICK_ROUND_L',
    ...overrides,
  };
}

describe('npcBrain (offline local AI)', () => {
  it('greets on proximity, comments on crouch, and warns on close contact', () => {
    const npc = createInitialNpc({ x: -2.2, z: 2.0 });
    const obstacles = buildGymNpcObstacles();

    // Approach within greetRange (4.4m)
    const pGreet = makePlayer({ x: 1.2, z: 2.0 });
    const r1 = stepNpcBrain(npc, pGreet, obstacles, 0.016, 1.0);
    assert.equal(r1.trigger, 'GREET');
    assert.equal(npc.aiState, 'GREET');
    assert.ok(r1.lineEmitted && r1.lineEmitted.length > 5);

    // Crouch within range triggers CROUCH_COMMENT
    const pCrouch = makePlayer({ x: 0.4, z: 2.0, crouching: true });
    const r2 = stepNpcBrain(npc, pCrouch, obstacles, 0.016, 3.0);
    assert.equal(r2.trigger, 'CROUCH_COMMENT');
    assert.equal(npc.memory.playerWasCrouching, true);
    assert.equal(npc.nearPlayer, true);

    // Crowd inside contactRange triggers CLOSE_CONTACT warning
    const pClose = makePlayer({ x: -1.1, z: 2.0, crouching: false });
    const r3 = stepNpcBrain(npc, pClose, obstacles, 0.016, 4.0);
    assert.equal(r3.trigger, 'CLOSE_CONTACT');
    assert.equal(npc.aiState, 'WARN');
    assert.ok(npc.emotions.anger > 0);
  });

  it('validates frontal punch/kick hit reach and ignores behind/far swings', () => {
    const npc = createInitialNpc({ x: -2.0, z: 2.0 });

    // Close and facing NPC -> HIT
    const pHit = makePlayer({ x: -0.9, z: 2.0, yaw: -Math.PI / 2, attackMode: 'PUNCH' });
    assert.equal(computePlayerNpcHitCheck(pHit, npc).hit, true);

    // Facing away -> MISS
    const pBack = makePlayer({ x: -0.9, z: 2.0, yaw: Math.PI / 2, attackMode: 'PUNCH' });
    assert.equal(computePlayerNpcHitCheck(pBack, npc).hit, false);

    // Too far for punch -> MISS
    const pFar = makePlayer({ x: 1.5, z: 2.0, yaw: -Math.PI / 2, attackMode: 'PUNCH' });
    assert.equal(computePlayerNpcHitCheck(pFar, npc).hit, false);

    // Spin kick reaches further than jab
    const pSpin = makePlayer({
      x: -0.25,
      z: 2.0,
      yaw: -Math.PI / 2,
      attackMode: 'KICK',
      kickMove: 'KICK_SPIN_R',
    });
    assert.equal(computePlayerNpcHitCheck(pSpin, npc).hit, true);
  });

  it('branches FIGHT vs FLEE based on aggroScore vs panicScore and personality when struck', () => {
    const brave = createInitialNpc({
      name: 'Valiente',
      personality: { bravery: 0.92, patience: 0.25, pride: 0.9 },
    });
    const timid = createInitialNpc({
      name: 'Timido',
      personality: { bravery: 0.12, patience: 0.6, pride: 0.25 },
    });

    const braveHit = applyNpcHit(brave, 18, 0, 2.2, 5.0, undefined, 'PUNCH', undefined, () => 0.05);
    assert.equal(braveHit.nextState, 'FIGHT');
    assert.equal(brave.combatPhase, 'FIGHT_APPROACH');
    assert.equal(brave.hp, 82);
    assert.ok(brave.emotions.anger > brave.emotions.fear);

    const timidHit = applyNpcHit(timid, 24, 0, 2.2, 5.0, undefined, 'PUNCH', undefined, () => 0.95);
    assert.equal(timidHit.nextState, 'FLEE');
    assert.equal(timid.hp, 76);
    assert.ok(timid.emotions.fear > timid.emotions.anger);
  });

  it('steers away from player during FLEE without clipping obstacle boxes', () => {
    const npc = createInitialNpc({
      x: -1.6,
      z: 0.8,
      personality: { bravery: 0.15, patience: 0.5, pride: 0.25 },
    });
    const player = makePlayer({ x: -1.6, z: 2.2 });
    const obstacles = [
      { id: 'blocker', minX: -2.5, maxX: -0.7, minZ: -1.1, maxZ: 0.3 },
    ];
    const hit1 = applyNpcHit(npc, 24, player.x, player.z, 1.0, undefined, 'PUNCH', undefined, () => 0.95);
    assert.equal(hit1.nextState, 'FLEE');
    assert.equal(npc.aiState, 'FLEE');

    const startDist = Math.hypot(npc.x - player.x, npc.z - player.z);
    for (let i = 0; i < 80; i++) {
      stepNpcBrain(npc, player, obstacles, 0.03, 1.0 + i * 0.03);
      const b = obstacles[0];
      const inside =
        npc.x > b.minX + 0.05 &&
        npc.x < b.maxX - 0.05 &&
        npc.z > b.minZ + 0.05 &&
        npc.z < b.maxZ - 0.05;
      assert.equal(inside, false, 'Fleeing NPC clipped inside solid obstacle box');
    }
    const endDist = Math.hypot(npc.x - player.x, npc.z - player.z);
    assert.ok(endDist > startDist + 1.5, `Expected fleeing NPC to gain distance (${startDist} -> ${endDist})`);
  });

  it('collapses monotonically into KNOCKED_OUT at 0 HP and never bounces', () => {
    const npc = createInitialNpc({ maxHp: 40 });
    const res = applyNpcHit(npc, 50, 0, 2.2, 2.0);
    assert.equal(res.nextState, 'KNOCKED_OUT');
    assert.equal(npc.hp, 0);

    const player = makePlayer();
    const obstacles = buildGymNpcObstacles();
    let prevProg = 0;
    for (let i = 0; i < 40; i++) {
      stepNpcBrain(npc, player, obstacles, 0.03, 2.0 + i * 0.03);
      assert.ok(npc.knockoutProgress >= prevProg, 'knockoutProgress must be monotonic');
      prevProg = npc.knockoutProgress;
    }
    assert.equal(npc.knockoutProgress, 1);
    const pose = createZeroGymPose();
    evaluateNpcPose(npc, pose);
    assert.ok(pose.hipsY <= -0.8);
    assert.ok(Math.abs(pose.hipsPitch) > 1.4);

    // Subsequent hits cannot trigger reactions on a knocked-out NPC
    assert.equal(applyNpcHit(npc, 20, 0, 2.2, 4.0).applied, false);
    assert.equal(triggerNpcTalk(npc, player, 4.0), null);
  });

  it('decays fear and anger naturally over time after calmTimer expires without pursuit', () => {
    const npc = createInitialNpc({ personality: { bravery: 0.4, patience: 0.5, pride: 0.5 } });
    applyNpcHit(npc, 30, 0, 2.2, 0.0);
    const initialFear = npc.emotions.fear;
    const initialAnger = npc.emotions.anger;
    const farPlayer = makePlayer({ x: 18, z: 18 });
    const obstacles = buildGymNpcObstacles();

    // 25s simulated (past 7s calmTimer + full fear/anger decay window)
    for (let i = 0; i < 625; i++) {
      stepNpcBrain(npc, farPlayer, obstacles, 0.04, 3.0 + i * 0.04);
    }
    assert.ok(npc.emotions.fear < initialFear * 0.25);
    assert.ok(npc.emotions.anger < initialAnger * 0.25);
    assert.equal(npc.aiState, 'IDLE');
    assert.equal(npc.memory.hasBeenAttacked, true);
    assert.ok(npc.memory.grudgeLevel > 0);
  });

  it('supports Hablar dialog templates, pluggable providers, and clean serialization', () => {
    const npc = createInitialNpc();
    const player = makePlayer({ x: -0.8, z: 2.0 });

    const line = triggerNpcTalk(npc, player, 2.0);
    assert.ok(line && line.length > 8);
    assert.equal(npc.dialogOpen, true);
    assert.equal(npc.aiState, 'TALK');
    assert.ok(npc.emotions.trust > 50);

    closeNpcDialog(npc);
    assert.equal(npc.dialogOpen, false);
    assert.equal(npc.aiState, 'IDLE');

    const customProvider: NpcDialogueProvider = {
      generateLine: (n, ctx) => `[custom:${n.name}:${ctx.trigger}]`,
    };
    const customLine = triggerNpcTalk(npc, player, 3.0, customProvider);
    assert.equal(customLine, '[custom:Mateo:TALK]');

    const snap = serializeNpcState(npc);
    assert.equal(snap.aiState, 'IDLE'); // TALK normalizes cleanly on save
    assert.ok(Number.isFinite(snap.x) && Number.isFinite(snap.z));
    assert.ok(JSON.stringify(snap).length > 30);
  });

  it('probes escape angles in a fan (±35°, ±75°, ±120°, 180°) when forward is blocked', () => {
    const npc = createInitialNpc({ x: -1.6, z: 0.6 });
    const player = makePlayer({ x: -1.6, z: 2.2 });
    const wallAhead: NpcObstacleBox[] = [
      { id: 'front_wall', minX: -2.4, maxX: -0.8, minZ: -0.8, maxZ: 0.0, height: 2.4 },
    ];
    const probe = probeEscapeDirection(npc, player, wallAhead, 0, -1);
    assert.equal(probe.hasExit, true);
    assert.ok(probe.blocker !== null, 'Straight ahead should detect front_wall');
    assert.ok(Math.abs(probe.dirX) > 0.35, `Expected angled escape vector, got (${probe.dirX}, ${probe.dirZ})`);
  });

  it('triggers NPC_JUMP over low jumpable obstacle (hurdle) with cooldown and clean landing', () => {
    const npc = createInitialNpc({
      x: -4.2,
      z: 0.75,
      personality: { bravery: 0.1, patience: 0.5, pride: 0.2 },
    });
    const player = makePlayer({ x: -4.2, z: 2.2 });
    const lowHurdle: NpcObstacleBox[] = [
      { id: 'hurdle_low', minX: -5.1, maxX: -3.3, minZ: -0.52, maxZ: -0.28, height: 0.35 },
    ];
    applyNpcHit(npc, 28, player.x, player.z, 0.0, undefined, 'PUNCH', undefined, () => 0.95);
    assert.equal(npc.aiState, 'FLEE');

    let jumped = false;
    let peakY = 0;
    for (let i = 0; i < 65; i++) {
      stepNpcBrain(npc, player, lowHurdle, 0.025, i * 0.025);
      if (npc.jumping) jumped = true;
      if (npc.y > peakY) peakY = npc.y;
    }
    assert.equal(jumped, true, 'Expected NPC to jump over low 0.35m hurdle');
    assert.ok(peakY >= 0.45, `Expected clear jump apex >= 0.45m, got ${peakY}`);
    assert.equal(npc.grounded, true, 'NPC should land cleanly after jump');
    assert.ok(npc.y >= 0, 'NPC must never sink below ground');
    assert.ok(npc.jumpCooldown > 0, 'Expected jump cooldown after jumping');
  });

  it('enters CORNERED without wall pushing when boxed in, then recovers when an exit opens', () => {
    const npc = createInitialNpc({
      x: 0,
      z: 0,
      personality: { bravery: 0.1, patience: 0.5, pride: 0.2 },
    });
    const player = makePlayer({ x: 0, z: 1.4 });
    // Tight 4-sided box around NPC so all 8 fan probes are blocked
    const cage: NpcObstacleBox[] = [
      { id: 'w_n', minX: -2.0, maxX: 2.0, minZ: -1.4, maxZ: -0.8, height: 3.0 },
      { id: 'w_s', minX: -2.0, maxX: 2.0, minZ: 0.8, maxZ: 1.4, height: 3.0 },
      { id: 'w_w', minX: -1.4, maxX: -0.8, minZ: -2.0, maxZ: 2.0, height: 3.0 },
      { id: 'w_e', minX: 0.8, maxX: 1.4, minZ: -2.0, maxZ: 2.0, height: 3.0 },
    ];
    applyNpcHit(npc, 30, player.x, player.z, 0.0, undefined, 'PUNCH', undefined, () => 0.95);
    assert.equal(npc.aiState, 'FLEE');

    let sawCorneredLine = false;
    for (let i = 0; i < 80; i++) {
      const r = stepNpcBrain(npc, player, cage, 0.03, i * 0.03);
      if (r.trigger === 'CORNERED') sawCorneredLine = true;
    }
    assert.equal(npc.aiState, 'CORNERED');
    assert.equal(sawCorneredLine, true, 'Expected CORNERED dialogue line');
    assert.ok(npc.speed < 0.05, 'CORNERED NPC must stop pushing against walls');

    const cornerPose = createZeroGymPose();
    evaluateNpcPose(npc, cornerPose);
    assert.ok(cornerPose.hipsY < -0.1, 'CORNERED pose should crouch defensively');

    // Open the cage -> NPC should re-probe and resume FLEE
    let recovered = false;
    for (let i = 0; i < 60; i++) {
      stepNpcBrain(npc, player, [], 0.04, 3.0 + i * 0.04);
      if (npc.aiState === 'FLEE') {
        recovered = true;
        break;
      }
    }
    assert.equal(recovered, true, 'CORNERED NPC should re-probe and resume FLEE once exit opens');
  });

  it('tracks stuckTimer and assigns lateral flankWaypoint when repeatedly blocked by wide tall wall', () => {
    const npc = createInitialNpc({
      x: 0,
      z: 0.2,
      personality: { bravery: 0.1, patience: 0.5, pride: 0.2 },
    });
    const player = makePlayer({ x: 0, z: 2.0 });
    const wideWall: NpcObstacleBox[] = [
      { id: 'bench_wide', minX: -2.2, maxX: 2.2, minZ: -1.1, maxZ: -0.35, height: 1.5 },
    ];
    applyNpcHit(npc, 28, player.x, player.z, 0.0, undefined, 'PUNCH', undefined, () => 0.95);
    assert.equal(npc.aiState, 'FLEE');

    let escapedAround = false;
    for (let i = 0; i < 90; i++) {
      stepNpcBrain(npc, player, wideWall, 0.03, i * 0.03);
      if (Math.abs(npc.x) > 1.8 || npc.z < -1.0) {
        escapedAround = true;
        break;
      }
    }
    assert.equal(escapedAround, true, 'NPC should steer laterally around wide tall obstacle instead of pushing straight into it');
  });

  it('locks fear decay and sustains FLEE while pursued, then waits calmTimer (7s) before calming', () => {
    const npc = createInitialNpc({
      x: 0,
      z: 0,
      personality: { bravery: 0.15, patience: 0.5, pride: 0.25 },
    });
    const hit = applyNpcHit(npc, 28, 0, 2.0, 0.0, undefined, 'KICK', undefined, () => 0.95);
    assert.equal(hit.nextState, 'FLEE');
    const fearAtStart = npc.emotions.fear;

    // Player keeps chasing toward NPC at ~10m behind (<= 15m pursuitRange)
    for (let i = 0; i < 120; i++) {
      const chaser = makePlayer({
        x: npc.x,
        z: npc.z + 10.5,
        yaw: Math.PI, // facing -Z toward NPC
        vx: 0,
        vz: -3.5,
        speed: 3.5,
      });
      stepNpcBrain(npc, chaser, [], 0.05, 3.0 + i * 0.05);
    }
    assert.equal(npc.isBeingPursued, true);
    assert.equal(npc.aiState, 'FLEE');
    assert.equal(npc.emotions.fear, fearAtStart, 'Fear must not decay while actively pursued');
    assert.ok(npc.calmTimer >= 6.9, `Expected calmTimer refreshed near 7s, got ${npc.calmTimer}`);

    // Player backs far away (> 15m): calmTimer must delay fear decay for 7s
    const farAway = makePlayer({ x: 30, z: 30, vx: 0, vz: 0, speed: 0 });
    for (let i = 0; i < 80; i++) {
      stepNpcBrain(npc, farAway, [], 0.05, 10.0 + i * 0.05); // 4s < 7s
    }
    assert.equal(npc.isBeingPursued, false);
    assert.equal(npc.emotions.fear, fearAtStart, 'Fear must stay locked until calmTimer (7s) finishes');

    // Finish remaining calmTimer + decay time
    for (let i = 0; i < 360; i++) {
      stepNpcBrain(npc, farAway, [], 0.05, 14.0 + i * 0.05); // +18s
    }
    assert.ok(npc.emotions.fear < fearAtStart * 0.5, 'Fear should decay after calmTimer expires');
    assert.equal(npc.aiState, 'IDLE');
  });

  it('persists lightweight grudge memory and emits distrust/reproach lines on re-approach and Hablar', () => {
    const npc = createInitialNpc({ x: 0, z: 0 });
    applyNpcHit(npc, 24, 0, 1.5, 0.0, undefined, 'KICK');
    assert.equal(npc.memory.hasBeenAttacked, true);
    assert.equal(npc.memory.lastAttackType, 'KICK');
    assert.ok(npc.memory.grudgeLevel >= 25);

    // Calm NPC down fully far away
    npc.aiState = 'IDLE';
    npc.emotions.fear = 0;
    npc.emotions.anger = 0;
    npc.calmTimer = 0;
    npc.memory.lastGreetingAt = -999;

    // Re-approach triggers GRUDGE_WARN instead of friendly GREET
    const nearby = makePlayer({ x: 0, z: 2.2, vx: 0, vz: 0, speed: 0 });
    const reApproach = stepNpcBrain(npc, nearby, [], 0.02, 40.0);
    assert.equal(reApproach.trigger, 'GRUDGE_WARN');
    assert.equal(npc.aiState, 'WARN');
    assert.ok(reApproach.lineEmitted && /patear|golpear|aléjate/i.test(reApproach.lineEmitted));

    // Hablar also prioritizes grudge reproach mentioning kick
    npc.aiState = 'IDLE';
    const talkLine = triggerNpcTalk(npc, nearby, 42.0);
    assert.ok(talkLine && /patada|pegar|aléjate/i.test(talkLine), `Expected grudge talk line, got: ${talkLine}`);

    const saved = serializeNpcState(npc);
    assert.equal(saved.memory.hasBeenAttacked, true);
    assert.equal(saved.memory.lastAttackType, 'KICK');
    assert.ok(saved.memory.grudgeLevel > 0);
  });

  it('runs full FIGHT FSM (FIGHT_APPROACH -> TELEGRAPH -> NPC_ATTACK -> COOLDOWN) and deals real damage once per strike', () => {
    const npc = createInitialNpc({
      x: 0,
      z: 0,
      personality: { bravery: 0.1, patience: 0.5, pride: 0.1 },
    });
    const sim = createInitialGymCharacter();
    sim.x = 0;
    sim.z = 3.2;

    // Even a timid NPC enters FIGHT when quick-test selector forces PELEA
    setNpcBehaviorMode(npc, 'PELEA', sim.dead);
    assert.equal(npc.behaviorMode, 'PELEA');
    assert.equal(npc.aiState, 'FIGHT');
    assert.equal(npc.combatPhase, 'FIGHT_APPROACH');
    assert.equal(serializeNpcState(npc).behaviorMode, 'PELEA');

    const phasesSeen = new Set<string>();
    let hitsLanded = 0;
    const pose = createZeroGymPose();
    let sawTelegraphPose = false;
    let sawAttackPose = false;

    for (let i = 0; i < 160; i++) {
      const playerSnap = makePlayer({ x: sim.x, y: sim.y, z: sim.z, dead: sim.dead });
      const res = stepNpcBrain(npc, playerSnap, [], 0.025, i * 0.025);
      const phase: string = npc.combatPhase;
      phasesSeen.add(phase);
      evaluateNpcPose(npc, pose);
      if (phase === 'TELEGRAPH' && pose.rightShoulderX > 0.2) sawTelegraphPose = true;
      if (phase === 'NPC_ATTACK' && pose.rightShoulderX < -1.0) sawAttackPose = true;
      if (res.attackHitEvent) {
        hitsLanded += 1;
        applyPlayerCombatDamage(sim, res.attackHitEvent.damage);
      }
      if (hitsLanded >= 2) break;
    }

    assert.ok(phasesSeen.has('FIGHT_APPROACH'), 'Should start in FIGHT_APPROACH');
    assert.ok(phasesSeen.has('TELEGRAPH'), 'Should telegraph before striking');
    assert.ok(phasesSeen.has('NPC_ATTACK'), 'Should execute NPC_ATTACK');
    assert.ok(phasesSeen.has('COOLDOWN'), 'Should enforce COOLDOWN after strike');
    assert.equal(sawTelegraphPose, true, 'TELEGRAPH pose should visibly wind up arm');
    assert.equal(sawAttackPose, true, 'NPC_ATTACK pose should visibly extend strike');
    assert.ok(hitsLanded >= 2, `Expected repeated cooldown-gated hits, got ${hitsLanded}`);
    assert.ok(sim.hp < sim.maxHp, `Expected player HP to drop (${sim.hp}/${sim.maxHp})`);

    // Forcing HUIDA cleanly switches an active fighter into FLEE
    setNpcBehaviorMode(npc, 'HUIDA', sim.dead);
    assert.equal(npc.aiState, 'FLEE');
    assert.equal(npc.combatPhase, 'NONE');
  });

  it('triggers player FALL_DEATH prone on lethal NPC hit and returns NPC to IDLE', () => {
    const npc = createInitialNpc({ x: 0, z: 0 });
    const sim = createInitialGymCharacter();
    sim.hp = 10;
    sim.x = 0;
    sim.z = 1.1;

    setNpcBehaviorMode(npc, 'PELEA', sim.dead);
    let killed = false;
    let victoryTrigger = false;
    for (let i = 0; i < 60; i++) {
      const playerSnap = makePlayer({ x: sim.x, y: sim.y, z: sim.z, dead: sim.dead });
      const res = stepNpcBrain(npc, playerSnap, [], 0.025, i * 0.025);
      if (res.attackHitEvent) {
        const dmgRes = applyPlayerCombatDamage(sim, res.attackHitEvent.damage);
        if (dmgRes.killed) killed = true;
      }
      if (res.trigger === 'FIGHT_VICTORY') victoryTrigger = true;
    }

    assert.equal(killed, true);
    assert.equal(sim.hp, 0);
    assert.equal(sim.dead, true);
    assert.equal(sim.state, 'FALL_DEATH');
    assert.equal(npc.aiState, 'IDLE');
    assert.equal(npc.combatPhase, 'NONE');
    assert.equal(victoryTrigger, true);
  });

  it('cycles LOCK_ON targets within 14m, skips KO/out-of-range NPCs, and expands locked attack check', () => {
    const [mateo, lucia] = createDefaultNpcs();
    mateo.x = -1.4;
    mateo.z = 2.0;
    lucia.x = 3.2;
    lucia.z = 2.0;

    // First lock chooses closest alive NPC (Mateo)
    const first = selectLockOnTarget([mateo, lucia], 0, 2.0, null);
    assert.equal(first?.id, mateo.id);

    // Next cycle moves to Lucía
    const second = selectLockOnTarget([mateo, lucia], 0, 2.0, mateo.id);
    assert.equal(second?.id, lucia.id);

    // KO Mateo -> cycle toggles cleanly off when only 1 target remains
    mateo.aiState = 'KNOCKED_OUT';
    const toggledOff = selectLockOnTarget([mateo, lucia], 0, 2.0, lucia.id);
    assert.equal(toggledOff, null);

    // Out-of-range (>14m) target ignored
    lucia.x = 25;
    assert.equal(selectLockOnTarget([mateo, lucia], 0, 2.0, null), null);

    // Locked target assist permits slightly wider frontal hit cone
    mateo.aiState = 'IDLE';
    const sidePlayer = makePlayer({ x: 0, z: 2.0, yaw: Math.PI }); // facing -Z, Mateo at -X
    assert.equal(computePlayerNpcHitCheck(sidePlayer, mateo, false).hit, false);
    mateo.x = -0.9;
    mateo.z = 1.65;
    assert.equal(computePlayerNpcHitCheck(sidePlayer, mateo, true).hit, true);
  });

  it('walks to bench, executes SIT_DOWN -> SITTING -> STAND_UP, and vacates seat immediately on hit', () => {
    const [, lucia] = createDefaultNpcs();
    const benchSlots = createGymBenchSlots();
    const obstacles = buildGymNpcObstacles();
    const farPlayer = makePlayer({ x: -10, z: 10 });
    lucia.socialCooldown = 99;
    lucia.aiState = 'GO_TO_BENCH';

    const seen = new Set<string>();
    const pose = createZeroGymPose();
    let seatedHipsY = 0;
    for (let i = 0; i < 200; i++) {
      stepNpcBrain(lucia, farPlayer, obstacles, 0.04, i * 0.04, undefined, benchSlots, [lucia]);
      const st: string = lucia.aiState;
      seen.add(st);
      if (st === 'SITTING') {
        evaluateNpcPose(lucia, pose);
        seatedHipsY = pose.hipsY;
        assert.ok(benchSlots.some((s) => s.occupiedByNpcId === lucia.id));
        break;
      }
    }
    assert.ok(seen.has('GO_TO_BENCH'));
    assert.ok(seen.has('SIT_DOWN'));
    assert.ok(seen.has('SITTING'));
    assert.ok(seatedHipsY <= -0.4, `Expected seated hipsY drop <= -0.4, got ${seatedHipsY}`);

    // Hitting seated NPC must immediately release bench slot and branch FIGHT/FLEE
    const hit = applyNpcHit(lucia, 18, farPlayer.x, farPlayer.z, 10, undefined, 'PUNCH', benchSlots);
    assert.equal(hit.applied, true);
    assert.equal(lucia.benchSlotId, null);
    assert.equal(lucia.sitProgress, 0);
    assert.ok(benchSlots.every((s) => s.occupiedByNpcId === null), 'Bench slot must be freed immediately on hit');
    const postHitState: string = lucia.aiState;
    assert.ok(postHitState === 'FIGHT' || postHitState === 'FLEE');

    // Also verify natural STAND_UP recovery when uninterrupted
    lucia.aiState = 'SITTING';
    lucia.sitProgress = 1;
    lucia.benchSlotId = benchSlots[0].id;
    benchSlots[0].occupiedByNpcId = lucia.id;
    lucia.stateTimer = 0.05;
    let stoodUp = false;
    for (let i = 0; i < 40; i++) {
      stepNpcBrain(lucia, farPlayer, obstacles, 0.04, 20 + i * 0.04, undefined, benchSlots, [lucia]);
      const st: string = lucia.aiState;
      if (st === 'ROAM') {
        stoodUp = true;
        break;
      }
    }
    assert.equal(stoodUp, true);
    assert.equal(lucia.benchSlotId, null);
  });

  it('starts NPC_CHAT when two calm NPCs meet, exchanges lines, and breaks chat on attack with bystander reaction', () => {
    const [mateo, lucia] = createDefaultNpcs();
    const benchSlots = createGymBenchSlots();
    const farPlayer = makePlayer({ x: -10, z: 10 });
    mateo.x = 0;
    mateo.z = 4.0;
    mateo.aiState = 'ROAM';
    mateo.socialCooldown = 0;
    lucia.x = 1.4;
    lucia.z = 4.0;
    lucia.aiState = 'ROAM';
    lucia.socialCooldown = 0;

    const linesSeen: string[] = [];
    for (let i = 0; i < 160; i++) {
      const r1 = stepNpcBrain(mateo, farPlayer, [], 0.04, i * 0.04, undefined, benchSlots, [mateo, lucia]);
      const r2 = stepNpcBrain(lucia, farPlayer, [], 0.04, i * 0.04, undefined, benchSlots, [mateo, lucia]);
      if (r1.lineEmitted) linesSeen.push(r1.lineEmitted);
      if (r2.lineEmitted) linesSeen.push(r2.lineEmitted);
      if (linesSeen.length >= 2) break;
    }
    assert.equal(mateo.aiState, 'NPC_CHAT');
    assert.equal(lucia.aiState, 'NPC_CHAT');
    assert.ok(linesSeen.length >= 2, `Expected alternating chat lines, got ${linesSeen.length}`);

    // Player strikes Mateo -> both break chat immediately; Lucía reacts according to bravery/trust
    applyNpcHit(mateo, 18, 0, 5.0, 10, undefined, 'PUNCH', benchSlots);
    interruptNpcSocialAndReact(lucia, mateo.id, mateo.name, 10, benchSlots);
    assert.equal(mateo.chatPartnerId, null);
    assert.equal(lucia.chatPartnerId, null);
    assert.notEqual(lucia.aiState, 'NPC_CHAT');
    assert.ok(
      lucia.aiState === 'WARN' ||
        lucia.aiState === 'WATCH_REACT' ||
        lucia.aiState === 'FIGHT' ||
        lucia.aiState === 'FLEE'
    );
  });

  it('auto-locks by gaze with hysteresis, retains hit-lock timer, and releases on KO/out-of-range/expiry', () => {
    const [mateo, lucia] = createDefaultNpcs();
    mateo.x = -1.2;
    mateo.z = -3.0;
    lucia.x = 1.4;
    lucia.z = -3.0;

    // 1. Gaze looking toward Mateo acquires Mateo automatically
    const lookMateo = selectAutoLockByGaze([mateo, lucia], 0, 0, -0.38, -0.92, null, 0, 0.016);
    assert.equal(lookMateo.lockedId, mateo.id);
    assert.ok(lookMateo.timer > 0);

    // 2. Ambiguous center gaze keeps Mateo due to hysteresis margin
    const centerHold = selectAutoLockByGaze([mateo, lucia], 0, 0, 0.08, -0.99, mateo.id, 0.5, 0.016);
    assert.equal(centerHold.lockedId, mateo.id);

    // 3. Clear pan straight onto Lucía switches lock once hysteresis is beaten
    const clearPan = selectAutoLockByGaze([mateo, lucia], 0, 0, 0.45, -0.89, mateo.id, 0.5, 0.016);
    assert.equal(clearPan.lockedId, lucia.id);

    // 4. Fresh hit-lock (5s) sticks firmly even if gaze drifts slightly toward other NPC
    const freshHitStick = selectAutoLockByGaze([mateo, lucia], 0, 0, 0.45, -0.89, mateo.id, 5.0, 0.016);
    assert.equal(freshHitStick.lockedId, mateo.id);

    // 5. Looking away lets timer expire and releases lock
    let id: string | null = mateo.id;
    let timer = 0.4;
    for (let i = 0; i < 35; i++) {
      const r = selectAutoLockByGaze([mateo, lucia], 0, 0, 0, 1, id, timer, 0.02);
      id = r.lockedId;
      timer = r.timer;
    }
    assert.equal(id, null);
    assert.equal(timer, 0);

    // 6. KO releases immediately
    mateo.aiState = 'KNOCKED_OUT';
    const koRelease = selectAutoLockByGaze([mateo, lucia], 0, 0, 0, 1, mateo.id, 5.0, 0.016);
    assert.equal(koRelease.lockedId, null);

    // 7. Out of range (> 14.6m) releases immediately
    lucia.x = 20;
    lucia.z = 0;
    const rangeRelease = selectAutoLockByGaze([mateo, lucia], 0, 0, 1, 0, lucia.id, 5.0, 0.016);
    assert.equal(rangeRelease.lockedId, null);
  });

  it('spawns 5 NPCs with GUARD/CITIZEN/FARMER/QUEST_GIVER/MARINE_RECRUITER roles, updates needs, and runs farm tend/harvest cycles', () => {
    const npcs = createDefaultNpcs();
    assert.equal(npcs.length, 5);
    const [mateo, lucia, tomas, elena, recruiter] = npcs;
    assert.equal(mateo.role, 'GUARD');
    assert.equal(lucia.role, 'CITIZEN');
    assert.equal(tomas.role, 'FARMER');
    assert.equal(elena.role, 'QUEST_GIVER');
    assert.equal(elena.questProtected, true);
    assert.equal(recruiter.role, 'MARINE_RECRUITER');
    assert.equal(recruiter.questProtected, true);
    assert.equal(tomas.aiState, 'WORK_TEND');

    // Needs evolve sensibly across work, sitting, and breather
    const workEnergy0 = tomas.needs.energy;
    stepNpcNeeds(tomas.needs, 'WORK_TEND', 0.25);
    assert.ok(tomas.needs.energy < workEnergy0);
    const sitEnergy0 = tomas.needs.energy;
    stepNpcNeeds(tomas.needs, 'SITTING', 0.25);
    assert.ok(tomas.needs.energy > sitEnergy0);

    // Exhausted NPC prioritizes REST_BENCH when free bench exists
    assert.equal(
      chooseNextRoutinePhase('FARMER', { energy: 20, social: 70, boredom: 20 }, true, 1),
      'REST_BENCH'
    );
    assert.equal(
      chooseNextRoutinePhase('FARMER', { energy: 20, social: 70, boredom: 20 }, false, 1),
      'FRESH_AIR'
    );

    // Tomás tending farm bed increases growth & watering; ripe bed switches to harvest
    const farm = createDefaultFarmState();
    const initialGrowth = farm.beds[0].growth;
    const farPlayer = makePlayer({ x: 10, z: 10 });
    tomas.routineTimer = 0.05;
    stepNpcBrain(tomas, farPlayer, [], 0.05, 1, undefined, [], npcs, farm);
    stepNpcBrain(tomas, farPlayer, [], 0.05, 1.05, undefined, [], npcs, farm);
    assert.ok(farm.beds[0].growth > initialGrowth);
    assert.equal(farm.beds[0].watered, 1);

    // Direct harvest resets crop to sprout and increments harvestCount
    farm.beds[1].growth = 0.95;
    tomas.aiState = 'WORK_HARVEST';
    tomas.workBedIndex = 1;
    tomas.activeStationId = FARM_WORK_STATIONS[1].id;
    tomas.x = FARM_WORK_STATIONS[1].x;
    tomas.z = FARM_WORK_STATIONS[1].z;
    tomas.yaw = FARM_WORK_STATIONS[1].yaw;
    tomas.atStation = true;
    tomas.dwellTimer = 0;
    tomas.routineTimer = 0.02;
    stepNpcBrain(tomas, farPlayer, [], 0.04, 2, undefined, [], npcs, farm);
    assert.ok(farm.beds[1].growth < 0.35);
    assert.equal(farm.harvestCount, 1);
  });

  it('interrupts FARMER work cleanly on hit, emits farmer chat lines, and serializes role/needs/phase', () => {
    const [mateo, , tomas] = createDefaultNpcs();
    const benchSlots = createGymBenchSlots();
    tomas.aiState = 'WORK_TEND';
    tomas.activeStationId = 'farm_tend_0';
    tomas.workBedIndex = 0;

    // Farmer hit clears active work station and branches FIGHT or FLEE
    applyNpcHit(tomas, 18, -5.0, 3.15, 5, undefined, 'PUNCH', benchSlots);
    assert.equal(tomas.activeStationId, null);
    assert.equal(tomas.workBedIndex, null);
    const st: string = tomas.aiState;
    assert.ok(st === 'FIGHT' || st === 'FLEE');

    // Serialization preserves role, needs, routinePhase, and grudgeLevel
    const rec = serializeNpcState(tomas);
    assert.equal(rec.role, 'FARMER');
    assert.ok(rec.needs && typeof rec.needs.energy === 'number');
    assert.equal(rec.routinePhase, tomas.routinePhase);
    assert.ok(rec.memory.grudgeLevel > 0);

    // Farmer joining NPC_CHAT emits farmer-themed line
    const calmTomas = createDefaultNpcs()[2];
    mateo.x = -6.0;
    mateo.z = 4.9;
    mateo.aiState = 'ROAM';
    mateo.socialCooldown = 0;
    calmTomas.aiState = 'ROAM';
    calmTomas.socialCooldown = 0;
    const chatRes = stepNpcBrain(
      mateo,
      makePlayer({ x: 10, z: 10 }),
      [],
      0.04,
      3,
      undefined,
      benchSlots,
      [mateo, calmTomas]
    );
    assert.equal(mateo.aiState, 'NPC_CHAT');
    assert.equal(calmTomas.aiState, 'NPC_CHAT');
    assert.ok(
      chatRes.lineEmitted && /cosecha|huerto|clima|verduras/i.test(chatRes.lineEmitted),
      `Expected farmer-themed chat line, got: ${chatRes.lineEmitted}`
    );
  });

  it('ignores tiny yaw deltas below 0.02 rad and enforces dwell/cooldown hysteresis in routines', () => {
    // 1. Yaw deadzone prevents micro-jitter while still damping real turns
    assert.equal(dampYawWithDeadzone(1.0, 1.015, 10, 0.016), 1.0);
    const turned = dampYawWithDeadzone(1.0, 1.4, 10, 0.016);
    assert.ok(turned > 1.0 && turned < 1.4);

    // 2. dwellTimer keeps WORK_TEND steady even when routineTimer hits 0
    const [mateo, , tomas] = createDefaultNpcs();
    const farm = createDefaultFarmState();
    const benchSlots = createGymBenchSlots();
    const farPlayer = makePlayer({ x: 14, z: 14 });
    tomas.dwellTimer = 2.0;
    tomas.routineTimer = 0.0;
    tomas.atStation = true;
    tomas.activeStationId = 'farm_tend_0';
    for (let i = 0; i < 20; i++) {
      stepNpcBrain(tomas, farPlayer, [], 0.05, i * 0.05, undefined, benchSlots, [mateo, tomas], farm);
      assert.equal(tomas.aiState, 'WORK_TEND', 'dwellTimer must prevent premature exit from WORK_TEND');
      assert.equal(tomas.activeStationId, 'farm_tend_0');
    }

    // Genuine hit interrupts immediately and clears dwell/cooldown/atStation
    applyNpcHit(tomas, 15, -5.0, 3.15, 3.0, undefined, 'PUNCH', benchSlots);
    assert.equal(tomas.dwellTimer, 0);
    assert.equal(tomas.routineCooldown, 0);
    assert.equal(tomas.atStation, false);
    assert.equal(tomas.activeStationId, null);

    // 3. Valid reserved benchSlotId is never stolen by NPC_CHAT
    const [m2, lucia] = createDefaultNpcs();
    m2.x = 0.5;
    m2.z = 3.6;
    m2.aiState = 'ROAM';
    m2.socialCooldown = 0;
    m2.benchSlotId = null;
    lucia.x = 1.2;
    lucia.z = 3.6;
    lucia.aiState = 'GO_TO_BENCH';
    lucia.socialCooldown = 0;
    lucia.benchSlotId = benchSlots[0].id;
    benchSlots[0].occupiedByNpcId = lucia.id;
    stepNpcBrain(m2, farPlayer, [], 0.04, 5.0, undefined, benchSlots, [m2, lucia]);
    assert.equal(lucia.aiState, 'GO_TO_BENCH');
    assert.equal(lucia.benchSlotId, benchSlots[0].id);
  });

  it('latches atStation hysteresis, keeps WORK/BREATHER poses free of vertical bounce, and anchors seated pelvis', () => {
    const [, , tomas] = createDefaultNpcs();
    const pose = createZeroGymPose();
    tomas.aiState = 'WORK_HARVEST';
    tomas.atStation = true;
    tomas.activeStationId = 'farm_tend_1';
    tomas.speed = 0.19; // residual velocity must NOT flicker back to walk pose

    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < 40; i++) {
      tomas.animTime = i * 0.1;
      evaluateNpcPose(tomas, pose);
      minY = Math.min(minY, pose.hipsY);
      maxY = Math.max(maxY, pose.hipsY);
    }
    assert.ok(maxY - minY <= 0.012, `Expected calm WORK_HARVEST hipsY range <= 0.012m, got ${maxY - minY}`);

    // TAKE_BREATHER keeps root yaw stable on station.yaw while headYaw looks gently around
    tomas.aiState = 'TAKE_BREATHER';
    tomas.activeStationId = FRESH_AIR_SPOTS[0].id;
    tomas.x = FRESH_AIR_SPOTS[0].x;
    tomas.z = FRESH_AIR_SPOTS[0].z;
    tomas.yaw = FRESH_AIR_SPOTS[0].yaw;
    tomas.atStation = true;
    const expectedYaw = FRESH_AIR_SPOTS[0].yaw;
    const farPlayer = makePlayer({ x: 14, z: 14 });
    for (let i = 0; i < 30; i++) {
      stepNpcBrain(tomas, farPlayer, [], 0.05, 10 + i * 0.05, undefined, [], [tomas]);
    }
    assert.equal(Math.abs(tomas.yaw - expectedYaw) < 0.02, true, 'TAKE_BREATHER root yaw must stay steady');

    // Player standing right next to farmer while atStation does not push farmer off station
    const closePlayer = makePlayer({ x: tomas.x + 0.25, z: tomas.z });
    const startX = tomas.x;
    const startZ = tomas.z;
    tomas.routineTimer = 4.0;
    tomas.dwellTimer = 3.0;
    stepNpcBrain(tomas, closePlayer, [], 0.05, 12.0, undefined, [], [tomas]);
    assert.equal(tomas.x, startX);
    assert.equal(tomas.z, startZ);
    assert.equal(tomas.atStation, true);

    // Seated pelvis anchor smoothly matches standing (0.94m) -> bench seatHeight (0.48 + 0.02 = 0.50m)
    assert.equal(computeNpcSeatAnchorY(0, 0.48), NPC_ROUTINE_TIMING.standingPelvisY);
    assert.equal(computeNpcSeatAnchorY(1, 0.48), 0.48 + NPC_ROUTINE_TIMING.seatPelvisOffsetM);
  });

  it('keeps exterior FARM_WORK_STATIONS clear of farm beds, crate, and fence colliders', () => {
    const npcRadius = createDefaultNpcs()[2].radius;
    const obstacles = buildGymNpcObstacles();
    const farmObstacles = obstacles.filter(
      (b) => b.id.startsWith('farm_bed_') || b.id === 'farm_crate' || b.id.startsWith('farm_fence_')
    );
    assert.ok(farmObstacles.some((b) => b.id === 'farm_fence_north'), 'missing farm_fence_north collider');
    assert.ok(farmObstacles.some((b) => b.id === 'farm_fence_west'), 'missing farm_fence_west collider');

    for (const station of FARM_WORK_STATIONS) {
      for (const box of farmObstacles) {
        const clampedX = Math.max(box.minX, Math.min(box.maxX, station.x));
        const clampedZ = Math.max(box.minZ, Math.min(box.maxZ, station.z));
        const dist = Math.hypot(station.x - clampedX, station.z - clampedZ);
        const minClearance = box.id.startsWith('farm_bed_') ? 0.8 : npcRadius + 0.3;
        assert.ok(
          dist >= minClearance,
          `Station ${station.id} (${station.x.toFixed(2)}, ${station.z.toFixed(2)}) too close to ${box.id}: ${dist.toFixed(2)}m < ${minClearance.toFixed(2)}m`
        );
      }
    }
  });

  it('blocks player walk-through against farm beds, crate, and both fences', () => {
    const solidCases = [
      { label: 'farm_bed_0', startX: GYM_PROPS.farm.beds[0].x, startZ: GYM_PROPS.farm.beds[0].maxZ + 0.65, moveX: 0, moveY: 1, box: GYM_PROPS.farm.beds[0] },
      { label: 'farm_bed_1', startX: GYM_PROPS.farm.beds[1].maxX + 0.65, startZ: GYM_PROPS.farm.beds[1].z, moveX: -1, moveY: 0, box: GYM_PROPS.farm.beds[1] },
      { label: 'farm_crate', startX: GYM_PROPS.farm.crate.maxX + 0.65, startZ: GYM_PROPS.farm.crate.z, moveX: -1, moveY: 0, box: GYM_PROPS.farm.crate },
      { label: 'farm_fence_north', startX: GYM_PROPS.farm.fences[0].x, startZ: GYM_PROPS.farm.fences[0].minZ - 0.65, moveX: 0, moveY: -1, box: GYM_PROPS.farm.fences[0] },
      { label: 'farm_fence_west', startX: GYM_PROPS.farm.fences[1].minX - 0.65, startZ: GYM_PROPS.farm.fences[1].z, moveX: 1, moveY: 0, box: GYM_PROPS.farm.fences[1] },
    ];

    for (const c of solidCases) {
      const char = createInitialGymCharacter();
      char.x = c.startX;
      char.z = c.startZ;
      char.y = 0;
      for (let i = 0; i < 60; i++) {
        stepGymCharacter(
          char,
          {
            moveX: c.moveX,
            moveY: c.moveY,
            sprint: false,
            jumpHeld: false,
            jumpJustPressed: false,
            crouchHeld: false,
            crouchJustPressed: false,
            cameraYaw: 0,
          },
          1 / 60
        );
      }
      const insideX = char.x > c.box.minX - GYM_PROPS.characterRadius * 0.5 && char.x < c.box.maxX + GYM_PROPS.characterRadius * 0.5;
      const insideZ = char.z > c.box.minZ - GYM_PROPS.characterRadius * 0.5 && char.z < c.box.maxZ + GYM_PROPS.characterRadius * 0.5;
      assert.equal(
        insideX && insideZ,
        false,
        `Player penetrated ${c.label}: (${char.x.toFixed(2)}, ${char.z.toFixed(2)})`
      );
    }
  });

  it('freezes horizontal velocity, walkPhase, hipsY, and legs during WORK_TEND while ignoring tiny yaw deltas', () => {
    const [, , tomas] = createDefaultNpcs();
    const farm = createDefaultFarmState();
    const farPlayer = makePlayer({ x: 14, z: 14 });
    tomas.vx = 0.45;
    tomas.vz = -0.35;
    tomas.speed = 0.57;
    tomas.walkPhase = 2.1;
    tomas.yaw = FARM_WORK_STATIONS[0].yaw + 0.015; // strictly below 0.02 deadzone
    const startYaw = tomas.yaw;
    const startX = tomas.x;
    const startZ = tomas.z;

    stepNpcBrain(tomas, farPlayer, buildGymNpcObstacles(), 0.05, 1.0, undefined, [], [tomas], farm);
    assert.equal(tomas.aiState, 'WORK_TEND');
    assert.equal(tomas.vx, 0);
    assert.equal(tomas.vz, 0);
    assert.equal(tomas.speed, 0);
    assert.equal(tomas.walkPhase, 0);
    assert.equal(tomas.x, startX);
    assert.equal(tomas.z, startZ);
    assert.equal(tomas.yaw, startYaw);

    const pose0 = createZeroGymPose();
    tomas.animTime = 0;
    evaluateNpcPose(tomas, pose0);

    const pose1 = createZeroGymPose();
    let armMoved = false;
    for (let i = 1; i <= 30; i++) {
      tomas.animTime = i * 0.1;
      evaluateNpcPose(tomas, pose1);
      assert.equal(pose1.hipsY, pose0.hipsY, 'WORK_TEND hipsY must remain strictly fixed');
      assert.equal(pose1.leftHipX, pose0.leftHipX, 'WORK_TEND leftHipX must remain strictly fixed');
      assert.equal(pose1.rightHipX, pose0.rightHipX, 'WORK_TEND rightHipX must remain strictly fixed');
      assert.equal(pose1.leftKneeX, pose0.leftKneeX, 'WORK_TEND leftKneeX must remain strictly fixed');
      assert.equal(pose1.rightKneeX, pose0.rightKneeX, 'WORK_TEND rightKneeX must remain strictly fixed');
      assert.equal(pose1.leftFootX, pose0.leftFootX, 'WORK_TEND leftFootX must remain strictly fixed');
      assert.equal(pose1.rightFootX, pose0.rightFootX, 'WORK_TEND rightFootX must remain strictly fixed');
      if (Math.abs(pose1.rightShoulderX - pose0.rightShoulderX) > 0.02) {
        armMoved = true;
      }
    }
    assert.equal(armMoved, true, 'WORK_TEND should still animate arms gently');
  });

  it('migrates legacy saved FARMER positioned in the old farm alley to exterior workAnchor', () => {
    const defaults = createDefaultNpcs();
    const legacyRecords = defaults.map((n) =>
      n.role === 'FARMER'
        ? { ...serializeNpcState(n), x: -6.2, z: 3.15, yaw: -1.5 }
        : serializeNpcState(n)
    );
    const store = new Map<string, string>();
    const prevLS = (globalThis as { localStorage?: Storage }).localStorage;
    const mockLS: Storage = {
      get length() { return store.size; },
      clear: () => store.clear(),
      getItem: (k: string) => store.get(k) ?? null,
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      removeItem: (k: string) => { store.delete(k); },
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    const testKey = 'animation_gym_npcs_test_migration';
    mockLS.setItem(testKey, JSON.stringify(legacyRecords));
    (globalThis as { localStorage?: Storage }).localStorage = mockLS;
    try {
      const loaded = loadNpcsState(testKey);
      const tomas = loaded.find((n) => n.role === 'FARMER');
      assert.ok(tomas);
      assert.equal(tomas.x, FARM_WORK_STATIONS[0].x);
      assert.equal(tomas.z, FARM_WORK_STATIONS[0].z);
      assert.equal(tomas.yaw, FARM_WORK_STATIONS[0].yaw);
    } finally {
      if (prevLS === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        (globalThis as { localStorage?: Storage }).localStorage = prevLS;
      }
    }
  });

  it('locks lateral evasion side via steerSideLock hysteresis and prevents toggling', () => {
    const npc = createInitialNpc({ x: 0, z: 0 });
    const wall: NpcObstacleBox = {
      id: 'wall_front',
      minX: -1.4,
      maxX: 1.4,
      minZ: 0.7,
      maxZ: 1.2,
      height: 2.0,
    };
    const player = makePlayer({ x: 0, z: -2.0 });
    // Lock left (+1) for 1.25s: symmetric front wall must prefer +X side consistently
    npc.steerSideLock = 1;
    npc.steerSideLockTimer = NPC_ROUTINE_TIMING.steerSideLockSec;
    const leftPick = probeEscapeDirection(npc, player, [wall], 0, 1);
    assert.equal(leftPick.hasExit, true);
    assert.ok(leftPick.dirX > 0.1, `Expected left (+X) side lock bias, got dirX=${leftPick.dirX}`);

    // Lock right (-1): exact same symmetric setup must prefer -X side consistently
    npc.steerSideLock = -1;
    npc.steerSideLockTimer = NPC_ROUTINE_TIMING.steerSideLockSec;
    const rightPick = probeEscapeDirection(npc, player, [wall], 0, 1);
    assert.equal(rightPick.hasExit, true);
    assert.ok(rightPick.dirX < -0.1, `Expected right (-X) side lock bias, got dirX=${rightPick.dirX}`);
  });

  it('detects spinTimer high rotation with low movement and triggers unstuck waypoint switch', () => {
    const npc = createInitialNpc({ x: 0, z: 0 });
    const farPlayer = makePlayer({ x: 14, z: 14 });
    const blocker: NpcObstacleBox = {
      id: 'tall_pillar',
      minX: -0.5,
      maxX: 0.5,
      minZ: 0.65,
      maxZ: 1.65,
      height: 2.5,
    };
    npc.aiState = 'ROAM';
    npc.roamTargetX = 0.0;
    npc.roamTargetZ = 3.0;
    npc.spinTimer = NPC_ROUTINE_TIMING.spinWindowSec - 0.02;
    npc.spinYawAccum = NPC_ROUTINE_TIMING.spinMinYawAccumRad + 0.2;
    npc.spinRefX = npc.x;
    npc.spinRefZ = npc.z;
    npc.steerSideLock = 1;
    npc.steerSideLockTimer = 0.4;
    const prevTargetX = npc.roamTargetX;
    const prevTargetZ = npc.roamTargetZ;

    stepNpcBrain(npc, farPlayer, [blocker], 0.04, 5.0);
    assert.ok(npc.spinPauseTimer > 0, 'spin recovery must briefly pause rotation');
    assert.equal(npc.steerSideLock, -1, 'spin recovery must flip steerSideLock');
    assert.ok(
      npc.roamTargetX !== prevTargetX || npc.roamTargetZ !== prevTargetZ,
      'spin recovery must switch to a different clear roam waypoint'
    );
  });

  it('completes roam waypoint cleanly when already close behind a collider edge', () => {
    const npc = createInitialNpc({ x: 0, z: 0 });
    const farPlayer = makePlayer({ x: 14, z: 14 });
    const edgeBox: NpcObstacleBox = {
      id: 'edge_box',
      minX: -1.0,
      maxX: 1.0,
      minZ: 0.55,
      maxZ: 1.15,
      height: 2.2,
    };
    npc.aiState = 'ROAM';
    npc.roamTargetX = 0.0;
    npc.roamTargetZ = 0.9; // wedged inside box, within arriveRadius + 0.45m
    stepNpcBrain(npc, farPlayer, [edgeBox], 0.04, 1.0);
    assert.equal(npc.aiState, 'IDLE');
    assert.equal(npc.roamTargetX, null);
    assert.equal(npc.vx, 0);
    assert.equal(npc.vz, 0);
  });

  it('executes TRAIN_BAG drill emitting physical bagHitEvents at real reach and exits cleanly', () => {
    const [mateo, lucia] = createDefaultNpcs();
    const obstacles = buildGymNpcObstacles();
    const farPlayer = makePlayer({ x: 14, z: 14 });

    // Station lies cleanly outside punching bag + NPC radii at real striking distance (~1.13m)
    const bagDist = Math.hypot(
      BAG_TRAIN_STATION.x - GYM_PROPS.dummy.x,
      BAG_TRAIN_STATION.z - GYM_PROPS.dummy.z
    );
    assert.ok(
      bagDist >= GYM_PROPS.dummy.radius + mateo.radius && bagDist <= 1.45,
      `Unexpected BAG_TRAIN_STATION distance: ${bagDist.toFixed(2)}m`
    );

    mateo.x = BAG_TRAIN_STATION.x;
    mateo.z = BAG_TRAIN_STATION.z;
    mateo.yaw = BAG_TRAIN_STATION.yaw;
    mateo.aiState = 'TRAIN_BAG';
    mateo.activeStationId = BAG_TRAIN_STATION.id;
    mateo.trainBagStrikesLeft = 3;
    mateo.atStation = false;

    const hits: Array<{ power: number; type: 'PUNCH' | 'KICK' }> = [];
    let poseVerified = false;
    const pose = createZeroGymPose();
    for (let i = 0; i < 160; i++) {
      const r = stepNpcBrain(mateo, farPlayer, obstacles, 0.04, i * 0.04);
      if (r.bagHitEvent) {
        hits.push({ power: r.bagHitEvent.power, type: r.bagHitEvent.type });
        evaluateNpcPose(mateo, pose);
        if (Math.abs(pose.rightShoulderX) > 1.2 || Math.abs(pose.rightHipX) > 1.2) {
          poseVerified = true;
        }
      }
      if ((mateo.aiState as string) === 'IDLE') break;
    }
    assert.equal(hits.length, 3, `Expected GUARD to land 3 bag strikes, got ${hits.length}`);
    assert.equal(poseVerified, true, 'TRAIN_BAG must reuse real combat punch/kick pose');
    assert.equal(mateo.aiState, 'IDLE');
    assert.ok(mateo.trainBagCooldown > 0);

    // OBSERVE_AREA stations clear of all solid obstacles with stretch/breath micro-gesture
    for (const obs of OBSERVE_AREA_STATIONS) {
      for (const b of obstacles) {
        const cx = Math.max(b.minX, Math.min(b.maxX, obs.x));
        const cz = Math.max(b.minZ, Math.min(b.maxZ, obs.z));
        const d = Math.hypot(obs.x - cx, obs.z - cz);
        assert.ok(
          d >= lucia.radius,
          `OBSERVE_AREA ${obs.id} overlaps obstacle ${b.id} (${d.toFixed(2)}m)`
        );
      }
    }
    lucia.aiState = 'OBSERVE_AREA';
    lucia.animTime = 1.8;
    evaluateNpcPose(lucia, pose);
    assert.ok(Math.abs(pose.headYaw) > 0.02 || Math.abs(pose.leftShoulderX) > 0.1);
  });

  it('tracks nearby passing, jumping, or bag-hitting player with clamped headLookAt without turning torso', () => {
    const npc = createInitialNpc({ x: OBSERVE_AREA_STATIONS[0].x, z: OBSERVE_AREA_STATIONS[0].z });
    npc.aiState = 'OBSERVE_AREA';
    npc.activeStationId = OBSERVE_AREA_STATIONS[0].id;
    npc.atStation = true;
    npc.dwellTimer = 5.0;
    npc.routineTimer = 5.0;
    npc.yaw = OBSERVE_AREA_STATIONS[0].yaw;
    const initialYaw = npc.yaw;
    // Player standing off to NPC's left side (+X relative to facing) and jumping / hitting bag
    const relX = Math.sin(initialYaw + 0.72) * 3.0;
    const relZ = Math.cos(initialYaw + 0.72) * 3.0;
    const jumpPlayer = makePlayer({
      x: npc.x + relX,
      y: 1.2,
      z: npc.z + relZ,
      jumping: true,
      hitDummyRecent: true,
    });
    for (let i = 0; i < 25; i++) {
      stepNpcBrain(npc, jumpPlayer, [], 0.04, i * 0.04);
    }
    assert.ok(
      npc.headLookYaw > 0.25 && npc.headLookYaw <= NPC_ROUTINE_TIMING.headLookMaxYawRad,
      `Expected clamped positive headLookYaw, got ${npc.headLookYaw}`
    );
    assert.ok(
      Math.abs(npc.headLookPitch) <= NPC_ROUTINE_TIMING.headLookMaxPitchRad,
      `Expected clamped headLookPitch, got ${npc.headLookPitch}`
    );
    assert.ok(Math.abs(npc.yaw - initialYaw) < 0.02, 'headLookAt must not rotate the NPC torso');

    // Witness social reaction turns head toward incident coordinates and reacts by bravery/trust
    const bystander = createInitialNpc({
      id: 'npc_witness',
      name: 'Lucía',
      role: 'CITIZEN',
      x: 3.0,
      z: 0.0,
      personality: { bravery: 0.3, patience: 0.7, pride: 0.3 },
    });
    bystander.distanceToPlayer = 9.0; // far from player, close to victim incident
    interruptNpcSocialAndReact(
      bystander,
      'npc_victim',
      'Mateo',
      4.0,
      undefined,
      1.0,
      0.5,
      'HIT',
      () => 0.45
    );
    assert.ok(bystander.lookAtAlertTimer > 0);
    assert.equal(bystander.lookAtAlertX, 1.0);
    assert.equal(bystander.aiState, 'FLEE');
    assert.ok(bystander.lastLine.length > 5);
  });

  it('broadcasts WITNESS_ASSAULT within 16m, interrupts sitting and TRAIN_BAG routines, and ignores >16m', () => {
    const benchSlots = createGymBenchSlots();
    const victim = createInitialNpc({
      id: 'npc_victim_a',
      name: 'Tomás',
      role: 'FARMER',
      x: 0,
      z: 0,
    });
    const sittingCitizen = createInitialNpc({
      id: 'npc_sit_witness',
      name: 'Lucía',
      role: 'CITIZEN',
      x: 10,
      z: 0,
      personality: { bravery: 0.25, patience: 0.7, pride: 0.3 },
    });
    sittingCitizen.aiState = 'SITTING';
    sittingCitizen.benchSlotId = benchSlots[0].id;
    benchSlots[0].occupiedByNpcId = sittingCitizen.id;
    sittingCitizen.sitProgress = 1;

    const trainingGuard = createInitialNpc({
      id: 'npc_guard_witness',
      name: 'Mateo',
      role: 'GUARD',
      x: 0,
      z: 14,
      personality: { bravery: 0.82, patience: 0.5, pride: 0.6 },
    });
    trainingGuard.aiState = 'TRAIN_BAG';
    trainingGuard.activeStationId = BAG_TRAIN_STATION.id;
    trainingGuard.trainBagStrikesLeft = 3;
    trainingGuard.combatPhase = 'TELEGRAPH';

    const farCitizen = createInitialNpc({
      id: 'npc_far_hit',
      name: 'Far',
      role: 'CITIZEN',
      x: 18,
      z: 0,
      personality: { bravery: 0.2, patience: 0.7, pride: 0.2 },
    });
    farCitizen.aiState = 'WORK_TEND';
    farCitizen.activeStationId = FARM_WORK_STATIONS[0].id;

    // Alternate rng: sitting citizen draws FLEE (0.45), guard draws FIGHT (0.08)
    const draws = [0.45, 0.08, 0.99];
    let di = 0;
    const reacted = broadcastNpcWitnessEvent(
      [victim, sittingCitizen, trainingGuard, farCitizen],
      {
        type: 'WITNESS_ASSAULT',
        perpetrator: 'PLAYER',
        victimId: victim.id,
        victimName: victim.name,
        position: { x: 0, z: 0 },
        severity: 'HIT',
        timestamp: 12.0,
      },
      benchSlots,
      () => draws[di++ % draws.length]
    );

    assert.equal(reacted, 2);
    assert.equal(sittingCitizen.aiState, 'FLEE');
    assert.equal(sittingCitizen.benchSlotId, null);
    assert.equal(benchSlots[0].occupiedByNpcId, null);
    assert.equal(sittingCitizen.sitProgress, 0);
    assert.ok(sittingCitizen.lookAtAlertTimer > 0);

    assert.equal(trainingGuard.aiState, 'FIGHT');
    assert.equal(trainingGuard.activeStationId, null);
    assert.equal(trainingGuard.trainBagStrikesLeft, 0);
    assert.equal(trainingGuard.combatPhase, 'FIGHT_APPROACH');

    // Beyond 16m HIT range remains undisturbed
    assert.equal(farCitizen.aiState, 'WORK_TEND');
    assert.equal(farCitizen.activeStationId, FARM_WORK_STATIONS[0].id);
  });

  it('broadcasts WITNESS_KILL within 22m, interrupts WORK_TEND, upgrades WARN to FIGHT, and ignores >22m', () => {
    const victim = createInitialNpc({
      id: 'npc_victim_k',
      name: 'Lucía',
      role: 'CITIZEN',
      x: 0,
      z: 0,
    });
    const farmer = createInitialNpc({
      id: 'npc_farmer_k',
      name: 'Tomás',
      role: 'FARMER',
      x: 19,
      z: 0,
      personality: { bravery: 0.35, patience: 0.75, pride: 0.3 },
    });
    const initialFarmerFear = farmer.emotions.fear;
    farmer.aiState = 'WORK_TEND';
    farmer.activeStationId = FARM_WORK_STATIONS[0].id;
    farmer.workBedIndex = 1;
    farmer.atStation = true;

    const guard = createInitialNpc({
      id: 'npc_guard_k',
      name: 'Mateo',
      role: 'GUARD',
      x: 0,
      z: 20,
      personality: { bravery: 0.75, patience: 0.45, pride: 0.65 },
    });
    const initialGuardAnger = guard.emotions.anger;
    guard.aiState = 'WARN';

    const farNpc = createInitialNpc({
      id: 'npc_far_kill',
      name: 'Lejano',
      role: 'CITIZEN',
      x: 25,
      z: 0,
    });
    farNpc.aiState = 'OBSERVE_AREA';

    // Farmer draws FLEE (0.52), Guard draws FIGHT (0.05)
    const draws = [0.52, 0.05, 0.99];
    let di = 0;
    const reacted = broadcastNpcWitnessEvent(
      [victim, farmer, guard, farNpc],
      {
        type: 'WITNESS_KILL',
        perpetrator: 'PLAYER',
        victimId: victim.id,
        victimName: victim.name,
        position: { x: 0, z: 0 },
        severity: 'KILL',
        timestamp: 20.0,
      },
      undefined,
      () => draws[di++ % draws.length]
    );

    assert.equal(reacted, 2);
    assert.equal(farmer.aiState, 'FLEE');
    assert.equal(farmer.isBeingPursued, true);
    assert.equal(farmer.activeStationId, null);
    assert.equal(farmer.workBedIndex, null);
    assert.equal(farmer.atStation, false);
    assert.ok(farmer.emotions.fear > initialFarmerFear + 40);

    assert.equal(guard.aiState, 'FIGHT');
    assert.equal(guard.combatPhase, 'FIGHT_APPROACH');
    assert.ok(guard.emotions.anger > initialGuardAnger + 40);

    // Beyond 22m KILL range remains undisturbed
    assert.equal(farNpc.aiState, 'OBSERVE_AREA');

    // Also verify knocked-out witnesses never react
    const ko = createInitialNpc({ id: 'npc_ko', name: 'KO', x: 1, z: 1 });
    ko.aiState = 'KNOCKED_OUT';
    assert.equal(
      reactNpcToWitnessEvent(ko, {
        type: 'WITNESS_KILL',
        perpetrator: 'PLAYER',
        victimId: victim.id,
        victimName: victim.name,
        position: { x: 0, z: 0 },
        severity: 'KILL',
        timestamp: 21.0,
      }),
      false
    );
  });

  it('produces all weighted witness outcomes (FIGHT, FLEE, WATCH_REACT, IGNORE) and forbids IGNORE for close GUARD', () => {
    const citizen = createInitialNpc({
      id: 'npc_cit_w',
      name: 'Lucía',
      role: 'CITIZEN',
      x: 8,
      z: 0,
      personality: { bravery: 0.4, patience: 0.7, pride: 0.3 },
    });
    const hitEvent = {
      type: 'WITNESS_ASSAULT' as const,
      perpetrator: 'PLAYER' as const,
      victimId: 'victim_x',
      victimName: 'Tomás',
      position: { x: 0, z: 0 },
      severity: 'HIT' as const,
      timestamp: 30,
    };
    const cWeights = computeWitnessReactionWeights(citizen, hitEvent, 8);
    assert.ok(cWeights.fight > 0 && cWeights.flee > 0 && cWeights.watch > 0 && cWeights.ignore > 0);
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      seen.add(rollWeightedWitnessReaction(cWeights, () => i / 40));
    }
    assert.ok(seen.has('FIGHT') && seen.has('FLEE') && seen.has('WATCH_REACT') && seen.has('IGNORE'));

    // GUARD very close to the victim must never roll IGNORE
    const guard = createInitialNpc({
      id: 'npc_grd_w',
      name: 'Mateo',
      role: 'GUARD',
      x: 3,
      z: 0,
    });
    const gWeights = computeWitnessReactionWeights(guard, hitEvent, 3);
    assert.equal(gWeights.ignore, 0);
    assert.ok(gWeights.fight > gWeights.flee);
  });

  it('enforces per-event witness cooldown, allows KILL escalation, and handles WATCH_REACT resumption', () => {
    const farmer = createInitialNpc({
      id: 'npc_farm_cd',
      name: 'Tomás',
      role: 'FARMER',
      x: 6,
      z: 0,
    });
    farmer.aiState = 'WORK_TEND';
    farmer.activeStationId = FARM_WORK_STATIONS[0].id;
    farmer.atStation = true;

    // Roll IGNORE first -> keeps routine intact and sets decision cooldown
    const ignored = reactNpcToWitnessEvent(
      farmer,
      {
        type: 'WITNESS_ASSAULT',
        perpetrator: 'PLAYER',
        victimId: 'npc_v',
        victimName: 'Lucía',
        position: { x: 0, z: 0 },
        severity: 'HIT',
        timestamp: 50.0,
      },
      undefined,
      () => 0.99
    );
    assert.equal(ignored, false);
    assert.equal(farmer.aiState, 'WORK_TEND');
    assert.ok(farmer.witnessDecisionCooldownTimer > 0);

    // Duplicate HIT within cooldown must NOT re-roll
    const rerolled = reactNpcToWitnessEvent(
      farmer,
      {
        type: 'WITNESS_ASSAULT',
        perpetrator: 'PLAYER',
        victimId: 'npc_v',
        victimName: 'Lucía',
        position: { x: 0, z: 0 },
        severity: 'HIT',
        timestamp: 50.4,
      },
      undefined,
      () => 0.01
    );
    assert.equal(rerolled, false);
    assert.equal(farmer.aiState, 'WORK_TEND');

    // KILL escalation bypasses HIT cooldown and can switch into WATCH_REACT
    const escalated = reactNpcToWitnessEvent(
      farmer,
      {
        type: 'WITNESS_KILL',
        perpetrator: 'PLAYER',
        victimId: 'npc_v',
        victimName: 'Lucía',
        position: { x: 0, z: 0 },
        severity: 'KILL',
        timestamp: 50.6,
      },
      undefined,
      () => 0.85
    );
    assert.equal(escalated, true);
    assert.equal(farmer.aiState, 'WATCH_REACT');
    assert.equal(farmer.activeStationId, null);

    // Pose evaluation produces stable raised-guard stance; after stateTimer expires, resumes IDLE cleanly
    const pose = createZeroGymPose();
    evaluateNpcPose(farmer, pose);
    assert.ok(pose.leftShoulderX < -0.5);

    farmer.stateTimer = 0.02;
    const farPlayer = makePlayer({ x: -12, z: -12 });
    stepNpcBrain(farmer, farPlayer, [], 0.05, 55.0);
    assert.equal(farmer.aiState, 'IDLE');
    assert.ok(farmer.dwellTimer > 0);
    assert.ok(farmer.routineCooldown > 0);
  });

  it('resolves hit NPC reaction probabilistically in AUTO mode between FIGHT and FLEE', () => {
    const outcomes = new Set<string>();
    for (const r of [0.02, 0.98]) {
      const npc = createInitialNpc({
        id: `npc_prob_${r}`,
        name: 'Tomás',
        role: 'FARMER',
        personality: { bravery: 0.5, patience: 0.5, pride: 0.5 },
      });
      const res = applyNpcHit(npc, 20, 0, 2.2, 5.0, undefined, 'PUNCH', undefined, () => r);
      outcomes.add(res.nextState);
    }
    assert.ok(outcomes.has('FIGHT') && outcomes.has('FLEE'));
  });

  it('locks combatStance on the first hit and refuses to flip between FIGHT and FLEE on subsequent hits', () => {
    const fighter = createInitialNpc({
      id: 'npc_lock_fight',
      name: 'Mateo',
      role: 'GUARD',
      personality: { bravery: 0.5, patience: 0.5, pride: 0.5 },
    });
    const firstFight = applyNpcHit(fighter, 18, 0, 2.2, 1.0, undefined, 'PUNCH', undefined, () => 0.01);
    assert.equal(firstFight.nextState, 'FIGHT');
    assert.equal(fighter.combatStance, 'FIGHT');
    assert.equal(fighter.combatLocked, true);
    const grudgeAfter1 = fighter.memory.grudgeLevel;

    // Opposite rng (0.99) MUST NOT flip to FLEE while combatLocked is true
    const secondFight = applyNpcHit(fighter, 18, 0, 2.2, 1.5, undefined, 'KICK', undefined, () => 0.99);
    assert.equal(secondFight.nextState, 'FIGHT');
    assert.equal(fighter.aiState, 'FIGHT');
    assert.equal(fighter.combatStance, 'FIGHT');
    assert.equal(fighter.hp, 64);
    assert.ok(fighter.memory.grudgeLevel > grudgeAfter1);

    // Same guarantee for FLEE lock
    const runner = createInitialNpc({
      id: 'npc_lock_flee',
      name: 'Lucía',
      role: 'CITIZEN',
      personality: { bravery: 0.5, patience: 0.5, pride: 0.5 },
    });
    const firstFlee = applyNpcHit(runner, 18, 0, 2.2, 1.0, undefined, 'PUNCH', undefined, () => 0.99);
    assert.equal(firstFlee.nextState, 'FLEE');
    assert.equal(runner.combatStance, 'FLEE');
    assert.equal(runner.combatLocked, true);

    const secondFlee = applyNpcHit(runner, 18, 0, 2.2, 1.5, undefined, 'KICK', undefined, () => 0.01);
    assert.equal(secondFlee.nextState, 'FLEE');
    assert.equal(runner.aiState, 'FLEE');
    assert.equal(runner.combatStance, 'FLEE');

    // KO releases stance lock cleanly
    const ko = applyNpcHit(runner, 999, 0, 2.2, 2.0, undefined, 'KICK', undefined, () => 0.01);
    assert.equal(ko.nextState, 'KNOCKED_OUT');
    assert.equal(runner.combatStance, 'NONE');
    assert.equal(runner.combatLocked, false);
  });

  it('keeps witnesses committed to their rolled FIGHT or FLEE stance across subsequent hits and KILL escalation', () => {
    const guard = createInitialNpc({
      id: 'npc_wit_guard',
      name: 'Mateo',
      role: 'GUARD',
      x: 4,
      z: 0,
    });
    reactNpcToWitnessEvent(
      guard,
      {
        type: 'WITNESS_ASSAULT',
        perpetrator: 'PLAYER',
        victimId: 'npc_v',
        victimName: 'Tomás',
        position: { x: 0, z: 0 },
        severity: 'HIT',
        timestamp: 10.0,
      },
      undefined,
      () => 0.02
    );
    assert.equal(guard.combatStance, 'FIGHT');
    assert.equal(guard.combatLocked, true);

    // KILL escalation with rng=0.99 MUST stay FIGHT
    reactNpcToWitnessEvent(
      guard,
      {
        type: 'WITNESS_KILL',
        perpetrator: 'PLAYER',
        victimId: 'npc_v',
        victimName: 'Tomás',
        position: { x: 0, z: 0 },
        severity: 'KILL',
        timestamp: 12.5,
      },
      undefined,
      () => 0.99
    );
    assert.equal(guard.aiState, 'FIGHT');
    assert.equal(guard.combatStance, 'FIGHT');

    // Fleeing witness stays FLEE even on KILL escalation with rng=0.01
    const citizen = createInitialNpc({
      id: 'npc_wit_cit',
      name: 'Lucía',
      role: 'CITIZEN',
      x: 5,
      z: 0,
    });
    reactNpcToWitnessEvent(
      citizen,
      {
        type: 'WITNESS_ASSAULT',
        perpetrator: 'PLAYER',
        victimId: 'npc_v',
        victimName: 'Tomás',
        position: { x: 0, z: 0 },
        severity: 'HIT',
        timestamp: 10.0,
      },
      undefined,
      () => 0.45
    );
    assert.equal(citizen.combatStance, 'FLEE');
    reactNpcToWitnessEvent(
      citizen,
      {
        type: 'WITNESS_KILL',
        perpetrator: 'PLAYER',
        victimId: 'npc_v',
        victimName: 'Tomás',
        position: { x: 0, z: 0 },
        severity: 'KILL',
        timestamp: 12.5,
      },
      undefined,
      () => 0.01
    );
    assert.equal(citizen.aiState, 'FLEE');
    assert.equal(citizen.combatStance, 'FLEE');
  });

  it('releases lockedCombatStance on player death and after long calm cooldown without pursuit', () => {
    const npc = createInitialNpc({ id: 'npc_rel_death', name: 'Mateo', role: 'GUARD' });
    applyNpcHit(npc, 18, 0, 2.2, 1.0, undefined, 'PUNCH', undefined, () => 0.01);
    assert.equal(npc.combatLocked, true);

    stepNpcBrain(npc, makePlayer({ dead: true }), [], 0.05, 2.0);
    assert.equal(npc.combatStance, 'NONE');
    assert.equal(npc.combatLocked, false);

    // Long calm release (16s after calmTimer expires while IDLE and far from player)
    const calmed = createInitialNpc({ id: 'npc_rel_calm', name: 'Tomás', role: 'FARMER' });
    applyNpcHit(calmed, 18, 0, 2.2, 1.0, undefined, 'PUNCH', undefined, () => 0.99);
    calmed.aiState = 'IDLE';
    calmed.calmTimer = 0;
    calmed.combatReleaseTimer = 16.0;
    const farPlayer = makePlayer({ x: -25, z: -25 });
    for (let i = 0; i < 300; i++) {
      stepNpcBrain(calmed, farPlayer, [], 0.05, 20.0 + i * 0.05);
    }
    assert.equal(calmed.combatLocked, true, 'Should remain locked at 15s calm (< 16s)');
    for (let i = 0; i < 30; i++) {
      stepNpcBrain(calmed, farPlayer, [], 0.05, 35.0 + i * 0.05);
    }
    assert.equal(calmed.combatStance, 'NONE');
    assert.equal(calmed.combatLocked, false);
  });

  it('keeps QUEST_GIVER Elena anchored within <=1.5m, protected from hits, and immune to witness FIGHT/FLEE', () => {
    const [, , , elena] = createDefaultNpcs();
    assert.equal(elena.role, 'QUEST_GIVER');
    assert.equal(elena.questProtected, true);
    assert.ok(elena.anchorRadiusM > 0 && elena.anchorRadiusM <= 1.5);
    assert.equal(elena.anchorX, QUEST_GIVER_ANCHOR.x);
    assert.equal(elena.anchorZ, QUEST_GIVER_ANCHOR.z);

    // 1. Anchor radius invariant over 250 steps with player walking nearby
    const obstacles = buildGymNpcObstacles();
    const nearPlayer = makePlayer({ x: elena.anchorX + 1.8, z: elena.anchorZ + 1.2 });
    for (let i = 0; i < 250; i++) {
      stepNpcBrain(elena, nearPlayer, obstacles, 0.05, i * 0.05, undefined, [], [elena]);
      const dist = Math.hypot(elena.x - elena.anchorX, elena.z - elena.anchorZ);
      assert.ok(
        dist <= elena.anchorRadiusM + 0.02,
        `Elena drifted beyond anchor radius: ${dist.toFixed(3)}m > ${elena.anchorRadiusM}m`
      );
      assert.notEqual(elena.aiState, 'FIGHT');
      assert.notEqual(elena.aiState, 'FLEE');
      assert.notEqual(elena.aiState, 'KNOCKED_OUT');
      assert.ok(elena.aiState === 'IDLE' || elena.aiState === 'ROAM');
    }

    // 2. Hit protection: 0 damage, no FIGHT/FLEE/KO, WATCH_REACT recoil, 2.0s cooldown, recovers to IDLE
    const initialHp = elena.hp;
    const hit = applyNpcHit(elena, 40, elena.x + 1.0, elena.z + 1.0, 20.0, undefined, 'KICK', undefined, () => 0.01);
    assert.equal(hit.applied, true);
    assert.equal(hit.damage, 0);
    assert.equal(hit.nextState, 'WATCH_REACT');
    assert.equal(elena.hp, initialHp);
    assert.equal(elena.aiState, 'WATCH_REACT');
    assert.equal(elena.questHitCooldownTimer, 2.0);
    assert.equal(elena.combatStance, 'NONE');
    assert.equal(elena.combatLocked, false);
    assert.ok(elena.lastLine.length > 5);

    for (let i = 0; i < 60; i++) {
      stepNpcBrain(elena, nearPlayer, obstacles, 0.05, 20.05 + i * 0.05, undefined, [], [elena]);
    }
    assert.equal(elena.questHitCooldownTimer, 0);
    assert.equal(elena.aiState, 'IDLE');

    // 3. Witness event immunity: turns lookAtAlert, never enters FIGHT/FLEE
    const witnessReacted = reactNpcToWitnessEvent(
      elena,
      {
        type: 'WITNESS_KILL',
        perpetrator: 'PLAYER',
        victimId: 'npc_mateo',
        victimName: 'Mateo',
        position: { x: 2.0, z: -2.0 },
        severity: 'KILL',
        timestamp: 30.0,
      },
      undefined,
      () => 0.01
    );
    assert.equal(witnessReacted, false);
    assert.equal(elena.aiState, 'IDLE');
    assert.equal(elena.combatLocked, false);
    assert.ok(elena.lookAtAlertTimer > 0);

    // 4. Combat auto-lock skips protected QUEST_GIVER
    const lockRes = selectAutoLockByGaze([elena], elena.x, elena.z + 2.0, 0, -1, null, 0, 0.05);
    assert.equal(lockRes.lockedId, null);
  });

  it('keeps MARINE_RECRUITER anchored cleanly within <=1.5m, protected from hits, and immune to witness/auto-lock', () => {
    const [, , , , recruiter] = createDefaultNpcs();
    assert.equal(recruiter.role, 'MARINE_RECRUITER');
    assert.equal(recruiter.name, 'Oficial Marco');
    assert.equal(recruiter.questProtected, true);
    assert.equal(recruiter.anchorX, MARINE_RECRUITER_ANCHOR.x);
    assert.equal(recruiter.anchorZ, MARINE_RECRUITER_ANCHOR.z);
    assert.ok(recruiter.anchorRadiusM <= 1.5);

    const obstacles = buildGymNpcObstacles();
    const nearPlayer = {
      x: recruiter.x + 1.8,
      y: 0,
      z: recruiter.z + 0.6,
      yaw: 0,
      crouching: false,
      dead: false,
    };

    for (let i = 0; i < 200; i++) {
      stepNpcBrain(recruiter, nearPlayer, obstacles, 0.05, i * 0.05, undefined, [], [recruiter]);
      const dist = Math.hypot(recruiter.x - recruiter.anchorX!, recruiter.z - recruiter.anchorZ!);
      assert.ok(
        dist <= recruiter.anchorRadiusM + 0.02,
        `Recruiter drifted beyond anchor radius: ${dist.toFixed(3)}m`
      );
    }

    // Protected against accidental hits: 0 damage, defensive recoil, never FIGHT/FLEE/KO
    const hit = applyNpcHit(recruiter, 40, nearPlayer.x, nearPlayer.z, 20.0, undefined, 'KICK', undefined, () => 0.01);
    assert.equal(hit.applied, true);
    assert.equal(hit.damage, 0);
    assert.equal(recruiter.hp, recruiter.maxHp);
    assert.equal(recruiter.aiState, 'WATCH_REACT');
    assert.equal(recruiter.combatLocked, false);
    assert.ok(recruiter.questHitCooldownTimer > 0);
    assert.match(recruiter.lastLine, /examen/i);

    const witnessReacted = reactNpcToWitnessEvent(
      recruiter,
      {
        type: 'WITNESS_KILL',
        perpetrator: 'PLAYER',
        victimId: 'npc_mateo',
        victimName: 'Mateo',
        position: { x: 2.0, z: -1.0 },
        severity: 'KILL',
        timestamp: 30.0,
      },
      undefined,
      () => 0.01
    );
    assert.equal(witnessReacted, false);
    assert.equal(recruiter.combatLocked, false);

    // Skipped by combat auto-lock
    const lockRes = selectAutoLockByGaze(
      [recruiter],
      recruiter.x,
      recruiter.z + 2.0,
      0,
      -1,
      null,
      0,
      0.05
    );
    assert.equal(lockRes.lockedId, null);
  });
});

