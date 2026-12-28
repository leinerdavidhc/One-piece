import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applyUeMannequinPose, buildUeMannequin } from '../engine/ueMannequin';
import { evaluateFallDamage, FALL_MODEL_CONFIG } from './fallDamageModel';
import {
  FALL_CONFIG,
  FOOT_SOLE_HEIGHT,
  GYM_PHYSICS,
  GYM_PROPS,
  JOG_CONFIG,
  KICK_BAG_REACH,
  KICK_COMBO_SEQUENCE,
  KICK_COMBO_WINDOW,
  RUN_CONFIG,
  STAMINA_CONFIG,
  TORSO_LEAN_RATIOS,
  TURN_CONFIG,
  PUNCH_BAG_REACH,
  STAIR_FLOOR_SOLE_OFFSET,
  STAIR_SOLE_OFFSET,
  applyPerFootStepIK,
  classifyObstacleJump,
  computeDummyHitCheck,
  computeFallOutcome,
  computeFullSoleWorld,
  computeStairAscentLead,
  computeStairFootSoleWorldY,
  computeTorsoLeanTarget,
  computeWalkFootRoll,
  createInitialDummy,
  createInitialGymCharacter,
  createZeroGymPose,
  dampGymPose,
  evaluateGymPose,
  getRootBasis,
  getSurfaceHeightAt,
  hasOverheadClearance,
  walkableSurfaces,
  queryStairClampTargetAt,
  queryStairSurfaceAt,
  queryStairSurfaceWithHysteresis,
  requestClimbToggle,
  requestGymAttack,
  requestLedgeClimbUp,
  requestLedgeDrop,
  requestSpinKick,
  sampleJogSprintPose,
  sampleLocomotionFromConfig,
  softClampUpper,
  solveTwoBoneLegIK,
  stepDummy,
  stepGymCharacter,
  triggerDummyHit,
  type GymInput,
  type OverheadBox,
} from './gymKinematics';

const idleInput: GymInput = {
  moveX: 0,
  moveY: 0,
  sprint: false,
  jumpHeld: false,
  jumpJustPressed: false,
  crouchHeld: false,
  crouchJustPressed: false,
  cameraYaw: 0,
};

test('IDLE stays grounded with calm breathing and SPRINT swings limbs dynamically with ~18° forward lean', () => {
  const sim = createInitialGymCharacter();
  const pose = createZeroGymPose();

  for (let i = 0; i < 30; i++) stepGymCharacter(sim, idleInput, 1 / 60);
  assert.equal(sim.state, 'IDLE');
  assert.equal(sim.y, 0);
  assert.equal(sim.grounded, true);

  evaluateGymPose(sim, pose);
  assert.ok(Math.abs(pose.leftShoulderX) < 0.05);

  for (let i = 0; i < 45; i++) {
    stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint: true }, 1 / 60);
  }
  assert.equal(sim.state, 'SPRINT');
  assert.ok(sim.horizontalSpeed > 10.2, `sprint speed should be fast (>10.2 m/s), got ${sim.horizontalSpeed}`);

  const runPoseA = createZeroGymPose();
  const runPoseB = createZeroGymPose();
  evaluateGymPose(sim, runPoseA);
  stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint: true }, 0.16);
  evaluateGymPose(sim, runPoseB);
  assert.notEqual(runPoseA.leftShoulderX, runPoseB.leftShoulderX);
  const totalSprintLean = runPoseA.hipsPitch + runPoseA.spinePitch + runPoseA.chestPitch;
  const upperTorsoLean = runPoseA.spinePitch + runPoseA.chestPitch;
  assert.ok(
    totalSprintLean > 0.4 && totalSprintLean < 0.56,
    `SPRINT total torso lean must exceed JOG cleanly (~0.48 rad ± wave), got ${totalSprintLean.toFixed(3)}`
  );
  assert.ok(
    upperTorsoLean >= 0.3 && upperTorsoLean <= 0.46,
    `SPRINT waist+chest lean must sit in ~0.30..0.46 rad range, got ${upperTorsoLean.toFixed(3)}`
  );
  assert.ok(
    runPoseA.hipsPitch > 0.08 && runPoseA.chestPitch > runPoseA.spinePitch,
    `SPRINT lean must split across pelvis (${runPoseA.hipsPitch.toFixed(3)}) < waist (${runPoseA.spinePitch.toFixed(3)}) < chest (${runPoseA.chestPitch.toFixed(3)})`
  );
  assert.ok(
    runPoseA.headPitch < -0.34,
    `Head must counter-pitch upward/forward to avoid staring at floor, got ${runPoseA.headPitch.toFixed(3)}`
  );
});

test('PUNCH runs 5-hit boxing combo (JAB -> CROSS -> HOOK_L -> HOOK_R -> UPPERCUT) with high guard, zero hold jitter, chaining window, and KICK ready', () => {
  const sim = createInitialGymCharacter();
  const dummy = createInitialDummy();
  const pose = createZeroGymPose();
  const holdA = createZeroGymPose();
  const holdB = createZeroGymPose();

  const seenMoves: string[] = [];
  const sampleHit = (expectedMove: string, checkFn: (p: typeof pose) => void) => {
    assert.equal(sim.punchMove, expectedMove, `expected move ${expectedMove}`);
    seenMoves.push(sim.punchMove);
    assert.equal(sim.state, 'PUNCH');

    // Step to hold phase (~58% through strike)
    const stepsToHold = Math.ceil((sim.punchDuration * 0.58) / 0.016);
    for (let i = 0; i < stepsToHold; i++) {
      stepGymCharacter(sim, idleInput, 0.016);
      evaluateGymPose(sim, pose);
      assert.ok(
        minFootSoleY(pose) >= -0.005,
        `${expectedMove} frame ${i} sole must NOT sink below floor (got ${minFootSoleY(pose).toFixed(4)}m)`
      );
    }
    assert.equal(sim.attackPhase, 'hold', `${expectedMove} should hit hold phase`);
    evaluateGymPose(sim, holdA);
    stepGymCharacter(sim, idleInput, 0.016);
    evaluateGymPose(sim, holdB);
    assert.equal(holdA.leftShoulderX, holdB.leftShoulderX, `${expectedMove} hold L shoulder zero jitter`);
    assert.equal(holdA.rightShoulderX, holdB.rightShoulderX, `${expectedMove} hold R shoulder zero jitter`);
    assert.equal(holdA.spineYaw, holdB.spineYaw, `${expectedMove} hold spineYaw locked`);
    assert.ok(
      minFootSoleY(holdA) >= -0.005,
      `${expectedMove} hold sole must NOT sink below floor (got ${minFootSoleY(holdA).toFixed(4)}m)`
    );
    checkFn(holdA);

    // Wait cleanly for strike end while inside combo chaining window (~0.52s)
    let guard = 0;
    while (sim.punchTimer > 0 && guard++ < 60) {
      stepGymCharacter(sim, idleInput, 0.016);
      evaluateGymPose(sim, pose);
      assert.ok(
        minFootSoleY(pose) >= -0.005,
        `${expectedMove} recovery sole must NOT sink below floor (got ${minFootSoleY(pose).toFixed(4)}m)`
      );
    }
    assert.ok(sim.punchComboWindow >= 0.45, `${expectedMove} must open ~0.45–0.60s combo window`);
  };

  // Exact foot sole lowest point relative to groundY=0 from ueMannequin geometry
  const minFootSoleY = (p: ReturnType<typeof createZeroGymPose>): number => {
    const soleY = (hipX: number, kneeX: number, footX: number): number => {
      const thighAng = p.hipsPitch + hipX;
      const shinAng = thighAng + kneeX;
      const footAng = shinAng + footX;
      const cosF = Math.cos(footAng);
      const sinF = Math.sin(footAng);
      const heelDrop = 0.060 * cosF - 0.057 * sinF;
      const toeDrop = 0.060 * cosF + 0.167 * sinF;
      const drop = 0.02 + 0.44 * Math.cos(thighAng) + 0.42 * Math.cos(shinAng) + Math.max(0.060, heelDrop, toeDrop);
      return 0.94 + p.hipsY - drop;
    };
    return Math.min(
      soleY(p.leftHipX, p.leftKneeX, p.leftFootX),
      soleY(p.rightHipX, p.rightKneeX, p.rightFootX)
    );
  };

  // 1. JAB (straight left, right high guard)
  assert.equal(requestGymAttack(sim, 'PUNCH', dummy), true);
  sampleHit('JAB', (p) => {
    assert.equal(p.leftElbowX, 0, 'JAB left elbow extends completely straight');
    assert.ok(p.rightElbowX < -1.8 && p.rightShoulderX < -0.4, 'JAB right arm holds high guard');
    assert.ok(p.spineYaw < -0.15, 'JAB rotates torso slightly right');
  });

  // 2. CROSS (straight right, strong left hip/torso twist, left high guard)
  assert.equal(requestGymAttack(sim, 'PUNCH', dummy), true);
  sampleHit('CROSS', (p) => {
    assert.equal(p.rightElbowX, 0, 'CROSS right elbow extends completely straight');
    assert.ok(p.leftElbowX < -1.8 && p.leftShoulderX < -0.4, 'CROSS left arm holds high guard');
    assert.ok(p.hipsYaw > 0.15 && p.spineYaw > 0.3, 'CROSS twists hips & spine left');
  });

  // 3. HOOK_L (wide open outer horizontal left hook, open elbow arc, clavicle lifted, torso right)
  assert.equal(requestGymAttack(sim, 'PUNCH', dummy), true);
  sampleHit('HOOK_L', (p) => {
    assert.ok(
      p.leftElbowX > -1.05 && p.leftElbowX < -0.55,
      `HOOK_L elbow must be open (no chicken-wing), got ${p.leftElbowX.toFixed(2)}`
    );
    assert.ok(p.leftShoulderZ > 1.2, `HOOK_L must flare shoulder wide into outer arc, got ${p.leftShoulderZ.toFixed(2)}`);
    assert.ok(p.leftClavicleZ >= 0.14, `HOOK_L clavicle should engage, got ${p.leftClavicleZ.toFixed(2)}`);
    assert.ok(p.rightElbowX < -1.8, 'HOOK_L right arm holds high guard');
    assert.ok(p.hipsYaw < -0.18 && p.spineYaw < -0.22, 'HOOK_L rotates hips & spine right');
  });

  // 4. HOOK_R (wide open outer horizontal right hook, strong left hip/torso twist, left high guard)
  assert.equal(requestGymAttack(sim, 'PUNCH', dummy), true);
  sampleHit('HOOK_R', (p) => {
    assert.ok(
      p.rightElbowX > -1.05 && p.rightElbowX < -0.55,
      `HOOK_R elbow must be open (no chicken-wing), got ${p.rightElbowX.toFixed(2)}`
    );
    assert.ok(p.rightShoulderZ < -1.2, `HOOK_R must flare shoulder wide into outer arc, got ${p.rightShoulderZ.toFixed(2)}`);
    assert.ok(p.rightClavicleZ <= -0.14, `HOOK_R clavicle should engage, got ${p.rightClavicleZ.toFixed(2)}`);
    assert.ok(p.leftElbowX < -1.8, 'HOOK_R left arm holds high guard');
    assert.ok(p.hipsYaw > 0.22 && p.spineYaw > 0.24, 'HOOK_R drives hips & spine left');
  });

  // 5. UPPERCUT (low dip load -> explosive vertical upward arc + left high guard, grounded soles!)
  assert.equal(requestGymAttack(sim, 'PUNCH', dummy), true);
  let minHipsY = 0;
  let maxLeftKneeX = 0;
  let minUpperSoleY = 1;
  for (let i = 0; i < 12; i++) {
    stepGymCharacter(sim, idleInput, 0.016);
    evaluateGymPose(sim, pose);
    minHipsY = Math.min(minHipsY, pose.hipsY);
    maxLeftKneeX = Math.max(maxLeftKneeX, pose.leftKneeX);
    minUpperSoleY = Math.min(minUpperSoleY, minFootSoleY(pose));
  }
  assert.ok(maxLeftKneeX > 0.5, `UPPERCUT must bend knees deeply during load, got ${maxLeftKneeX.toFixed(3)}`);
  assert.ok(minHipsY < -0.025, `UPPERCUT must lower hips during knee dip, got ${minHipsY.toFixed(3)}`);
  assert.ok(minUpperSoleY >= -0.005, `UPPERCUT soles must NOT sink below floor, got ${minUpperSoleY.toFixed(4)}m`);
  while (sim.attackPhase !== 'hold' && sim.punchTimer > 0) {
    stepGymCharacter(sim, idleInput, 0.016);
    evaluateGymPose(sim, pose);
    assert.ok(minFootSoleY(pose) >= -0.005, 'UPPERCUT rise soles must NOT sink below floor');
  }
  evaluateGymPose(sim, holdA);
  assert.ok(holdA.rightShoulderX < -1.65, `UPPERCUT arm must rise high upward-forward, got ${holdA.rightShoulderX.toFixed(2)}`);
  assert.ok(holdA.leftElbowX < -1.8, 'UPPERCUT left arm stays in high guard');
  seenMoves.push(sim.punchMove);

  assert.deepEqual(seenMoves, ['JAB', 'CROSS', 'HOOK_L', 'HOOK_R', 'UPPERCUT']);

  // Let combo window expire cleanly -> next attack MUST reset to JAB!
  for (let i = 0; i < 80; i++) stepGymCharacter(sim, idleInput, 0.016);
  assert.equal(sim.attackPhase, 'NONE');
  assert.equal(sim.punchComboWindow, 0);
  assert.equal(sim.state, 'IDLE');
  assert.equal(requestGymAttack(sim, 'PUNCH', dummy), true);
  assert.equal(sim.punchMove, 'JAB', 'combo must reset cleanly to JAB after window expires');
  for (let i = 0; i < 80; i++) stepGymCharacter(sim, idleInput, 0.016);

  // Verify queued tap mid-strike chains cleanly into CROSS!
  assert.equal(requestGymAttack(sim, 'PUNCH', dummy), true);
  assert.equal(sim.punchMove, 'JAB');
  for (let i = 0; i < 12; i++) stepGymCharacter(sim, idleInput, 0.016);
  assert.equal(requestGymAttack(sim, 'PUNCH', dummy), true, 'tap during active strike queues next hit');
  for (let i = 0; i < 12; i++) stepGymCharacter(sim, idleInput, 0.016);
  assert.equal(sim.punchMove, 'CROSS', 'queued tap must auto-chain into CROSS after impact hold');
  for (let i = 0; i < 80; i++) stepGymCharacter(sim, idleInput, 0.016);

  // Verify modular controlled-abduction explosive-extension KICK mode works cleanly
  assert.equal(requestGymAttack(sim, 'KICK'), true);
  for (let i = 0; i < 16; i++) stepGymCharacter(sim, idleInput, 0.016);
  evaluateGymPose(sim, pose);
  assert.ok(Math.abs(pose.leftHipZ) > 0.45 && Math.abs(pose.leftHipZ) <= 0.70 && pose.leftKneeX <= 0.25 && pose.leftFootX > 0.4, 'KICK opens hip cleanly (~30–40°), extends knee explosively, and points instep');

  // Dummy spring-damper recoil reacts cleanly to hit
  triggerDummyHit(dummy, dummy.x, dummy.z + 1.2);
  stepDummy(dummy, 0.08);
  assert.ok(dummy.angle > 0.1);
});

