import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyPlayerCombatDamage, createInitialGymCharacter, createZeroGymPose } from './gymKinematics';
import {
  applyNpcHit,
  buildGymNpcObstacles,
  closeNpcDialog,
  computePlayerNpcHitCheck,
  createDefaultNpcs,
  createGymBenchSlots,
  createInitialNpc,
  evaluateNpcPose,
  interruptNpcSocialAndReact,
  probeEscapeDirection,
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

    const braveHit = applyNpcHit(brave, 18, 0, 2.2, 5.0);
    assert.equal(braveHit.nextState, 'FIGHT');
    assert.equal(brave.combatPhase, 'FIGHT_APPROACH');
    assert.equal(brave.hp, 82);
    assert.ok(brave.emotions.anger > brave.emotions.fear);

    const timidHit = applyNpcHit(timid, 24, 0, 2.2, 5.0);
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
    const hit1 = applyNpcHit(npc, 24, player.x, player.z, 1.0);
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
    applyNpcHit(npc, 28, player.x, player.z, 0.0);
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
    applyNpcHit(npc, 30, player.x, player.z, 0.0);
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
    applyNpcHit(npc, 28, player.x, player.z, 0.0);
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
    const hit = applyNpcHit(npc, 28, 0, 2.0, 0.0, undefined, 'KICK');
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
    assert.ok(lucia.aiState === 'WARN' || lucia.aiState === 'FIGHT' || lucia.aiState === 'FLEE');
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

  it('spawns 3 NPCs with GUARD/CITIZEN/FARMER roles, updates needs, and runs farm tend/harvest cycles', () => {
    const npcs = createDefaultNpcs();
    assert.equal(npcs.length, 3);
    const [mateo, lucia, tomas] = npcs;
    assert.equal(mateo.role, 'GUARD');
    assert.equal(lucia.role, 'CITIZEN');
    assert.equal(tomas.role, 'FARMER');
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
    tomas.activeStationId = 'farm_tend_1';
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
    mateo.x = -5.5;
    mateo.z = 3.15;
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
});
