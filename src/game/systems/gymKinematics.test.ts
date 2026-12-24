import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GYM_PHYSICS,
  GYM_PROPS,
  JOG_CONFIG,
  RUN_CONFIG,
  TORSO_LEAN_RATIOS,
  PUNCH_BAG_REACH,
  STAIR_SOLE_OFFSET,
  applyPerFootStepIK,
  classifyObstacleJump,
  computeDummyHitCheck,
  computeFullSoleWorld,
  computeStairFootSoleWorldY,
  computeTorsoLeanTarget,
  computeWalkFootRoll,
  createInitialDummy,
  createInitialGymCharacter,
  createZeroGymPose,
  evaluateGymPose,
  getRootBasis,
  queryStairSurfaceAt,
  queryStairSurfaceWithHysteresis,
  requestClimbToggle,
  requestGymAttack,
  requestLedgeClimbUp,
  requestLedgeDrop,
  sampleJogSprintPose,
  sampleLocomotionFromConfig,
  softClampUpper,
  solveTwoBoneLegIK,
  stepDummy,
  stepGymCharacter,
  triggerDummyHit,
  type GymInput,
} from './gymKinematics';

const idleInput: GymInput = {
  moveX: 0,
  moveY: 0,
  sprint: false,
  jumpHeld: false,
  jumpJustPressed: false,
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

  // Verify modular KICK mode works cleanly
  assert.equal(requestGymAttack(sim, 'KICK'), true);
  for (let i = 0; i < 16; i++) stepGymCharacter(sim, idleInput, 0.016);
  evaluateGymPose(sim, pose);
  assert.ok(Math.min(pose.leftHipX, pose.rightHipX) < -0.9, 'KICK raises leg forward');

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
    Math.abs(levelIdleSim.stairPelvisShiftY) < 0.005,
    `IDLE on level step 1/1 must release leftover hip drop to 0, got ${levelIdleSim.stairPelvisShiftY.toFixed(4)}`
  );
  assert.ok(
    levelIdlePose.leftKneeX <= 0.06 && levelIdlePose.rightKneeX <= 0.06,
    `IDLE on level step 1/1 must straighten both knees, got L=${levelIdlePose.leftKneeX.toFixed(3)} R=${levelIdlePose.rightKneeX.toFixed(3)}`
  );
  assert.ok(Math.abs(levelIdleSim.stairEffortPitch) < 0.0005, 'IDLE must decay stair effort tremor to 0');

  // 5. IDLE on uneven split step (Steps L/R: 0/1) extends lower supporting leg naturally (NO double-squat!)
  for (const baseY of [0.22, 0.0]) {
    const idleSplit = createInitialGymCharacter();
    idleSplit.x = GYM_PROPS.stairs.x;
    idleSplit.z = -0.8; // right over riser between Floor (0) and Step 1 (0.22)
    idleSplit.y = baseY;
    idleSplit.groundY = baseY;
    idleSplit.yaw = Math.PI; // facing -Z toward Step 1
    idleSplit.state = 'IDLE';
    idleSplit.horizontalSpeed = 0;
    const spPose = createZeroGymPose();
    for (let i = 0; i < 40; i++) {
      evaluateGymPose(idleSplit, spPose);
      applyPerFootStepIK(idleSplit, spPose, 1 / 60, { leftZ: -0.2, rightZ: 0.2 });
    }
    assert.equal(idleSplit.leftStepIndex, 0);
    assert.equal(idleSplit.rightStepIndex, 1);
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
      spPose.leftKneeX < 0.24,
      `IDLE 0/1 (sim.y=${baseY}) lower leg on Floor must stand naturally straight (no squat), got kneeX=${spPose.leftKneeX.toFixed(3)}`
    );
    assert.ok(
      lSoleY >= -0.002 && lSoleY <= 0.02,
      `IDLE 0/1 (sim.y=${baseY}) lower foot must touch Floor cleanly, got soleY=${lSoleY.toFixed(4)}`
    );
    assert.ok(
      rSoleY >= 0.22 + STAIR_SOLE_OFFSET - 0.003,
      `IDLE 0/1 (sim.y=${baseY}) upper foot must not sink into Step 1, got soleY=${rSoleY.toFixed(4)}`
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