test('JUMP implements 5-phase biomechanical JUMP_IDLE (squat, overhead launch, asymmetric tuck, deep landing) and JUMP_MOVE (parkour stride, lead-foot-first landing)', () => {
  // === 1. JUMP_IDLE (5 phases: squat load -> overhead extension -> asymmetric tuck -> deep squat land -> recovery) ===
  const idleSim = createInitialGymCharacter();
  const pose = createZeroGymPose();
  const phases = new Set<string>();
  const airSubs = new Set<string>();
  let sawSquatLoad = false;
  let sawArmsOverhead = false;
  let sawAsymAirTuck = false;
  let sawDeepSquatLand = false;
  let airbornePunchBlocked = false;
  let maxIdleY = 0;

  stepGymCharacter(idleSim, { ...idleInput, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  evaluateGymPose(idleSim, pose);
  assert.equal(idleSim.jumpVariant, 'JUMP_IDLE');
  phases.add(idleSim.jumpPhase);

  for (let i = 0; i < 120; i++) {
    stepGymCharacter(idleSim, { ...idleInput, jumpHeld: true }, 1 / 60);
    evaluateGymPose(idleSim, pose);
    phases.add(idleSim.jumpPhase);
    maxIdleY = Math.max(maxIdleY, idleSim.y);

    if (idleSim.jumpPhase === 'takeoff') {
      const totalLean = pose.hipsPitch + pose.spinePitch + pose.chestPitch;
      if (
        pose.hipsY < -0.18 &&
        pose.leftKneeX > 0.85 &&
        totalLean > 0.34 &&
        totalLean < 0.54 &&
        pose.leftShoulderX > 0.45 &&
        idleSim.y === 0
      ) {
        sawSquatLoad = true;
      }
      if (pose.leftShoulderX < -1.6 && pose.rightShoulderX < -1.6) {
        sawArmsOverhead = true;
      }
    }

    if (!idleSim.grounded) {
      airSubs.add(idleSim.airSubPhase);
      if (i === 16) airbornePunchBlocked = requestGymAttack(idleSim, 'PUNCH') === false;
      if (idleSim.jumpPhase === 'airborne' && idleSim.airSubPhase === 'rise' && pose.leftShoulderX < -1.5) {
        sawArmsOverhead = true;
      }
      if (
        idleSim.jumpPhase === 'airborne' &&
        idleSim.airSubPhase === 'apex' &&
        pose.leftKneeX > 0.65 &&
        Math.abs(pose.leftKneeX - pose.rightKneeX) > 0.12 &&
        pose.leftHipZ > 0.03
      ) {
        sawAsymAirTuck = true;
      }
    }

    if (
      idleSim.jumpPhase === 'land' &&
      pose.hipsY < -0.16 &&
      pose.leftKneeX > 0.65 &&
      pose.leftShoulderX < -0.35 &&
      pose.chestPitch > 0.06
    ) {
      sawDeepSquatLand = true;
    }
  }
  assert.equal(idleSim.state, 'IDLE', 'JUMP_IDLE must recover smoothly back to IDLE');

  // === 2. JUMP_MOVE from JOG (preserves medium momentum + reads exact leg phase t + lead-foot-first land) ===
  const jogSim = createInitialGymCharacter();
  for (let i = 0; i < 40; i++) {
    stepGymCharacter(jogSim, { ...idleInput, moveY: 1, sprint: false }, 1 / 60);
  }
  jogSim.gaitPhase = Math.PI; // cos(PI) = -1 -> RIGHT leg MUST lead cleanly
  const jogStartZ = jogSim.z;
  let jogJumpDist = 0;
  let sawMoveAsym = false;
  let sawDynamicElbowDiff = false;
  let sawLeadFootLand = false;
  stepGymCharacter(jogSim, { ...idleInput, moveY: 1, sprint: false, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(jogSim.jumpVariant, 'JUMP_MOVE');
  assert.equal(jogSim.jumpLeadSide, 1, 'JUMP_MOVE must read exact takeoff gaitPhase (cos<0 -> right lead)');
  for (let i = 0; i < 100; i++) {
    stepGymCharacter(jogSim, { ...idleInput, moveY: 1, sprint: false, jumpHeld: true }, 1 / 60);
    evaluateGymPose(jogSim, pose);
    if (!jogSim.grounded && jogSim.jumpPhase === 'airborne' && jogSim.airSubPhase === 'rise') {
      if (Math.abs(pose.leftHipX - pose.rightHipX) > 0.5 && pose.chestPitch > 0.04) {
        sawMoveAsym = true;
      }
      if (Math.abs(pose.leftElbowX - pose.rightElbowX) > 0.25) {
        sawDynamicElbowDiff = true;
      }
    }
    if (jogSim.grounded && jogJumpDist === 0 && i > 10) {
      jogJumpDist = Math.abs(jogSim.z - jogStartZ);
    }
    if (jogSim.jumpPhase === 'land' && pose.rightKneeX > pose.leftKneeX + 0.06) {
      sawLeadFootLand = true;
    }
    if (jogSim.grounded && jogSim.jumpPhase === 'none' && i > 20) break;
  }
  assert.ok(jogSim.horizontalSpeed > 6.5, `JUMP_MOVE landing must re-engage JOG without hard brake, got ${jogSim.horizontalSpeed.toFixed(2)}`);

  // === 3. JUMP_MOVE from SPRINT (longer extended leap + opposite phase check) ===
  const sprintSim = createInitialGymCharacter();
  for (let i = 0; i < 45; i++) {
    stepGymCharacter(sprintSim, { ...idleInput, moveY: 1, sprint: true }, 1 / 60);
  }
  sprintSim.gaitPhase = 0; // cos(0) = +1 -> LEFT leg MUST lead cleanly
  const startZ = sprintSim.z;
  let maxSprintY = 0;
  stepGymCharacter(sprintSim, { ...idleInput, moveY: 1, sprint: true, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(sprintSim.jumpVariant, 'JUMP_MOVE');
  assert.equal(sprintSim.jumpLeadSide, 0, 'JUMP_MOVE must read exact takeoff gaitPhase (cos>=0 -> left lead)');
  for (let i = 0; i < 90; i++) {
    stepGymCharacter(sprintSim, { ...idleInput, moveY: 1, sprint: true, jumpHeld: true }, 1 / 60);
    maxSprintY = Math.max(maxSprintY, sprintSim.y);
    if (sprintSim.grounded && i > 10) break;
  }
  const sprintJumpDist = Math.abs(sprintSim.z - startZ);

  assert.equal(phases.has('takeoff'), true);
  assert.equal(phases.has('airborne'), true);
  assert.equal(phases.has('land'), true);
  assert.equal(airSubs.has('rise'), true);
  assert.equal(airSubs.has('apex'), true);
  assert.equal(airSubs.has('fall'), true);
  assert.equal(sawSquatLoad, true, 'JUMP_IDLE Phase 1 must squat grounded with ~0.45 rad lean and arms swung back');
  assert.equal(sawArmsOverhead, true, 'JUMP_IDLE Phase 2 must throw arms high overhead above shoulders');
  assert.equal(sawAsymAirTuck, true, 'JUMP_IDLE Phase 3 must tuck knees naturally & asymmetrically');
  assert.equal(sawDeepSquatLand, true, 'JUMP_IDLE Phase 4 must absorb deeply in squat with arms forward');
  assert.equal(sawMoveAsym, true, 'JUMP_MOVE must keep asymmetric parkour air stride');
  assert.equal(sawDynamicElbowDiff, true, 'JUMP_MOVE elbows must flex dynamically (not rigid L)');
  assert.equal(sawLeadFootLand, true, 'JUMP_MOVE Phase 4 must land lead-foot-first with asymmetric absorption');
  assert.equal(airbornePunchBlocked, true, 'ground PUNCH must be cleanly blocked while airborne');
  assert.ok(maxSprintY > maxIdleY + 0.18, `SPRINT jump height (${maxSprintY.toFixed(2)}) must exceed JUMP_IDLE (${maxIdleY.toFixed(2)})`);
  assert.ok(sprintJumpDist > jogJumpDist + 1.5, `SPRINT leap (${sprintJumpDist.toFixed(2)}m) must exceed JOG leap (${jogJumpDist.toFixed(2)}m)`);
});

test('CLIMB ascends vertical ladder rung-by-rung onto platform and jumps off without phantom air landing', () => {
  const sim = createInitialGymCharacter();
  const l = GYM_PROPS.ladder;
  sim.x = l.x;
  sim.z = l.grabStandZ + 0.2;
  sim.y = 0;

  assert.equal(requestClimbToggle(sim), true);
  assert.equal(sim.state, 'CLIMB');
  assert.equal(sim.ladderActive, true);

  const climbPoseA = createZeroGymPose();
  const climbPoseB = createZeroGymPose();
  stepGymCharacter(sim, { ...idleInput, moveY: 1 }, 0.14);
  evaluateGymPose(sim, climbPoseA);
  stepGymCharacter(sim, { ...idleInput, moveY: 1 }, 0.26);
  evaluateGymPose(sim, climbPoseB);
  assert.notEqual(climbPoseA.leftShoulderX, climbPoseB.leftShoulderX, 'hands alternate rungs');

  // Climb all the way up and verify CLIMB_EXIT triggers from REAL shoulder height ([topY-0.15, topY+0.25]),
  // runs ~0.65s across 2 smoothstep phases (0–0.55 lift vertically, 0.55–1.0 step onto deck),
  // hides SOLTAR flags (ladderActive=false, nearLadder=false), bends the rim-brace elbow,
  // and exits cleanly with zero inherited forward impulse onto platform top (y = 2.4)
  let sawClimbExit = false;
  let sawBentRimBrace = false;
  let climbExitStartY = -1;
  let exitFrames = 0;
  let midZRatio = -1;
  let midY = -1;
  let finalExitPose = createZeroGymPose();
  for (let i = 0; i < 200; i++) {
    stepGymCharacter(sim, { ...idleInput, moveY: sim.ladderActive ? 1 : 0 }, 1 / 60);
    if (sim.ladderCresting) {
      if (!sawClimbExit) {
        climbExitStartY = sim.ladderCrestStartY;
      }
      sawClimbExit = true;
      exitFrames++;
      const t = 1 - sim.ladderCrestTimer / GYM_PHYSICS.crestDuration;
      if (t >= 0.53 && t <= 0.58 && midZRatio < 0) {
        midZRatio = (sim.z - sim.ladderCrestStartZ) / (l.exitZ - sim.ladderCrestStartZ);
        midY = sim.y;
      }
      assert.equal(sim.state, 'CLIMB_EXIT');
      assert.equal(sim.ladderActive, false, 'CLIMB_EXIT must deactivate SOLTAR (ladderActive=false)');
      assert.equal(sim.nearLadder, false, 'CLIMB_EXIT must keep nearLadder=false');
      assert.equal(sim.ladderPhase, 0, 'CLIMB_EXIT must clear ladder rung phase channel');
      evaluateGymPose(sim, finalExitPose);
      assert.ok(
        finalExitPose.leftShoulderX > -1.2 && finalExitPose.rightShoulderX > -1.2,
        `CLIMB_EXIT must NEVER keep arms extended to the sky, got L=${finalExitPose.leftShoulderX.toFixed(2)} R=${finalExitPose.rightShoulderX.toFixed(2)}`
      );
      if (finalExitPose.leftElbowX < -0.75 || finalExitPose.rightElbowX < -0.75) {
        sawBentRimBrace = true;
      }
    }
    if (!sim.ladderActive && !sim.ladderCresting && i > 10) break;
  }
  assert.equal(sawClimbExit, true, 'must pass through CLIMB_EXIT top-out state');
  assert.ok(
    GYM_PHYSICS.crestDuration >= 0.6 && GYM_PHYSICS.crestDuration <= 0.7,
    `CLIMB_EXIT duration must be ~0.60–0.70s, got ${GYM_PHYSICS.crestDuration}`
  );
  assert.ok(
    exitFrames >= 36 && exitFrames <= 44,
    `CLIMB_EXIT should run ~39 frames at 60Hz (0.65s), got ${exitFrames}`
  );
  assert.ok(
    midZRatio >= 0 && midZRatio <= 0.2,
    `CLIMB_EXIT phase 1 (0–0.55) must keep horizontal advance minimal, got ${(midZRatio * 100).toFixed(1)}%`
  );
  assert.ok(
    midY >= l.topY - 0.03,
    `CLIMB_EXIT phase 1 (0–0.55) must lift feet up to orange deck topY=${l.topY}, got ${midY.toFixed(2)}`
  );
  assert.ok(
    climbExitStartY >= l.topY - 1.65 && climbExitStartY <= l.topY - 1.15,
    `CLIMB_EXIT must trigger when shoulders reach [topY-0.15, topY+0.25] (not stuck past rim), got sim.y=${climbExitStartY.toFixed(2)}`
  );
  assert.equal(sawBentRimBrace, true, 'CLIMB_EXIT must bend the supporting elbow while bracing on the orange rim');
  assert.ok(
    finalExitPose.leftShoulderX > -0.25 && finalExitPose.rightShoulderX > -0.25,
    `CLIMB_EXIT arms must relax down (not stuck raised), got L=${finalExitPose.leftShoulderX.toFixed(2)} R=${finalExitPose.rightShoulderX.toFixed(2)}`
  );
  assert.ok(
    Math.abs(finalExitPose.leftElbowX - -0.34) < 0.25 && Math.abs(finalExitPose.rightElbowX - -0.34) < 0.25,
    `CLIMB_EXIT elbows must relax smoothly (not frozen L), got L=${finalExitPose.leftElbowX.toFixed(2)} R=${finalExitPose.rightElbowX.toFixed(2)}`
  );
  assert.equal(sim.y, GYM_PROPS.platform.height);
  assert.equal(sim.grounded, true);
  assert.equal(sim.vx, 0, 'CLIMB_EXIT must end with zero inherited vx');
  assert.equal(sim.vz, 0, 'CLIMB_EXIT must end with zero inherited vz');
  assert.equal(sim.jumpPhase, 'none', 'CLIMB_EXIT must NOT leave jumpPhase stuck in land');
  assert.equal(sim.state, 'IDLE');

  // Overshoot failsafe: even if sim is somehow above shoulder topY+0.25 with zero input, it must NEVER stay trapped in CLIMB
  const simTrap = createInitialGymCharacter();
  simTrap.ladderActive = true;
  simTrap.x = l.x;
  simTrap.z = l.grabStandZ;
  simTrap.y = 1.6; // shoulders at 3.04m > 2.65m!
  simTrap.state = 'CLIMB';
  stepGymCharacter(simTrap, { ...idleInput, moveY: 0 }, 1 / 60);
  assert.equal(simTrap.state, 'CLIMB_EXIT', 'overshoot failsafe must escape CLIMB even without pressing W');
  assert.equal(simTrap.ladderActive, false, 'overshoot failsafe must hide SOLTAR immediately');

  // Verify holding W through top-out transitions cleanly into JOG with ZERO forward impulse burst
  const simJog = createInitialGymCharacter();
  simJog.x = l.x;
  simJog.z = l.grabStandZ + 0.2;
  simJog.y = 0;
  assert.equal(requestClimbToggle(simJog), true);
  for (let i = 0; i < 200; i++) {
    stepGymCharacter(simJog, { ...idleInput, moveY: 1, sprint: false }, 1 / 60);
    if (!simJog.ladderActive && !simJog.ladderCresting && i > 10) break;
  }
  assert.equal(simJog.state, 'JOG', 'holding W through CLIMB_EXIT must hand off directly to JOG');
  assert.equal(simJog.horizontalSpeed, 0, 'CLIMB_EXIT must NOT inject a forwardImpulse burst on exit');
  assert.equal(simJog.grounded, true);
  assert.equal(simJog.y, GYM_PROPS.platform.height);

  // Jump forward off platform edge and confirm NO phantom mid-air landing at y=2.4
  let phantomAirLand = false;
  for (let i = 0; i < 90; i++) {
    stepGymCharacter(
      sim,
      { ...idleInput, moveY: 1, sprint: true, jumpJustPressed: i === 0, jumpHeld: i < 20 },
      1 / 60
    );
    if (i > 1 && sim.grounded && sim.z < GYM_PROPS.platform.minZ - 0.3 && sim.y > 0.2) {
      phantomAirLand = true;
    }
  }
  assert.equal(phantomAirLand, false, 'must fall smoothly to floor y=0 without mid-air landing');
  assert.equal(sim.y, 0);
  assert.equal(sim.grounded, true);
});

test('Master 16-frame RUN_CONFIG hits Contact/Down/Passing/Up poses with clear airborne flight & lagged torso offsets', () => {
  const pContact = createZeroGymPose();
  const pDown = createZeroGymPose();
  const pPass = createZeroGymPose();
  const pUp = createZeroGymPose();
  const pContactR = createZeroGymPose();
  const pPassR = createZeroGymPose();
  const pPitchLag = createZeroGymPose();
  const pRollLag = createZeroGymPose();

  sampleLocomotionFromConfig(0.0, RUN_CONFIG, pContact);
  sampleLocomotionFromConfig(0.125, RUN_CONFIG, pDown);
  sampleLocomotionFromConfig(0.25, RUN_CONFIG, pPass);
  sampleLocomotionFromConfig(0.375, RUN_CONFIG, pUp);
  sampleLocomotionFromConfig(0.5, RUN_CONFIG, pContactR);
  sampleLocomotionFromConfig(0.75, RUN_CONFIG, pPassR);
  // Anti-robot lagged peaks: spinePitch peaks at 0.125+0.0625=0.1875; spineRoll peaks at 0.25+0.125=0.375
  sampleLocomotionFromConfig(0.1875, RUN_CONFIG, pPitchLag);
  sampleLocomotionFromConfig(0.375, RUN_CONFIG, pRollLag);

  // Contact (t=0.0): open stride (world thigh pitch = hipsPitch + hipX), counter-twist, head counters chest
  assert.ok(
    pContact.hipsPitch + pContact.leftHipX < -0.75 && pContact.hipsPitch + pContact.rightHipX > 0.75,
    'Contact open stride (world thigh angles preserved under hipsPitch)'
  );
  assert.ok(pContact.hipsYaw < -0.09 && pContact.spineYaw + pContact.chestYaw > 0.12, 'Contact hip/waist+chest counter-twist');
  assert.ok(pContact.rightShoulderX < -0.8 && pContact.leftShoulderX > 0.7, 'Contact opposite arms');
  assert.ok(Math.abs(pContact.rightShoulderPushZ) > 0.01, 'SPRINT drives shoulder push at extremes');
  assert.ok(Math.abs(pContact.headYaw) > 0.02, 'Head counters chest twist');
  assert.ok(pContact.rightToeX < -0.1, 'Trailing foot bends toe upward on push-off');

  // Down (t=0.125): lowest vertical point, flexed support knee absorbing impact
  assert.ok(pDown.hipsY < pContact.hipsY - 0.06 && pDown.hipsY < pPass.hipsY - 0.05, 'Down is lowest Y');
  assert.ok(pDown.leftKneeX >= 0.55, `Down knee must flex to absorb weight, got ${pDown.leftKneeX}`);

  // Passing (t=0.25 / 0.75): rotate Y strictly 0 for pelvis & chest, peak lateral rotate Z
  assert.ok(Math.abs(pPass.hipsYaw) < 1e-4 && Math.abs(pPass.spineYaw) < 1e-4 && Math.abs(pPass.chestYaw) < 1e-4, 'Passing rotate Y = 0');
  assert.ok(Math.abs(pPassR.hipsYaw) < 1e-4 && Math.abs(pPassR.spineYaw) < 1e-4 && Math.abs(pPassR.chestYaw) < 1e-4, 'Passing R rotate Y = 0');
  assert.ok(Math.abs(pPass.hipsRoll) > Math.abs(pDown.hipsRoll), 'Passing has peak lateral rotate Z');
  assert.ok(pPass.rightKneeX > 1.2, 'Passing swinging knee folds high above ground');

  // Anti-robot lagged secondary torso offsets (split waist + chest)
  assert.ok(
    pPitchLag.spinePitch + pPitchLag.chestPitch > pContact.spinePitch + pContact.chestPitch + 0.04,
    'waist+chest pitch peaks lagged after Down'
  );
  assert.ok(
    Math.abs(pRollLag.spineRoll + pRollLag.chestRoll) > Math.abs(pPass.spineRoll + pPass.chestRoll) * 0.8,
    'waist+chest roll peaks lagged after Passing'
  );

  // Distributed 3-piece forward lean ratios & separate damped channel modulation (Down > Flight, RUN > JOG)
  const lagTot = pPitchLag.hipsPitch + pPitchLag.spinePitch + pPitchLag.chestPitch;
  assert.ok(
    Math.abs(pPitchLag.hipsPitch / lagTot - TORSO_LEAN_RATIOS.hips) < 1e-4 &&
      Math.abs(pPitchLag.chestPitch / lagTot - TORSO_LEAN_RATIOS.chest) < 1e-4,
    'pelvis/waist/chest follow anatomical shares'
  );
  const runDownLean = computeTorsoLeanTarget(0.1875 * Math.PI * 2, 1.0);
  const runFlightLean = computeTorsoLeanTarget(0.4375 * Math.PI * 2, 1.0);
  const jogDownLean = computeTorsoLeanTarget(0.1875 * Math.PI * 2, GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed);
  assert.ok(runDownLean > runFlightLean + 0.05, 'RUN lean is stronger in absorption/push-off than flight');
  assert.ok(jogDownLean < runDownLean * 0.65, 'JOG leans noticeably less than RUN/SPRINT');

  // Up / Peak (t=0.375): highest vertical point AND BOTH feet clearly airborne in RUN!
  assert.ok(pUp.hipsY > pContact.hipsY + 0.03 && pUp.hipsY > pPass.hipsY + 0.04, 'Up is highest Y');
  const minFootWorldY = (hipsPitch: number, hipX: number, kneeX: number, footX: number, hipsY: number) => {
    const a1 = hipsPitch + hipX; // world thigh angle
    const a2 = a1 + kneeX;
    const a3 = a2 + footX;
    const ay = -0.02 - 0.44 * Math.cos(a1) - 0.42 * Math.cos(a2);
    const heelY = 0.94 + hipsY + ay - 0.06 * Math.cos(a3) + 0.055 * Math.sin(a3);
    const toeY = 0.94 + hipsY + ay - 0.06 * Math.cos(a3) - 0.165 * Math.sin(a3);
    return Math.min(heelY, toeY);
  };
  const upL = minFootWorldY(pUp.hipsPitch, pUp.leftHipX, pUp.leftKneeX, pUp.leftFootX, pUp.hipsY);
  const upR = minFootWorldY(pUp.hipsPitch, pUp.rightHipX, pUp.rightKneeX, pUp.rightFootX, pUp.hipsY);
  assert.ok(upL > 0.08 && upR > 0.08, `RUN Up/Peak must be clearly airborne: L=${upL.toFixed(3)}m R=${upR.toFixed(3)}m`);

  // Exact mirror symmetry at Contact R (world thigh pitch)
  assert.ok(
    Math.abs((pContact.hipsPitch + pContact.leftHipX) - (pContactR.hipsPitch + pContactR.rightHipX)) < 1e-6
  );
  assert.equal(pContact.hipsX, 0);
});

test('Derived JOG_CONFIG removes race-walking sway (low pelvis yaw/roll, bent knees, relaxed arm arc) & blends smoothly', () => {
  const sim = createInitialGymCharacter();
  const phaseStart = sim.gaitPhase;
  for (let i = 0; i < 60; i++) {
    stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint: false }, 1 / 60);
  }
  assert.equal(sim.state, 'JOG');
  assert.ok(sim.horizontalSpeed > 7.0 && sim.horizontalSpeed < 7.9, `faster agile JOG speed expected (~7.45 m/s), got ${sim.horizontalSpeed.toFixed(2)}`);
  const jogCyclesPerSec = (sim.gaitPhase - phaseStart) / (Math.PI * 2);
  assert.ok(jogCyclesPerSec > 1.65 && jogCyclesPerSec < 2.35, `brisk +20% jog cadence expected (~2.10 cyc/s), got ${jogCyclesPerSec.toFixed(2)} cyc/s`);

  const pJ = createZeroGymPose();
  const pR = createZeroGymPose();
  let maxJogYaw = 0;
  let maxRunYaw = 0;
  let maxJogRoll = 0;
  let minJogKnee = 9;
  let minArcZ = 9;
  let maxArcZ = 0;
  let jogElbMinFlex = 9;
  let jogElbMaxFlex = 0;
  let runElbMinFlex = 9;
  let runElbMaxFlex = 0;
  let jogMaxBackSh = 0;
  let runMaxBackSh = 0;

  for (let i = 0; i < 64; i++) {
    const t = i / 64;
    sampleLocomotionFromConfig(t, JOG_CONFIG, pJ);
    sampleLocomotionFromConfig(t, RUN_CONFIG, pR);
    maxJogYaw = Math.max(maxJogYaw, Math.abs(pJ.hipsYaw));
    maxRunYaw = Math.max(maxRunYaw, Math.abs(pR.hipsYaw));
    maxJogRoll = Math.max(maxJogRoll, Math.abs(pJ.hipsRoll));
    minJogKnee = Math.min(minJogKnee, pJ.leftKneeX, pJ.rightKneeX);
    minArcZ = Math.min(minArcZ, pJ.leftShoulderZ);
    maxArcZ = Math.max(maxArcZ, pJ.leftShoulderZ);
    jogElbMinFlex = Math.min(jogElbMinFlex, -pJ.leftElbowX, -pJ.rightElbowX);
    jogElbMaxFlex = Math.max(jogElbMaxFlex, -pJ.leftElbowX, -pJ.rightElbowX);
    runElbMinFlex = Math.min(runElbMinFlex, -pR.leftElbowX, -pR.rightElbowX);
    runElbMaxFlex = Math.max(runElbMaxFlex, -pR.leftElbowX, -pR.rightElbowX);
    jogMaxBackSh = Math.max(jogMaxBackSh, pJ.leftShoulderX, pJ.rightShoulderX);
    runMaxBackSh = Math.max(runMaxBackSh, pR.leftShoulderX, pR.rightShoulderX);
    assert.equal(pJ.hipsX, 0, 'zero asymmetric hipsX drift');
  }

  // Dynamic elbow flexion (closed on forward drive, extended on backswing — NO rigid L-arm!)
  assert.ok(
    jogElbMaxFlex >= 1.25 && jogElbMaxFlex <= 1.5,
    `JOG front-drive elbow bend must reach 1.25..1.50 rad, got ${jogElbMaxFlex.toFixed(3)}`
  );
  assert.ok(
    jogElbMinFlex >= 0.32 && jogElbMinFlex <= 0.58,
    `JOG backswing elbow must open to 0.32..0.58 rad, got ${jogElbMinFlex.toFixed(3)}`
  );
  assert.ok(
    runElbMaxFlex >= 1.45 && runElbMaxFlex <= 1.8,
    `RUN front-drive elbow bend must stay compact, got ${runElbMaxFlex.toFixed(3)}`
  );
  assert.ok(
    runElbMinFlex >= 0.22 && runElbMinFlex <= 0.48,
    `RUN backswing elbow must open to 0.22..0.48 rad, got ${runElbMinFlex.toFixed(3)}`
  );
  assert.ok(jogMaxBackSh > 0.85 && runMaxBackSh > 1.05, 'Shoulders must swing clearly behind torso line');

  // Eliminates race-walking: trimmed pelvis yaw (< 0.08 rad & < 0.6x SPRINT), organically bent knees, curved arm arc
  assert.ok(maxJogYaw < 0.08 && maxJogYaw < maxRunYaw * 0.6, `JOG pelvis yaw too high (race-walk!): ${maxJogYaw.toFixed(3)}`);
  assert.ok(maxJogRoll < 0.03, `JOG pelvis roll too high: ${maxJogRoll.toFixed(3)}`);
  assert.ok(minJogKnee >= 0.14, `JOG knees must stay organically bent (never locked): ${minJogKnee.toFixed(3)}`);
  assert.ok(maxArcZ <= 0.155 && minArcZ >= 0.075, `JOG arms must stay close to torso (0.08..0.15 rad), got ${minArcZ.toFixed(3)}..${maxArcZ.toFixed(3)}`);
  assert.ok(maxArcZ - minArcZ >= 0.015, `JOG arms must keep subtle curved arc, got ${(maxArcZ - minArcZ).toFixed(3)}`);
  // IDLE relaxed elbows & clavicle/chest breathing
  const idleSim = createInitialGymCharacter();
  const idleA = createZeroGymPose();
  const idleB = createZeroGymPose();
  idleSim.idleTime = 0.0;
  evaluateGymPose(idleSim, idleA);
  idleSim.idleTime = Math.PI / 4.0;
  evaluateGymPose(idleSim, idleB);
  assert.ok(idleA.leftElbowX <= -0.3 && idleA.rightElbowX <= -0.3, 'IDLE elbows stay softly bent');
  assert.ok(idleA.leftShoulderZ >= 0.08 && idleA.leftShoulderZ <= 0.14, 'IDLE arms rest close to torso');
  assert.notEqual(idleA.chestLift, idleB.chestLift, 'IDLE chest rises softly while breathing');
  assert.notEqual(idleA.leftClavicleZ, idleB.leftClavicleZ, 'IDLE clavicles breathe softly');
  assert.ok(JOG_CONFIG.flightLift < RUN_CONFIG.flightLift * 0.5, 'JOG has shorter flight lift than RUN');
  assert.ok(JOG_CONFIG.spinePitchBase < RUN_CONFIG.spinePitchBase * 0.6, 'JOG leans less than RUN');

  // Smooth IDLE -> JOG -> SPRINT -> JOG -> IDLE crossfade with zero frame pops
  const sim2 = createInitialGymCharacter();
  const pose = createZeroGymPose();
  let prevHipsY = 0;
  let maxStep = 0;
  for (let i = 0; i < 180; i++) {
    stepGymCharacter(sim2, { ...idleInput, moveY: i < 140 ? 1 : 0, sprint: i >= 55 && i < 105 }, 1 / 60);
    evaluateGymPose(sim2, pose);
    assert.equal(sim2.y, 0);
    if (i > 0) maxStep = Math.max(maxStep, Math.abs(pose.hipsY - prevHipsY));
    prevHipsY = pose.hipsY;
  }
  assert.ok(maxStep < 0.062, `smooth transition expected, got max hipsY delta=${maxStep.toFixed(4)}m`);

  // Confirm staggered elastic spine chain breaks rigid-block lock during live SPRINT
  const elastSim = createInitialGymCharacter();
  const elastPose = createZeroGymPose();
  let minChestHips = 9;
  let maxChestHips = -9;
  for (let i = 0; i < 120; i++) {
    stepGymCharacter(elastSim, { ...idleInput, moveY: 1, sprint: true }, 1 / 60);
    if (i > 50) {
      evaluateGymPose(elastSim, elastPose);
      const ratio = elastPose.chestPitch / Math.max(0.001, elastPose.hipsPitch);
      minChestHips = Math.min(minChestHips, ratio);
      maxChestHips = Math.max(maxChestHips, ratio);
    }
  }
  assert.ok(
    maxChestHips - minChestHips > 0.04,
    `spine/chest must flex elastically behind hips (non-rigid!), got spread=${(maxChestHips - minChestHips).toFixed(3)}`
  );

  // Verify helper exports remain intact
  sampleJogSprintPose(0, 0.55, pose);
  assert.equal(softClampUpper(0.84, 0.813, 0.853).hit, true);
  assert.ok(solveTwoBoneLegIK(0.8, -0.8, 0).kneeX >= 0.04);
  assert.equal(computeWalkFootRoll(0.5).worldFootAngle, 0);
  assert.equal(getRootBasis(0).fwdZ, 1);
  assert.ok(Number.isFinite(computeFullSoleWorld(sim, 0, 0, 0, 0, 'LEFT', 0, 0, 0, 0, 0).wy));
});

test('Obstacle jumps require active forward intent (moveInput >= 0.25, dot > 0.45) with zero auto-advance pull', () => {
  // Classification thresholds
  assert.equal(classifyObstacleJump(0.35), 'VAULT_LOW');
  assert.equal(classifyObstacleJump(0.55), 'JUMP_ON_LOW');
  assert.equal(classifyObstacleJump(0.95), 'JUMP_ON_MID');
  assert.equal(classifyObstacleJump(2.4), null);

  const hurdle = GYM_PROPS.obstacles.find((o) => o.kind === 'hurdle')!;
  const kneeBlock = GYM_PROPS.obstacles.find((o) => o.kind === 'knee')!;
  const midBlock = GYM_PROPS.obstacles.find((o) => o.kind === 'mid')!;
  assert.ok(hurdle && kneeBlock && midBlock);

  const pose = createZeroGymPose();

  // 1. Neutral input (moveY=0 AND moveY=0.2 < 0.25) in front of ALL 3 obstacles -> ALWAYS JUMP_IDLE with ZERO horizontal drift!
  for (const obs of [hurdle, kneeBlock, midBlock]) {
    for (const moveY of [0, 0.2]) {
      const simN = createInitialGymCharacter();
      simN.x = obs.x;
      simN.z = obs.maxZ + 0.55;
      simN.y = 0;
      simN.yaw = Math.PI;
      const startX = simN.x;
      const startZ = simN.z;
      stepGymCharacter(simN, { ...idleInput, moveY, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
      assert.equal(simN.jumpVariant, 'JUMP_IDLE', `neutral jump (moveY=${moveY}) in front of ${obs.id} must be JUMP_IDLE`);
      assert.equal(simN.activeObstacleId, null);
      assert.ok(Math.hypot(simN.vx, simN.vz) < 0.5, `neutral jump must NOT inject horizontal lunge, got speed=${Math.hypot(simN.vx, simN.vz).toFixed(2)}`);
      for (let i = 0; i < 100; i++) {
        stepGymCharacter(simN, { ...idleInput, moveY, jumpHeld: true }, 1 / 60);
        if (simN.grounded && i > 15) break;
      }
      if (moveY === 0) {
        assert.equal(simN.y, 0, `neutral jump in front of ${obs.id} must stay on ground y=0`);
        assert.ok(Math.hypot(simN.x - startX, simN.z - startZ) < 0.01, `neutral jump must stay strictly in place, drifted ${Math.hypot(simN.x - startX, simN.z - startZ).toFixed(3)}m`);
      }
    }
  }

  // 2. Sideways input (dot(moveDir, toObstacle) <= 0.45) must NOT trigger obstacle jump
  const sideSim = createInitialGymCharacter();
  sideSim.x = midBlock.x;
  sideSim.z = midBlock.maxZ + 0.6;
  sideSim.y = 0;
  sideSim.yaw = Math.PI;
  stepGymCharacter(sideSim, { ...idleInput, moveX: 1, moveY: 0, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.notEqual(sideSim.jumpVariant, 'JUMP_ON_MID');

  // 3. Almost-stationary active forward input (no forced 5.6 m/s yank on VAULT_LOW or 2.0+ m/s yank on JUMP_ON_MID!)
  const slowVault = createInitialGymCharacter();
  slowVault.x = hurdle.x;
  slowVault.z = 0.7;
  slowVault.y = 0;
  slowVault.yaw = Math.PI;
  stepGymCharacter(slowVault, { ...idleInput, moveY: 0.4, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(slowVault.jumpVariant, 'VAULT_LOW');
  assert.ok(
    Math.hypot(slowVault.vx, slowVault.vz) < 1.5,
    `VAULT_LOW from near-standstill must NOT force a sudden lunge, got ${Math.hypot(slowVault.vx, slowVault.vz).toFixed(2)} m/s`
  );

  // 4. VAULT_LOW from JOG: keeps natural speed & clears hurdle without snagging
  const vJog = createInitialGymCharacter();
  vJog.x = hurdle.x;
  vJog.z = 1.6;
  vJog.y = 0;
  vJog.yaw = Math.PI;
  for (let i = 0; i < 12; i++) {
    stepGymCharacter(vJog, { ...idleInput, moveY: 1, sprint: false }, 1 / 60);
  }
  stepGymCharacter(vJog, { ...idleInput, moveY: 1, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(vJog.jumpVariant, 'VAULT_LOW');
  for (let i = 0; i < 90; i++) {
    stepGymCharacter(vJog, { ...idleInput, moveY: 1, jumpHeld: true }, 1 / 60);
    if (vJog.grounded && i > 10) break;
  }
  assert.equal(vJog.grounded, true);
  assert.equal(vJog.y, 0);
  assert.ok(
    vJog.z < hurdle.z - hurdle.depth * 0.5,
    `VAULT_LOW (JOG) must clear far side of hurdle, got z=${vJog.z.toFixed(2)}`
  );

  // 5. JUMP_ON_LOW from JOG: lands on top (y = 0.55)
  const kJog = createInitialGymCharacter();
  kJog.x = kneeBlock.x;
  kJog.z = 1.6;
  kJog.y = 0;
  kJog.yaw = Math.PI;
  for (let i = 0; i < 10; i++) {
    stepGymCharacter(kJog, { ...idleInput, moveY: 1, sprint: false }, 1 / 60);
  }
  stepGymCharacter(kJog, { ...idleInput, moveY: 1, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(kJog.jumpVariant, 'JUMP_ON_LOW');
  for (let i = 0; i < 90; i++) {
    stepGymCharacter(kJog, { ...idleInput, moveY: 1, jumpHeld: true }, 1 / 60);
    if (kJog.grounded && i > 10) break;
  }
  assert.equal(kJog.grounded, true);
  assert.ok(
    Math.abs(kJog.y - kneeBlock.height) < 0.01,
    `JUMP_ON_LOW (JOG) must land on top (${kneeBlock.height}m), got y=${kJog.y.toFixed(3)} z=${kJog.z.toFixed(2)}`
  );

  // 6. JUMP_ON_MID from slow forward intent: deeper crouch, NO forced horizontal pull
  const mSlow = createInitialGymCharacter();
  mSlow.x = midBlock.x;
  mSlow.z = 1.1;
  mSlow.y = 0;
  mSlow.yaw = Math.PI;
  stepGymCharacter(mSlow, { ...idleInput, moveY: 0.28, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(mSlow.jumpVariant, 'JUMP_ON_MID');
  assert.ok(mSlow.jumpTakeoffDuration > 0.14);
  assert.ok(
    Math.hypot(mSlow.vx, mSlow.vz) < 1.5,
    `JUMP_ON_MID from slow start must NOT force a sudden lunge, got ${Math.hypot(mSlow.vx, mSlow.vz).toFixed(2)} m/s`
  );
  let minSlowTakeoffHipsY = 0;
  for (let i = 0; i < 30; i++) {
    stepGymCharacter(mSlow, { ...idleInput, moveY: 0.28, jumpHeld: true }, 1 / 60);
    if (mSlow.jumpPhase === 'takeoff') {
      evaluateGymPose(mSlow, pose);
      minSlowTakeoffHipsY = Math.min(minSlowTakeoffHipsY, pose.hipsY);
    }
  }
  assert.ok(minSlowTakeoffHipsY < -0.1, `expected deep takeoff crouch, got ${minSlowTakeoffHipsY.toFixed(3)}`);

  // 7. JUMP_ON_MID from JOG: uses existing momentum & lands on top (y = 0.95)
  const mJog = createInitialGymCharacter();
  mJog.x = midBlock.x;
  mJog.z = 2.0;
  mJog.y = 0;
  mJog.yaw = Math.PI;
  for (let i = 0; i < 12; i++) {
    stepGymCharacter(mJog, { ...idleInput, moveY: 1, sprint: false }, 1 / 60);
  }
  stepGymCharacter(mJog, { ...idleInput, moveY: 1, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(mJog.jumpVariant, 'JUMP_ON_MID');
  for (let i = 0; i < 120; i++) {
    stepGymCharacter(mJog, { ...idleInput, moveY: 1, jumpHeld: true }, 1 / 60);
    if (mJog.grounded && i > 15) break;
  }
  assert.equal(mJog.grounded, true);
  assert.ok(
    Math.abs(mJog.y - midBlock.height) < 0.01,
    `JUMP_ON_MID (JOG) must land on top (${midBlock.height}m), got y=${mJog.y.toFixed(3)} z=${mJog.z.toFixed(2)}`
  );

  // Jumping while already on top of mid block with neutral input must stay JUMP_IDLE
  for (let i = 0; i < 45; i++) stepGymCharacter(mJog, idleInput, 1 / 60);
  stepGymCharacter(mJog, { ...idleInput, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(mJog.jumpVariant, 'JUMP_IDLE');
});

test('High wall triggers LEDGE_HANG only near apex with soft attach, stays hanging without auto-climb, supports LEDGE_DROP and L-path CLIMB_UP', () => {
  const wall = GYM_PROPS.ledgeWalls[0];
  assert.ok(wall && wall.height > 2.0, 'high ledge wall must stand taller than mannequin');
  const pose = createZeroGymPose();

  // 1. Neutral jump directly in front of tall wall MUST NOT grab ledge (zero auto-advance)
  const neutralSim = createInitialGymCharacter();
  neutralSim.x = wall.x;
  neutralSim.z = wall.maxZ + 0.5;
  neutralSim.y = 0;
  neutralSim.yaw = Math.PI;
  stepGymCharacter(neutralSim, { ...idleInput, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(neutralSim.jumpVariant, 'JUMP_IDLE');
  let grabbedNeutral = false;
  for (let i = 0; i < 90; i++) {
    stepGymCharacter(neutralSim, { ...idleInput, jumpHeld: true }, 1 / 60);
    if (neutralSim.ledgeActive) grabbedNeutral = true;
    if (neutralSim.grounded && i > 15) break;
  }
  assert.equal(grabbedNeutral, false, 'neutral jump next to high wall must NOT grab ledge');
  assert.equal(neutralSim.y, 0);

  // 2. Active forward jump MUST NOT cut off early rise (vy > 1.5), then soft-attaches near apex outside wall face
  const sim = createInitialGymCharacter();
  sim.x = wall.x;
  sim.z = wall.maxZ + 0.45;
  sim.y = 0;
  sim.yaw = Math.PI;
  let skippedFastRiseFrames = 0;
  let grabbedWhileRisingFast = false;
  let vyAtCatch = 0;
  stepGymCharacter(sim, { ...idleInput, moveY: 1, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  for (let i = 0; i < 65; i++) {
    const prevVy = sim.vy;
    stepGymCharacter(sim, { ...idleInput, moveY: 1, jumpHeld: true }, 1 / 60);
    if (sim.ledgeActive) {
      vyAtCatch = prevVy;
      // Single fixed step applies gravity (~0.43 m/s @ 60Hz) BEFORE detectLedgeGrab evaluates sim.vy <= 1.5
      if (prevVy > 2.0) grabbedWhileRisingFast = true;
      break;
    }
    if (sim.vy > 2.0) skippedFastRiseFrames++;
  }
  assert.ok(skippedFastRiseFrames >= 4, `expected to skip early rising frames before apex, skipped=${skippedFastRiseFrames}`);
  assert.equal(grabbedWhileRisingFast, false, `must NOT grab early rise (vyAtCatch=${vyAtCatch.toFixed(2)})`);
  assert.equal(sim.ledgeActive, true, 'active forward jump near apex of tall wall must grab LEDGE_HANG');
  assert.equal(sim.state, 'LEDGE_HANG');
  assert.ok(vyAtCatch <= 2.0, `must catch only near apex/descent (prevVy <= 2.0 -> post-gravity vy <= 1.5), got ${vyAtCatch.toFixed(2)}`);

  // Soft-attach interpolation: after 1 frame character is NOT snapped instantly to targetY, and stays OUTSIDE wall face
  const targetHangZ = wall.maxZ + 0.34;
  const targetHangY = wall.height - 2.0;
  stepGymCharacter(sim, { ...idleInput, moveY: 1 }, 1 / 60);
  assert.ok(sim.z >= targetHangZ - 0.005, `soft-attach must stay outside wall face, got z=${sim.z.toFixed(3)}`);
  assert.ok(sim.y > targetHangY + 0.05, `soft-attach must damp smoothly instead of snapping, got y=${sim.y.toFixed(3)} vs target=${targetHangY.toFixed(3)}`);

  const swayAtCatch = sim.ledgeSwayX;
  evaluateGymPose(sim, pose);
  assert.ok(pose.leftShoulderX < -2.3 && pose.rightShoulderX < -2.3, 'hands must reach overhead onto rim');
  assert.ok(pose.rightHipX < -0.45 && pose.leftHipX < -0.35, 'LEDGE_HANG legs must brace forward onto wall (not hang straight dead)');
  assert.ok(pose.rightToeX < -0.25 && pose.leftToeX < -0.2, 'LEDGE_HANG toes must bend against wall face for climbing support');

  // Remain hanging for 30 frames with forward input still held: NO auto-climb, settles at anchor, sway evolves
  for (let i = 0; i < 30; i++) {
    stepGymCharacter(sim, { ...idleInput, moveY: 1 }, 1 / 60);
  }
  assert.equal(sim.ledgeActive, true, 'must stay in LEDGE_HANG without auto-climbing');
  assert.equal(sim.state, 'LEDGE_HANG');
  assert.ok(Math.abs(sim.y - targetHangY) < 0.01, `must settle smoothly onto hang anchor, got y=${sim.y.toFixed(3)}`);
  assert.ok(Math.abs(sim.z - targetHangZ) < 0.01, `must settle cleanly at exterior offset, got z=${sim.z.toFixed(3)}`);
  assert.notEqual(sim.ledgeSwayX, swayAtCatch, 'damped hang sway must evolve over time');

  // 3. LEDGE_DROP releases cleanly and falls to y = 0 without immediately re-grabbing
  assert.equal(requestLedgeDrop(sim), true);
  assert.equal(sim.state, 'LEDGE_DROP');
  assert.equal(sim.ledgeDropping, true);
  for (let i = 0; i < 60; i++) {
    stepGymCharacter(sim, idleInput, 1 / 60);
    if (sim.grounded) break;
  }
  assert.equal(sim.ledgeActive, false);
  assert.equal(sim.grounded, true);
  assert.equal(sim.y, 0);

  // 4. Re-grab, settle, and trigger 3-phase parkour CLIMB_UP -> wall push + L-clear outside wall + mount!
  const sim2 = createInitialGymCharacter();
  sim2.x = wall.x;
  sim2.z = wall.maxZ + 0.45;
  sim2.y = 0;
  sim2.yaw = Math.PI;
  stepGymCharacter(sim2, { ...idleInput, moveY: 1, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  for (let i = 0; i < 65; i++) {
    stepGymCharacter(sim2, { ...idleInput, moveY: 1, jumpHeld: true }, 1 / 60);
    if (sim2.ledgeActive) break;
  }
  for (let i = 0; i < 20; i++) stepGymCharacter(sim2, idleInput, 1 / 60);
  assert.equal(sim2.state, 'LEDGE_HANG');
  assert.equal(requestLedgeClimbUp(sim2), true);
  assert.equal(sim2.state, 'CLIMB_UP');
  assert.equal(sim2.ledgeSwayX, 0, 'CLIMB_UP must immediately isolate/clear LEDGE_HANG sway');
  assert.equal(sim2.ledgeSwayVel, 0, 'CLIMB_UP must immediately clear hang sway velocity');

  let minElbow = 0;
  let maxElbow = -9;
  let sawAsymElbowPush = false;
  let sawHighRightKneeLoad = false;
  let phase2StartRightKnee = 0;
  let phase2EndRightKnee = 0;
  let phase2StartRightFoot = 0;
  let phase2EndRightFoot = 0;
  let phase2StartLeftHip = 0;
  let phase2EndLeftHip = 0;
  let phase2StartY = 0;
  let phase2EndY = 0;
  let segment12ClippedIn = false;
  let segment3DroppedBelowTop = false;
  for (let i = 0; i < 90; i++) {
    stepGymCharacter(sim2, idleInput, 1 / 60);
    if (sim2.ledgeClimbing) {
      const t = 1 - sim2.ledgeClimbTimer / 0.88;
      if (t <= 0.69 && sim2.z < targetHangZ - 0.005) segment12ClippedIn = true;
      if (t >= 0.71 && sim2.y < wall.height - 0.005) segment3DroppedBelowTop = true;
      evaluateGymPose(sim2, pose);
      if (t >= 0.14 && t <= 0.32) {
        if (Math.abs(pose.leftElbowX - pose.rightElbowX) > 0.25) sawAsymElbowPush = true;
        if (pose.rightHipX < pose.leftHipX - 0.45 && pose.rightKneeX > 1.2) sawHighRightKneeLoad = true;
      }
      if (t >= 0.29 && phase2StartRightKnee === 0) {
        phase2StartRightKnee = pose.rightKneeX;
        phase2StartRightFoot = pose.rightFootX;
        phase2StartLeftHip = pose.leftHipX;
        phase2StartY = sim2.y;
      }
      if (t >= 0.65 && phase2EndRightKnee === 0) {
        phase2EndRightKnee = pose.rightKneeX;
        phase2EndRightFoot = pose.rightFootX;
        phase2EndLeftHip = pose.leftHipX;
        phase2EndY = sim2.y;
      }
      minElbow = Math.min(minElbow, pose.rightElbowX, pose.leftElbowX);
      maxElbow = Math.max(maxElbow, pose.rightElbowX, pose.leftElbowX);
    }
    if (!sim2.ledgeClimbing && sim2.grounded) break;
  }
  assert.equal(segment12ClippedIn, false, 'CLIMB_UP Fases 1–2 (t=0..0.7) must stay strictly outside wall face');
  assert.equal(segment3DroppedBelowTop, false, 'CLIMB_UP Fase 3 (t=0.7..1.0) must stay above ledgeTopY while mounting');
  assert.equal(sawAsymElbowPush, true, 'CLIMB_UP Fase 1 must use asymmetric elbow pull');
  assert.equal(sawHighRightKneeLoad, true, 'CLIMB_UP Fase 1 must plant right knee high & coiled on wall');
  assert.ok(phase2EndRightKnee < phase2StartRightKnee - 0.8, `Fase 2 right knee must extend pushing up (${phase2StartRightKnee.toFixed(2)} -> ${phase2EndRightKnee.toFixed(2)})`);
  assert.ok(phase2EndRightFoot > phase2StartRightFoot + 0.25, `Fase 2 right ankle must plantarflex pushing off (${phase2StartRightFoot.toFixed(2)} -> ${phase2EndRightFoot.toFixed(2)})`);
  assert.ok(phase2EndLeftHip < phase2StartLeftHip - 0.45, `Fase 2 secondary left foot must climb higher (${phase2StartLeftHip.toFixed(2)} -> ${phase2EndLeftHip.toFixed(2)})`);
  assert.ok(phase2EndY > phase2StartY + 1.2, `Fase 2 root.y must rise coupled to leg push (${phase2StartY.toFixed(2)} -> ${phase2EndY.toFixed(2)})`);
  assert.ok(minElbow < -1.4, `CLIMB_UP pull-up must deeply flex elbows (<-1.4), got ${minElbow.toFixed(3)}`);
  assert.ok(maxElbow > -0.5, `CLIMB_UP finish must extend elbows (>-0.5), got ${maxElbow.toFixed(3)}`);
  assert.equal(sim2.ledgeClimbing, false);
  assert.equal(sim2.grounded, true);
  assert.equal(sim2.y, wall.height);
  assert.ok(sim2.z < wall.maxZ - 0.4, `CLIMB_UP must finish cleanly inside top surface, got z=${sim2.z.toFixed(2)}`);
  assert.equal(sim2.state, 'IDLE');
});

test('Anti-bunny-hop blocks airborne/buffered jumps, enforces 0.18s landing cooldown, preserves JUMP_MOVE momentum, and never chains JUMP_IDLE with active input', () => {
  // 1. Rapid jump mashing while moving (JOG): must NOT re-trigger airborne OR bounce on frame 1 of landing
  const sim = createInitialGymCharacter();
  sim.x = 4.5; // open lane away from obstacles
  sim.z = 5.0;
  for (let i = 0; i < 18; i++) {
    stepGymCharacter(sim, { ...idleInput, moveY: 1 }, 1 / 60);
  }
  assert.ok(sim.horizontalSpeed > 6.5, 'must build JOG speed before first jump');

  stepGymCharacter(sim, { ...idleInput, moveY: 1, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(sim.grounded, false);
  assert.equal(sim.jumpVariant, 'JUMP_MOVE');

  let airReTriggers = 0;
  let landed = false;
  let bounceDuringCooldown = false;
  let cooldownSeen = 0;
  let reengagedJogBeforeSecondJump = false;
  let secondJumpVariant = '';
  let framesSinceLand = 0;

  for (let i = 0; i < 140; i++) {
    const prevGrounded = sim.grounded;
    const mash = i % 3 === 0;
    stepGymCharacter(sim, { ...idleInput, moveY: 1, jumpJustPressed: mash, jumpHeld: mash }, 1 / 60);

    if (!prevGrounded && !sim.grounded && sim.jumpEvent) {
      airReTriggers++;
    }
    if (!landed && sim.grounded) {
      landed = true;
      cooldownSeen = sim.jumpCooldown;
      assert.equal(sim.jumpEvent, false, 'buffered air mash must NEVER re-launch on landing frame 1');
      assert.ok(sim.horizontalSpeed > 6.0, `JUMP_MOVE landing must preserve real speed, got ${sim.horizontalSpeed.toFixed(2)}`);
    } else if (landed && !secondJumpVariant) {
      framesSinceLand++;
      if (sim.jumpCooldown > 0 && sim.jumpEvent) {
        bounceDuringCooldown = true;
      }
      if (sim.grounded && (sim.state === 'JOG' || sim.state === 'SPRINT')) {
        reengagedJogBeforeSecondJump = true;
      }
      if (sim.jumpEvent) {
        secondJumpVariant = sim.jumpVariant;
        break;
      }
    }
  }

  assert.equal(airReTriggers, 0, 'must never re-trigger jump while airborne');
  assert.equal(landed, true, 'must land cleanly');
  assert.ok(cooldownSeen >= 0.14 && cooldownSeen <= 0.22, `landing jumpCooldown must be 0.14–0.22s, got ${cooldownSeen.toFixed(3)}`);
  assert.equal(bounceDuringCooldown, false, 'must block jumps throughout landing absorption cooldown');
  assert.ok(framesSinceLand >= 10, `second jump must wait past ~0.18s (~11 frames at 60Hz), fired after ${framesSinceLand} frames`);
  assert.equal(reengagedJogBeforeSecondJump, true, 'must re-engage JOG/SPRINT with inertia before next jump');
  assert.equal(secondJumpVariant, 'JUMP_MOVE', 'chained moving jump must stay JUMP_MOVE');

  // 2. Starting from JUMP_IDLE, then holding movement input during landing -> next jump MUST be JUMP_MOVE (never JUMP_IDLE!)
  const sim2 = createInitialGymCharacter();
  sim2.x = 4.5;
  sim2.z = 5.0;
  stepGymCharacter(sim2, { ...idleInput, jumpJustPressed: true, jumpHeld: true }, 1 / 60);
  assert.equal(sim2.jumpVariant, 'JUMP_IDLE');

  let land2 = false;
  let nextVariant = '';
  for (let i = 0; i < 120; i++) {
    stepGymCharacter(sim2, { ...idleInput, moveY: 0.5, jumpJustPressed: i % 4 === 0 }, 1 / 60);
    if (!land2 && sim2.grounded) {
      land2 = true;
    } else if (land2 && sim2.jumpEvent) {
      nextVariant = sim2.jumpVariant;
      break;
    }
  }
  assert.equal(nextVariant, 'JUMP_MOVE', 'with active move input (>=0.25) after JUMP_IDLE, next jump MUST be JUMP_MOVE');
});

test('Punching bag hit detection uses real front-to-bag surface reach, tighter UPPERCUT reach, frontal cone (dot > 0.55), and no auto-turn snap', () => {
  const dummy = createInitialDummy();
  const sim = createInitialGymCharacter();
  sim.x = dummy.x;
  sim.y = 0;
  // Flush against bag base (minDummyDist = 0.45 + 0.38 = 0.83m), facing straight into bag (-Z)
  sim.z = dummy.z + 0.83;
  sim.yaw = Math.PI;
  sim.punchMove = 'JAB';
  sim.attackMode = 'PUNCH';

  const flush = computeDummyHitCheck(sim, dummy);
  assert.equal(flush.hit, true, 'flush frontal JAB must connect');
  assert.ok(flush.dot > 0.99);
  assert.ok(flush.surfaceDist < 0.45);

  // Shorter boxing step back (~1.25m center-to-center): JAB/CROSS/HOOK connect, tighter UPPERCUT misses
  sim.z = dummy.z + 1.25;
  sim.punchMove = 'JAB';
  assert.equal(computeDummyHitCheck(sim, dummy).hit, true, '1.25m frontal JAB hits');
  sim.punchMove = 'CROSS';
  assert.equal(computeDummyHitCheck(sim, dummy).hit, true, '1.25m frontal CROSS hits');
  sim.punchMove = 'HOOK_L';
  assert.equal(computeDummyHitCheck(sim, dummy).hit, true, '1.25m frontal HOOK_L hits');
  sim.punchMove = 'UPPERCUT';
  assert.ok(PUNCH_BAG_REACH.UPPERCUT < PUNCH_BAG_REACH.HOOK_L, 'UPPERCUT reach must be shorter than hooks/straights');
  assert.equal(computeDummyHitCheck(sim, dummy).hit, false, '1.25m UPPERCUT misses due to tighter reach');

  // Out of realistic reach (1.50m and 2.0m+): MUST miss cleanly for every strike
  for (const dist of [1.5, 2.0, 2.35]) {
    sim.z = dummy.z + dist;
    for (const move of ['JAB', 'CROSS', 'HOOK_L', 'HOOK_R', 'UPPERCUT'] as const) {
      sim.punchMove = move;
      const res = computeDummyHitCheck(sim, dummy);
      assert.equal(res.hit, false, `${move} at ${dist}m center-to-center must NOT hit bag`);
    }
  }

  // Sideways & facing-away cone rejection (dot <= 0.55) even right against the base!
  sim.z = dummy.z + 0.85;
  sim.punchMove = 'JAB';
  sim.yaw = Math.PI * 0.5; // sideways (dot ~ 0)
  assert.equal(computeDummyHitCheck(sim, dummy).facingOk, false, 'sideways punch must fail facing cone');
  assert.equal(computeDummyHitCheck(sim, dummy).hit, false, 'sideways punch must NOT hit bag');

  sim.yaw = 0; // facing directly away (dot ~ -1)
  assert.equal(computeDummyHitCheck(sim, dummy).facingOk, false, 'back-facing punch must fail facing cone');
  assert.equal(computeDummyHitCheck(sim, dummy).hit, false, 'back-facing punch must NOT hit bag');

  // Edge of cone: just inside (dot > 0.55) vs just outside (dot <= 0.55)
  sim.yaw = Math.PI - 0.90; // cos(0.90) ~ 0.62 > 0.55
  assert.equal(computeDummyHitCheck(sim, dummy).facingOk, true);
  sim.yaw = Math.PI - 1.02; // cos(1.02) ~ 0.52 <= 0.55
  assert.equal(computeDummyHitCheck(sim, dummy).facingOk, false);

  // No auto-yaw snap when starting punch facing away or from afar; combo still swings cleanly in air!
  sim.z = dummy.z + 1.8;
  sim.yaw = 0;
  assert.equal(requestGymAttack(sim, 'PUNCH', dummy), true);
  assert.equal(sim.yaw, 0, 'requestGymAttack must NOT auto-turn player toward the bag');
  let sawHitEvent = false;
  for (let i = 0; i < 30; i++) {
    stepGymCharacter(sim, idleInput, 1 / 60);
    if (sim.punchHitEvent) {
      sawHitEvent = true;
      assert.equal(computeDummyHitCheck(sim, dummy).hit, false, 'out-of-range strike event must NOT trigger dummy hit');
    }
  }
  assert.equal(sawHitEvent, true, 'combo still fires strike timeline cleanly in the air');
  assert.equal(dummy.angle, 0, 'dummy must stay completely still when missed');
});

test('Walkable staircase supports smooth ascent/descent and independent per-foot step awareness (Steps L/R)', () => {
  // 1. Surface lookup accuracy across floor and all 6 steps
  assert.deepEqual(queryStairSurfaceAt(0, 0, 0), { topY: 0, stepIndex: 0 });
  for (const st of GYM_PROPS.stairSteps) {
    const cx = (st.minX + st.maxX) * 0.5;
    const cz = (st.minZ + st.maxZ) * 0.5;
    assert.deepEqual(queryStairSurfaceAt(cx, cz, st.topY), {
      topY: st.topY,
      stepIndex: st.index,
    });
  }
  // Tall side edge must NOT falsely snap a foot standing on Floor up to Step 6
  assert.deepEqual(queryStairSurfaceAt(6.6, -4.4, 0), { topY: 0, stepIndex: 0 });

  // 2. Walk smoothly up all 6 steps to top landing (1.32m), then back down to Floor (0m) staying grounded
  const sim = createInitialGymCharacter();
  sim.x = GYM_PROPS.stairs.x;
  sim.z = -0.1;
  sim.y = 0;
  sim.yaw = Math.PI; // facing -Z (straight up stairs)

  const upInput: GymInput = { ...idleInput, moveY: 1 };
  const stairPose = createZeroGymPose();
  let maxY = 0;
  let maxVisualStepDelta = 0;
  let prevVisualY = sim.stairVisualY;
  let worstSolePenetration = 0;
  for (let i = 0; i < 60 && sim.z > -4.4; i++) {
    stepGymCharacter(sim, upInput, 1 / 60);
    evaluateGymPose(sim, stairPose);
    applyPerFootStepIK(sim, stairPose, 1 / 60);
    maxY = Math.max(maxY, sim.y);
    maxVisualStepDelta = Math.max(maxVisualStepDelta, Math.abs(sim.stairVisualY - prevVisualY));
    prevVisualY = sim.stairVisualY;
    assert.equal(sim.stairEffortPitch, 0, 'stair ascent tremor pitch must stay strictly 0');
    assert.equal(sim.stairEffortRoll, 0, 'stair ascent tremor roll must stay strictly 0');
    if (sim.leftStepIndex > 0) {
      const lSole = computeStairFootSoleWorldY(
        sim.stairVisualY,
        stairPose.hipsY,
        stairPose.hipsPitch,
        stairPose.leftHipX,
        stairPose.leftKneeX,
        stairPose.leftFootX
      );
      worstSolePenetration = Math.max(worstSolePenetration, sim.leftFootStepY + STAIR_SOLE_OFFSET - lSole);
    }
    if (sim.rightStepIndex > 0) {
      const rSole = computeStairFootSoleWorldY(
        sim.stairVisualY,
        stairPose.hipsY,
        stairPose.hipsPitch,
        stairPose.rightHipX,
        stairPose.rightKneeX,
        stairPose.rightFootX
      );
      worstSolePenetration = Math.max(worstSolePenetration, sim.rightFootStepY + STAIR_SOLE_OFFSET - rSole);
    }
    assert.equal(sim.grounded, true, `ascent frame ${i} should stay grounded walking up stairs`);
  }
  assert.ok(maxY >= 1.31 && sim.y >= 1.31, `should climb onto top landing (1.32m), got ${sim.y.toFixed(3)}`);
  assert.ok(
    maxVisualStepDelta < 0.08,
    `stairVisualY must glide smoothly across 0.22m risers (zero 1-frame snap), maxDelta=${maxVisualStepDelta.toFixed(4)}m`
  );
  assert.ok(
    worstSolePenetration < 0.006,
    `strict sole clamp must prevent feet sinking into steps during JOG ascent, worstPen=${worstSolePenetration.toFixed(4)}m`
  );

  // Hysteresis anti-bounce check: oscillating +/-0.03m over Step 1/2 riser (z=-1.36) must stay locked on Step 1
  for (const dz of [-0.03, 0.02, -0.04, 0.01, -0.035]) {
    const held = queryStairSurfaceWithHysteresis(GYM_PROPS.stairs.x, -1.36 + dz, 0.44, 1);
    assert.equal(held.stepIndex, 1, `hysteresis must prevent riser bounce at z=${(-1.36 + dz).toFixed(3)}`);
  }
  // Stepping clearly past the 0.05m hysteresis collar switches cleanly to Step 2
  assert.equal(
    queryStairSurfaceWithHysteresis(GYM_PROPS.stairs.x, -1.44, 0.44, 1).stepIndex,
    2,
    'crossing past hysteresis collar must switch cleanly to Step 2'
  );

  const downInput: GymInput = { ...idleInput, moveY: -1 };
  let minDownY = sim.y;
  for (let i = 0; i < 80 && sim.z < 0.1; i++) {
    stepGymCharacter(sim, downInput, 1 / 60);
    evaluateGymPose(sim, stairPose);
    applyPerFootStepIK(sim, stairPose, 1 / 60);
    minDownY = Math.min(minDownY, sim.y);
    assert.equal(sim.stairEffortPitch, 0, 'stair descent tremor pitch must stay strictly 0');
    assert.equal(sim.grounded, true, `descent frame ${i} should stay grounded stepping down stairs`);
  }
  assert.ok(minDownY <= 0.01 && sim.y <= 0.01, `should walk smoothly back to Floor (0m), got ${sim.y.toFixed(3)}`);

  // 3. Independent per-foot split-step detection & IK compensation (left foot on Step 2 = 0.44m, right foot on Step 1 = 0.22m)
  const splitSim = createInitialGymCharacter();
  splitSim.x = GYM_PROPS.stairs.x;
  splitSim.z = -1.36; // right over the riser between Step 1 ([-1.36, -0.8]) and Step 2 ([-1.92, -1.36])
  splitSim.y = 0.44;
  splitSim.groundY = 0.44;
  splitSim.yaw = Math.PI; // facing -Z (local +Z points toward Step 2)
  splitSim.horizontalSpeed = GYM_PHYSICS.jogSpeed; // verify clear separation at normal JOG speed!
  splitSim.speedNorm = GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed;
  const pose = createZeroGymPose();

  for (let i = 0; i < 12; i++) {
    evaluateGymPose(splitSim, pose);
    applyPerFootStepIK(splitSim, pose, 1 / 60, { leftZ: 0.22, rightZ: -0.22 });
  }

  assert.equal(splitSim.leftStepIndex, 2, 'left foot should detect Step 2 independently');
  assert.equal(splitSim.leftFootStepY, 0.44);
  assert.equal(splitSim.rightStepIndex, 1, 'right foot should detect Step 1 independently');
  assert.equal(splitSim.rightFootStepY, 0.22);
  assert.ok(pose.hipsY < -0.18, `pelvis should drop smoothly so lower foot reaches Step 1, got ${pose.hipsY.toFixed(3)}`);
  assert.ok(
    pose.leftKneeX > pose.rightKneeX + 0.12,
    `upper foot (Step 2) must bend knee noticeably more than lower foot (Step 1) at JOG speed, got L=${pose.leftKneeX.toFixed(2)} R=${pose.rightKneeX.toFixed(2)}`
  );
  const splitLSole = computeStairFootSoleWorldY(
    splitSim.y,
    pose.hipsY,
    pose.hipsPitch,
    pose.leftHipX,
    pose.leftKneeX,
    pose.leftFootX
  );
  const splitRSole = computeStairFootSoleWorldY(
    splitSim.y,
    pose.hipsY,
    pose.hipsPitch,
    pose.rightHipX,
    pose.rightKneeX,
    pose.rightFootX
  );
  assert.ok(
    splitLSole >= splitSim.leftFootStepY + STAIR_SOLE_OFFSET - 0.002,
    `upper split-step sole must not sink into Step 2, got ${splitLSole.toFixed(4)} vs ${splitSim.leftFootStepY}`
  );
  assert.ok(
    splitRSole >= splitSim.rightFootStepY + STAIR_SOLE_OFFSET - 0.002,
    `lower split-step sole must not sink into Step 1, got ${splitRSole.toFixed(4)} vs ${splitSim.rightFootStepY}`
  );

  // 4. IDLE release on level step (1/1) clears residual stair crouch completely
  const levelIdleSim = createInitialGymCharacter();
  levelIdleSim.x = GYM_PROPS.stairs.x;
  levelIdleSim.z = -1.08; // center of Step 1 (0.22m)
  levelIdleSim.y = 0.22;
  levelIdleSim.groundY = 0.22;
  levelIdleSim.state = 'IDLE';
  levelIdleSim.horizontalSpeed = 0;
  levelIdleSim.stairPelvisShiftY = -0.22; // simulate leftover crouch from previous JOG frame
  levelIdleSim.leftFootCompY = -0.2;
  levelIdleSim.rightFootCompY = 0.05;
  levelIdleSim.stairEffortPitch = 0.009;
  const levelIdlePose = createZeroGymPose();
  for (let i = 0; i < 60; i++) {
    evaluateGymPose(levelIdleSim, levelIdlePose);
    applyPerFootStepIK(levelIdleSim, levelIdlePose, 1 / 60);
  }
  assert.ok(
    Math.abs(levelIdleSim.stairPelvisShiftY - STAIR_FLOOR_SOLE_OFFSET) < 0.005,
    `IDLE on level step 1/1 must settle flush to supportTopY (+${STAIR_FLOOR_SOLE_OFFSET}m, zero float/crouch), got ${levelIdleSim.stairPelvisShiftY.toFixed(4)}`
  );
  assert.equal(levelIdleSim.leftFootCompY, 0, 'IDLE must zero residual leftFootCompY');
  assert.equal(levelIdleSim.rightFootCompY, 0, 'IDLE must zero residual rightFootCompY');
  assert.ok(
    levelIdlePose.leftKneeX <= 0.06 && levelIdlePose.rightKneeX <= 0.06,
    `IDLE on level step 1/1 must straighten both knees, got L=${levelIdlePose.leftKneeX.toFixed(3)} R=${levelIdlePose.rightKneeX.toFixed(3)}`
  );
  assert.ok(Math.abs(levelIdleSim.stairEffortPitch) < 0.0005, 'IDLE must decay stair effort tremor to 0');

  // 5. IDLE on uneven split steps (0/1 AND 3/2): lower supporting leg stays straight flush on its OWN anchorY,
  //    while IK flexes ONLY the upper leg onto its higher anchorY — real visible vertical step between feet!
  for (const baseY of [0.22, 0.0]) {
    const idleSplit = createInitialGymCharacter();
    idleSplit.x = GYM_PROPS.stairs.x;
    idleSplit.z = -0.8; // right over riser between Floor (0) and Step 1 (0.22)
    idleSplit.y = baseY;
    idleSplit.groundY = baseY;
    idleSplit.yaw = Math.PI; // facing -Z toward Step 1
    idleSplit.state = 'IDLE';
    idleSplit.horizontalSpeed = 0;
    idleSplit.leftFootCompY = -0.2;
    idleSplit.rightFootCompY = 0.04;
    idleSplit.stairPelvisShiftY = -0.22; // simulate leftover JOG crouch
    const spPose = createZeroGymPose();
    for (let i = 0; i < 40; i++) {
      evaluateGymPose(idleSplit, spPose);
      applyPerFootStepIK(idleSplit, spPose, 1 / 60, { leftZ: -0.2, rightZ: 0.2 });
    }
    assert.equal(idleSplit.leftSupport.anchorStepIndex, 0);
    assert.equal(idleSplit.leftSupport.anchorY, 0);
    assert.equal(idleSplit.rightSupport.anchorStepIndex, 1);
    assert.equal(idleSplit.rightSupport.anchorY, 0.22);
    assert.equal(idleSplit.leftFootCompY, 0);
    assert.equal(idleSplit.rightFootCompY, 0);
    const lSoleY = computeStairFootSoleWorldY(
      idleSplit.y,
      spPose.hipsY,
      spPose.hipsPitch,
      spPose.leftHipX,
      spPose.leftKneeX,
      spPose.leftFootX
    );
    const rSoleY = computeStairFootSoleWorldY(
      idleSplit.y,
      spPose.hipsY,
      spPose.hipsPitch,
      spPose.rightHipX,
      spPose.rightKneeX,
      spPose.rightFootX
    );
    assert.ok(
      spPose.leftKneeX <= 0.06,
      `IDLE 0/1 (sim.y=${baseY}) lower supporting leg must stay straight, got L=${spPose.leftKneeX.toFixed(3)}`
    );
    assert.ok(
      spPose.rightKneeX > 0.35,
      `IDLE 0/1 (sim.y=${baseY}) upper leg must bend naturally to reach Step 1, got R=${spPose.rightKneeX.toFixed(3)}`
    );
    assert.ok(
      lSoleY >= -0.004 && lSoleY <= 0.02,
      `IDLE 0/1 (sim.y=${baseY}) lower foot must sit flush on Floor (0m), got soleY=${lSoleY.toFixed(4)}`
    );
    assert.ok(
      rSoleY >= 0.22 + STAIR_FLOOR_SOLE_OFFSET - 0.005,
      `IDLE 0/1 (sim.y=${baseY}) upper foot must sit flush on Step 1 without sinking, got soleY=${rSoleY.toFixed(4)}`
    );
    assert.ok(
      rSoleY - lSoleY >= 0.18,
      `IDLE 0/1 must show real vertical step separation between soles, got Δ=${(rSoleY - lSoleY).toFixed(4)}m`
    );
  }

  // Exact regression: IDLE | Steps L/R: 3/2 preserves real 0.22m separation between Step 3 (0.66m) and Step 2 (0.44m)!
  for (const baseY of [0.66, 0.44]) {
    const idle32 = createInitialGymCharacter();
    idle32.x = GYM_PROPS.stairs.x;
    idle32.z = -1.92; // right on riser between Step 2 ([-1.92,-1.36]) and Step 3 ([-2.48,-1.92])
    idle32.y = baseY;
    idle32.groundY = baseY;
    idle32.yaw = Math.PI;
    idle32.state = 'IDLE';
    idle32.horizontalSpeed = 0;
    idle32.stairPelvisShiftY = -0.256; // residual JOG stair crouch
    idle32.leftFootCompY = -0.22;
    idle32.rightFootCompY = 0.02;
    const p32 = createZeroGymPose();
    for (let i = 0; i < 45; i++) {
      evaluateGymPose(idle32, p32);
      applyPerFootStepIK(idle32, p32, 1 / 60, { leftZ: 0.2, rightZ: -0.2 });
    }
    assert.equal(idle32.leftSupport.anchorStepIndex, 3);
    assert.equal(idle32.leftSupport.anchorY, 0.66);
    assert.equal(idle32.rightSupport.anchorStepIndex, 2);
    assert.equal(idle32.rightSupport.anchorY, 0.44);
    assert.equal(idle32.leftFootCompY, 0, 'IDLE 3/2 must zero residual leftFootCompY');
    assert.equal(idle32.rightFootCompY, 0, 'IDLE 3/2 must zero residual rightFootCompY');
    assert.ok(
      p32.rightKneeX <= 0.06,
      `IDLE 3/2 (sim.y=${baseY}) lower leg on Step 2 must stay straight (zero double squat!), got R=${p32.rightKneeX.toFixed(3)}`
    );
    const l32Sole = computeStairFootSoleWorldY(
      idle32.y, p32.hipsY, p32.hipsPitch, p32.leftHipX, p32.leftKneeX, p32.leftFootX
    );
    const r32Sole = computeStairFootSoleWorldY(
      idle32.y, p32.hipsY, p32.hipsPitch, p32.rightHipX, p32.rightKneeX, p32.rightFootX
    );
    assert.ok(
      r32Sole >= 0.44 - 0.004 && r32Sole <= 0.46,
      `IDLE 3/2 lower foot must sit flush on Step 2 (0.44m), got ${r32Sole.toFixed(4)}`
    );
    assert.ok(
      l32Sole >= 0.66 + STAIR_FLOOR_SOLE_OFFSET - 0.005,
      `IDLE 3/2 upper foot must sit flush on Step 3 (0.66m), got ${l32Sole.toFixed(4)}`
    );
    assert.ok(
      l32Sole - r32Sole >= 0.18,
      `IDLE 3/2 must show real vertical step separation between soles, got Δ=${(l32Sole - r32Sole).toFixed(4)}m`
    );
  }

  // Check flat ground stays untouched (zero pelvis drop / zero step index / zero tremor)
  const flatSim = createInitialGymCharacter();
  flatSim.x = 0;
  flatSim.z = 2.2;
  const flatPose = createZeroGymPose();
  const basePose = createZeroGymPose();
  evaluateGymPose(flatSim, basePose);
  evaluateGymPose(flatSim, flatPose);
  applyPerFootStepIK(flatSim, flatPose, 1 / 60);
  assert.equal(flatSim.leftStepIndex, 0);
  assert.equal(flatSim.rightStepIndex, 0);
  assert.equal(flatPose.hipsY, basePose.hipsY, 'flat floor pose must stay completely unmodified');
  assert.equal(flatSim.stairEffortPitch, 0);
  assert.equal(flatSim.stairEffortRoll, 0);
});

test('Surgical stair patch enforces 0.025m sole padding, front-edge look-ahead on JOG/SPRINT ascent, and zero debounce sink stepping up', () => {
  assert.equal(STAIR_SOLE_OFFSET, 0.025, 'elevated stair solePadding must be 0.025m');
  assert.ok(STAIR_FLOOR_SOLE_OFFSET <= 0.006, 'base floor offset must stay flush');

  // 1. Front-edge look-ahead scales proportionally on ascent (-Z) and stays minimal when idle/descending
  const idleLead = computeStairAscentLead(0, 0);
  const descLead = computeStairAscentLead(4.0, 4.0);
  const jogLead = computeStairAscentLead(-7.45, 7.45);
  const sprintLead = computeStairAscentLead(-11.2, 11.2);
  assert.ok(idleLead <= 0.02, `idle lead must only clear nosing, got ${idleLead}`);
  assert.ok(descLead <= 0.02, `descent lead must only clear nosing, got ${descLead}`);
  assert.ok(jogLead >= 0.14 && jogLead <= 0.2, `JOG lead should anticipate riser edge, got ${jogLead}`);
  assert.ok(sprintLead >= jogLead && sprintLead <= 0.2, `SPRINT lead must be >= JOG lead, got ${sprintLead}`);

  // Foot approaching Step 2 front edge (maxZ = -1.36) in JOG/SPRINT detects Step 2 BEFORE crossing -1.36
  const preEdge = queryStairClampTargetAt(GYM_PROPS.stairs.x, -1.25, 0.22, jogLead);
  assert.equal(preEdge.stepIndex, 2, 'look-ahead must detect Step 2 before toe crosses riser plane');
  assert.equal(preEdge.topY, 0.44);
  // Idle check at the same spot stays on Step 1 (no false pull when standing still)
  assert.equal(queryStairClampTargetAt(GYM_PROPS.stairs.x, -1.25, 0.22, 0.004).stepIndex, 1);

  // 2. SPRINT ascent commits upward step transitions immediately (zero 45ms debounce lag!) and clears stepTopY + 0.025m
  const sprintSim = createInitialGymCharacter();
  sprintSim.x = GYM_PROPS.stairs.x;
  sprintSim.z = -0.1;
  sprintSim.y = 0;
  sprintSim.yaw = Math.PI;
  const spPose = createZeroGymPose();
  let worstSprintPen = 0;
  let reachedTop = false;
  for (let i = 0; i < 60 && sprintSim.z > -4.4; i++) {
    stepGymCharacter(sprintSim, { ...idleInput, moveY: 1, sprint: true }, 1 / 60);
    evaluateGymPose(sprintSim, spPose);
    applyPerFootStepIK(sprintSim, spPose, 1 / 60);
    assert.equal(sprintSim.stairEffortPitch, 0, 'zero tremor pitch during SPRINT stair ascent');
    assert.equal(sprintSim.stairEffortRoll, 0, 'zero tremor roll during SPRINT stair ascent');
    if (sprintSim.leftStepIndex > 0) {
      const lSole = computeStairFootSoleWorldY(
        sprintSim.stairVisualY,
        spPose.hipsY,
        spPose.hipsPitch,
        spPose.leftHipX,
        spPose.leftKneeX,
        spPose.leftFootX
      );
      worstSprintPen = Math.max(worstSprintPen, sprintSim.leftFootStepY + STAIR_SOLE_OFFSET - lSole);
    }
    if (sprintSim.rightStepIndex > 0) {
      const rSole = computeStairFootSoleWorldY(
        sprintSim.stairVisualY,
        spPose.hipsY,
        spPose.hipsPitch,
        spPose.rightHipX,
        spPose.rightKneeX,
        spPose.rightFootX
      );
      worstSprintPen = Math.max(worstSprintPen, sprintSim.rightFootStepY + STAIR_SOLE_OFFSET - rSole);
    }
    if (sprintSim.y >= 1.31) reachedTop = true;
  }
  assert.equal(reachedTop, true, 'SPRINT must reach top landing cleanly');
  assert.ok(
    worstSprintPen < 0.006,
    `SPRINT ascent soles must stay >= stepTopY + 0.025m with zero sinking, worstPen=${worstSprintPen.toFixed(4)}m`
  );
});

test('Decoupled leftSupport/rightSupport alternate leadFoot and trailFoot on stairs (never jump onto same step simultaneously)', () => {
  for (const sprint of [false, true]) {
    const label = sprint ? 'SPRINT' : 'JOG';
    const sim = createInitialGymCharacter();
    sim.x = GYM_PROPS.stairs.x;
    sim.z = -0.15;
    sim.y = 0;
    sim.yaw = Math.PI;
    const pose = createZeroGymPose();

    let prevL = 0;
    let prevR = 0;
    let simultaneousSameStepClimbs = 0;
    let maxStepSpread = 0;
    let sawSplitFrame = false;
    let sawTrailLock = false;
    let worstOwnSolePen = 0;

    for (let i = 0; i < 80 && sim.z > -4.6; i++) {
      stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint }, 1 / 60);
      evaluateGymPose(sim, pose);
      applyPerFootStepIK(sim, pose, 1 / 60);

      const curL = sim.leftSupport.stepIndex;
      const curR = sim.rightSupport.stepIndex;

      // Both feet must stay strictly mirrored to legacy telemetry fields
      assert.equal(sim.leftStepIndex, curL);
      assert.equal(sim.rightStepIndex, curR);
      assert.equal(sim.leftFootStepY, sim.leftSupport.stepY);
      assert.equal(sim.rightFootStepY, sim.rightSupport.stepY);

      maxStepSpread = Math.max(maxStepSpread, Math.abs(curL - curR));
      if (curL > prevL && curR > prevR && curL === curR) {
        simultaneousSameStepClimbs++;
      }
      if (curL !== curR && (curL > 0 || curR > 0)) {
        sawSplitFrame = true;
        if (sim.leftSupport.lockedUntilRelease || sim.rightSupport.lockedUntilRelease) {
          sawTrailLock = true;
        }
      }

      // Check each foot strictly against its OWN support.stepY + STAIR_SOLE_OFFSET
      if (curL > 0) {
        const lSole = computeStairFootSoleWorldY(
          sim.stairVisualY, pose.hipsY, pose.hipsPitch, pose.leftHipX, pose.leftKneeX, pose.leftFootX
        );
        worstOwnSolePen = Math.max(worstOwnSolePen, sim.leftSupport.stepY + STAIR_SOLE_OFFSET - lSole);
      }
      if (curR > 0) {
        const rSole = computeStairFootSoleWorldY(
          sim.stairVisualY, pose.hipsY, pose.hipsPitch, pose.rightHipX, pose.rightKneeX, pose.rightFootX
        );
        worstOwnSolePen = Math.max(worstOwnSolePen, sim.rightSupport.stepY + STAIR_SOLE_OFFSET - rSole);
      }

      prevL = curL;
      prevR = curR;
    }

    assert.equal(
      simultaneousSameStepClimbs,
      0,
      `${label} must NEVER step both feet from k-1 to k on the exact same frame`
    );
    assert.ok(
      maxStepSpread <= 1,
      `${label} must keep |leftStepIndex - rightStepIndex| <= 1 (no 0/2 skip!), got maxSpread=${maxStepSpread}`
    );
    assert.equal(sawSplitFrame, true, `${label} must exhibit visible alternating split frames (k / k-1)`);
    assert.equal(sawTrailLock, true, `${label} must lock trailing foot via lockedUntilRelease while leader climbs`);
    assert.ok(
      worstOwnSolePen < 0.006,
      `${label} each foot must stay above its OWN stepY + STAIR_SOLE_OFFSET, worstPen=${worstOwnSolePen.toFixed(4)}m`
    );
  }
});

test('Unified walkableSurfaces, FOOT_SOLE_HEIGHT (0.06m), and getSurfaceHeightAt cover every obstacle, platform, wall, and stair step', () => {
  assert.equal(FOOT_SOLE_HEIGHT, 0.06, 'FOOT_SOLE_HEIGHT must match ankle pivot -> sole bottom (0.06m)');

  const ids = new Set(walkableSurfaces.map((s) => s.id));
  for (const requiredId of [
    'hurdle_low',
    'block_knee',
    'block_mid',
    'wall_ledge',
    'platform',
    'stair_step_1',
    'stair_step_2',
    'stair_step_3',
    'stair_step_4',
    'stair_step_5',
    'stair_step_6',
  ]) {
    assert.ok(ids.has(requiredId), `walkableSurfaces must include ${requiredId}`);
  }

  // Exact topY queries when standing atop each obstacle
  const knee = GYM_PROPS.obstacles.find((o) => o.id === 'block_knee')!;
  const mid = GYM_PROPS.obstacles.find((o) => o.id === 'block_mid')!;
  const hurdle = GYM_PROPS.obstacles.find((o) => o.id === 'hurdle_low')!;
  const wall = GYM_PROPS.ledgeWalls[0];
  const plat = GYM_PROPS.platform;

  assert.equal(getSurfaceHeightAt(hurdle.x, hurdle.z, hurdle.height).topY, hurdle.height);
  assert.equal(getSurfaceHeightAt(knee.x, knee.z, knee.height).topY, knee.height);
  assert.equal(getSurfaceHeightAt(mid.x, mid.z, mid.height).topY, mid.height);
  assert.equal(getSurfaceHeightAt(wall.x, wall.z, wall.height).topY, wall.height);
  assert.equal(getSurfaceHeightAt(plat.x, plat.z, plat.height).topY, plat.height);

  // Standing on ground next to or beneath a tall wall/platform MUST return floor (0), never snap up
  assert.equal(getSurfaceHeightAt(wall.x, wall.z, 0).topY, 0);
  assert.equal(getSurfaceHeightAt(plat.x, plat.z, 0).topY, 0);

  // Visual cap overhang check catches foot standing on overhanging cyan/emerald/orange rims
  assert.equal(
    getSurfaceHeightAt(knee.maxX + 0.015, knee.z, knee.height, 0, 0.36, true).topY,
    knee.height
  );
  assert.equal(
    getSurfaceHeightAt(plat.maxX + 0.03, plat.z, plat.height, 0, 0.36, true).topY,
    plat.height
  );

  // Exact stepGymCharacter grounding parity on block_knee and block_mid
  for (const obs of [knee, mid]) {
    const sim = createInitialGymCharacter();
    sim.x = obs.x;
    sim.z = obs.z;
    sim.y = obs.height;
    sim.groundY = obs.height;
    stepGymCharacter(sim, idleInput, 1 / 60);
    assert.equal(sim.groundY, obs.height, `groundY must match walkableSurfaces topY for ${obs.id}`);
    const p = createZeroGymPose();
    evaluateGymPose(sim, p);
    const lSole = computeStairFootSoleWorldY(sim.y, p.hipsY, p.hipsPitch, p.leftHipX, p.leftKneeX, p.leftFootX);
    const rSole = computeStairFootSoleWorldY(sim.y, p.hipsY, p.hipsPitch, p.rightHipX, p.rightKneeX, p.rightFootX);
    assert.ok(lSole >= obs.height - 0.005, `${obs.id} left sole must not sink into top slab, got ${lSole.toFixed(4)}`);
    assert.ok(rSole >= obs.height - 0.005, `${obs.id} right sole must not sink into top slab, got ${rSole.toFixed(4)}`);
  }
});

test('Stair exit clears 6/6->0/0 without candIndex deadlock, sits flush in IDLE 6/6, and drops off edge with real gravity', () => {
  const sim = createInitialGymCharacter();
  const pose = createZeroGymPose();
  const cur = createZeroGymPose();
  sim.x = GYM_PROPS.stairs.x;
  sim.z = -0.1;
  sim.y = 0;
  sim.yaw = Math.PI;

  const up = { ...idleInput, moveY: 1 };
  const down = { ...idleInput, moveY: -1 };
  const right = { ...idleInput, moveX: 1 };

  const tick = (inp: typeof idleInput) => {
    stepGymCharacter(sim, inp, 1 / 60);
    evaluateGymPose(sim, pose);
    applyPerFootStepIK(sim, pose, 1 / 60);
    const onStairs = sim.leftStepIndex > 0 || sim.rightStepIndex > 0;
    dampGymPose(cur, pose, 1 / 60, false, false, null, false, onStairs);
  };

  // 1. Ascend to top landing (6/6) and stop in IDLE -> must sit flush (no +3cm float!)
  for (let i = 0; i < 120 && sim.z > -4.4; i++) tick(up);
  for (let i = 0; i < 60; i++) tick(idleInput);
  assert.equal(sim.y, 1.32, 'must reach top landing y=1.32');
  assert.equal(sim.leftStepIndex, 6);
  assert.equal(sim.rightStepIndex, 6);
  const topSoleL = computeStairFootSoleWorldY(
    sim.stairVisualY, cur.hipsY, cur.hipsPitch, cur.leftHipX, cur.leftKneeX, cur.leftFootX
  );
  assert.ok(
    topSoleL >= 1.32 && topSoleL <= 1.335,
    `IDLE 6/6 must sit flush on top landing without floating, got ${topSoleL.toFixed(4)}`
  );

  // 2. Descend all the way back to Floor -> MUST cleanly commit 6/6 -> ... -> 0/0 (zero candIndex deadlock!)
  for (let i = 0; i < 120 && sim.z < 0.45; i++) tick(down);
  for (let i = 0; i < 45; i++) tick(idleInput);
  assert.equal(sim.y, 0, 'descending stairs must return cleanly to floor y=0');
  assert.equal(sim.groundY, 0);
  assert.equal(sim.leftStepIndex, 0, 'leftSupport must reach 0 after descending stairs (no 6/6 lock!)');
  assert.equal(sim.rightStepIndex, 0, 'rightSupport must reach 0 after descending stairs (no 6/6 lock!)');
  assert.equal(sim.stairPelvisShiftY, 0, 'stairPelvisShiftY must be zero on flat floor 0/0');
  const floorSoleL = computeStairFootSoleWorldY(
    sim.stairVisualY, cur.hipsY, cur.hipsPitch, cur.leftHipX, cur.leftKneeX, cur.leftFootX
  );
  assert.ok(
    floorSoleL >= -0.004 && floorSoleL <= 0.015,
    `IDLE 0/0 after stair descent must rest flush on floor, got ${floorSoleL.toFixed(4)}`
  );

  // 3. Walk off side edge of step 6 -> real gravity drops player immediately and resets 6/6 -> 0/0
  const edge = createInitialGymCharacter();
  edge.x = 7.62;
  edge.z = -4.4;
  edge.y = 1.32;
  edge.groundY = 1.32;
  edge.grounded = true;
  edge.leftSupport = { stepIndex: 6, stepY: 1.32, anchorStepIndex: 6, anchorY: 1.32, lockedUntilRelease: false, candIndex: 6, candTimer: 0 };
  edge.rightSupport = { stepIndex: 6, stepY: 1.32, anchorStepIndex: 6, anchorY: 1.32, lockedUntilRelease: false, candIndex: 6, candTimer: 0 };
  let sawFall = false;
  for (let i = 0; i < 60; i++) {
    stepGymCharacter(edge, right, 1 / 60);
    evaluateGymPose(edge, pose);
    applyPerFootStepIK(edge, pose, 1 / 60);
    if (!edge.grounded && edge.y < 1.3) {
      sawFall = true;
      assert.equal(edge.leftSupport.stepIndex, 0, 'falling off stair edge must clear leftSupport immediately');
      assert.equal(edge.rightSupport.stepIndex, 0, 'falling off stair edge must clear rightSupport immediately');
      assert.equal(edge.stairPelvisShiftY, 0, 'falling off stair edge must zero stairPelvisShiftY');
    }
  }
  assert.equal(sawFall, true, 'walking past step 6 side edge must drop with real gravity');
  assert.equal(edge.y, 0, 'edge drop must land cleanly on floor y=0');
  assert.equal(edge.leftStepIndex, 0);
  assert.equal(edge.rightStepIndex, 0);

  // 4. Stale 6/6 injected on flat floor in IDLE must be purged immediately on next frame
  const stale = createInitialGymCharacter();
  stale.x = 0;
  stale.z = 2.0;
  stale.y = 0;
  stale.groundY = 0;
  stale.grounded = true;
  stale.state = 'IDLE';
  stale.leftSupport = { stepIndex: 6, stepY: 1.32, anchorStepIndex: 6, anchorY: 1.32, lockedUntilRelease: true, candIndex: 6, candTimer: 0 };
  stale.rightSupport = { stepIndex: 6, stepY: 1.32, anchorStepIndex: 6, anchorY: 1.32, lockedUntilRelease: true, candIndex: 6, candTimer: 0 };
  stale.stairPelvisShiftY = 0.36;
  evaluateGymPose(stale, pose);
  applyPerFootStepIK(stale, pose, 1 / 60);
  assert.equal(stale.leftStepIndex, 0, 'stale 6/6 on floor must reset leftStepIndex to 0');
  assert.equal(stale.rightStepIndex, 0, 'stale 6/6 on floor must reset rightStepIndex to 0');
  assert.equal(stale.stairPelvisShiftY, 0, 'stale stairPelvisShiftY on floor must reset to 0');

  // 5. Out-of-bounds XZ foot hanging outside Step 1 drops its StepAnchor to Floor (0m) instead of floating!
  const oob = createInitialGymCharacter();
  oob.x = 5.42; // left foot overhanging outside minX=5.5, right foot still inside Step 1
  oob.z = -1.08;
  oob.y = 0.22;
  oob.groundY = 0.22;
  oob.grounded = true;
  oob.state = 'IDLE';
  oob.yaw = Math.PI;
  oob.leftSupport = { stepIndex: 1, stepY: 0.22, anchorStepIndex: 1, anchorY: 0.22, lockedUntilRelease: true, candIndex: 1, candTimer: 0 };
  oob.rightSupport = { stepIndex: 1, stepY: 0.22, anchorStepIndex: 1, anchorY: 0.22, lockedUntilRelease: false, candIndex: 1, candTimer: 0 };
  evaluateGymPose(oob, pose);
  applyPerFootStepIK(oob, pose, 1 / 60, undefined, { lx: 5.32, lz: -1.08, rx: 5.56, rz: -1.08 });
  assert.equal(oob.leftSupport.anchorStepIndex, 0, 'out-of-bounds left foot must release anchor to Floor (0)');
  assert.equal(oob.leftSupport.anchorY, 0);
  assert.equal(oob.rightSupport.anchorStepIndex, 1, 'in-bounds right foot must retain Step 1 anchor');
  assert.equal(oob.rightSupport.anchorY, 0.22);
});

test('KICK runs 5-hit open-hip cross-body sweep combo (ROUND_L -> ROUND_R -> ROUND_L -> SPIN_R -> SPIN_L) with bent knee, pointed instep, mirror symmetry, yaw wrap, and realistic bag reach', () => {
  assert.deepEqual(KICK_COMBO_SEQUENCE, [
    'KICK_ROUND_L',
    'KICK_ROUND_R',
    'KICK_ROUND_L',
    'KICK_SPIN_R',
    'KICK_SPIN_L',
  ]);
  assert.ok(
    KICK_COMBO_WINDOW >= 0.45 && KICK_COMBO_WINDOW <= 0.65,
    `KICK_COMBO_WINDOW should be ~0.45–0.65s, got ${KICK_COMBO_WINDOW}`
  );

  const sim = createInitialGymCharacter();
  const pose = createZeroGymPose();
  const supportSoleY = (p: ReturnType<typeof createZeroGymPose>, side: 'LEFT' | 'RIGHT'): number => {
    const hipX = side === 'LEFT' ? p.leftHipX : p.rightHipX;
    const kneeX = side === 'LEFT' ? p.leftKneeX : p.rightKneeX;
    const footX = side === 'LEFT' ? p.leftFootX : p.rightFootX;
    const a1 = p.hipsPitch + hipX;
    const a2 = a1 + kneeX;
    const a3 = a2 + footX;
    const drop = 0.02 + 0.44 * Math.cos(a1) + 0.42 * Math.cos(a2) + 0.060 * Math.cos(a3);
    return 0.94 + p.hipsY - drop;
  };

  const seenMoves: string[] = [];
  const spinPeaks: Record<string, number> = {};

  for (let idx = 0; idx < KICK_COMBO_SEQUENCE.length; idx++) {
    const expected: (typeof KICK_COMBO_SEQUENCE)[number] = KICK_COMBO_SEQUENCE[idx];
    const isLeftKick: boolean = expected === 'KICK_ROUND_L' || expected === 'KICK_SPIN_L';
    const supportSide: 'LEFT' | 'RIGHT' = isLeftKick ? 'RIGHT' : 'LEFT';

    assert.equal(requestGymAttack(sim, 'KICK'), true, `request KICK #${idx + 1}`);
    assert.equal(sim.state, 'KICK');
    assert.equal(sim.kickMove, expected);
    seenMoves.push(sim.kickMove);

    let maxAbsYaw = 0;
    let hitAbsYaw = 0;
    let maxHipOpen = 0;
    let maxChamberKnee = 0;
    let hitKneeFlex = 0;
    let hitFootInstep = 0;
    let sawGuard = false;
    let sawHoldPhase = false;
    let hitCrossYawSign = 0;
    const startX = sim.x;
    const startZ = sim.z;
    let guard = 0;
    while (sim.punchTimer > 0 && guard++ < 80) {
      stepGymCharacter(sim, idleInput, 0.016);
      evaluateGymPose(sim, pose);
      if (sim.attackPhase === 'hold') sawHoldPhase = true;
      const kickHipZ = isLeftKick ? pose.leftHipZ : pose.rightHipZ;
      const kickKneeX = isLeftKick ? pose.leftKneeX : pose.rightKneeX;
      const kickFootX = isLeftKick ? pose.leftFootX : pose.rightFootX;
      const kickHipY = isLeftKick ? pose.leftHipY : pose.rightHipY;
      maxHipOpen = Math.max(maxHipOpen, isLeftKick ? kickHipZ : -kickHipZ);
      maxChamberKnee = Math.max(maxChamberKnee, kickKneeX);

      if (sim.punchHitEvent) {
        hitAbsYaw = Math.abs(pose.hipsYaw);
        hitKneeFlex = kickKneeX;
        hitFootInstep = kickFootX;
        hitCrossYawSign = Math.sign(kickHipY); // LEFT kick sweeps -Y, RIGHT kick sweeps +Y
      }
      const sY = supportSoleY(pose, supportSide);
      assert.ok(
        sY >= -0.01 && sY <= 0.02,
        `${expected} standing ${supportSide} sole must stay grounded, got ${sY.toFixed(4)}m`
      );
      maxAbsYaw = Math.max(maxAbsYaw, Math.abs(pose.hipsYaw));
      // Lead/guard arm stays tucked (never T-pose)
      if (pose.leftElbowX < -1.5 || pose.rightElbowX < -1.5) {
        sawGuard = true;
      }
    }
    const forwardDrive = Math.hypot(sim.x - startX, sim.z - startZ);
    const isSpinMove = expected === 'KICK_SPIN_R' || expected === 'KICK_SPIN_L';
    assert.ok(
      forwardDrive >= (isSpinMove ? 0.12 : 0.05),
      `${expected} must transfer body mass forward into strike, got ${forwardDrive.toFixed(3)}m`
    );
    assert.equal(sawHoldPhase, true, `${expected} must include brief impact micro-hold phase`);
    assert.ok(
      maxHipOpen >= 0.48 && maxHipOpen <= 0.70,
      `${expected} thigh abduction must stay natural (~30°–40°, no split/"V"), got ${maxHipOpen.toFixed(2)} rad`
    );
    assert.ok(maxChamberKnee > 1.2, `${expected} must chamber with bent knee (>1.2 rad), got ${maxChamberKnee.toFixed(2)}`);
    assert.ok(
      hitKneeFlex >= 0.05 && hitKneeFlex <= 0.25 && maxChamberKnee - hitKneeFlex > 1.15,
      `${expected} must snap knee forcefully into near-full extension at impact (chamber=${maxChamberKnee.toFixed(2)}, hit=${hitKneeFlex.toFixed(2)})`
    );
    assert.ok(hitFootInstep > 0.45, `${expected} must point instep/toes along sweep arc (got ${hitFootInstep.toFixed(2)})`);
    assert.equal(hitCrossYawSign, isLeftKick ? -1 : 1, `${expected} must rotate hip inward across midline at impact`);
    assert.equal(sawGuard, true, `${expected} must hold defensive guard arm (non-T-pose)`);
    assert.ok(
      sim.kickComboWindow >= 0.45 && sim.kickComboWindow <= 0.65,
      `${expected} must open ~0.45–0.65s chaining window (got ${sim.kickComboWindow.toFixed(3)})`
    );
    if (isSpinMove) {
      spinPeaks[expected] = maxAbsYaw;
      assert.ok(
        hitAbsYaw > 5.0 && hitAbsYaw < 6.2,
        `${expected} must spin through roundhouse sweep facing at impact peak, got ${hitAbsYaw.toFixed(2)} rad`
      );
    }
  }

  // Verify stronger dummy recoil on spin kicks than normal punches
  const dPunch = createInitialDummy();
  const dSpin = createInitialDummy();
  triggerDummyHit(dPunch, dPunch.x, dPunch.z + 1.2, 1.0);
  triggerDummyHit(dSpin, dSpin.x, dSpin.z + 1.2, 1.55);
  stepDummy(dPunch, 0.09);
  stepDummy(dSpin, 0.09);
  assert.ok(dSpin.angle > dPunch.angle + 0.1, `spin kick must recoil dummy harder (${dSpin.angle.toFixed(2)} vs ${dPunch.angle.toFixed(2)})`);

  assert.deepEqual(seenMoves, [...KICK_COMBO_SEQUENCE]);
  assert.ok(spinPeaks.KICK_SPIN_R > 5.8, `KICK_SPIN_R must execute full CW ~2pi spin, got ${spinPeaks.KICK_SPIN_R.toFixed(2)}`);
  assert.ok(spinPeaks.KICK_SPIN_L > 5.8, `KICK_SPIN_L must execute full CCW ~2pi spin, got ${spinPeaks.KICK_SPIN_L.toFixed(2)}`);

  // Exact mirror symmetry + ~60%-75% spine/chest coupling + head compensation between ROUND_L and ROUND_R
  const simL = createInitialGymCharacter();
  const simR = createInitialGymCharacter();
  const pL = createZeroGymPose();
  const pR = createZeroGymPose();
  requestGymAttack(simL, 'KICK', undefined, 'KICK_ROUND_L');
  requestGymAttack(simR, 'KICK', undefined, 'KICK_ROUND_R');
  for (let i = 0; i < 16; i++) {
    stepGymCharacter(simL, idleInput, 0.016);
    stepGymCharacter(simR, idleInput, 0.016);
  }
  evaluateGymPose(simL, pL);
  evaluateGymPose(simR, pR);
  const torsoRatioL = (pL.spineYaw + pL.chestYaw) / pL.hipsYaw;
  const torsoRatioR = (pR.spineYaw + pR.chestYaw) / pR.hipsYaw;
  assert.ok(
    torsoRatioL >= 0.60 && torsoRatioL <= 0.75 && torsoRatioR >= 0.60 && torsoRatioR <= 0.75,
    `spine+chest must couple to ~60%-75% of hipsYaw, got L=${torsoRatioL.toFixed(2)} R=${torsoRatioR.toFixed(2)}`
  );
  assert.equal(Math.sign(pL.headYaw), -Math.sign(pL.hipsYaw), 'headYaw must counter-rotate toward front/target');
  assert.equal(Math.sign(pR.headYaw), -Math.sign(pR.hipsYaw), 'headYaw must counter-rotate toward front/target');
  assert.ok(Math.abs(pL.hipsYaw + pR.hipsYaw) < 1e-5, 'ROUND_L and ROUND_R hipsYaw must mirror exactly');
  assert.ok(Math.abs(pL.leftHipZ + pR.rightHipZ) < 1e-5, 'ROUND_L and ROUND_R abduction must mirror exactly');
  assert.ok(Math.abs(pL.leftHipY + pR.rightHipY) < 1e-5, 'ROUND_L and ROUND_R hipY sweep must mirror exactly');
  assert.ok(Math.abs(pL.leftFootZ + pR.rightFootZ) < 1e-5, 'ROUND_L and ROUND_R ankle roll must mirror exactly');

  // Expired window resets cleanly to KICK_ROUND_L
  for (let i = 0; i < 60; i++) stepGymCharacter(sim, idleInput, 0.016);
  assert.equal(sim.kickComboWindow, 0);
  assert.equal(sim.state, 'IDLE');
  assert.equal(requestGymAttack(sim, 'KICK'), true);
  assert.equal(sim.kickMove, 'KICK_ROUND_L');
  for (let i = 0; i < 80; i++) stepGymCharacter(sim, idleInput, 0.016);

  // Mid-strike queued tap chains cleanly into KICK_ROUND_R
  assert.equal(requestGymAttack(sim, 'KICK'), true);
  assert.equal(sim.kickMove, 'KICK_ROUND_L');
  for (let i = 0; i < 14; i++) stepGymCharacter(sim, idleInput, 0.016);
  assert.equal(requestGymAttack(sim, 'KICK'), true, 'tap during active kick queues next hit');
  for (let i = 0; i < 20; i++) stepGymCharacter(sim, idleInput, 0.016);
  assert.equal(sim.kickMove, 'KICK_ROUND_R', 'queued tap must auto-chain into KICK_ROUND_R');
  for (let i = 0; i < 80; i++) stepGymCharacter(sim, idleInput, 0.016);

  // Direct spin-kick toggle alternates KICK_SPIN_R <-> KICK_SPIN_L and explicit side overrides
  const spinSim = createInitialGymCharacter();
  assert.equal(requestSpinKick(spinSim), true);
  assert.equal(spinSim.kickMove, 'KICK_SPIN_R');
  // Test dampGymPose shortest-arc wrap after spin (no backward unwind > pi!)
  const curSpin = createZeroGymPose();
  const targetIdle = createZeroGymPose();
  curSpin.hipsYaw = -Math.PI * 1.9;
  targetIdle.hipsYaw = 0;
  dampGymPose(curSpin, targetIdle, 1 / 60, false, false);
  assert.ok(
    Math.abs(curSpin.hipsYaw) < 0.5,
    `dampGymPose must wrap spin hipsYaw via shortest arc, got ${curSpin.hipsYaw.toFixed(3)}`
  );

  for (let i = 0; i < 80; i++) stepGymCharacter(spinSim, idleInput, 0.016);
  assert.equal(requestSpinKick(spinSim), true);
  assert.equal(spinSim.kickMove, 'KICK_SPIN_L');
  for (let i = 0; i < 80; i++) stepGymCharacter(spinSim, idleInput, 0.016);
  assert.equal(requestSpinKick(spinSim, 'R'), true);
  assert.equal(spinSim.kickMove, 'KICK_SPIN_R');

  // Punching bag reach & frontal cone checks (spin kicks > punch reach, no rear/long-range hits)
  assert.ok(
    KICK_BAG_REACH.KICK_SPIN_R > PUNCH_BAG_REACH.CROSS &&
      KICK_BAG_REACH.KICK_SPIN_L > PUNCH_BAG_REACH.CROSS,
    'Spin kicks must have slightly longer reach than punches'
  );
  const dummy = createInitialDummy();
  const hitter = createInitialGymCharacter();
  hitter.attackMode = 'KICK';
  hitter.kickMove = 'KICK_SPIN_R';
  hitter.x = dummy.x;
  hitter.yaw = Math.PI; // facing -Z toward dummy at z = dummy.z
  hitter.z = dummy.z + GYM_PROPS.dummy.bagRadius + 0.25 + 1.08;
  assert.equal(computeDummyHitCheck(hitter, dummy).hit, true, 'spin kick hits bag inside reach & frontal cone');

  // Too far away misses
  hitter.z = dummy.z + 3.0;
  assert.equal(computeDummyHitCheck(hitter, dummy).hit, false, 'kick out of reach must miss');

  // Facing away (from behind) misses even up close
  hitter.z = dummy.z + GYM_PROPS.dummy.bagRadius + 0.7;
  hitter.yaw = 0; // facing +Z away from dummy
  assert.equal(computeDummyHitCheck(hitter, dummy).hit, false, 'kick facing away must NOT hit bag');
});

test('CROUCH_IDLE, 4-way crouch walk, CROUCH_EXIT, ceiling block, baseball SLIDE, and SLIDE_EXIT maintain realistic biomechanics and cooldown', () => {
  const dt = 1 / 60;
  const sim = createInitialGymCharacter();
  sim.z = 8.0;
  const pose = createZeroGymPose();

  // 1. IDLE -> CROUCH_IDLE (52-58% standing height, staggered open base, asymmetric knees, rear metatarsal)
  stepGymCharacter(sim, { ...idleInput, crouchHeld: true, crouchJustPressed: true }, dt);
  for (let i = 0; i < 30; i++) {
    stepGymCharacter(sim, { ...idleInput, crouchHeld: true }, dt);
  }
  assert.equal(sim.state, 'CROUCH_IDLE');
  assert.equal(sim.crouching, true);
  assert.equal(sim.colliderHeight, GYM_PHYSICS.crouchHeight);
  evaluateGymPose(sim, pose);
  const hipsWorldY = 0.94 + pose.hipsY;
  assert.ok(
    hipsWorldY >= 0.39 && hipsWorldY <= 0.46,
    `CROUCH_IDLE 3-point crouch hips.y should sit low (~0.42m), got ${hipsWorldY.toFixed(3)}`
  );
  assert.ok(pose.hipsZ < -0.03, `CROUCH_IDLE must shift pelvis slightly backward, got hipsZ=${pose.hipsZ.toFixed(3)}`);
  assert.ok(
    pose.leftHipZ >= 0.19 && pose.rightHipZ <= -0.19,
    `CROUCH_IDLE must keep shoulder-width open feet, got Lz=${pose.leftHipZ.toFixed(2)} Rz=${pose.rightHipZ.toFixed(2)}`
  );
  const lKneeDeg = (pose.leftKneeX * 180) / Math.PI;
  const rKneeDeg = (pose.rightKneeX * 180) / Math.PI;
  assert.ok(
    lKneeDeg >= 112 && lKneeDeg <= 136 && rKneeDeg >= 122 && rKneeDeg <= 145 && rKneeDeg > lKneeDeg + 4,
    `CROUCH_IDLE knees must be deep and asymmetric (rear lower), got L=${lKneeDeg.toFixed(1)}° R=${rKneeDeg.toFixed(1)}°`
  );
  assert.ok(pose.rightToeX < -0.4, `CROUCH_IDLE rear foot must dorsiflex on metatarsal, got rightToeX=${pose.rightToeX.toFixed(2)}`);
  const torsoDeg = ((pose.hipsPitch + pose.spinePitch + pose.chestPitch) * 180) / Math.PI;
  assert.ok(torsoDeg >= 55 && torsoDeg <= 70, `CROUCH_IDLE 3-point torso lean should be ~55–70°, got ${torsoDeg.toFixed(1)}°`);
  assert.ok(pose.leftShoulderZ >= 0.18 && pose.rightShoulderZ <= -0.22, 'CROUCH_IDLE shoulders stay abducted without chest bunching');
  assert.ok(pose.leftShoulderY >= 0 && pose.rightShoulderY <= 0, 'CROUCH_IDLE forearms must not rotate inward toward chest');
  assert.equal(pose.leftHandX, 0, 'CROUCH_IDLE left balance wrist stays aligned');
  assert.ok(pose.rightHandX < -0.1 && pose.rightHandX > -0.45, `CROUCH_IDLE right support wrist angles onto surface, got ${pose.rightHandX.toFixed(3)}`);

  // 1b. Camera yaw is completely decoupled from mannequin yaw in CROUCH_IDLE (free 360° orbit to inspect face)
  const initialCrouchYaw = sim.yaw;
  for (const testCamYaw of [Math.PI * 0.5, Math.PI, -Math.PI * 0.5, 0]) {
    for (let i = 0; i < 12; i++) {
      stepGymCharacter(sim, { ...idleInput, crouchHeld: true, cameraYaw: testCamYaw }, dt);
    }
    assert.ok(
      Math.abs(Math.atan2(Math.sin(sim.yaw - initialCrouchYaw), Math.cos(sim.yaw - initialCrouchYaw))) < 0.001,
      `CROUCH_IDLE must keep yaw decoupled from cameraYaw=${testCamYaw.toFixed(2)}, got ${sim.yaw.toFixed(3)}`
    );
  }

  // 2. 4-way directional crouch blend space (FWD, BWD, STRAFE_L, STRAFE_R) with <=0.02m bob & alternating L/R strafe
  for (const [label, mx, my] of [
    ['CROUCH_WALK_FWD', 0, 1],
    ['CROUCH_WALK_BWD', 0, -1],
    ['CROUCH_STRAFE_L', -1, 0],
    ['CROUCH_STRAFE_R', 1, 0],
  ] as const) {
    const dSim = createInitialGymCharacter();
    dSim.z = 8.0;
    stepGymCharacter(dSim, { ...idleInput, crouchHeld: true, crouchJustPressed: true }, dt);
    let minY = Infinity;
    let maxY = -Infinity;
    let minHipsX = Infinity;
    let maxHipsX = -Infinity;
    let minLeadAbd = Infinity;
    let maxLeadAbd = -Infinity;
    let minLKnee = Infinity;
    let maxLKnee = -Infinity;
    let minRKnee = Infinity;
    let maxRKnee = -Infinity;
    let sawCounterRoll = false;
    const stepSides: Array<'L' | 'R'> = [];
    for (let i = 0; i < 65; i++) {
      stepGymCharacter(dSim, { ...idleInput, moveX: mx, moveY: my, crouchHeld: true }, dt);
      evaluateGymPose(dSim, pose);
      if (i >= 18) {
        minY = Math.min(minY, pose.hipsY);
        maxY = Math.max(maxY, pose.hipsY);
        minHipsX = Math.min(minHipsX, pose.hipsX);
        maxHipsX = Math.max(maxHipsX, pose.hipsX);
        minLKnee = Math.min(minLKnee, pose.leftKneeX);
        maxLKnee = Math.max(maxLKnee, pose.leftKneeX);
        minRKnee = Math.min(minRKnee, pose.rightKneeX);
        maxRKnee = Math.max(maxRKnee, pose.rightKneeX);
        if (stepSides[stepSides.length - 1] !== dSim.crouchStepSide) {
          stepSides.push(dSim.crouchStepSide);
        }
        if (label === 'CROUCH_STRAFE_L') {
          const latOpen = Math.abs(pose.leftHipZ) + Math.abs(pose.leftHipY);
          minLeadAbd = Math.min(minLeadAbd, latOpen);
          maxLeadAbd = Math.max(maxLeadAbd, latOpen);
          if (Math.abs(pose.hipsRoll) > 0.01 && Math.sign(pose.spineRoll) === -Math.sign(pose.hipsRoll)) {
            sawCounterRoll = true;
          }
        } else if (label === 'CROUCH_STRAFE_R') {
          const latOpen = Math.abs(pose.rightHipZ) + Math.abs(pose.rightHipY);
          minLeadAbd = Math.min(minLeadAbd, latOpen);
          maxLeadAbd = Math.max(maxLeadAbd, latOpen);
          if (Math.abs(pose.hipsRoll) > 0.01 && Math.sign(pose.spineRoll) === -Math.sign(pose.hipsRoll)) {
            sawCounterRoll = true;
          }
        }
      }
      assert.ok(
        dSim.horizontalSpeed <= GYM_PHYSICS.crouchSpeed + 0.05,
        `${label} speed must not exceed crouchSpeed`
      );
    }
    assert.equal(dSim.state, 'CROUCH_WALK', `${label} should be in CROUCH_WALK`);
    assert.equal(dSim.crouchDirLabel, label, `expected sub-state ${label}, got ${dSim.crouchDirLabel}`);
    assert.ok(
      maxY - minY <= 0.02,
      `${label} vertical bob must stay <= 0.02m, got ${(maxY - minY).toFixed(4)}m`
    );
    if (label === 'CROUCH_STRAFE_L' || label === 'CROUCH_STRAFE_R') {
      assert.ok(
        stepSides.length >= 3,
        `${label} must alternate L/R steps across cycle, got ${stepSides.join('->')}`
      );
      assert.ok(
        stepSides.includes('L') && stepSides.includes('R'),
        `${label} must alternate both L and R steps`
      );
      assert.ok(
        maxLeadAbd - minLeadAbd >= 0.18,
        `${label} must actively step and open lead leg laterally (range=${(maxLeadAbd - minLeadAbd).toFixed(3)})`
      );
      assert.ok(
        maxHipsX - minHipsX >= 0.1 && maxHipsX - minHipsX <= 0.19,
        `${label} must transfer hipsX ±0.05-0.09m across stride (range=${(maxHipsX - minHipsX).toFixed(3)})`
      );
      assert.ok(
        maxLKnee - minLKnee >= 0.18 && maxRKnee - minRKnee >= 0.18,
        `${label} must show lively knee flexion/extension on both legs (L=${(maxLKnee - minLKnee).toFixed(2)}, R=${(maxRKnee - minRKnee).toFixed(2)})`
      );
      assert.equal(sawCounterRoll, true, `${label} must counter-roll spine/chest against hipsRoll`);
    } else {
      assert.ok(
        pose.leftHipZ >= 0.17 && pose.rightHipZ <= -0.17,
        `${label} must maintain open shoulder-width stance`
      );
    }
  }

  // 3. Overhead ceiling blocks standing up until clearance opens; release triggers leg-first CROUCH_EXIT
  const lowCeiling: readonly OverheadBox[] = [
    {
      id: 'low_beam',
      minX: sim.x - 1.5,
      maxX: sim.x + 1.5,
      minY: 1.3,
      maxY: 2.2,
      minZ: sim.z - 1.5,
      maxZ: sim.z + 1.5,
    },
  ];
  assert.equal(hasOverheadClearance(sim, lowCeiling), false, 'low beam blocks standing');
  stepGymCharacter(sim, { ...idleInput, crouchHeld: false }, dt, lowCeiling);
  assert.equal(sim.crouching, true, 'must stay crouched under low beam');
  assert.equal(sim.crouchBlockedByCeiling, true);
  assert.equal(sim.colliderHeight, GYM_PHYSICS.crouchHeight);

  // Clear ceiling -> CROUCH_EXIT extends legs slightly before torso, then settles cleanly at IDLE
  stepGymCharacter(sim, { ...idleInput, crouchHeld: false }, dt, []);
  assert.equal(sim.state, 'CROUCH_EXIT');
  for (let i = 0; i < 6; i++) stepGymCharacter(sim, { ...idleInput, crouchHeld: false }, dt, []);
  evaluateGymPose(sim, pose);
  const midExitHipsRatio = Math.abs(pose.hipsY) / 0.42;
  const midExitTorsoRatio = (pose.hipsPitch + pose.spinePitch + pose.chestPitch) / 0.47;
  assert.ok(
    midExitHipsRatio < midExitTorsoRatio,
    `CROUCH_EXIT must extend legs before torso unfolds (hipsRem=${midExitHipsRatio.toFixed(2)} torsoRem=${midExitTorsoRatio.toFixed(2)})`
  );
  for (let i = 0; i < 25; i++) {
    stepGymCharacter(sim, { ...idleInput, crouchHeld: false }, dt, []);
  }
  assert.equal(sim.state, 'IDLE');
  assert.equal(sim.colliderHeight, GYM_PHYSICS.standingHeight);
  evaluateGymPose(sim, pose);
  assert.ok(pose.hipsY >= 0, `IDLE must have zero residual crouch drop, got ${pose.hipsY.toFixed(4)}`);

  // 4. SPRINT -> SLIDE (baseball figure-4) -> SLIDE_EXIT -> JOG/STAND & cooldown
  const slideSim = createInitialGymCharacter();
  slideSim.x = 0;
  slideSim.z = 10.0;
  for (let i = 0; i < 45; i++) {
    stepGymCharacter(slideSim, { ...idleInput, moveY: 1, sprint: true }, dt);
  }
  assert.equal(slideSim.state, 'SPRINT');

  stepGymCharacter(
    slideSim,
    { ...idleInput, moveY: 1, sprint: true, crouchHeld: false, crouchJustPressed: true },
    dt
  );
  assert.equal(slideSim.state, 'SLIDE');
  assert.equal(slideSim.colliderHeight, GYM_PHYSICS.slideHeight);
  const peakSlideSpeed = slideSim.horizontalSpeed;
  assert.ok(peakSlideSpeed >= GYM_PHYSICS.sprintSpeed * 0.98, 'SLIDE starts with sprint impulse');

  for (let i = 0; i < 18; i++) {
    stepGymCharacter(slideSim, { ...idleInput, moveY: 1, sprint: true }, dt);
  }
  assert.equal(slideSim.state, 'SLIDE');
  assert.ok(slideSim.horizontalSpeed < peakSlideSpeed, 'SLIDE friction decays speed');
  evaluateGymPose(slideSim, pose);
  assert.ok(pose.hipsY < -0.5, `SLIDE hips must sit very low, got ${pose.hipsY.toFixed(3)}`);
  const pelvisYawDeg = Math.abs((pose.hipsYaw * 180) / Math.PI);
  assert.ok(pelvisYawDeg >= 25 && pelvisYawDeg <= 40, `SLIDE pelvis yaw expected 25-40°, got ${pelvisYawDeg.toFixed(1)}°`);
  const slideReclineDeg = Math.abs(((pose.hipsPitch + pose.spinePitch + pose.chestPitch) * 180) / Math.PI);
  assert.ok(slideReclineDeg >= 30 && slideReclineDeg <= 42, `SLIDE torso recline expected 30-42°, got ${slideReclineDeg.toFixed(1)}°`);
  const leadKneeDeg = ((slideSim.slideLeadLeft ? pose.leftKneeX : pose.rightKneeX) * 180) / Math.PI;
  const trailKneeDeg = ((slideSim.slideLeadLeft ? pose.rightKneeX : pose.leftKneeX) * 180) / Math.PI;
  assert.ok(leadKneeDeg >= 8 && leadKneeDeg <= 18, `SLIDE lead knee micro-bend expected ~12°, got ${leadKneeDeg.toFixed(1)}°`);
  assert.ok(trailKneeDeg >= 88, `SLIDE trail leg must tuck in figure-4, got ${trailKneeDeg.toFixed(1)}°`);

  // Verify FK geometry & floor clearance for both lead legs (no V-sprawl, no flailing arm)
  const slideRig = buildUeMannequin();
  const savedLead = slideSim.slideLeadLeft;
  const tmpV = new THREE.Vector3();
  const tmpBox = new THREE.Box3();
  for (const leadLeft of [true, false]) {
    slideSim.slideLeadLeft = leadLeft;
    evaluateGymPose(slideSim, pose);
    applyUeMannequinPose(slideRig, pose);
    slideRig.root.updateMatrixWorld(true);

    const hipsPos = slideRig.hips.getWorldPosition(new THREE.Vector3());
    const leadFootObj = leadLeft ? slideRig.leftFoot : slideRig.rightFoot;
    const trailKneeObj = leadLeft ? slideRig.rightKnee : slideRig.leftKnee;
    const trailFootObj = leadLeft ? slideRig.rightFoot : slideRig.leftFoot;
    const supHandObj = leadLeft ? slideRig.rightHand : slideRig.leftHand;
    const oppHandObj = leadLeft ? slideRig.leftHand : slideRig.rightHand;

    const leadFootPos = leadFootObj.getWorldPosition(new THREE.Vector3());
    const trailKneePos = trailKneeObj.getWorldPosition(new THREE.Vector3());
    const supHandPos = supHandObj.getWorldPosition(new THREE.Vector3());
    const oppHandPos = oppHandObj.getWorldPosition(new THREE.Vector3());

    const leadFootMinY = tmpBox.setFromObject(leadFootObj).min.y;
    const trailFootMinY = tmpBox.setFromObject(trailFootObj).min.y;
    const supHandMinY = tmpBox.setFromObject(supHandObj).min.y;
    const tag = leadLeft ? 'lead=L' : 'lead=R';

    assert.ok(Math.abs(leadFootPos.x) <= 0.18, `SLIDE (${tag}) lead foot must track forward, got x=${leadFootPos.x.toFixed(2)}`);
    assert.ok(leadFootPos.z >= 0.75, `SLIDE (${tag}) lead foot must extend along +Z, got z=${leadFootPos.z.toFixed(2)}`);
    assert.ok(leadFootMinY >= 0, `SLIDE (${tag}) lead sole must clear ground, got minY=${leadFootMinY.toFixed(3)}`);

    assert.ok(Math.abs(trailKneePos.x) <= 0.42, `SLIDE (${tag}) trail knee must not sprawl in V, got x=${trailKneePos.x.toFixed(2)}`);
    assert.ok(trailKneePos.z >= 0.18, `SLIDE (${tag}) trail knee must fold forward in figure-4, got z=${trailKneePos.z.toFixed(2)}`);
    assert.ok(trailKneePos.y <= hipsPos.y + 0.05, `SLIDE (${tag}) trail knee must stay low, got y=${trailKneePos.y.toFixed(2)} vs hips=${hipsPos.y.toFixed(2)}`);
    assert.ok(trailFootMinY >= 0, `SLIDE (${tag}) trail foot must clear ground, got minY=${trailFootMinY.toFixed(3)}`);

    assert.ok(Math.abs(oppHandPos.x) <= 0.30, `SLIDE (${tag}) guard hand must stay tucked, got x=${oppHandPos.x.toFixed(2)}`);
    assert.ok(oppHandPos.y <= 0.80, `SLIDE (${tag}) guard hand must not flail high, got y=${oppHandPos.y.toFixed(2)}`);
    assert.ok(Math.abs(supHandPos.x) <= 0.45 && supHandPos.y <= 0.38, `SLIDE (${tag}) support hand must stay low beside hip, got ${supHandPos.x.toFixed(2)},${supHandPos.y.toFixed(2)}`);
    assert.ok(supHandMinY >= 0.05, `SLIDE (${tag}) support hand must clear ground, got minY=${supHandMinY.toFixed(3)}`);
    void tmpV;
  }
  slideSim.slideLeadLeft = savedLead;
  evaluateGymPose(slideSim, pose);


  // Slide finishes -> enters SLIDE_EXIT cleanly before restoring standing height
  let sawSlideExit = false;
  for (let i = 0; i < 40; i++) {
    stepGymCharacter(slideSim, { ...idleInput, moveY: 1, sprint: true }, dt);
    if (slideSim.state === 'SLIDE_EXIT') sawSlideExit = true;
  }
  assert.equal(sawSlideExit, true, 'must transition through SLIDE_EXIT');
  assert.equal(slideSim.slideTimer, 0);
  assert.equal(slideSim.slideExitTimer, 0);
  assert.equal(slideSim.colliderHeight, GYM_PHYSICS.standingHeight);

  // SLIDE_EXIT holding crouch lands in CROUCH_IDLE
  const slideCrouch = createInitialGymCharacter();
  slideCrouch.z = 10.0;
  for (let i = 0; i < 45; i++) {
    stepGymCharacter(slideCrouch, { ...idleInput, moveY: 1, sprint: true }, dt);
  }
  stepGymCharacter(
    slideCrouch,
    { ...idleInput, moveY: 1, sprint: true, crouchHeld: true, crouchJustPressed: true },
    dt
  );
  for (let i = 0; i < 60; i++) {
    stepGymCharacter(slideCrouch, { ...idleInput, moveY: 0, sprint: false, crouchHeld: true }, dt);
  }
  assert.equal(slideCrouch.crouching, true, 'holding crouch through SLIDE_EXIT must land in CROUCH_IDLE');
  assert.equal(slideCrouch.colliderHeight, GYM_PHYSICS.crouchHeight);
});

test('CROUCH_STRAFE_L and CROUCH_STRAFE_R alternate real stanceLeg (L->R->L->R / R->L->R->L) with planted support foot and full lateral stride', () => {
  const dt = 1 / 60;
  const vL = new THREE.Vector3();
  const vR = new THREE.Vector3();
  const bL = new THREE.Box3();
  const bR = new THREE.Box3();

  for (const [label, moveX] of [
    ['CROUCH_STRAFE_L', -1],
    ['CROUCH_STRAFE_R', 1],
  ] as const) {
    const sim = createInitialGymCharacter();
    sim.z = 8.0;
    const rig = buildUeMannequin();
    const target = createZeroGymPose();
    const cur = createZeroGymPose();

    stepGymCharacter(sim, { ...idleInput, crouchHeld: true, crouchJustPressed: true }, dt);
    for (let i = 0; i < 24; i++) {
      stepGymCharacter(sim, { ...idleInput, crouchHeld: true, moveX }, dt);
      evaluateGymPose(sim, target);
      dampGymPose(cur, target, dt, false, false, null, false, false, false, true);
    }

    let prevLX = 0;
    let prevRX = 0;
    let minLocL = Infinity;
    let maxLocL = -Infinity;
    let minLocR = Infinity;
    let maxLocR = -Infinity;
    let minSoleL = Infinity;
    let minSoleR = Infinity;
    let maxLiftL = 0;
    let maxLiftR = 0;
    let maxMidStanceSlipL = 0;
    let maxMidStanceSlipR = 0;
    let maxSwingSpeedL = 0;
    let maxSwingSpeedR = 0;
    let minFootSepX = Infinity;
    let minKneeSepX = Infinity;
    let minLeftHipZ = Infinity;
    let maxRightHipZ = -Infinity;
    let minLeftHipY = Infinity;
    let maxRightHipY = -Infinity;
    let minLeftToeX = Infinity;
    let maxRightToeX = -Infinity;
    let minHipsWorldY = Infinity;
    let maxHipsWorldY = -Infinity;
    const seq: Array<'L' | 'R'> = [];
    const vLK = new THREE.Vector3();
    const vRK = new THREE.Vector3();
    const qLF = new THREE.Quaternion();
    const qRF = new THREE.Quaternion();
    const fDir = new THREE.Vector3();

    for (let i = 0; i < 60; i++) {
      stepGymCharacter(sim, { ...idleInput, crouchHeld: true, moveX }, dt);
      evaluateGymPose(sim, target);
      dampGymPose(cur, target, dt, false, false, null, false, false, false, true);

      // Rig-local knee/foot lane separation & outward toe check (zero valgus pinch!)
      rig.root.position.set(0, 0, 0);
      rig.root.rotation.set(0, 0, 0);
      applyUeMannequinPose(rig, cur);
      rig.root.updateMatrixWorld(true);
      rig.leftKnee.getWorldPosition(vLK);
      rig.rightKnee.getWorldPosition(vRK);
      rig.leftFoot.getWorldPosition(vL);
      rig.rightFoot.getWorldPosition(vR);
      rig.leftFoot.getWorldQuaternion(qLF);
      rig.rightFoot.getWorldQuaternion(qRF);
      minKneeSepX = Math.min(minKneeSepX, vLK.x - vRK.x);
      minFootSepX = Math.min(minFootSepX, vL.x - vR.x);
      minLeftHipZ = Math.min(minLeftHipZ, cur.leftHipZ);
      maxRightHipZ = Math.max(maxRightHipZ, cur.rightHipZ);
      minLeftHipY = Math.min(minLeftHipY, cur.leftHipY);
      maxRightHipY = Math.max(maxRightHipY, cur.rightHipY);
      minLeftToeX = Math.min(minLeftToeX, fDir.set(0, 0, 1).applyQuaternion(qLF).x);
      maxRightToeX = Math.max(maxRightToeX, fDir.set(0, 0, 1).applyQuaternion(qRF).x);

      // World-space slip, stride span, and sole height check
      rig.root.position.set(sim.x, sim.y, sim.z);
      rig.root.rotation.set(0, sim.yaw, 0);
      rig.root.updateMatrixWorld(true);
      rig.leftFoot.getWorldPosition(vL);
      rig.rightFoot.getWorldPosition(vR);
      bL.setFromObject(rig.leftFoot);
      bR.setFromObject(rig.rightFoot);

      const locL = vL.x - sim.x;
      const locR = vR.x - sim.x;
      minLocL = Math.min(minLocL, locL);
      maxLocL = Math.max(maxLocL, locL);
      minLocR = Math.min(minLocR, locR);
      maxLocR = Math.max(maxLocR, locR);
      minSoleL = Math.min(minSoleL, bL.min.y);
      minSoleR = Math.min(minSoleR, bR.min.y);
      maxLiftL = Math.max(maxLiftL, bL.min.y);
      maxLiftR = Math.max(maxLiftR, bR.min.y);
      minHipsWorldY = Math.min(minHipsWorldY, 0.94 + cur.hipsY);
      maxHipsWorldY = Math.max(maxHipsWorldY, 0.94 + cur.hipsY);

      if (seq[seq.length - 1] !== sim.crouchStepSide) {
        seq.push(sim.crouchStepSide);
      }

      if (i > 0) {
        const dLw = Math.abs(vL.x - prevLX);
        const dRw = Math.abs(vR.x - prevRX);
        const pNorm = ((sim.gaitPhase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
        const u = pNorm / (Math.PI * 2);
        const bt = u < 0.5 ? u * 2 : (u - 0.5) * 2;
        if (bt > 0.25 && bt < 0.75) {
          if (sim.crouchStepSide === 'L') {
            maxSwingSpeedL = Math.max(maxSwingSpeedL, dLw);
            maxMidStanceSlipR = Math.max(maxMidStanceSlipR, dRw);
          } else {
            maxSwingSpeedR = Math.max(maxSwingSpeedR, dRw);
            maxMidStanceSlipL = Math.max(maxMidStanceSlipL, dLw);
          }
        }
      }
      prevLX = vL.x;
      prevRX = vR.x;
    }

    const spanL = maxLocL - minLocL;
    const spanR = maxLocR - minLocR;
    assert.ok(spanL >= 0.16 && spanR >= 0.16, `${label} both feet must travel full lateral stride (L=${spanL.toFixed(3)}, R=${spanR.toFixed(3)})`);
    assert.ok(Math.abs(spanL - spanR) <= 0.03, `${label} L/R stride spans must stay balanced (L=${spanL.toFixed(3)}, R=${spanR.toFixed(3)})`);
    assert.ok(maxMidStanceSlipL <= 0.015 && maxMidStanceSlipR <= 0.015, `${label} planted stance foot must hold world ground (slip L=${maxMidStanceSlipL.toFixed(4)}, R=${maxMidStanceSlipR.toFixed(4)})`);
    assert.ok(maxSwingSpeedL >= 0.03 && maxSwingSpeedR >= 0.03, `${label} both swinging feet must advance faster than root (L=${maxSwingSpeedL.toFixed(4)}, R=${maxSwingSpeedR.toFixed(4)})`);
    assert.ok(maxLiftL >= 0.06 && maxLiftR >= 0.06, `${label} both feet must clear ground during swing (L=${maxLiftL.toFixed(3)}, R=${maxLiftR.toFixed(3)})`);
    assert.ok(minSoleL >= -0.002 && minSoleR >= -0.002, `${label} soles must never sink below floor (L=${minSoleL.toFixed(3)}, R=${minSoleR.toFixed(3)})`);
    assert.ok(minKneeSepX >= 0.24, `${label} knees must stay separated (no pinch/valgus), got minKneeSepX=${minKneeSepX.toFixed(3)}`);
    assert.ok(minFootSepX >= 0.24, `${label} feet must stay separated in their own lanes, got minFootSepX=${minFootSepX.toFixed(3)}`);
    assert.ok(minLeftHipZ > 0 && maxRightHipZ < 0, `${label} hips must abduct outward (L>=${minLeftHipZ.toFixed(3)}, R<=${maxRightHipZ.toFixed(3)})`);
    assert.ok(minLeftHipY >= 0 && maxRightHipY <= 0, `${label} hips must NOT turn inward (LhipY>=${minLeftHipY.toFixed(3)}, RhipY<=${maxRightHipY.toFixed(3)})`);
    assert.ok(minLeftToeX >= -0.02 && maxRightToeX <= 0.02, `${label} toes must NOT point inward (L=${minLeftToeX.toFixed(3)}, R=${maxRightToeX.toFixed(3)})`);
    assert.ok(minHipsWorldY >= 0.5 && maxHipsWorldY <= 0.6, `${label} hips.y must stay crouched (got [${minHipsWorldY.toFixed(3)}, ${maxHipsWorldY.toFixed(3)}])`);
    assert.ok(seq.length >= 3 && seq.includes('L') && seq.includes('R'), `${label} must alternate steps, got ${seq.join('->')}`);
    assert.equal(sim.crouchDirLabel, label);
    rig.dispose();
  }
});

test('Fall height system triggers LAND_SOFT_ABSORB, LAND_HEAVY_DAMAGE (damage + stun locks), and FALL_DEATH prone DEAD pose without bounce or floor sink', () => {
  const dt = 1 / 60;
  const pose = createZeroGymPose();

  // 1. Threshold classification
  assert.deepEqual(computeFallOutcome(1.4, 7.5), { severity: 'NONE', damage: 0 });
  assert.equal(computeFallOutcome(2.6, 10.7).severity, 'HARD');
  const staggerOut = computeFallOutcome(4.6, 14.2);
  assert.equal(staggerOut.severity, 'STAGGER');
  assert.ok(staggerOut.damage >= FALL_CONFIG.staggerMinDamage && staggerOut.damage <= FALL_CONFIG.staggerMaxDamage);
  assert.equal(computeFallOutcome(8.4, 19.2).severity, 'DEAD');

  const rig = buildUeMannequin();
  const fullBox = new THREE.Box3();
  const footBoxL = new THREE.Box3();
  const footBoxR = new THREE.Box3();

  // 2. Walking off the 2.4m platform -> LAND_ABSORB (0 HP, light progressive cushion, no action lock, zero sink)
  const hardSim = createInitialGymCharacter();
  hardSim.x = GYM_PROPS.platform.x;
  hardSim.z = GYM_PROPS.platform.maxZ - 0.15;
  hardSim.y = GYM_PROPS.platform.height;
  hardSim.groundY = GYM_PROPS.platform.height;
  hardSim.grounded = true;
  let sawHard = false;
  let minHardHipsY = 0;
  let maxHardKnee = 0;
  let minHardFootY = Infinity;
  let hardImpactHipsY = 0;
  for (let i = 0; i < 120; i++) {
    stepGymCharacter(hardSim, { ...idleInput, moveY: -1, sprint: false }, dt);
    if (hardSim.state === 'LAND_ABSORB') {
      evaluateGymPose(hardSim, pose);
      applyPerFootStepIK(hardSim, pose, dt);
      if (!sawHard) {
        sawHard = true;
        hardImpactHipsY = pose.hipsY;
        assert.equal(hardSim.landActionLocked, false, 'LAND_ABSORB (0 HP) must not lock actions');
      }
      minHardHipsY = Math.min(minHardHipsY, pose.hipsY);
      maxHardKnee = Math.max(maxHardKnee, pose.leftKneeX, pose.rightKneeX);
      applyUeMannequinPose(rig, pose);
      rig.root.position.set(0, 0, 0);
      rig.root.updateMatrixWorld(true);
      footBoxL.setFromObject(rig.leftFoot);
      footBoxR.setFromObject(rig.rightFoot);
      minHardFootY = Math.min(minHardFootY, footBoxL.min.y, footBoxR.min.y);
    }
  }
  assert.equal(sawHard, true, 'walking off 2.4m platform must trigger LAND_ABSORB');
  assert.equal(hardSim.hp, hardSim.maxHp, 'LAND_ABSORB must deal 0 HP damage');
  assert.ok(hardImpactHipsY <= -0.005, `LAND_ABSORB must compress immediately on impact, got ${hardImpactHipsY.toFixed(3)}`);
  assert.ok(minHardHipsY <= -0.045 && maxHardKnee >= 0.78, `LAND_ABSORB must cushion knees/hips, got hipsY=${minHardHipsY.toFixed(3)}, knee=${maxHardKnee.toFixed(2)}`);
  assert.ok(minHardFootY >= -0.002, `LAND_ABSORB feet must stay flush on floor without sinking, got ${minHardFootY.toFixed(3)}`);
  assert.equal(hardSim.dead, false);
  assert.equal(hardSim.hardLandTimer, 0, 'LAND_ABSORB must recover cleanly');

  // 3. Jumping off the 2.4m platform (~3.8m apex) -> LAND_HEAVY_DAMAGE applies progressive HP damage & locks actions
  const stagSim = createInitialGymCharacter();
  stagSim.x = GYM_PROPS.platform.x;
  stagSim.z = GYM_PROPS.platform.maxZ - 0.25;
  stagSim.y = GYM_PROPS.platform.height;
  stagSim.groundY = GYM_PROPS.platform.height;
  stagSim.grounded = true;
  stepGymCharacter(stagSim, { ...idleInput, moveY: -1, jumpHeld: true, jumpJustPressed: true }, dt);
  let sawStagger = false;
  let blockedAttackDuringStagger = false;
  let stagImpactHipsY = 0;
  let minStagHipsY = 0;
  let maxStagKnee = 0;
  let minStagFootY = Infinity;
  for (let i = 0; i < 140; i++) {
    stepGymCharacter(stagSim, { ...idleInput, moveY: -1, jumpHeld: stagSim.vy > 0 }, dt);
    if (stagSim.state === 'LAND_HEAVY_DAMAGE') {
      evaluateGymPose(stagSim, pose);
      applyPerFootStepIK(stagSim, pose, dt);
      if (!sawStagger) {
        sawStagger = true;
        stagImpactHipsY = pose.hipsY;
        assert.equal(requestGymAttack(stagSim, 'PUNCH'), false, 'PUNCH must be locked during LAND_HEAVY_DAMAGE');
        assert.equal(requestGymAttack(stagSim, 'KICK'), false, 'KICK must be locked during LAND_HEAVY_DAMAGE');
        blockedAttackDuringStagger = true;
      }
      minStagHipsY = Math.min(minStagHipsY, pose.hipsY);
      maxStagKnee = Math.max(maxStagKnee, pose.leftKneeX, pose.rightKneeX);
      applyUeMannequinPose(rig, pose);
      rig.root.position.set(0, 0, 0);
      rig.root.updateMatrixWorld(true);
      footBoxL.setFromObject(rig.leftFoot);
      footBoxR.setFromObject(rig.rightFoot);
      minStagFootY = Math.min(minStagFootY, footBoxL.min.y, footBoxR.min.y);
    }
  }
  assert.equal(sawStagger, true, 'jumping off 2.4m platform must trigger LAND_HEAVY_DAMAGE');
  assert.ok(stagImpactHipsY <= -0.015, `LAND_HEAVY_DAMAGE must compress immediately on impact, got ${stagImpactHipsY.toFixed(3)}`);
  assert.ok(minStagHipsY < minHardHipsY - 0.03 && maxStagKnee > maxHardKnee + 0.25, `LAND_HEAVY_DAMAGE must squat deeper than LAND_ABSORB, got hipsY=${minStagHipsY.toFixed(3)} vs ${minHardHipsY.toFixed(3)}, knee=${maxStagKnee.toFixed(2)} vs ${maxHardKnee.toFixed(2)}`);
  assert.ok(minStagFootY >= -0.002, `LAND_HEAVY_DAMAGE feet must stay flush on floor without sinking, got ${minStagFootY.toFixed(3)}`);
  assert.equal(blockedAttackDuringStagger, true);
  assert.ok(stagSim.hp < stagSim.maxHp && stagSim.hp > 0, `expected partial fall damage, got hp=${stagSim.hp}`);
  assert.ok(stagSim.lastFallDistance >= FALL_CONFIG.staggerFallDistance);

  // 4. Lethal fall -> DEAD with control lock, monotonic zero-bounce collapse & flat floor clearance
  const deadSim = createInitialGymCharacter();
  deadSim.x = 0;
  deadSim.z = 5;
  deadSim.y = 7.2;
  deadSim.groundY = 0;
  deadSim.grounded = false;
  deadSim.fallTracking = true;
  deadSim.fallStartY = 7.2;
  deadSim.vy = -10;
  let prevHipsY = 0.1;
  let bounced = false;
  let sawDead = false;
  for (let i = 0; i < 120; i++) {
    stepGymCharacter(
      deadSim,
      { ...idleInput, moveX: 1, moveY: 1, sprint: true, jumpHeld: true, jumpJustPressed: true, crouchHeld: true, crouchJustPressed: true },
      dt
    );
    if (deadSim.dead) {
      sawDead = true;
      evaluateGymPose(deadSim, pose);
      applyPerFootStepIK(deadSim, pose, dt);
      if (pose.hipsY > prevHipsY + 0.002) bounced = true;
      prevHipsY = pose.hipsY;
    }
  }
  assert.equal(sawDead, true, 'lethal fall must enter DEAD');
  assert.equal(deadSim.hp, 0);
  assert.equal(deadSim.state, 'DEAD');
  assert.equal(bounced, false, 'DEAD collapse must be monotonic with zero spring bounce');
  assert.equal(deadSim.horizontalSpeed, 0, 'DEAD must ignore movement input');
  assert.equal(requestGymAttack(deadSim, 'PUNCH'), false);
  assert.equal(requestGymAttack(deadSim, 'KICK'), false);
  assert.equal(requestClimbToggle(deadSim), false);
  assert.equal(requestLedgeClimbUp(deadSim), false);
  assert.equal(requestLedgeDrop(deadSim), false);

  // Verify flat prone mesh clearance for BOTH death sides
  for (const side of [1, -1] as const) {
    deadSim.deathSide = side;
    deadSim.deathTimer = 0;
    evaluateGymPose(deadSim, pose);
    applyPerFootStepIK(deadSim, pose, dt);
    applyUeMannequinPose(rig, pose);
    rig.root.position.set(0, 0, 0);
    rig.root.updateMatrixWorld(true);
    fullBox.setFromObject(rig.hips);
    assert.ok(fullBox.min.y >= 0, `DEAD (side=${side}) must not sink below floor, got minY=${fullBox.min.y.toFixed(3)}`);
    assert.ok(fullBox.max.y <= 0.42, `DEAD (side=${side}) must lie flat on surface, got maxY=${fullBox.max.y.toFixed(3)}`);
  }
  rig.dispose();

  // 5. Cumulative STAGGER damage reducing HP to 0 enters DEAD
  const cumSim = createInitialGymCharacter();
  cumSim.hp = 20;
  cumSim.x = 0;
  cumSim.z = 5;
  cumSim.y = 4.2;
  cumSim.groundY = 0;
  cumSim.grounded = false;
  cumSim.fallTracking = true;
  cumSim.fallStartY = 4.2;
  cumSim.vy = -12.8;
  for (let i = 0; i < 60; i++) {
    stepGymCharacter(cumSim, idleInput, dt);
  }
  assert.equal(cumSim.dead, true, 'cumulative fall damage reaching 0 HP must trigger DEAD');
  assert.equal(cumSim.hp, 0);
});

test('Curve turns trigger JOG_TURN and SPRINT_TURN with shortest-angle steering, interior bank lean, head counter-roll, asymmetric limbs without crossing, and speed scaling', () => {
  const dt = 1 / 60;
  const pose = createZeroGymPose();
  const rig = buildUeMannequin();
  const headPos = new THREE.Vector3();
  const hipsPos = new THREE.Vector3();
  const lKneePos = new THREE.Vector3();
  const rKneePos = new THREE.Vector3();
  const lFootPos = new THREE.Vector3();
  const rFootPos = new THREE.Vector3();

  const runTurnScenario = (sprint: boolean, dir: 'LEFT' | 'RIGHT') => {
    const sim = createInitialGymCharacter();
    sim.x = -10.0;
    sim.z = 14.0;
    // Start moving forward toward -Z (yaw = PI, crossing ±PI boundary cleanly when turning LEFT!)
    for (let i = 0; i < 45; i++) {
      stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint }, dt);
    }
    assert.equal(sim.state, sprint ? 'SPRINT' : 'JOG');

    // Steer sharply LEFT (moveX = -1) or RIGHT (moveX = +1)
    const moveX = dir === 'LEFT' ? -1 : 1;
    let sawTurnState = false;
    let maxBankAbs = 0;
    let peakBank = 0;
    let peakHipsRoll = 0;
    let peakHeadRoll = 0;
    let minLeftHipZ = Infinity;
    let maxRightHipZ = -Infinity;
    let minKneeSep = Infinity;
    let minFootSep = Infinity;
    let leanDirectionOk = false;
    let sawAsymArms = false;
    let sawAsymLegs = false;
    let prevYaw = sim.yaw;
    let maxYawStep = 0;

    for (let i = 0; i < 24; i++) {
      stepGymCharacter(sim, { ...idleInput, moveX, moveY: 0.15, sprint }, dt);
      const yawStep = Math.abs(Math.atan2(Math.sin(sim.yaw - prevYaw), Math.cos(sim.yaw - prevYaw)));
      maxYawStep = Math.max(maxYawStep, yawStep);
      prevYaw = sim.yaw;
      if ((sim.state as string) === (sprint ? 'SPRINT_TURN' : 'JOG_TURN')) {
        sawTurnState = true;
      }
      evaluateGymPose(sim, pose);
      applyPerFootStepIK(sim, pose, dt);

      if (Math.abs(sim.turnBank) > maxBankAbs) {
        maxBankAbs = Math.abs(sim.turnBank);
        peakBank = sim.turnBank;
        peakHipsRoll = pose.hipsRoll;
        peakHeadRoll = pose.headRoll;
      }
      minLeftHipZ = Math.min(minLeftHipZ, pose.leftHipZ);
      maxRightHipZ = Math.max(maxRightHipZ, pose.rightHipZ);

      // Compare arm & leg magnitudes when mid-swing
      if (Math.abs(pose.leftShoulderX - pose.rightShoulderX) > 0.08) {
        sawAsymArms = true;
      }
      if (Math.abs(pose.leftHipX - pose.rightHipX) > 0.08) {
        sawAsymLegs = true;
      }

      // FK check: verify lean moves head INTO the turn in root-local X and knees/feet stay separated
      applyUeMannequinPose(rig, pose);
      rig.root.position.set(0, 0, 0);
      rig.root.rotation.set(0, 0, 0);
      rig.root.updateMatrixWorld(true);
      rig.head.getWorldPosition(headPos);
      rig.hips.getWorldPosition(hipsPos);
      rig.leftKnee.getWorldPosition(lKneePos);
      rig.rightKnee.getWorldPosition(rKneePos);
      rig.leftFoot.getWorldPosition(lFootPos);
      rig.rightFoot.getWorldPosition(rFootPos);
      minKneeSep = Math.min(minKneeSep, lKneePos.x - rKneePos.x);
      minFootSep = Math.min(minFootSep, lFootPos.x - rFootPos.x);
      if (Math.abs(sim.turnBank) > 0.05) {
        // Local +X = LEFT, local -X = RIGHT
        if (dir === 'LEFT' && headPos.x > hipsPos.x + 0.015) leanDirectionOk = true;
        if (dir === 'RIGHT' && headPos.x < hipsPos.x - 0.015) leanDirectionOk = true;
      }
    }

    assert.equal(sawTurnState, true, `${sprint ? 'SPRINT' : 'JOG'} ${dir} must enter turn state`);
    assert.ok(maxYawStep < 0.35, `yaw must turn smoothly without snapping, maxYawStep=${maxYawStep.toFixed(3)}`);
    assert.equal(leanDirectionOk, true, `${sprint ? 'SPRINT' : 'JOG'} ${dir} must lean head INTO the turn`);
    assert.ok(
      dir === 'LEFT' ? peakBank > 0.06 && peakHipsRoll < -0.02 && peakHeadRoll > 0.02 : peakBank < -0.06 && peakHipsRoll > 0.02 && peakHeadRoll < -0.02,
      `${sprint ? 'SPRINT' : 'JOG'} ${dir} bank/roll/headRoll signs wrong (bank=${peakBank.toFixed(3)}, hipsRoll=${peakHipsRoll.toFixed(3)}, headRoll=${peakHeadRoll.toFixed(3)})`
    );
    assert.ok(
      minLeftHipZ >= TURN_CONFIG.minHipAbduct && maxRightHipZ <= -TURN_CONFIG.minHipAbduct,
      `${sprint ? 'SPRINT' : 'JOG'} ${dir} hips must never adduct inward (L>=${minLeftHipZ.toFixed(3)}, R<=${maxRightHipZ.toFixed(3)})`
    );
    assert.ok(minKneeSep >= 0.14 && minFootSep >= 0.085, `${sprint ? 'SPRINT' : 'JOG'} ${dir} knees/feet must not cross (knee=${minKneeSep.toFixed(3)}, foot=${minFootSep.toFixed(3)})`);
    assert.equal(sawAsymArms, true);
    assert.equal(sawAsymLegs, true);

    // Continue straight in the new direction -> turnBank decays smoothly back to ~0 and state exits turn
    for (let i = 0; i < 90; i++) {
      stepGymCharacter(sim, { ...idleInput, moveX, moveY: 0.15, sprint }, dt);
    }
    assert.ok(Math.abs(sim.turnBank) < 0.02, `turnBank must settle after finishing curve, got ${sim.turnBank.toFixed(3)}`);
    assert.equal(sim.state, sprint ? 'SPRINT' : 'JOG', 'straight run after curve must return to base state');
    return maxBankAbs;
  };

  const jogL = runTurnScenario(false, 'LEFT');
  const jogR = runTurnScenario(false, 'RIGHT');
  const sprL = runTurnScenario(true, 'LEFT');
  const sprR = runTurnScenario(true, 'RIGHT');

  assert.ok(sprL > jogL * 1.25 && sprR > jogR * 1.25, `SPRINT bank (${sprL.toFixed(3)}/${sprR.toFixed(3)}) must exceed JOG bank (${jogL.toFixed(3)}/${jogR.toFixed(3)})`);
  rig.dispose();
});

test('CROUCH_IDLE plants rear support hand on surface with relaxed balance arm, and CROUCH_WALK_* swings arms in contraphase with smooth lift-off/re-plant', () => {
  const dt = 1 / 60;
  const sim = createInitialGymCharacter();
  sim.z = 8.0;
  const pose = createZeroGymPose();
  const rig = buildUeMannequin();
  const lHand = new THREE.Vector3();
  const rHand = new THREE.Vector3();
  const rKnee = new THREE.Vector3();
  const lKnee = new THREE.Vector3();
  const rHandBox = new THREE.Box3();
  const chestPos = new THREE.Vector3();

  // Settle into CROUCH_IDLE
  stepGymCharacter(sim, { ...idleInput, crouchHeld: true, crouchJustPressed: true }, dt);
  for (let i = 0; i < 40; i++) {
    stepGymCharacter(sim, { ...idleInput, crouchHeld: true }, dt);
  }
  assert.equal(sim.state, 'CROUCH_IDLE');

  evaluateGymPose(sim, pose);
  rig.root.position.set(sim.x, sim.y, sim.z);
  rig.root.rotation.set(0, sim.yaw, 0);
  applyUeMannequinPose(rig, pose);
  rig.root.updateMatrixWorld(true);

  rig.leftHand.getWorldPosition(lHand);
  rig.rightHand.getWorldPosition(rHand);
  rig.rightKnee.getWorldPosition(rKnee);
  rig.leftKnee.getWorldPosition(lKnee);
  rig.chest.getWorldPosition(chestPos);
  rHandBox.setFromObject(rig.rightHand);

  assert.ok(
    rHandBox.min.y >= 0.001 && rHandBox.min.y <= 0.03,
    `CROUCH_IDLE support right hand must rest flush above floor (zero sink/float), got minY=${rHandBox.min.y.toFixed(4)}m`
  );
  const handKneeSepXZ = Math.hypot(rHand.x - rKnee.x, rHand.z - rKnee.z);
  assert.ok(handKneeSepXZ >= 0.14, `support hand must clear rear knee in tripod stance, got ${handKneeSepXZ.toFixed(3)}m`);
  assert.ok(rKnee.y >= 0.055, `rear knee must stay above floor, got y=${rKnee.y.toFixed(3)}m`);
  const handSepX = Math.abs(lHand.x - rHand.x);
  assert.ok(handSepX >= 0.48, `CROUCH_IDLE hands must stay widely separated laterally, got ${handSepX.toFixed(3)}m`);
  assert.ok(
    lHand.y >= 0.28 && lHand.y <= 0.5 && lHand.y < chestPos.y - 0.18,
    `left balance arm must rest relaxed near thigh/knee below chest (${chestPos.y.toFixed(3)}), got L=${lHand.y.toFixed(3)}`
  );

  // Subtle breathing stays grounded with zero jitter
  let minBoxY = Infinity;
  let maxBoxY = -Infinity;
  let prevRElb = pose.rightElbowX;
  let maxBreathStep = 0;
  for (let i = 0; i < 85; i++) {
    stepGymCharacter(sim, { ...idleInput, crouchHeld: true }, dt);
    evaluateGymPose(sim, pose);
    applyUeMannequinPose(rig, pose);
    rig.root.updateMatrixWorld(true);
    rHandBox.setFromObject(rig.rightHand);
    minBoxY = Math.min(minBoxY, rHandBox.min.y);
    maxBoxY = Math.max(maxBoxY, rHandBox.min.y);
    maxBreathStep = Math.max(maxBreathStep, Math.abs(pose.rightElbowX - prevRElb));
    prevRElb = pose.rightElbowX;
  }
  assert.ok(minBoxY >= 0.001 && maxBoxY <= 0.03, `support hand must remain flush across breathing cycle [${minBoxY.toFixed(4)}, ${maxBoxY.toFixed(4)}]`);
  assert.ok(maxBreathStep < 0.01, `breathing elbow step must stay smooth, got ${maxBreathStep.toFixed(4)}`);

  // Smooth lift-off into CROUCH_WALK_FWD with true contraphase arm swing
  let prevRShX = pose.rightShoulderX;
  let prevRElbX = pose.rightElbowX;
  let maxLiftJump = 0;
  let oppCount = 0;
  let totalWalk = 0;
  for (let i = 0; i < 80; i++) {
    stepGymCharacter(sim, { ...idleInput, crouchHeld: true, moveY: 1 }, dt);
    evaluateGymPose(sim, pose);
    maxLiftJump = Math.max(
      maxLiftJump,
      Math.abs(pose.rightShoulderX - prevRShX),
      Math.abs(pose.rightElbowX - prevRElbX)
    );
    prevRShX = pose.rightShoulderX;
    prevRElbX = pose.rightElbowX;
    if (i > 20) {
      const legDiff = pose.leftHipX - pose.rightHipX;
      const armDiff = pose.leftShoulderX - pose.rightShoulderX;
      if (Math.abs(legDiff) > 0.08 && Math.abs(armDiff) > 0.08) {
        totalWalk++;
        if (legDiff * armDiff < 0) oppCount++;
      }
    }
  }
  assert.equal(sim.crouchDirLabel, 'CROUCH_WALK_FWD');
  assert.ok(Math.abs(pose.rightHandX) < 0.001, `support wrist must relax neutral during CROUCH_WALK_FWD, got ${pose.rightHandX}`);
  assert.ok(totalWalk >= 20 && oppCount === totalWalk, `CROUCH_WALK_FWD arms must swing in contraphase with legs (${oppCount}/${totalWalk})`);
  assert.ok(maxLiftJump < 0.16, `lift-off from support hand must be smooth, maxJump=${maxLiftJump.toFixed(4)}`);

  // Smooth re-plant when releasing movement back into CROUCH_IDLE
  let maxPlantJump = 0;
  for (let i = 0; i < 45; i++) {
    stepGymCharacter(sim, { ...idleInput, crouchHeld: true }, dt);
    evaluateGymPose(sim, pose);
    maxPlantJump = Math.max(
      maxPlantJump,
      Math.abs(pose.rightShoulderX - prevRShX),
      Math.abs(pose.rightElbowX - prevRElbX)
    );
    prevRShX = pose.rightShoulderX;
    prevRElbX = pose.rightElbowX;
  }
  assert.equal(sim.state, 'CROUCH_IDLE');
  assert.ok(pose.rightHandX < -0.1, 'support hand must smoothly re-plant in CROUCH_IDLE');
  assert.ok(maxPlantJump < 0.16, `re-plant back to ground must be smooth, maxJump=${maxPlantJump.toFixed(4)}`);

  // Smooth exit to standing IDLE
  for (let i = 0; i < 36; i++) {
    stepGymCharacter(sim, { ...idleInput, crouchHeld: false }, dt);
  }
  evaluateGymPose(sim, pose);
  assert.equal(sim.state, 'IDLE');
  assert.equal(pose.rightHandX, 0);
  assert.ok(Math.abs(pose.rightElbowX - -0.34) < 0.05 && Math.abs(pose.rightShoulderZ - -0.095) < 0.03);
  rig.dispose();
});

test('Three fall-test platforms and base teleporters warp with 0.8s cooldown and trigger exact landing tier when walked off', () => {
  const dt = 1 / 60;
  for (const [idx, expectedState, checkHp] of [
    [0, 'LAND_ABSORB', (hp: number, max: number) => hp === max],
    [1, 'LAND_HEAVY_DAMAGE', (hp: number, max: number) => hp > 0 && hp < max],
    [2, 'DEAD', (hp: number) => hp === 0],
  ] as const) {
    const tp = GYM_PROPS.teleporters[idx];
    const sim = createInitialGymCharacter();
    sim.x = tp.x;
    sim.z = tp.z;
    sim.y = 0;
    sim.groundY = 0;
    sim.grounded = true;

    // 1. Stepping onto base teleporter warps cleanly to top deck with cooldown & zero phantom fall
    stepGymCharacter(sim, idleInput, dt);
    assert.equal(sim.teleportEvent, tp.id);
    assert.equal(sim.y, tp.targetY);
    assert.equal(sim.groundY, tp.targetY);
    assert.equal(sim.grounded, true);
    assert.equal(sim.fallTracking, false);
    assert.equal(sim.leftStepIndex, 0);
    assert.equal(sim.rightStepIndex, 0);
    assert.ok(sim.teleportCooldown >= 0.78 && sim.teleportCooldown <= FALL_CONFIG.teleportCooldown);

    // 2. Remains stably grounded in IDLE on top deck without instant drop
    for (let i = 0; i < 10; i++) {
      stepGymCharacter(sim, idleInput, dt);
      assert.equal(sim.grounded, true);
      assert.equal(sim.hp, sim.maxHp);
    }

    // 3. Walking forward off the south edge (facing yaw=0 -> +Z) triggers exact landing tier
    let sawExpected = false;
    for (let i = 0; i < 180; i++) {
      stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint: false }, dt);
      if (sim.state === expectedState) {
        sawExpected = true;
      }
    }
    assert.equal(sawExpected, true, `${tp.id} (${tp.label}) must trigger ${expectedState}, ended in ${sim.state} hp=${sim.hp}`);
    assert.ok(checkHp(sim.hp, sim.maxHp), `${tp.id} unexpected hp=${sim.hp}/${sim.maxHp}`);
  }
});

test('Progressive fallDamageModel scales severity, flex depth, duration, and action locks smoothly with height, maxHp, and mitigation', () => {
  // 1. Verify exact severity formula & monotonic progression across non-lethal heights
  const heights = [2.1, 2.6, 3.4, 4.6, 5.8, 6.7];
  let prevSev = -1;
  let prevDur = 0;
  let prevDmg = -1;
  for (const h of heights) {
    const r = evaluateFallDamage({ fallDistance: h, impactSpeed: Math.sqrt(2 * 22 * h), hp: 100, maxHp: 100 });
    const expectedHR = Math.min(1, Math.max(0, (h - FALL_MODEL_CONFIG.safeFallHeight) / (FALL_MODEL_CONFIG.lethalFallHeight - FALL_MODEL_CONFIG.safeFallHeight)));
    const expectedDR = r.fallDamage / 100;
    const expectedSev = Math.min(1, Math.max(expectedHR * 0.75, expectedDR * 1.15));
    assert.ok(Math.abs(r.severity - expectedSev) < 1e-6, `severity mismatch at ${h}m: ${r.severity} vs ${expectedSev}`);
    assert.ok(r.severity > prevSev, `severity must increase strictly at ${h}m`);
    assert.ok(r.duration > prevDur, `duration must increase strictly at ${h}m`);
    assert.ok(r.fallDamage >= prevDmg, `damage must not decrease at ${h}m`);
    assert.equal(r.locksActions, r.damageRatio >= FALL_MODEL_CONFIG.actionLockDamageRatio);
    prevSev = r.severity;
    prevDur = r.duration;
    prevDmg = r.fallDamage;
  }

  // 2. Increasing maxHp reduces damageRatio & severity (and removes action lock when below 0.20)
  const base46 = evaluateFallDamage({ fallDistance: 4.6, impactSpeed: 14.2, hp: 100, maxHp: 100 });
  const tank46 = evaluateFallDamage({ fallDistance: 4.6, impactSpeed: 14.2, hp: 250, maxHp: 250 });
  assert.equal(base46.locksActions, true);
  assert.ok(tank46.damageRatio < FALL_MODEL_CONFIG.actionLockDamageRatio);
  assert.equal(tank46.locksActions, false, 'high maxHp must skip stagger action lock below 0.20 damageRatio');
  assert.ok(tank46.severity < base46.severity);
  assert.ok(tank46.duration < base46.duration);

  // 3. armorOrReduction mitigates damage and can drop a fall below the action-lock threshold
  const armored46 = evaluateFallDamage({ fallDistance: 4.6, impactSpeed: 14.2, hp: 100, maxHp: 100, armorOrReduction: 0.6 });
  assert.ok(armored46.fallDamage < base46.fallDamage * 0.5);
  assert.equal(armored46.locksActions, false);
  assert.equal(armored46.tier, 'ABSORB');

  // 4. Super-high lethal fall triggers FALL_DEATH even with high maxHp/armor
  const superLethal = evaluateFallDamage({ fallDistance: 12.0, impactSpeed: 23.0, hp: 500, maxHp: 500, armorOrReduction: 0.5 });
  assert.equal(superLethal.isLethal, true);
  assert.equal(superLethal.tier, 'DEAD');

  // 5. Continuous peak pose depth & torso lean scale smoothly across severity ∈ [0.1..0.95] with zero floor sink
  const rig = buildUeMannequin();
  const pose = createZeroGymPose();
  const footBoxL = new THREE.Box3();
  const footBoxR = new THREE.Box3();
  const sim = createInitialGymCharacter();
  sim.grounded = true;
  sim.landDuration = 1.0;

  let prevHipsY = 0;
  let prevKnee = 0;
  let prevSpine = 0;
  for (const sev of [0.1, 0.28, 0.48, 0.72, 0.95]) {
    sim.landSeverityValue = sev;
    sim.hardLandTimer = 0.64; // peak hold (p = 0.36)
    sim.staggerTimer = 0;
    sim.state = 'LAND_ABSORB';
    evaluateGymPose(sim, pose);
    assert.ok(pose.hipsY < prevHipsY, `hipsY must drop monotonically as severity rises (${sev}: ${pose.hipsY.toFixed(3)} vs ${prevHipsY.toFixed(3)})`);
    assert.ok(pose.leftKneeX > prevKnee, `knee flex must deepen monotonically (${sev})`);
    assert.ok(pose.spinePitch > prevSpine, `torso lean must deepen monotonically (${sev})`);
    prevHipsY = pose.hipsY;
    prevKnee = pose.leftKneeX;
    prevSpine = pose.spinePitch;

    applyUeMannequinPose(rig, pose);
    rig.root.position.set(0, 0, 0);
    rig.root.updateMatrixWorld(true);
    footBoxL.setFromObject(rig.leftFoot);
    footBoxR.setFromObject(rig.rightFoot);
    assert.ok(
      Math.min(footBoxL.min.y, footBoxR.min.y) >= -0.005,
      `progressive landing foot must stay flush on floor at sev=${sev}, got ${Math.min(footBoxL.min.y, footBoxR.min.y).toFixed(4)}`
    );
  }
  rig.dispose();

  // 6. Real sim integration: armorOrReduction=0.6 lets player survive 4.6m in LAND_ABSORB without action lock
  const armoredSim = createInitialGymCharacter();
  armoredSim.armorOrReduction = 0.6;
  armoredSim.x = 0;
  armoredSim.z = 5;
  armoredSim.y = 4.6;
  armoredSim.groundY = 0;
  armoredSim.grounded = false;
  armoredSim.fallTracking = true;
  armoredSim.fallStartY = 4.6;
  armoredSim.vy = -14.2;
  for (let i = 0; i < 60 && !armoredSim.grounded; i++) {
    stepGymCharacter(armoredSim, idleInput, 1 / 60);
  }
  assert.equal(armoredSim.state, 'LAND_ABSORB');
  assert.equal(armoredSim.landActionLocked, false);
  assert.equal(requestGymAttack(armoredSim, 'PUNCH'), true, 'PUNCH must remain unlocked when damageRatio < 0.20');
});

test('Stamina drains on SPRINT/JUMP/SLIDE/PUNCH/KICK, locks actions until 20%, never jams combos, regenerates after delay, and preserves FALL_DEATH', () => {
  const dt = 1 / 60;
  const sim = createInitialGymCharacter();
  sim.x = 0;
  sim.z = 8.0;
  assert.equal(sim.stamina, STAMINA_CONFIG.maxStamina);
  assert.equal(sim.maxStamina, STAMINA_CONFIG.maxStamina);
  assert.equal(sim.staminaExhausted, false);

  // 1. PUNCH (6) and KICK (9) consume stamina and reject when insufficient or exhausted
  assert.equal(requestGymAttack(sim, 'PUNCH'), true);
  assert.equal(sim.stamina, STAMINA_CONFIG.maxStamina - STAMINA_CONFIG.punchCost);
  for (let i = 0; i < 40; i++) stepGymCharacter(sim, idleInput, dt);

  sim.stamina = STAMINA_CONFIG.maxStamina;
  sim.staminaExhausted = false;
  sim.staminaRegenDelay = 0;
  assert.equal(requestGymAttack(sim, 'KICK'), true);
  assert.equal(sim.stamina, STAMINA_CONFIG.maxStamina - STAMINA_CONFIG.kickCost);
  for (let i = 0; i < 45; i++) stepGymCharacter(sim, idleInput, dt);

  // Insufficient stamina for KICK (7 < 9) blocks KICK while allowing PUNCH (7 >= 6)
  sim.stamina = 7;
  sim.staminaExhausted = false;
  sim.staminaRegenDelay = 0;
  assert.equal(requestGymAttack(sim, 'KICK'), false);
  assert.equal(requestSpinKick(sim), false);
  assert.equal(requestGymAttack(sim, 'PUNCH'), true);
  assert.equal(sim.stamina, 1);

  // Queued follow-up clears cleanly instead of jamming when stamina cannot afford next strike
  sim.punchQueued = true;
  for (let i = 0; i < 40; i++) stepGymCharacter(sim, idleInput, dt);
  assert.equal(sim.punchQueued, false);
  assert.equal(sim.punchTimer, 0);
  assert.equal(sim.attackPhase, 'NONE');

  // Exhausted player cannot start PUNCH or KICK
  sim.stamina = 0;
  sim.staminaExhausted = true;
  assert.equal(requestGymAttack(sim, 'PUNCH'), false);
  assert.equal(requestGymAttack(sim, 'KICK'), false);

  // Reset full for movement stamina checks
  sim.stamina = sim.maxStamina;
  sim.staminaExhausted = false;
  sim.staminaRegenDelay = 0;
  sim.punchComboWindow = 0;
  sim.kickComboWindow = 0;

  // 2. JUMP consumes jumpCost (5) and sets regenDelay (0.7s)
  stepGymCharacter(sim, { ...idleInput, jumpHeld: true, jumpJustPressed: true }, dt);
  assert.equal(sim.stamina, STAMINA_CONFIG.maxStamina - STAMINA_CONFIG.jumpCost);
  assert.ok(sim.staminaRegenDelay > 0);

  // Land & let regenDelay hold stamina before regenerating in IDLE
  for (let i = 0; i < 60 && !sim.grounded; i++) {
    stepGymCharacter(sim, idleInput, dt);
  }
  const afterLand = sim.stamina;
  stepGymCharacter(sim, idleInput, 0.2);
  assert.equal(sim.stamina, afterLand, 'Stamina must wait for regenDelay before regenerating');

  for (let i = 0; i < 90; i++) {
    stepGymCharacter(sim, idleInput, dt);
  }
  assert.equal(sim.stamina, STAMINA_CONFIG.maxStamina, 'IDLE should regenerate stamina back to full');

  // 3. SPRINT drains stamina smoothly (11/s -> ~9.1s) and triggers exhaustion at 0
  let sprintedSteps = 0;
  for (let i = 0; i < 660; i++) {
    stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint: true }, dt);
    sprintedSteps++;
    if (sim.staminaExhausted) break;
  }
  assert.equal(sim.staminaExhausted, true, `Expected exhaustion within 11s of continuous sprint (steps=${sprintedSteps})`);
  assert.ok(sprintedSteps >= 480, `Softened sprint (11/s) should last at least ~8s, got ${sprintedSteps} steps`);
  assert.equal(sim.stamina, 0);

  // 4. While exhausted, sprint downgrades to JOG, jump & slide are blocked
  stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint: true }, dt);
  assert.notEqual(sim.state, 'SPRINT');
  assert.ok(sim.horizontalSpeed <= GYM_PHYSICS.jogSpeed + 0.5 || sim.state === 'JOG' || sim.state === 'JOG_TURN');

  const yBeforeJump = sim.y;
  stepGymCharacter(sim, { ...idleInput, jumpHeld: true, jumpJustPressed: true }, dt);
  assert.equal(sim.grounded, true, 'Exhausted player must not jump');
  assert.equal(sim.y, yBeforeJump);

  stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint: true, crouchHeld: false, crouchJustPressed: true }, dt);
  assert.notEqual(sim.state, 'SLIDE', 'Exhausted player must not slide');

  // 5. Regen while CROUCH until crossing 20% threshold clears exhaustion
  for (let i = 0; i < 150; i++) {
    stepGymCharacter(sim, { ...idleInput, crouchHeld: true }, dt);
    if (!sim.staminaExhausted) break;
  }
  assert.equal(sim.staminaExhausted, false, 'Exhaustion must clear once stamina reaches 20%');
  assert.ok(sim.stamina >= sim.maxStamina * STAMINA_CONFIG.exhaustRecoverRatio);

  // 6. SLIDE consumes slideCost (14) when not exhausted
  sim.x = 0;
  sim.z = 14.0;
  sim.y = 0;
  sim.groundY = 0;
  sim.grounded = true;
  sim.crouching = false;
  sim.crouchExitTimer = 0;
  sim.slideTimer = 0;
  sim.slideExitTimer = 0;
  sim.slideCooldown = 0;
  sim.vx = 0;
  sim.vz = 0;
  sim.stamina = sim.maxStamina;
  sim.staminaExhausted = false;
  sim.staminaRegenDelay = 0;
  for (let i = 0; i < 45; i++) {
    stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint: true }, dt);
  }
  const beforeSlide = sim.stamina;
  stepGymCharacter(sim, { ...idleInput, moveY: 1, sprint: true, crouchHeld: false, crouchJustPressed: true }, dt);
  assert.equal(sim.state, 'SLIDE');
  assert.ok(beforeSlide - sim.stamina >= STAMINA_CONFIG.slideCost - 0.5);

  // 7. Exhaustion never breaks FALL_DEATH
  const fallSim = createInitialGymCharacter();
  fallSim.stamina = 0;
  fallSim.staminaExhausted = true;
  fallSim.x = 0;
  fallSim.z = 5;
  fallSim.y = 10.0;
  fallSim.groundY = 0;
  fallSim.grounded = false;
  fallSim.fallTracking = true;
  fallSim.fallStartY = 10.0;
  fallSim.vy = -21.0;
  for (let i = 0; i < 60 && !fallSim.dead; i++) {
    stepGymCharacter(fallSim, idleInput, dt);
  }
  assert.equal(fallSim.dead, true);
  assert.equal(fallSim.state, 'FALL_DEATH');
});






