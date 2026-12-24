/**
 * Pure decoupled Animation Gym kinematics, physics & exclusive-channel pose engine.
 * Zero Three.js imports so all physics and animation curves are unit-testable with node:test.
 */

export type GymState =
  | 'IDLE'
  | 'JOG'
  | 'SPRINT'
  | 'JUMP'
  | 'PUNCH'
  | 'CLIMB'
  | 'CLIMB_EXIT'
  | 'LEDGE_HANG'
  | 'CLIMB_UP'
  | 'LEDGE_DROP';
export type AttackMode = 'PUNCH' | 'KICK';
export type PunchMove = 'JAB' | 'CROSS' | 'HOOK_L' | 'HOOK_R' | 'UPPERCUT';
export type AttackPhase = 'NONE' | 'windup' | 'extend' | 'hold' | 'recover';

export const PUNCH_COMBO_SEQUENCE: readonly PunchMove[] = [
  'JAB',
  'CROSS',
  'HOOK_L',
  'HOOK_R',
  'UPPERCUT',
];
export const PUNCH_COMBO_WINDOW = 0.52; // chaining window (~0.45–0.60s) after impact peak
export const PUNCH_DURATIONS: Record<PunchMove, number> = {
  JAB: 0.36,
  CROSS: 0.42,
  HOOK_L: 0.44,
  HOOK_R: 0.46,
  UPPERCUT: 0.5,
};
export type JumpPhase = 'none' | 'takeoff' | 'airborne' | 'land';
export type JumpVariant =
  | 'JUMP_IDLE'
  | 'JUMP_MOVE'
  | 'VAULT_LOW'
  | 'JUMP_ON_LOW'
  | 'JUMP_ON_MID';
export type ObstacleKind = 'hurdle' | 'knee' | 'mid';
export type AirSubPhase = 'rise' | 'apex' | 'fall';
export type StanceFoot = 'LEFT' | 'RIGHT';

export interface FootPlantState {
  stanceFoot: StanceFoot;
  anchorX: number;
  anchorY: number;
  anchorZ: number;
  blendTimer: number; // smooth 120ms crossfade on swapAnchor (inside 80-150ms)
  blendDuration: number;
  anchorBlend: number; // 0..1 live anchor influence for debug HUD
  clampHits: number; // count of soft-clamp reach activations during current walk
  initialized: boolean;
  halfCycleIndex: number;
  // Actual previous-frame solved values for zero-pop C0 continuous swapAnchor blend
  blendFromHipX: number;
  blendFromKneeX: number;
  blendFromFootX: number;
  blendFromHipsY: number;
  // Last frame final solved pose (authoritative snapshot source)
  lastHipsY: number;
  lastLeftHipX: number;
  lastLeftKneeX: number;
  lastLeftFootX: number;
  lastRightHipX: number;
  lastRightKneeX: number;
  lastRightFootX: number;
  hasLastSolved: boolean;
  // Authoritative single-solve IK outputs consumed by evaluateGymPose
  solvedHipsY: number;
  solvedHipX: number;
  solvedHipZ: number;
  solvedKneeX: number;
  solvedFootX: number;
  // Last-frame hipZ snapshots for seamless swapAnchor blend
  blendFromHipZ: number;
  lastLeftHipZ: number;
  lastRightHipZ: number;
  // Turn compensation tracking (prevents lateral drag while steering)
  prevYaw: number;
  turnRate: number;
  turnWeight: number;
  // Real measured world-space horizontal drift speed of planted sole (m/s)
  prevSoleWorldX: number;
  prevSoleWorldZ: number;
  hasPrevSole: boolean;
  footSlip: number;
  // Signed lateral drift along root.right in cm (+ = RIGHT, - = LEFT)
  leftDriftX: number;
  rightDriftX: number;
  lastStanceT: number;
  soleWorldX: number;
  soleWorldY: number;
  soleWorldZ: number;
}

export interface GymInput {
  moveX: number; // -1..1 camera-right
  moveY: number; // -1..1 camera-forward
  sprint: boolean;
  jumpHeld: boolean;
  jumpJustPressed: boolean;
  cameraYaw: number;
}

export interface TestDummyState {
  x: number;
  z: number;
  angle: number;
  angularVel: number;
  dirX: number;
  dirZ: number;
  flashTimer: number;
}

export interface GymCharacterState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  horizontalSpeed: number;
  speedNorm: number; // 0..1
  grounded: boolean;
  groundY: number;
  coyoteTimer: number;
  jumpBufferTimer: number;
  jumpCooldown: number; // mandatory landing absorption window before next jump (prevents bunny-hop)
  takeoffTimer: number;
  landTimer: number;
  lastLandStrength: number;
  jumpPhase: JumpPhase;
  jumpVariant: JumpVariant; // internal split: compact vertical hop vs running leap
  jumpLandingVariant: JumpVariant; // matches landing absorption to takeoff variant
  airSubPhase: AirSubPhase;
  jumpLeadSide: 0 | 1; // 0 = left knee drives high, 1 = right knee drives high
  jumpTakeoffPhase: number; // exact gaitPhase snapshot read at JUMP_MOVE takeoff
  jumpTakeoffDuration: number; // dedicated anticipation/extension window per jump variant
  jumpLaunchDelay: number; // brief grounded squat load for JUMP_IDLE before vertical launch
  jumpLandDuration: number; // dedicated landing + recovery phase duration
  jumpLaunchSpeed: number; // normalized horizontal speed (0..1) captured at takeoff
  activeObstacleId: string | null; // obstacle being vaulted/mounted (lets VAULT_LOW clear hurdle)
  gaitPhase: number;
  torsoLean: number; // damped pelvis-driving total forward torso lean (rad), decoupled from leg cycle
  torsoWaistLean: number; // staggered damped waist lean (follows hips with elastic lag)
  torsoChestLean: number; // staggered damped chest lean (deeper follow-through whip)
  torsoHeadPitch: number; // smooth damped head gaze stabilization (floats independently)
  idleTime: number;

  // Primary live debug state
  state: GymState;

  // Modular attack state machine (5-hit boxing combo + ready for future KICK mode!)
  attackMode: AttackMode;
  attackPhase: AttackPhase;
  punchMove: PunchMove;
  punchComboStep: number; // 0..4 index into PUNCH_COMBO_SEQUENCE
  punchComboWindow: number; // chaining window timer (~0.52s) before resetting to guard/IDLE
  punchQueued: boolean; // buffered tap during active strike for responsive combo chaining
  punchTimer: number;
  punchDuration: number;
  punchCombo: 0 | 1; // 0 = right arm, 1 = left arm
  punchHitFired: boolean;

  // Real rung-by-rung vertical ladder state
  nearLadder: boolean;
  ladderActive: boolean;
  ladderCresting: boolean;
  ladderCrestTimer: number;
  ladderCrestStartY: number;
  ladderCrestStartZ: number;
  ladderExitLeadLeft: boolean;
  ladderPhase: number;
  ladderCooldown: number;

  // High ledge hang / climb-up / drop state
  ledgeActive: boolean;
  ledgeClimbing: boolean;
  ledgeDropping: boolean;
  ledgeTimer: number;
  ledgeClimbTimer: number;
  ledgeDropTimer: number;
  ledgeCooldown: number;
  ledgeGrabX: number;
  ledgeGrabY: number;
  ledgeGrabZ: number;
  ledgeNormalX: number;
  ledgeNormalZ: number;
  ledgeTopY: number;
  ledgeExitX: number;
  ledgeExitZ: number;
  ledgeSwayX: number;
  ledgeSwayVel: number;
  ledgeAttachStartX: number;
  ledgeAttachStartY: number;
  ledgeAttachStartZ: number;
  ledgeAttachStartYaw: number;
  ledgeClimbStartY: number;

  // Anchored stance-foot planting state (eliminates WALK foot sliding)
  footPlant: FootPlantState;

  // Per-foot stair step awareness (0 = Floor, 1..N = stair step index)
  leftFootStepY: number;
  leftStepIndex: number;
  leftStepCandIndex: number;
  leftStepCandTimer: number;
  rightFootStepY: number;
  rightStepIndex: number;
  rightStepCandIndex: number;
  rightStepCandTimer: number;
  leftFootCompY: number;
  rightFootCompY: number;
  stairPelvisShiftY: number;
  stairVisualY: number;
  stairEffortPhase: number;
  stairEffortPitch: number;
  stairEffortRoll: number;

  // Discrete one-frame events
  jumpEvent: boolean;
  landEvent: number;
  punchHitEvent: boolean;
}

export interface GymPose {
  hipsX: number; // lateral pelvis weight shift toward stance leg (m)
  hipsY: number;
  hipsPitch: number;
  hipsRoll: number;
  hipsYaw: number;

  spinePitch: number; // waist / lowerSpine
  spineRoll: number;
  spineYaw: number;

  chestPitch: number; // chest / upperSpine
  chestRoll: number;
  chestYaw: number;
  chestLift: number; // subtle breathing rise (m)

  headPitch: number;
  headYaw: number;

  leftClavicleZ: number;
  leftShoulderX: number;
  leftShoulderY: number;
  leftShoulderZ: number;
  leftShoulderPushZ: number;
  leftElbowX: number;
  leftHandX: number;

  rightClavicleZ: number;
  rightShoulderX: number;
  rightShoulderY: number;
  rightShoulderZ: number;
  rightShoulderPushZ: number;
  rightElbowX: number;
  rightHandX: number;

  leftHipX: number;
  leftHipZ: number;
  leftKneeX: number;
  leftFootX: number;
  leftToeX: number;

  rightHipX: number;
  rightHipZ: number;
  rightKneeX: number;
  rightFootX: number;
  rightToeX: number;
}

// Single source of truth shared between physics & 3D scene builder
export const GYM_PROPS = {
  arenaHalfSize: 38,
  characterRadius: 0.38,
  dummy: {
    x: -2.8,
    z: -3.2,
    radius: 0.45,
    bagRadius: 0.28, // matches CapsuleGeometry(0.28, 0.86) upper punching bag surface
    hitConeMinDot: 0.55,
    hitReach: 1.41, // realistic max center-to-center upper bound (front-to-bag surface check is authoritative)
  },
  platform: {
    x: 3.0,
    z: -3.8,
    width: 3.2,
    depth: 3.2,
    height: 2.4,
    get minX() { return this.x - this.width / 2; },
    get maxX() { return this.x + this.width / 2; },
    get minZ() { return this.z - this.depth / 2; },
    get maxZ() { return this.z + this.depth / 2; },
  },
  ladder: {
    x: 3.0,
    z: -2.14, // mounted flush on south face of platform (z = -3.8 + 1.6 = -2.2)
    bottomY: 0,
    topY: 2.4,
    rungSpacing: 0.3,
    halfWidth: 0.56,
    grabStandZ: -1.72, // player centers cleanly in front of rungs facing -Z
    exitZ: -2.95, // crests cleanly onto platform deck
  },
  // 3 ascending test obstacle blocks directly in front of spawn (0, 2.2) facing -Z
  obstacles: [
    {
      id: 'hurdle_low',
      kind: 'hurdle' as ObstacleKind,
      x: -4.2,
      z: -0.4,
      width: 1.8,
      depth: 0.24,
      height: 0.35, // < 0.45 m -> VAULT_LOW (thin barrier to jump over & land on far side)
      get minX() { return this.x - this.width / 2; },
      get maxX() { return this.x + this.width / 2; },
      get minZ() { return this.z - this.depth / 2; },
      get maxZ() { return this.z + this.depth / 2; },
    },
    {
      id: 'block_knee',
      kind: 'knee' as ObstacleKind,
      x: -1.6,
      z: -0.4,
      width: 1.8,
      depth: 1.4,
      height: 0.55, // 0.45–0.65 m -> JUMP_ON_LOW (simple hop onto surface)
      get minX() { return this.x - this.width / 2; },
      get maxX() { return this.x + this.width / 2; },
      get minZ() { return this.z - this.depth / 2; },
      get maxZ() { return this.z + this.depth / 2; },
    },
    {
      id: 'block_mid',
      kind: 'mid' as ObstacleKind,
      x: 1.0,
      z: -0.4,
      width: 1.8,
      depth: 1.4,
      height: 0.95, // 0.75–1.10 m -> JUMP_ON_MID (waist-high jump onto surface with impulse)
      get minX() { return this.x - this.width / 2; },
      get maxX() { return this.x + this.width / 2; },
      get minZ() { return this.z - this.depth / 2; },
      get maxZ() { return this.z + this.depth / 2; },
    },
  ],
  // High walls taller than mannequin (~1.75m) with detectable top ledge for LEDGE_HANG -> CLIMB_UP
  ledgeWalls: [
    {
      id: 'wall_ledge',
      x: -5.2,
      z: -3.6,
      width: 2.0,
      depth: 1.6,
      height: 2.35,
      get minX() { return this.x - this.width / 2; },
      get maxX() { return this.x + this.width / 2; },
      get minZ() { return this.z - this.depth / 2; },
      get maxZ() { return this.z + this.depth / 2; },
    },
  ],
  // Walkable standing staircase (6 wide steps + top landing) positioned in open space beside the vertical ladder
  stairs: {
    x: 6.6,
    width: 2.2,
    startZ: -0.8,
    stepDepth: 0.56,
    stepHeight: 0.22,
    stepCount: 6,
    landingDepth: 1.6,
  },
  stairSteps: [
    { index: 1, minX: 5.5, maxX: 7.7, minZ: -1.36, maxZ: -0.8, topY: 0.22, isLanding: false },
    { index: 2, minX: 5.5, maxX: 7.7, minZ: -1.92, maxZ: -1.36, topY: 0.44, isLanding: false },
    { index: 3, minX: 5.5, maxX: 7.7, minZ: -2.48, maxZ: -1.92, topY: 0.66, isLanding: false },
    { index: 4, minX: 5.5, maxX: 7.7, minZ: -3.04, maxZ: -2.48, topY: 0.88, isLanding: false },
    { index: 5, minX: 5.5, maxX: 7.7, minZ: -3.6, maxZ: -3.04, topY: 1.1, isLanding: false },
    { index: 6, minX: 5.5, maxX: 7.7, minZ: -5.2, maxZ: -3.6, topY: 1.32, isLanding: true },
  ],
} as const;

export type GymStairStep = (typeof GYM_PROPS.stairSteps)[number];

export type GymLedgeWall = (typeof GYM_PROPS.ledgeWalls)[number];

export type GymObstacle = (typeof GYM_PROPS.obstacles)[number];

/**
 * Classifies an obstacle height into its JUMP sub-variant without touching CLIMB.
 */
export function classifyObstacleJump(height: number): JumpVariant | null {
  if (height < 0.45) return 'VAULT_LOW';
  if (height >= 0.45 && height <= 0.65) return 'JUMP_ON_LOW';
  if (height >= 0.75 && height <= 1.1) return 'JUMP_ON_MID';
  return null;
}

/**
 * Detects the nearest obstacle directly ahead within a short frontal range.
 * Ignores obstacles the character is already standing on top of.
 */
export function detectObstacleAhead(
  sim: Pick<GymCharacterState, 'x' | 'y' | 'z' | 'yaw' | 'horizontalSpeed'>,
  wishX = 0,
  wishZ = 0
): GymObstacle | null {
  const wishMag = Math.hypot(wishX, wishZ);
  // Strict rule: never trigger obstacle jumps without intentional directional movement input
  if (wishMag < 0.25) return null;

  const moveDirX = wishX / wishMag;
  const moveDirZ = wishZ / wishMag;
  const maxRange = sim.horizontalSpeed > 8.0 ? 2.15 : 1.75;

  let best: GymObstacle | null = null;
  let bestDist = Infinity;

  for (const obs of GYM_PROPS.obstacles) {
    // Skip if already standing near or above the top surface
    if (sim.y >= obs.height - 0.12) continue;

    // Nearest point on obstacle footprint in XZ
    const cx = Math.max(obs.minX, Math.min(sim.x, obs.maxX));
    const cz = Math.max(obs.minZ, Math.min(sim.z, obs.maxZ));
    const dx = cx - sim.x;
    const dz = cz - sim.z;
    const dist = Math.hypot(dx, dz);
    if (dist > maxRange) continue;

    // Skip if character is far off the side face (prevents alley/gap corner snags)
    const sideGapX = Math.max(0, obs.minX - sim.x, sim.x - obs.maxX);
    if (sideGapX > 0.22) continue;

    // Require movement input pointing reasonably toward the obstacle: dot(moveDir, toObstacle) > 0.45
    if (dist > 0.08) {
      const dot = (dx * moveDirX + dz * moveDirZ) / dist;
      if (dot <= 0.45) continue;
    } else {
      const cxObs = obs.x - sim.x;
      const czObs = obs.z - sim.z;
      const cDist = Math.hypot(cxObs, czObs);
      if (cDist > 1e-4) {
        const toCenterDot = (cxObs * moveDirX + czObs * moveDirZ) / cDist;
        if (toCenterDot <= 0.45) continue;
      }
    }

    if (dist < bestDist) {
      bestDist = dist;
      best = obs;
    }
  }
  return best;
}

export const CLIMB_EXIT_DURATION = 0.65; // easy-to-tune top-out duration (~0.60–0.70s)
export const JUMP_LAND_COOLDOWN = 0.18; // mandatory landing absorption window (~0.14–0.22s)

export const GYM_PHYSICS = {
  jogSpeed: 7.45, // agile Genshin-style trot (+20% vs 6.2 m/s; default movement)
  sprintSpeed: 11.2, // faster high-impulse athletic sprint (Shift / CORRER)
  accelGround: 24,
  decelGround: 20,
  accelAir: 10,
  gravity: 22,
  jumpVelocity: 8.2,
  coyoteTime: 0.12,
  jumpBufferTime: 0.14,
  jumpCooldown: JUMP_LAND_COOLDOWN,
  takeoffDuration: 0.11,
  punchDuration: 0.46,
  ladderSpeed: 2.2,
  crestDuration: CLIMB_EXIT_DURATION,
} as const;

export function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function normalizeAngle(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  return current + normalizeAngle(target - current) * (1 - Math.exp(-lambda * dt));
}

export function smoothStep01(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
}

/**
 * === RELAXED ANATOMICAL 5-PHASE WALK CYCLE (single walkPhase u in [0, 1)) ===
 * Periodic C1 Catmull-Rom spline across 8 knots so limb velocities NEVER stall
 * at keyframes (no robotic stop-go feel!) and ZERO sin() is stacked onto damp().
 *
 *   u = 0.000  Contact (L heel strike, R extended toe-off, R arm forward)
 *   u = 0.125  Down / Recoil (weight shift over L leg, soft ~20° loading bend)
 *   u = 0.250  Passing / Mid-stance (L vertical support, R bent knee clears floor)
 *   u = 0.375  Push-off / Up (L ankle push lifts heel, CoM peaks)
 *   u = 0.500  Next Contact (mirrored: R heel strike, L trailing extension)
 *   u = 0.625  Swing Lift (L knee folds smoothly to lift foot cleanly)
 *   u = 0.750  Swing Passing (L bent knee glides past R stance leg)
 *   u = 0.875  Swing Reach (L pendulum swings forward preparing heel strike)
 *
 * AXIS CALIBRATION NOTE (rig local forward = +Z, rest limbs hang along -Y):
 *   - hipX      (X): NEGATIVE swings thigh FORWARD (+Z); POSITIVE swings BACK (-Z).
 *   - kneeX     (X): POSITIVE bends shin BACKWARD (human knee flexion). Never negative!
 *   - footX     (X): NEGATIVE lifts toes UP (dorsiflexion); POSITIVE points toes DOWN (push-off).
 *   - shoulderX (X): NEGATIVE swings arm FORWARD (+Z); POSITIVE swings BACK (-Z).
 *   - shoulderZ (Z): +left / -right pushes arms outward away from ribs (relaxed clearance).
 *   - elbowX    (X): NEGATIVE bends forearm FORWARD/UP. Never positive!
 *   - hipsX     (m): POSITIVE shifts pelvis LEFT (+X); NEGATIVE shifts RIGHT (-X).
 *   - hipsYaw / spineYaw (Y): NEGATIVE brings LEFT side forward; POSITIVE brings RIGHT forward.
 * If knees or ankles ever appear inverted on another rig, flip ONLY the sign of kneeX / footX.
 */
interface WalkLegKey {
  u: number;
  hipX: number;
  kneeX: number;
  footX: number;
  // Alive pelvis & torso motion over the cycle
  hipsX: number; // lateral weight shift toward stance leg (m)
  hipsRoll: number;
  hipsYaw: number;
  spineYaw: number;
  spinePitch: number;
  // Opposite loose arm counterweight (right arm tracks left leg at u=0.0)
  oppShoulderX: number;
  oppElbowX: number;
}

const WALK_LEG_KEYS: readonly WalkLegKey[] = [
  {
    // 1. Contact — wide relaxed left heel strike (toes UP), right arm swung forward
    u: 0.0,
    hipX: -0.5,
    kneeX: 0.08,
    footX: 0.14, // world foot angle ~ -16° (heel strike, toes lifted naturally)
    hipsX: 0.012,
    hipsRoll: -0.024,
    hipsYaw: -0.125, // left hip clearly forward (+Z)
    spineYaw: 0.165, // right shoulder clearly forward (+Z)
    spinePitch: 0.04,
    oppShoulderX: -0.52, // generous relaxed forward counterweight
    oppElbowX: -0.52, // soft natural elbow bend on forward swing
  },
  {
    // 2. Down / Recoil — weight shifts onto left stance leg, gentle ~20° loading knee bend
    u: 0.125,
    hipX: -0.34,
    kneeX: 0.36,
    footX: -0.02, // world foot angle 0° (planted flat)
    hipsX: 0.036, // pelvis shifts visibly over supporting left leg
    hipsRoll: -0.056, // natural free-side pelvic drop
    hipsYaw: -0.075,
    spineYaw: 0.095,
    spinePitch: 0.055,
    oppShoulderX: -0.28,
    oppElbowX: -0.4,
  },
  {
    // 3. Passing / Mid-stance — left leg nearly vertical supporting full body weight
    u: 0.25,
    hipX: -0.02,
    kneeX: 0.1,
    footX: -0.08, // world foot angle 0° (flat grounded)
    hipsX: 0.032,
    hipsRoll: -0.042,
    hipsYaw: 0.0,
    spineYaw: 0.0,
    spinePitch: 0.035,
    oppShoulderX: 0.04,
    oppElbowX: -0.26,
  },
  {
    // 4. Push-off / Up — trailing ankle push lifts heel smoothly as CoM rises
    u: 0.375,
    hipX: 0.28,
    kneeX: 0.14,
    footX: 0.04, // world foot angle +26° (heel lifted, toes pushing floor)
    hipsX: 0.012,
    hipsRoll: 0.018,
    hipsYaw: 0.08,
    spineYaw: -0.105,
    spinePitch: 0.03,
    oppShoulderX: 0.3,
    oppElbowX: -0.2,
  },
  {
    // 5. Next Contact (this leg is now trailing rear extension / toe-off!)
    u: 0.5,
    hipX: 0.4,
    kneeX: 0.3,
    footX: -0.14, // world foot angle +32° (rear knee relaxed, toe trailing cleanly)
    hipsX: -0.012,
    hipsRoll: 0.024,
    hipsYaw: 0.125,
    spineYaw: -0.165,
    spinePitch: 0.04,
    oppShoulderX: 0.44, // loose backward arm swing
    oppElbowX: -0.16,
  },
  {
    // 6. Swing Lift — natural relaxed pendulum fold clears floor generously
    u: 0.625,
    hipX: 0.2,
    kneeX: 0.94,
    footX: -0.1,
    hipsX: -0.036,
    hipsRoll: 0.056,
    hipsYaw: 0.075,
    spineYaw: -0.095,
    spinePitch: 0.055,
    oppShoulderX: 0.24,
    oppElbowX: -0.22,
  },
  {
    // 7. Swing Passing — bent leg glides smoothly forward past vertical stance leg
    u: 0.75,
    hipX: -0.22,
    kneeX: 0.92,
    footX: -0.24,
    hipsX: -0.032,
    hipsRoll: 0.042,
    hipsYaw: 0.0,
    spineYaw: 0.0,
    spinePitch: 0.035,
    oppShoulderX: -0.06,
    oppElbowX: -0.34,
  },
  {
    // 8. Swing Reach — full relaxed forward extension ready to roll onto heel
    u: 0.875,
    hipX: -0.52,
    kneeX: 0.24,
    footX: -0.12,
    hipsX: -0.012,
    hipsRoll: -0.018,
    hipsYaw: -0.08,
    spineYaw: 0.105,
    spinePitch: 0.03,
    oppShoulderX: -0.36,
    oppElbowX: -0.46,
  },
];

// Rig leg dimensions mirrored from ueMannequin.ts for exact closed-chain floor grounding
const WALK_HIPS_REST_Y = 0.94;
const WALK_HIP_OFFSET_Y = -0.02;
const WALK_THIGH_LEN = 0.44;
const WALK_SHIN_LEN = 0.42;

function lerpKey(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Periodic C1 Catmull-Rom interpolation: continuous velocity through every keyframe
 * so walking feels like a natural fluid pendulum (zero stop-go robotic pause!).
 */
function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function lowestWalkFootY(hipX: number, kneeX: number, footX: number): number {
  const a1 = hipX;
  const a2 = hipX + kneeX;
  const a3 = a2 + footX;
  const ankleY = WALK_HIP_OFFSET_Y - WALK_THIGH_LEN * Math.cos(a1) - WALK_SHIN_LEN * Math.cos(a2);
  const heelY = ankleY - 0.06 * Math.cos(a3) + 0.055 * Math.sin(a3);
  const toeY = ankleY - 0.06 * Math.cos(a3) - 0.165 * Math.sin(a3);
  return Math.min(heelY, toeY);
}

function sampleWalkLegKnot(
  uRaw: number
): {
  hipX: number;
  kneeX: number;
  footX: number;
  hipsX: number;
  hipsRoll: number;
  hipsYaw: number;
  spineYaw: number;
  spinePitch: number;
  oppShoulderX: number;
  oppElbowX: number;
} {
  const u = ((uRaw % 1) + 1) % 1;
  const count = WALK_LEG_KEYS.length;
  const scaled = u * count;
  const i1 = Math.floor(scaled) % count;
  const i0 = (i1 - 1 + count) % count;
  const i2 = (i1 + 1) % count;
  const i3 = (i1 + 2) % count;
  const t = scaled - Math.floor(scaled);
  const k0 = WALK_LEG_KEYS[i0];
  const k1 = WALK_LEG_KEYS[i1];
  const k2 = WALK_LEG_KEYS[i2];
  const k3 = WALK_LEG_KEYS[i3];

  return {
    hipX: catmullRom(k0.hipX, k1.hipX, k2.hipX, k3.hipX, t),
    kneeX: Math.max(0.05, catmullRom(k0.kneeX, k1.kneeX, k2.kneeX, k3.kneeX, t)),
    footX: catmullRom(k0.footX, k1.footX, k2.footX, k3.footX, t),
    hipsX: catmullRom(k0.hipsX, k1.hipsX, k2.hipsX, k3.hipsX, t),
    hipsRoll: catmullRom(k0.hipsRoll, k1.hipsRoll, k2.hipsRoll, k3.hipsRoll, t),
    hipsYaw: catmullRom(k0.hipsYaw, k1.hipsYaw, k2.hipsYaw, k3.hipsYaw, t),
    spineYaw: catmullRom(k0.spineYaw, k1.spineYaw, k2.spineYaw, k3.spineYaw, t),
    spinePitch: catmullRom(k0.spinePitch, k1.spinePitch, k2.spinePitch, k3.spinePitch, t),
    oppShoulderX: catmullRom(
      k0.oppShoulderX,
      k1.oppShoulderX,
      k2.oppShoulderX,
      k3.oppShoulderX,
      t
    ),
    oppElbowX: Math.min(
      -0.08,
      catmullRom(k0.oppElbowX, k1.oppElbowX, k2.oppElbowX, k3.oppElbowX, t)
    ),
  };
}

/**
 * Evaluates the relaxed 5-phase anatomical WALK pose at a SINGLE phase `u` in [0, 1).
 * Uses periodic C1 Catmull-Rom splines (zero stacked sin(), zero jitter) and exact
 * closed-chain vertical grounding so stance feet sit flush at y = 0.00m.
 */
export function sampleWalkCyclePose(u: number, out: GymPose, blend = 1): void {
  const k = Math.max(0, Math.min(1, blend));
  const L = sampleWalkLegKnot(u);
  const R = sampleWalkLegKnot(u + 0.5);

  const lHipX = L.hipX * k;
  const lKneeX = lerpKey(0.04, L.kneeX, k);
  const lFootX = L.footX * k;

  const rHipX = R.hipX * k;
  const rKneeX = lerpKey(0.04, R.kneeX, k);
  const rFootX = R.footX * k;

  // Exact closed-chain CoM height: plants whichever foot is lowest strictly on y = 0.00m!
  const lowestFoot = Math.min(
    lowestWalkFootY(lHipX, lKneeX, lFootX),
    lowestWalkFootY(rHipX, rKneeX, rFootX)
  );
  const groundedHipsY = -(WALK_HIPS_REST_Y + lowestFoot);

  out.hipsX = L.hipsX * k;
  out.hipsY = groundedHipsY;
  out.hipsPitch = 0;
  out.hipsRoll = L.hipsRoll * k;
  out.hipsYaw = L.hipsYaw * k;

  out.spinePitch = L.spinePitch * k;
  // Counter-tilt shoulders softly against pelvic drop so upper body breathes naturally
  out.spineRoll = -L.hipsRoll * 0.78 * k;
  out.spineYaw = L.spineYaw * k;

  // Keep gaze steady forward compensating pelvis + torso counter-rotation
  out.headPitch = -L.spinePitch * 0.7 * k;
  out.headYaw = -(L.hipsYaw + L.spineYaw) * 0.88 * k;

  out.leftHipX = lHipX;
  out.leftHipZ = 0.025;
  out.leftKneeX = lKneeX;
  out.leftFootX = lFootX;

  out.rightHipX = rHipX;
  out.rightHipZ = -0.025;
  out.rightKneeX = rKneeX;
  out.rightFootX = rFootX;

  // Relaxed loose arm counterweight (shoulders abducted away from ribs, soft elbow bend)
  out.rightShoulderX = L.oppShoulderX * k;
  out.rightShoulderZ = -0.185 - Math.max(0, -L.oppShoulderX) * 0.04 * k;
  out.rightShoulderPushZ = 0;
  out.rightElbowX = lerpKey(-0.18, L.oppElbowX, k);
  out.rightHandX = 0;

  out.leftShoulderX = R.oppShoulderX * k;
  out.leftShoulderZ = 0.185 + Math.max(0, -R.oppShoulderX) * 0.04 * k;
  out.leftShoulderPushZ = 0;
  out.leftElbowX = lerpKey(-0.18, R.oppElbowX, k);
  out.leftHandX = 0;
}

const JOG_CYCLE_LEN = 3.55; // ~2.10 full cycles/sec at 7.45 m/s (+20% cadence, root travel locked to stride)
const SPRINT_CYCLE_LEN = 4.25; // ~2.64 full cycles/sec at 11.2 m/s (high-impulse sprint)

/**
 * Separated master RUN_CONFIG (reference) and derived JOG_CONFIG (light action-RPG jog).
 * JOG lowers stride span, flight lift, lean, and pelvis yaw/roll to eliminate race-walking.
 */
export interface LocomotionConfig {
  readonly speed: number;
  readonly cycleLen: number;
  readonly strideScale: number;
  readonly kneeFlexBias: number; // organic bend added during stance absorption
  readonly kneeSwingScale: number; // swing heel kick-up multiplier
  readonly footScale: number;
  readonly flightLift: number; // Up/Peak (t=0.375/0.875) vertical hip rise (m)
  readonly downDip: number; // Down (t=0.125/0.625) vertical hip drop (m)
  readonly spinePitchBase: number; // forward lean rad (~8° JOG, ~18° RUN)
  readonly spinePitchWave: number; // dynamic forward-lean oscillation amplitude
  readonly hipsYawScale: number; // pelvis rotate Y scale (low on JOG -> no race-walking!)
  readonly hipsRollScale: number; // pelvis rotate Z scale
  readonly spineYawScale: number;
  readonly spineRollScale: number;
  readonly armSwingScale: number;
  readonly armBackBoost: number; // extra rear shoulder clearance past torso line (no hard clamp)
  readonly elbowFrontFlex: number; // closed elbow bend (rad, positive magnitude) on forward drive
  readonly elbowBackFlex: number; // opened/extended elbow bend (rad, positive magnitude) on backswing
  readonly elbowPhaseLag: number; // subtle overlapping forearm drag (rad)
  readonly shoulderOutBase: number; // outward clearance from ribs (rad)
  readonly shoulderArcWave: number; // relaxed lateral/diagonal arc (anti-piston)
  readonly shoulderExtremeFlare: number; // slight outward arm opening at swing extremes (sprint drive)
  readonly shoulderPumpPush: number; // subtle forward/back shoulder socket pump (m)
}

export const RUN_CONFIG: LocomotionConfig = {
  speed: 11.2,
  cycleLen: SPRINT_CYCLE_LEN,
  strideScale: 1.22, // longer explosive sprint stride
  kneeFlexBias: 0.0,
  kneeSwingScale: 1.22, // higher knee drive & heel kick-up
  footScale: 1.12,
  flightLift: 0.118, // explicit parabolic airborne flight arc (both feet cleanly off ground)
  downDip: -0.066, // deeper elastic knee/hip absorption on landing
  spinePitchBase: 0.48, // splits to hips ~0.096 rad, waist+chest ~0.384 rad, head ~-0.422 rad
  spinePitchWave: 0.062,
  hipsYawScale: 1.12, // punchier athletic counter-twist
  hipsRollScale: 1.0, // ±0.038 rad gentle roll peaking at Passing
  spineYawScale: 1.15,
  spineRollScale: 0.88,
  armSwingScale: 1.22, // strong forward/back sprint swing
  armBackBoost: 1.2, // lets shoulder sweep clearly behind torso line
  elbowFrontFlex: 1.62, // compact drive bend at front
  elbowBackFlex: 0.28, // opens/extends (~0.25..0.55 rad) on backswing
  elbowPhaseLag: 0.07,
  shoulderOutBase: 0.11, // close to torso (anti-robot!)
  shoulderArcWave: 0.03,
  shoulderExtremeFlare: 0.022, // subtle athletic flare without wide robot arms
  shoulderPumpPush: 0.028,
};

export const JOG_CONFIG: LocomotionConfig = {
  speed: 7.45,
  cycleLen: JOG_CYCLE_LEN,
  strideScale: 0.9, // agile light-run stride (trimmed slightly vs old run)
  kneeFlexBias: 0.04, // organic soft bend on absorption (never locked straight!)
  kneeSwingScale: 0.92,
  footScale: 0.9,
  flightLift: 0.044, // subtle brief micro-flight (never floats wildly)
  downDip: -0.046, // springy elastic absorption on landing
  spinePitchBase: 0.24, // ~13.7° agile forward lean (splits hips 0.048, waist+chest 0.192, head -0.211)
  spinePitchWave: 0.04,
  hipsYawScale: 0.56, // trimmed pelvis yaw (eliminates race-walking wag!)
  hipsRollScale: 0.62, // subtle lateral roll
  spineYawScale: 0.68,
  spineRollScale: 0.62,
  armSwingScale: 0.92, // lively dynamic arm swing
  armBackBoost: 1.2, // natural rear swing past torso line (no clipped backstop)
  elbowFrontFlex: 1.4, // closed forward drive
  elbowBackFlex: 0.4, // extended backswing (no rigid L-arm!)
  elbowPhaseLag: 0.06,
  shoulderOutBase: 0.1, // relaxed close to ribs
  shoulderArcWave: 0.028, // soft natural curve
  shoulderExtremeFlare: 0.01,
  shoulderPumpPush: 0.012,
};

/**
 * Master 16-frame normalized RUN cycle (8 knots across t in [0, 1)):
 *   t = 0.000 (f0)  Contact   : open stride, hips yaw toward front leg, chest opposite, brief float
 *   t = 0.125 (f2)  Down      : lowest Y, peak forward lean (lagged X), support knee absorbs weight
 *   t = 0.250 (f4)  Passing   : rotate Y = 0 (pelvis & chest), peak lateral rotate Z, bent swing leg
 *   t = 0.375 (f6)  Up / Peak : highest Y, clear airborne flight (both feet off ground in RUN)
 *   t = 0.500 (f8)  Contact R : mirrored trailing push-off for left leg
 *   t = 0.625 (f10) Swing Fold: high knee pickup folding cleanly behind body
 *   t = 0.750 (f12) Swing Pass: bent knee glides past passing without touching floor
 *   t = 0.875 (f14) Swing Reach: opens smoothly forward preparing next contact
 */
interface RunMasterKey {
  hipX: number;
  kneeX: number;
  footX: number;
  hipsYNorm: number; // -1 (Down) .. +1 (Up/Peak)
  hipsYaw: number; // 0 strictly at Passing (t=0.25 / 0.75)
  hipsRoll: number; // peaks strictly at Passing (t=0.25 / 0.75)
  spineYaw: number; // 0 strictly at Passing (t=0.25 / 0.75)
  spinePitchNorm: number; // -1..+1 wave sampled with lag (t - 0.0625)
  oppShoulderX: number; // right arm when left leg is at t
  oppElbowOff: number;
}

const RUN_MASTER_KEYS: readonly RunMasterKey[] = [
  // f0  Contact (t = 0.000)
  {
    hipX: -0.82,
    kneeX: 0.24,
    footX: -0.22,
    hipsYNorm: 0.08,
    hipsYaw: -0.12,
    hipsRoll: 0.0,
    spineYaw: 0.16,
    spinePitchNorm: -0.2,
    oppShoulderX: -0.92,
    oppElbowOff: -0.24,
  },
  // f2  Down (t = 0.125) — lowest vertical CoM, flexed knee absorbs impact, flat sole
  {
    hipX: -0.48,
    kneeX: 0.6,
    footX: -0.14,
    hipsYNorm: -1.0,
    hipsYaw: -0.06,
    hipsRoll: -0.025,
    spineYaw: 0.08,
    spinePitchNorm: 1.0,
    oppShoulderX: -0.38,
    oppElbowOff: -0.12,
  },
  // f4  Passing (t = 0.250) — rotate Y = 0, peak lateral rotate Z, flat grounded sole
  {
    hipX: -0.02,
    kneeX: 0.26,
    footX: -0.22,
    hipsYNorm: 0.15,
    hipsYaw: 0.0,
    hipsRoll: -0.038,
    spineYaw: 0.0,
    spinePitchNorm: 0.15,
    oppShoulderX: 0.06,
    oppElbowOff: 0.0,
  },
  // f6  Up / Peak (t = 0.375) — highest vertical CoM, airborne flight in RUN
  {
    hipX: 0.56,
    kneeX: 0.18,
    footX: 0.36,
    hipsYNorm: 1.0,
    hipsYaw: 0.07,
    hipsRoll: -0.016,
    spineYaw: -0.1,
    spinePitchNorm: -0.8,
    oppShoulderX: 0.58,
    oppElbowOff: 0.08,
  },
  // f8  Next Contact (t = 0.500) — left leg trailing extension / toe-off
  {
    hipX: 0.82,
    kneeX: 0.34,
    footX: 0.3,
    hipsYNorm: 0.08,
    hipsYaw: 0.12,
    hipsRoll: 0.0,
    spineYaw: -0.16,
    spinePitchNorm: -0.2,
    oppShoulderX: 0.84,
    oppElbowOff: 0.1,
  },
  // f10 Swing Fold (t = 0.625)
  {
    hipX: 0.34,
    kneeX: 1.54,
    footX: 0.14,
    hipsYNorm: -1.0,
    hipsYaw: 0.06,
    hipsRoll: 0.025,
    spineYaw: -0.08,
    spinePitchNorm: 1.0,
    oppShoulderX: 0.32,
    oppElbowOff: 0.02,
  },
  // f12 Swing Passing (t = 0.750) — rotate Y = 0, opposite peak lateral rotate Z
  {
    hipX: -0.36,
    kneeX: 1.36,
    footX: -0.16,
    hipsYNorm: 0.15,
    hipsYaw: 0.0,
    hipsRoll: 0.038,
    spineYaw: 0.0,
    spinePitchNorm: 0.15,
    oppShoulderX: -0.22,
    oppElbowOff: -0.1,
  },
  // f14 Swing Reach (t = 0.875)
  {
    hipX: -0.88,
    kneeX: 0.48,
    footX: -0.24,
    hipsYNorm: 1.0,
    hipsYaw: -0.07,
    hipsRoll: 0.016,
    spineYaw: 0.1,
    spinePitchNorm: -0.8,
    oppShoulderX: -0.72,
    oppElbowOff: -0.22,
  },
];

function sampleRunMasterChannel(
  tRaw: number,
  pick: (k: RunMasterKey) => number
): number {
  const t = ((tRaw % 1) + 1) % 1;
  const count = RUN_MASTER_KEYS.length;
  const scaled = t * count;
  const i1 = Math.floor(scaled) % count;
  const i0 = (i1 - 1 + count) % count;
  const i2 = (i1 + 1) % count;
  const i3 = (i1 + 2) % count;
  const f = scaled - Math.floor(scaled);
  return catmullRom(
    pick(RUN_MASTER_KEYS[i0]),
    pick(RUN_MASTER_KEYS[i1]),
    pick(RUN_MASTER_KEYS[i2]),
    pick(RUN_MASTER_KEYS[i3]),
    f
  );
}

/**
 * Evaluates a single normalized phase t in [0, 1) using the master 16-frame RUN spline
 * with explicit anti-robot secondary lags:
 *   - spinePitch (rotate X) lagged by 1 frame (t - 0.0625)
 *   - spineRoll  (rotate Z) lagged by 2 frames (t - 0.125)
 * Zero sin() stacked onto damp/lerp!
 */
export function sampleLocomotionFromConfig(
  tRaw: number,
  cfg: LocomotionConfig,
  out: GymPose
): void {
  const t = ((tRaw % 1) + 1) % 1;
  const tOpp = t + 0.5;
  // Anti-robot overlapping phase offsets for secondary torso rotations
  const tLagPitch = t - 0.0625; // 1/16 cycle lag on rotate X
  const tLagRoll = t - 0.125; // 2/16 cycle lag (one step later) on rotate Z

  const lHipX = sampleRunMasterChannel(t, (k) => k.hipX) * cfg.strideScale;
  const lKneeRaw = sampleRunMasterChannel(t, (k) => k.kneeX);
  const lKneeX = Math.max(0.08, cfg.kneeFlexBias + lKneeRaw * cfg.kneeSwingScale);
  const lFootX = sampleRunMasterChannel(t, (k) => k.footX) * cfg.footScale;

  const rHipX = sampleRunMasterChannel(tOpp, (k) => k.hipX) * cfg.strideScale;
  const rKneeRaw = sampleRunMasterChannel(tOpp, (k) => k.kneeX);
  const rKneeX = Math.max(0.08, cfg.kneeFlexBias + rKneeRaw * cfg.kneeSwingScale);
  const rFootX = sampleRunMasterChannel(tOpp, (k) => k.footX) * cfg.footScale;

  const yNorm = sampleRunMasterChannel(t, (k) => k.hipsYNorm);
  const clampedY = Math.max(-1, Math.min(1, yNorm));
  // Elastic stance compression (<0) and smooth parabolic flight lift (>0)
  let hipsY =
    clampedY >= 0
      ? Math.pow(clampedY, 0.8) * cfg.flightLift
      : -Math.pow(-clampedY, 0.86) * Math.abs(cfg.downDip);

  // Exact analytic heel/toe floor-clearance guard (zero shoe clipping on UE grid)
  const minFootY = (hipX: number, kneeX: number, footX: number) => {
    const a1 = hipX;
    const a2 = hipX + kneeX;
    const a3 = a2 + footX;
    const ay = WALK_HIP_OFFSET_Y - WALK_THIGH_LEN * Math.cos(a1) - WALK_SHIN_LEN * Math.cos(a2);
    const heelY = WALK_HIPS_REST_Y + hipsY + ay - WALK_FOOT_SOLE_Y * Math.cos(a3) + 0.055 * Math.sin(a3);
    const toeY = WALK_HIPS_REST_Y + hipsY + ay - WALK_FOOT_SOLE_Y * Math.cos(a3) - 0.165 * Math.sin(a3);
    return Math.min(heelY, toeY);
  };
  const lowestSoleY = Math.min(
    minFootY(lHipX, lKneeX, lFootX),
    minFootY(rHipX, rKneeX, rFootX)
  );
  if (lowestSoleY < 0.002) {
    hipsY += 0.002 - lowestSoleY;
  }

  const hipsYaw = sampleRunMasterChannel(t, (k) => k.hipsYaw) * cfg.hipsYawScale;
  const hipsRoll = sampleRunMasterChannel(t, (k) => k.hipsRoll) * cfg.hipsRollScale;
  const spineYaw = sampleRunMasterChannel(t, (k) => k.spineYaw) * cfg.spineYawScale;
  const totalLean =
    cfg.spinePitchBase +
    sampleRunMasterChannel(tLagPitch, (k) => k.spinePitchNorm) * cfg.spinePitchWave;
  const spineRoll =
    -sampleRunMasterChannel(tLagRoll, (k) => k.hipsRoll) * cfg.spineRollScale;

  // Opposite arms derived strictly from the same normalized master cycle
  const rArmRaw = sampleRunMasterChannel(t, (k) => k.oppShoulderX);
  const rElbOff = sampleRunMasterChannel(t, (k) => k.oppElbowOff);
  const lArmRaw = sampleRunMasterChannel(tOpp, (k) => k.oppShoulderX);
  const lElbOff = sampleRunMasterChannel(tOpp, (k) => k.oppElbowOff);

  // Relaxed lateral/diagonal arm arc + subtle extreme flare/pump for sprint impulse
  const rAbs = Math.min(1, Math.abs(rArmRaw));
  const lAbs = Math.min(1, Math.abs(lArmRaw));
  const rArc = (1 - rAbs) * cfg.shoulderArcWave + rAbs * cfg.shoulderExtremeFlare;
  const lArc = (1 - lAbs) * cfg.shoulderArcWave + lAbs * cfg.shoulderExtremeFlare;

  out.hipsX = 0; // exact center symmetry -> zero lateral foot drift!
  out.hipsY = hipsY;
  out.hipsRoll = hipsRoll;
  out.hipsYaw = hipsYaw;

  // Split counter-twist & lateral roll smoothly across waist (42%) and chest (58%)
  out.spineRoll = spineRoll * 0.42;
  out.spineYaw = spineYaw * 0.42;
  out.chestRoll = spineRoll * 0.58;
  out.chestYaw = spineYaw * 0.58;
  const yNormLag = sampleRunMasterChannel(tLagPitch, (k) => k.hipsYNorm);
  out.chestLift = yNormLag * 0.012; // elastic ribcage follow-through a beat behind pelvis bounce

  // Distribute forward lean across pelvis (mild), waist (lower spine), chest (primary), and head (gaze comp)
  applyDistributedTorsoLean(totalLean, out);
  out.headYaw = -(hipsYaw + spineYaw) * 0.85;

  // Compensate parent hipsPitch so both thighs preserve exact world-space ground angles
  out.leftHipX = lHipX - out.hipsPitch;
  out.leftHipZ = 0.012;
  out.leftKneeX = lKneeX;
  out.leftFootX = lFootX;
  // Articulated toe/metatarsal bend during trailing push-off (negative X bends toes upward)
  const lPush = Math.max(0, Math.min(1, (lHipX - 0.14) / 0.55));
  const lToeFlex = Math.max(0, Math.min(1, (lFootX - 0.04) / 0.28));
  out.leftToeX = -(Math.max(lPush, lToeFlex) * (0.28 + 0.18 * (cfg.strideScale > 0.9 ? 1 : 0)));

  out.rightHipX = rHipX - out.hipsPitch;
  out.rightHipZ = -0.012;
  out.rightKneeX = rKneeX;
  out.rightFootX = rFootX;
  const rPush = Math.max(0, Math.min(1, (rHipX - 0.14) / 0.55));
  const rToeFlex = Math.max(0, Math.min(1, (rFootX - 0.04) / 0.28));
  out.rightToeX = -(Math.max(rPush, rToeFlex) * (0.28 + 0.18 * (cfg.strideScale > 0.9 ? 1 : 0)));

  // Subtle clavicle lift/drop + dynamic elbow flexion linked directly to each arm's swing phase:
  // Closed bend on forward drive (armRaw < 0), smoothly opens/extends on backswing (armRaw > 0).
  const rSwingScale = rArmRaw > 0 ? cfg.armSwingScale * cfg.armBackBoost : cfg.armSwingScale;
  const rArmNorm = smoothStep01((rArmRaw + 0.85) / 1.65); // 0 = front drive, 1 = backswing
  const rFlex = lerpKey(cfg.elbowFrontFlex, cfg.elbowBackFlex, rArmNorm) - rElbOff * cfg.elbowPhaseLag;

  out.rightClavicleZ = Math.max(-0.04, Math.min(0.05, -rArmRaw * 0.032));
  out.rightShoulderX = rArmRaw * rSwingScale;
  out.rightShoulderZ = -(cfg.shoulderOutBase + rArc);
  out.rightShoulderPushZ = -rArmRaw * cfg.shoulderPumpPush;
  out.rightElbowX = -Math.max(0.22, rFlex);
  out.rightHandX = 0;

  const lSwingScale = lArmRaw > 0 ? cfg.armSwingScale * cfg.armBackBoost : cfg.armSwingScale;
  const lArmNorm = smoothStep01((lArmRaw + 0.85) / 1.65);
  const lFlex = lerpKey(cfg.elbowFrontFlex, cfg.elbowBackFlex, lArmNorm) - lElbOff * cfg.elbowPhaseLag;

  out.leftClavicleZ = Math.max(-0.05, Math.min(0.04, lArmRaw * 0.032));
  out.leftShoulderX = lArmRaw * lSwingScale;
  out.leftShoulderZ = cfg.shoulderOutBase + lArc;
  out.leftShoulderPushZ = -lArmRaw * cfg.shoulderPumpPush;
  out.leftElbowX = -Math.max(0.22, lFlex);
  out.leftHandX = 0;
}

/**
 * Anatomical 3-piece spine forward-lean split shared by JOG and RUN/SPRINT:
 * pelvis carries a mild anterior tilt, waist curves smoothly, chest carries primary lean,
 * and head counter-pitches to keep gaze level forward.
 */
export const TORSO_LEAN_RATIOS = {
  hips: 0.2,
  waist: 0.32,
  chest: 0.48,
  headComp: -0.88,
} as const;

export function applyDistributedTorsoLean(totalLean: number, out: GymPose): void {
  out.hipsPitch = totalLean * TORSO_LEAN_RATIOS.hips;
  out.spinePitch = totalLean * TORSO_LEAN_RATIOS.waist;
  out.chestPitch = totalLean * TORSO_LEAN_RATIOS.chest;
  out.headPitch = totalLean * TORSO_LEAN_RATIOS.headComp;
}

/**
 * Separate target curve for the damped torso-lean channel (independent from leg IK/cycle):
 * leans slightly deeper during absorption/push-off (Down) and softens during flight (Up).
 * Returns smaller lean in JOG than in RUN/SPRINT.
 */
export function computeTorsoLeanTarget(gaitPhase: number, speedNorm: number): number {
  const t = ((gaitPhase / (Math.PI * 2)) % 1 + 1) % 1;
  const tLagPitch = t - 0.0625;
  const jogRef = GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed;
  const jogAmp = smoothStep01(speedNorm / Math.max(0.2, jogRef * 0.8));
  const sprintT = smoothStep01((speedNorm - (jogRef + 0.04)) / (1 - (jogRef + 0.08)));

  const waveNorm = sampleRunMasterChannel(tLagPitch, (k) => k.spinePitchNorm);
  const jogLean = JOG_CONFIG.spinePitchBase + waveNorm * JOG_CONFIG.spinePitchWave;
  const runLean = RUN_CONFIG.spinePitchBase + waveNorm * RUN_CONFIG.spinePitchWave;
  return lerpKey(0.025, lerpKey(jogLean, runLean, sprintT), jogAmp);
}

const _locomotionJogTmp: GymPose = {
  hipsX: 0, hipsY: 0, hipsPitch: 0, hipsRoll: 0, hipsYaw: 0,
  spinePitch: 0, spineRoll: 0, spineYaw: 0,
  chestPitch: 0, chestRoll: 0, chestYaw: 0, chestLift: 0,
  headPitch: 0, headYaw: 0,
  leftClavicleZ: 0, leftShoulderX: 0, leftShoulderY: 0, leftShoulderZ: 0, leftShoulderPushZ: 0, leftElbowX: 0, leftHandX: 0,
  rightClavicleZ: 0, rightShoulderX: 0, rightShoulderY: 0, rightShoulderZ: 0, rightShoulderPushZ: 0, rightElbowX: 0, rightHandX: 0,
  leftHipX: 0, leftHipZ: 0, leftKneeX: 0, leftFootX: 0, leftToeX: 0,
  rightHipX: 0, rightHipZ: 0, rightKneeX: 0, rightFootX: 0, rightToeX: 0,
};

const _locomotionRunTmp: GymPose = { ..._locomotionJogTmp };

/**
 * Unified IDLE <-> JOG <-> RUN/SPRINT crossfade driven by single phase source (zero GC).
 */
export function sampleJogSprintPose(phase: number, speedNorm: number, out: GymPose): void {
  const t = ((phase / (Math.PI * 2)) % 1 + 1) % 1;
  const jogRef = GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed; // ~0.665
  const jogAmp = smoothStep01(speedNorm / Math.max(0.2, jogRef * 0.8));
  const sprintT = smoothStep01((speedNorm - (jogRef + 0.04)) / (1 - (jogRef + 0.08)));

  sampleLocomotionFromConfig(t, JOG_CONFIG, _locomotionJogTmp);
  if (sprintT > 0.001) {
    sampleLocomotionFromConfig(t, RUN_CONFIG, _locomotionRunTmp);
  }

  const blendCfg = (a: number, b: number) => (sprintT > 0.001 ? lerpKey(a, b, sprintT) : a);

  out.hipsX = 0;
  out.hipsY = blendCfg(_locomotionJogTmp.hipsY, _locomotionRunTmp.hipsY) * jogAmp;
  out.hipsPitch = blendCfg(_locomotionJogTmp.hipsPitch, _locomotionRunTmp.hipsPitch) * jogAmp;
  out.hipsRoll = blendCfg(_locomotionJogTmp.hipsRoll, _locomotionRunTmp.hipsRoll) * jogAmp;
  out.hipsYaw = blendCfg(_locomotionJogTmp.hipsYaw, _locomotionRunTmp.hipsYaw) * jogAmp;

  out.spinePitch = lerpKey(0.01, blendCfg(_locomotionJogTmp.spinePitch, _locomotionRunTmp.spinePitch), jogAmp);
  out.spineRoll = blendCfg(_locomotionJogTmp.spineRoll, _locomotionRunTmp.spineRoll) * jogAmp;
  out.spineYaw = blendCfg(_locomotionJogTmp.spineYaw, _locomotionRunTmp.spineYaw) * jogAmp;

  out.chestPitch = lerpKey(0.015, blendCfg(_locomotionJogTmp.chestPitch, _locomotionRunTmp.chestPitch), jogAmp);
  out.chestRoll = blendCfg(_locomotionJogTmp.chestRoll, _locomotionRunTmp.chestRoll) * jogAmp;
  out.chestYaw = blendCfg(_locomotionJogTmp.chestYaw, _locomotionRunTmp.chestYaw) * jogAmp;
  out.chestLift = blendCfg(_locomotionJogTmp.chestLift, _locomotionRunTmp.chestLift) * jogAmp;

  out.headPitch = lerpKey(-0.02, blendCfg(_locomotionJogTmp.headPitch, _locomotionRunTmp.headPitch), jogAmp);
  out.headYaw = blendCfg(_locomotionJogTmp.headYaw, _locomotionRunTmp.headYaw) * jogAmp;

  out.leftHipX = blendCfg(_locomotionJogTmp.leftHipX, _locomotionRunTmp.leftHipX) * jogAmp;
  out.leftHipZ = blendCfg(_locomotionJogTmp.leftHipZ, _locomotionRunTmp.leftHipZ);
  out.leftKneeX = lerpKey(0.04, blendCfg(_locomotionJogTmp.leftKneeX, _locomotionRunTmp.leftKneeX), jogAmp);
  out.leftFootX = blendCfg(_locomotionJogTmp.leftFootX, _locomotionRunTmp.leftFootX) * jogAmp;
  out.leftToeX = blendCfg(_locomotionJogTmp.leftToeX, _locomotionRunTmp.leftToeX) * jogAmp;

  out.rightHipX = blendCfg(_locomotionJogTmp.rightHipX, _locomotionRunTmp.rightHipX) * jogAmp;
  out.rightHipZ = blendCfg(_locomotionJogTmp.rightHipZ, _locomotionRunTmp.rightHipZ);
  out.rightKneeX = lerpKey(0.04, blendCfg(_locomotionJogTmp.rightKneeX, _locomotionRunTmp.rightKneeX), jogAmp);
  out.rightFootX = blendCfg(_locomotionJogTmp.rightFootX, _locomotionRunTmp.rightFootX) * jogAmp;
  out.rightToeX = blendCfg(_locomotionJogTmp.rightToeX, _locomotionRunTmp.rightToeX) * jogAmp;

  out.leftClavicleZ = blendCfg(_locomotionJogTmp.leftClavicleZ, _locomotionRunTmp.leftClavicleZ) * jogAmp;
  out.leftShoulderX = blendCfg(_locomotionJogTmp.leftShoulderX, _locomotionRunTmp.leftShoulderX) * jogAmp;
  out.leftShoulderZ = lerpKey(0.095, blendCfg(_locomotionJogTmp.leftShoulderZ, _locomotionRunTmp.leftShoulderZ), jogAmp);
  out.leftShoulderPushZ = blendCfg(_locomotionJogTmp.leftShoulderPushZ, _locomotionRunTmp.leftShoulderPushZ) * jogAmp;
  out.leftElbowX = lerpKey(-0.34, blendCfg(_locomotionJogTmp.leftElbowX, _locomotionRunTmp.leftElbowX), jogAmp);
  out.leftHandX = 0;

  out.rightClavicleZ = blendCfg(_locomotionJogTmp.rightClavicleZ, _locomotionRunTmp.rightClavicleZ) * jogAmp;
  out.rightShoulderX = blendCfg(_locomotionJogTmp.rightShoulderX, _locomotionRunTmp.rightShoulderX) * jogAmp;
  out.rightShoulderZ = lerpKey(-0.095, blendCfg(_locomotionJogTmp.rightShoulderZ, _locomotionRunTmp.rightShoulderZ), jogAmp);
  out.rightShoulderPushZ = blendCfg(_locomotionJogTmp.rightShoulderPushZ, _locomotionRunTmp.rightShoulderPushZ) * jogAmp;
  out.rightElbowX = lerpKey(-0.34, blendCfg(_locomotionJogTmp.rightElbowX, _locomotionRunTmp.rightElbowX), jogAmp);
  out.rightHandX = 0;
}

const WALK_HIPS_OFFSET_X = 0.105; // exact symmetry mirrored from ueMannequin.ts (±0.105m)
const WALK_SOFT_REACH_START = 0.975 * (WALK_THIGH_LEN + WALK_SHIN_LEN); // 0.8385m C1 soft-clamp knee start
const WALK_MAX_LEG_REACH = 0.992 * (WALK_THIGH_LEN + WALK_SHIN_LEN); // 0.853m asymptotic ceiling (never snaps!)
const WALK_FOOT_SOLE_Y = 0.06;
const WALK_SWAP_BLEND_DURATION = 0.12; // 120ms crossfade on swapAnchor (inside 80–150ms target)
const WALK_ANCHOR_LEAD_DIST = 0.365; // symmetric half-step lead (+0.365m -> -0.365m)
const WALK_LATERAL_DEADZONE = 0.002; // 2mm stance deadzone to prevent micro-shimmer corrections

/**
 * C1-continuous asymptotic upper soft clamp (tanh knee):
 * Eliminates hard cutoff pops when hip-to-anchor distance nears leg length.
 */
export function softClampUpper(
  x: number,
  softStart: number,
  hardMax: number
): { value: number; hit: boolean } {
  if (x <= softStart) return { value: x, hit: false };
  const range = Math.max(1e-4, hardMax - softStart);
  const excess = x - softStart;
  return {
    value: softStart + range * Math.tanh(excess / range),
    hit: true,
  };
}

export function createInitialFootPlantState(): FootPlantState {
  return {
    stanceFoot: 'LEFT',
    anchorX: 0,
    anchorY: 0,
    anchorZ: 0,
    blendTimer: 0,
    blendDuration: WALK_SWAP_BLEND_DURATION,
    anchorBlend: 1,
    clampHits: 0,
    initialized: false,
    halfCycleIndex: 0,
    blendFromHipX: 0,
    blendFromKneeX: 0.06,
    blendFromFootX: 0,
    blendFromHipsY: 0,
    lastHipsY: 0,
    lastLeftHipX: 0,
    lastLeftKneeX: 0.06,
    lastLeftFootX: 0,
    lastRightHipX: 0,
    lastRightKneeX: 0.06,
    lastRightFootX: 0,
    hasLastSolved: false,
    solvedHipsY: 0,
    solvedHipX: 0,
    solvedHipZ: 0,
    solvedKneeX: 0.06,
    solvedFootX: 0,
    blendFromHipZ: 0,
    lastLeftHipZ: 0.025,
    lastRightHipZ: -0.025,
    prevYaw: 0,
    turnRate: 0,
    turnWeight: 1,
    prevSoleWorldX: 0,
    prevSoleWorldZ: 0,
    hasPrevSole: false,
    footSlip: 0,
    leftDriftX: 0,
    rightDriftX: 0,
    lastStanceT: 0,
    soleWorldX: 0,
    soleWorldY: 0,
    soleWorldZ: 0,
  };
}

/**
 * Pure 2-bone sagittal analytical leg IK solver (Law of Cosines) with C1 soft-clamp reach.
 * Guarantees kneeX >= 0.04 (strictly backward human knee flexion, never locked/inverted)
 * and rolls off smoothly past 94.5% reach instead of snapping at max length.
 */
export function solveTwoBoneLegIK(
  targetZ: number,
  targetY: number,
  worldFootAngle: number
): { hipX: number; kneeX: number; footX: number; clamped: boolean } {
  const dRaw = Math.hypot(targetZ, targetY);
  const soft = softClampUpper(dRaw, WALK_SOFT_REACH_START, WALK_MAX_LEG_REACH);
  const d = Math.max(0.24, soft.value);
  const dirAngle = Math.atan2(-targetZ, -targetY);
  const cosHip = Math.max(
    -1,
    Math.min(
      1,
      (WALK_THIGH_LEN * WALK_THIGH_LEN + d * d - WALK_SHIN_LEN * WALK_SHIN_LEN) /
        (2 * WALK_THIGH_LEN * d)
    )
  );
  const hipX = dirAngle - Math.acos(cosHip);
  const cosKnee = Math.max(
    -1,
    Math.min(
      1,
      (WALK_THIGH_LEN * WALK_THIGH_LEN + WALK_SHIN_LEN * WALK_SHIN_LEN - d * d) /
        (2 * WALK_THIGH_LEN * WALK_SHIN_LEN)
    )
  );
  const kneeX = Math.max(0.04, Math.PI - Math.acos(cosKnee));
  const footX = worldFootAngle - (hipX + kneeX);
  return { hipX, kneeX, footX, clamped: soft.hit };
}

/**
 * Computes subtle heel -> flat -> ball-of-foot toe-off roll angle and sole pivot offset
 * for stance progress t in [0, 1].
 */
export function computeWalkFootRoll(stanceT: number): {
  worldFootAngle: number;
  pivotZ: number;
} {
  const t = Math.max(0, Math.min(1, stanceT));
  if (t < 0.22) {
    // Heel strike rolling cleanly down to flat plant
    const p = smoothStep01(t / 0.22);
    return {
      worldFootAngle: -0.2 * (1 - p),
      pivotZ: -0.03 * (1 - p),
    };
  }
  if (t > 0.72) {
    // Firm plant rolling forward onto ball of foot for push-off
    const p = smoothStep01((t - 0.72) / 0.28);
    return {
      worldFootAngle: 0.32 * p,
      pivotZ: 0.04 * p,
    };
  }
  // Rock-solid flat sole mid-stance
  return { worldFootAngle: 0, pivotZ: 0 };
}

/**
 * Unified right-handed root basis vectors in world XZ (matches Three.js yaw rotation:
 * local +Z forward = (sin(yaw), cos(yaw)), local -X right = (-cos(yaw), sin(yaw))).
 * Exported for exact symmetric drift assertions in unit tests.
 */
export function getRootBasis(yaw: number): {
  fwdX: number;
  fwdZ: number;
  rightX: number;
  rightZ: number;
} {
  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  return {
    fwdX: s,
    fwdZ: c,
    rightX: -c,
    rightZ: s,
  };
}

/**
 * Inverse transform from world coordinates into `hips` local space, matching
 * ueMannequin.ts XYZ Euler order: root(yaw) -> hips(hipsX, 0.94+hipsY, 0, hipsYaw, hipsRoll).
 */
function worldToHipsLocal(
  worldX: number,
  worldY: number,
  worldZ: number,
  sim: GymCharacterState,
  hipsX: number,
  hipsY: number,
  hipsYaw: number,
  hipsRoll: number
): { x: number; y: number; z: number } {
  const b = getRootBasis(sim.yaw);
  const dx = worldX - sim.x;
  const dz = worldZ - sim.z;
  // +X local = LEFT = -right, +Z local = FORWARD
  const rx = -(dx * b.rightX + dz * b.rightZ) - hipsX;
  const ry = worldY - sim.y - (WALK_HIPS_REST_Y + hipsY);
  const rz = dx * b.fwdX + dz * b.fwdZ;

  // Undo R_y(hipsYaw)
  const cy = Math.cos(hipsYaw);
  const sy = Math.sin(hipsYaw);
  const x1 = rx * cy - rz * sy;
  const y1 = ry;
  const z1 = rx * sy + rz * cy;

  // Undo R_z(hipsRoll)
  const cr = Math.cos(hipsRoll);
  const sr = Math.sin(hipsRoll);
  return {
    x: x1 * cr + y1 * sr,
    y: -x1 * sr + y1 * cr,
    z: z1,
  };
}

/**
 * Exact 3D sole world coordinates replicating ueMannequin.ts XYZ Euler hierarchy:
 * foot -> knee -> hip(hipX, 0, hipZ) -> hips(hipsX, hipsY, hipsRoll, hipsYaw) -> root(yaw).
 * Uses identical signed convention for both LEFT (+1) and RIGHT (-1).
 */
export function computeFullSoleWorld(
  sim: GymCharacterState,
  hipsX: number,
  hipsY: number,
  hipsYaw: number,
  hipsRoll: number,
  foot: StanceFoot,
  hipX: number,
  hipZ: number,
  kneeX: number,
  footX: number,
  pivotZ: number
): { wx: number; wy: number; wz: number } {
  // Foot sole contact point rotated by footX around X
  const cf = Math.cos(footX);
  const sf = Math.sin(footX);
  let px = 0;
  let py = -WALK_FOOT_SOLE_Y * cf - pivotZ * sf;
  let pz = -WALK_FOOT_SOLE_Y * sf + pivotZ * cf;

  // Add shin length and rotate by kneeX around X
  py -= WALK_SHIN_LEN;
  const ck = Math.cos(kneeX);
  const sk = Math.sin(kneeX);
  const pyk = py * ck - pz * sk;
  const pzk = py * sk + pz * ck;
  py = pyk;
  pz = pzk;

  // Add thigh length and apply hip rotation XYZ (hipZ then hipX)
  py -= WALK_THIGH_LEN;
  const chz = Math.cos(hipZ);
  const shz = Math.sin(hipZ);
  const pxz = px * chz - py * shz;
  const pyz = px * shz + py * chz;
  px = pxz;
  py = pyz;
  const chx = Math.cos(hipX);
  const shx = Math.sin(hipX);
  const pyx = py * chx - pz * shx;
  const pzx = py * shx + pz * chx;
  py = pyx;
  pz = pzx;

  // Offset to hip socket inside hips (+0.105 left, -0.105 right)
  const sideSign = foot === 'LEFT' ? 1 : -1;
  px += sideSign * WALK_HIPS_OFFSET_X;
  py += WALK_HIP_OFFSET_Y;

  // Apply hips rotation XYZ (hipsRoll around Z, then hipsYaw around Y; hipsPitch = 0)
  const cr = Math.cos(hipsRoll);
  const sr = Math.sin(hipsRoll);
  const pxr = px * cr - py * sr;
  const pyr = px * sr + py * cr;
  px = pxr;
  py = pyr;
  const cy = Math.cos(hipsYaw);
  const sy = Math.sin(hipsYaw);
  const pxy = px * cy + pz * sy;
  const pzy = -px * sy + pz * cy;
  px = pxy;
  pz = pzy;

  // Offset hips inside root
  px += hipsX;
  py += WALK_HIPS_REST_Y + hipsY;

  // Transform root local -> world using unified basis (yaw)
  const b = getRootBasis(sim.yaw);
  return {
    wx: sim.x + pz * b.fwdX - px * b.rightX,
    wy: sim.y + py,
    wz: sim.z + pz * b.fwdZ - px * b.rightZ,
  };
}

/**
 * Updates alternating stance-foot anchor (`LEFT` | `RIGHT`) on WALK contact boundaries.
 * Locks anchorWorldPos in world coordinates using symmetric unified basis offsets.
 */
function placeWalkAnchorAhead(sim: GymCharacterState, foot: StanceFoot): void {
  const fp = sim.footPlant;
  const b = getRootBasis(sim.yaw);
  const sideSign = foot === 'LEFT' ? 1 : -1;
  // Exact symmetry along root.right (+X local = LEFT = -right)
  const latRightOffset = -sideSign * WALK_HIPS_OFFSET_X;
  fp.stanceFoot = foot;
  fp.anchorX = sim.x + b.fwdX * WALK_ANCHOR_LEAD_DIST + b.rightX * latRightOffset;
  fp.anchorY = sim.groundY; // single authoritative ground source of truth!
  fp.anchorZ = sim.z + b.fwdZ * WALK_ANCHOR_LEAD_DIST + b.rightZ * latRightOffset;
  fp.hasPrevSole = false;
  fp.footSlip = 0;
}

function updateWalkFootPlant(sim: GymCharacterState, _dt: number): void {
  const fp = sim.footPlant;
  // Reset any slow-walk anchor state so JOG/SPRINT run with pure symmetric unified phase
  fp.initialized = false;
  fp.blendTimer = 0;
  fp.anchorBlend = 0;
  fp.clampHits = 0;
  fp.hasLastSolved = false;
  fp.hasPrevSole = false;
  fp.footSlip = 0;
  fp.leftDriftX = 0;
  fp.rightDriftX = 0;
  fp.turnRate = 0;
  fp.turnWeight = 1;
  fp.prevYaw = sim.yaw;
}

export function createZeroGymPose(): GymPose {
  return {
    hipsX: 0,
    hipsY: 0,
    hipsPitch: 0,
    hipsRoll: 0,
    hipsYaw: 0,
    spinePitch: 0,
    spineRoll: 0,
    spineYaw: 0,
    chestPitch: 0,
    chestRoll: 0,
    chestYaw: 0,
    chestLift: 0,
    headPitch: 0,
    headYaw: 0,
    leftClavicleZ: 0,
    leftShoulderX: 0,
    leftShoulderY: 0,
    leftShoulderZ: 0.095,
    leftShoulderPushZ: 0,
    leftElbowX: -0.34,
    leftHandX: 0,
    rightClavicleZ: 0,
    rightShoulderX: 0,
    rightShoulderY: 0,
    rightShoulderZ: -0.095,
    rightShoulderPushZ: 0,
    rightElbowX: -0.34,
    rightHandX: 0,
    leftHipX: 0,
    leftHipZ: 0,
    leftKneeX: 0,
    leftFootX: 0,
    leftToeX: 0,
    rightHipX: 0,
    rightHipZ: 0,
    rightKneeX: 0,
    rightFootX: 0,
    rightToeX: 0,
  };
}

export function createInitialGymCharacter(): GymCharacterState {
  return {
    x: 0,
    y: 0,
    z: 2.2,
    vx: 0,
    vy: 0,
    vz: 0,
    yaw: Math.PI, // facing -Z toward test props
    horizontalSpeed: 0,
    speedNorm: 0,
    grounded: true,
    groundY: 0,
    coyoteTimer: GYM_PHYSICS.coyoteTime,
    jumpBufferTimer: 0,
    jumpCooldown: 0,
    takeoffTimer: 0,
    landTimer: 0,
    lastLandStrength: 0,
    jumpPhase: 'none',
    jumpVariant: 'JUMP_IDLE',
    jumpLandingVariant: 'JUMP_IDLE',
    airSubPhase: 'rise',
    jumpLeadSide: 0,
    jumpTakeoffPhase: 0,
    jumpTakeoffDuration: GYM_PHYSICS.takeoffDuration,
    jumpLaunchDelay: 0,
    jumpLandDuration: 0,
    jumpLaunchSpeed: 0,
    activeObstacleId: null,
    gaitPhase: 0,
    torsoLean: 0.025,
    torsoWaistLean: 0.025 * TORSO_LEAN_RATIOS.waist,
    torsoChestLean: 0.025 * TORSO_LEAN_RATIOS.chest,
    torsoHeadPitch: 0.025 * TORSO_LEAN_RATIOS.headComp,
    idleTime: 0,
    state: 'IDLE',
    attackMode: 'PUNCH',
    attackPhase: 'NONE',
    punchMove: 'JAB',
    punchComboStep: 0,
    punchComboWindow: 0,
    punchQueued: false,
    punchTimer: 0,
    punchDuration: PUNCH_DURATIONS.JAB,
    punchCombo: 1,
    punchHitFired: false,
    nearLadder: false,
    ladderActive: false,
    ladderCresting: false,
    ladderCrestTimer: 0,
    ladderCrestStartY: 0,
    ladderCrestStartZ: 0,
    ladderExitLeadLeft: true,
    ladderPhase: 0,
    ladderCooldown: 0,
    ledgeActive: false,
    ledgeClimbing: false,
    ledgeDropping: false,
    ledgeTimer: 0,
    ledgeClimbTimer: 0,
    ledgeDropTimer: 0,
    ledgeCooldown: 0,
    ledgeGrabX: 0,
    ledgeGrabY: 0,
    ledgeGrabZ: 0,
    ledgeNormalX: 0,
    ledgeNormalZ: 1,
    ledgeTopY: 0,
    ledgeExitX: 0,
    ledgeExitZ: 0,
    ledgeSwayX: 0,
    ledgeSwayVel: 0,
    ledgeAttachStartX: 0,
    ledgeAttachStartY: 0,
    ledgeAttachStartZ: 0,
    ledgeAttachStartYaw: 0,
    ledgeClimbStartY: 0,
    footPlant: createInitialFootPlantState(),
    leftFootStepY: 0,
    leftStepIndex: 0,
    leftStepCandIndex: 0,
    leftStepCandTimer: 0,
    rightFootStepY: 0,
    rightStepIndex: 0,
    rightStepCandIndex: 0,
    rightStepCandTimer: 0,
    leftFootCompY: 0,
    rightFootCompY: 0,
    stairPelvisShiftY: 0,
    stairVisualY: 0,
    stairEffortPhase: 0,
    stairEffortPitch: 0,
    stairEffortRoll: 0,
    jumpEvent: false,
    landEvent: 0,
    punchHitEvent: false,
  };
}

export function createInitialDummy(): TestDummyState {
  return {
    x: GYM_PROPS.dummy.x,
    z: GYM_PROPS.dummy.z,
    angle: 0,
    angularVel: 0,
    dirX: 0,
    dirZ: -1,
    flashTimer: 0,
  };
}

// Realistic horizontal fist reach from mannequin front/shoulder (~0.18 m ahead of torso)
// to the punching bag's outer surface (bagRadius = 0.28 m). UPPERCUT is tighter close-range.
export const PUNCH_BAG_REACH: Record<PunchMove, number> = {
  JAB: 0.95,
  CROSS: 0.98,
  HOOK_L: 0.92,
  HOOK_R: 0.92,
  UPPERCUT: 0.72,
};

export interface DummyHitCheck {
  hit: boolean;
  inRange: boolean;
  facingOk: boolean;
  surfaceDist: number;
  maxReach: number;
  dot: number;
}

export function computeDummyHitCheck(
  sim: Pick<GymCharacterState, 'x' | 'y' | 'z' | 'yaw' | 'punchMove' | 'attackMode'>,
  dummy: Pick<TestDummyState, 'x' | 'z'>
): DummyHitCheck {
  const dx = dummy.x - sim.x;
  const dz = dummy.z - sim.z;
  const centerDist = Math.hypot(dx, dz);
  const dirX = centerDist > 1e-5 ? dx / centerDist : 0;
  const dirZ = centerDist > 1e-5 ? dz / centerDist : 1;

  const fwdX = Math.sin(sim.yaw);
  const fwdZ = Math.cos(sim.yaw);
  const dot = fwdX * dirX + fwdZ * dirZ;

  // Measure horizontally from the mannequin's front/shoulder to the bag's outer skin
  const shoulderOffset = 0.18;
  const frontX = sim.x + fwdX * shoulderOffset;
  const frontZ = sim.z + fwdZ * shoulderOffset;
  const surfaceDist = Math.max(
    0,
    Math.hypot(dummy.x - frontX, dummy.z - frontZ) - GYM_PROPS.dummy.bagRadius
  );

  // Also enforce collision-radius edge gap so hits never connect past realistic fist distance
  const maxReach = sim.attackMode === 'KICK' ? 1.05 : PUNCH_BAG_REACH[sim.punchMove];
  const centerToCenterGap = Math.max(
    0,
    centerDist - GYM_PROPS.dummy.radius - GYM_PROPS.characterRadius
  );
  const inRange = surfaceDist <= maxReach && centerToCenterGap <= maxReach && sim.y < 1.2;
  const facingOk = dot > GYM_PROPS.dummy.hitConeMinDot;

  return {
    hit: inRange && facingOk,
    inRange,
    facingOk,
    surfaceDist,
    maxReach,
    dot,
  };
}

export function triggerDummyHit(
  dummy: TestDummyState,
  attackerX: number,
  attackerZ: number
): void {
  const dx = dummy.x - attackerX;
  const dz = dummy.z - attackerZ;
  const len = Math.hypot(dx, dz) || 1;
  dummy.dirX = dx / len;
  dummy.dirZ = dz / len;
  dummy.angularVel = Math.max(dummy.angularVel, 7.6);
  dummy.flashTimer = 0.16;
}

export function stepDummy(dummy: TestDummyState, dt: number): void {
  // Spring-damper upright recoil
  const k = 42;
  const c = 6.2;
  const accel = -k * dummy.angle - c * dummy.angularVel;
  dummy.angularVel += accel * dt;
  dummy.angle += dummy.angularVel * dt;
  if (dummy.angle > 0.72) {
    dummy.angle = 0.72;
    dummy.angularVel *= -0.3;
  } else if (dummy.angle < -0.55) {
    dummy.angle = -0.55;
    dummy.angularVel *= -0.3;
  }
  if (dummy.flashTimer > 0) {
    dummy.flashTimer = Math.max(0, dummy.flashTimer - dt);
  }
}

export function isNearLadder(sim: GymCharacterState): boolean {
  if (sim.ladderActive || sim.ladderCresting || sim.ladderCooldown > 0) return false;
  const l = GYM_PROPS.ladder;
  if (sim.y < l.bottomY - 0.15 || sim.y > l.topY - 0.35) return false;
  const latDist = Math.abs(sim.x - l.x);
  const frontDist = sim.z - l.z;
  return latDist <= l.halfWidth + 0.5 && frontDist >= -0.15 && frontDist <= 1.25;
}

export function requestClimbToggle(sim: GymCharacterState): boolean {
  if (sim.ladderCresting) return false;
  if (sim.ladderActive) {
    // Clean release from ladder
    sim.ladderActive = false;
    sim.ladderCooldown = 0.35;
    sim.grounded = sim.y <= 0.02;
    sim.vy = -0.4;
    sim.state = sim.grounded ? 'IDLE' : 'JUMP';
    sim.jumpPhase = sim.grounded ? 'none' : 'airborne';
    sim.airSubPhase = 'fall';
    return true;
  }
  if (!isNearLadder(sim)) return false;

  const l = GYM_PROPS.ladder;
  sim.ladderActive = true;
  sim.ladderCresting = false;
  sim.x = l.x;
  sim.z = l.grabStandZ;
  sim.y = Math.max(l.bottomY, Math.min(l.topY - 0.25, sim.y));
  sim.yaw = Math.PI; // face squarely into south face (-Z) of platform & ladder!
  sim.vx = 0;
  sim.vy = 0;
  sim.vz = 0;
  sim.horizontalSpeed = 0;
  sim.speedNorm = 0;
  sim.grounded = false;
  sim.punchTimer = 0;
  sim.punchComboWindow = 0;
  sim.punchComboStep = 0;
  sim.punchQueued = false;
  sim.attackPhase = 'NONE';
  sim.takeoffTimer = 0;
  sim.jumpLaunchDelay = 0;
  sim.landTimer = 0;
  sim.jumpLandDuration = 0;
  sim.jumpPhase = 'none';
  sim.state = 'CLIMB';
  return true;
}

const LEDGE_ATTACH_DURATION = 0.15; // smooth soft-couple (~0.12–0.18s) onto grab anchor (zero snap!)
const LEDGE_CLIMB_DURATION = 0.88; // weighty 3-phase climb: brace/push (0–0.45) -> L-clear (0.45–0.80) -> mount (0.80–1.0)
const LEDGE_DROP_DURATION = 0.24;
const LEDGE_HANG_OFFSET_Y = 2.0; // exact shoulder (1.45m) + overhead arm reach (0.55m) -> palms sit flush on rim!
const LEDGE_HANG_DIST = 0.34; // body radius clearance outside vertical wall face (prevents wall clipping)
const LEDGE_MAX_GRAB_VY = 1.5; // wait past initial launch rise (must be near apex or starting descent)

export interface LedgeGrabHit {
  wall: GymLedgeWall;
  grabX: number;
  grabZ: number;
  normalX: number;
  normalZ: number;
  topY: number;
  exitX: number;
  exitZ: number;
}

/**
 * Detects a grabbable high ledge directly ahead while airborne.
 * Requires:
 *  1. JUMP_IDLE or JUMP_MOVE in airborne phase (never on ground or takeoff launch)
 *  2. Active forward intent (>= 0.25) pointing toward the wall face (dot > 0.45)
 *  3. Past initial upward burst (vy <= 1.5) and not plummeting fast (vy >= -6.2)
 *  4. Narrow vertical height window near the top rim (no early grab from the ground)
 */
export function detectLedgeGrab(
  sim: Pick<
    GymCharacterState,
    | 'x'
    | 'y'
    | 'z'
    | 'vy'
    | 'grounded'
    | 'jumpPhase'
    | 'jumpVariant'
    | 'ledgeActive'
    | 'ledgeClimbing'
    | 'ledgeCooldown'
  >,
  wishX: number,
  wishZ: number
): LedgeGrabHit | null {
  if (sim.grounded || sim.ledgeActive || sim.ledgeClimbing || sim.ledgeCooldown > 0) return null;
  if (sim.jumpPhase !== 'airborne') return null;
  if (sim.jumpVariant !== 'JUMP_IDLE' && sim.jumpVariant !== 'JUMP_MOVE') return null;
  if (sim.vy > LEDGE_MAX_GRAB_VY || sim.vy < -6.2) return null;
  const wishMag = Math.hypot(wishX, wishZ);
  if (wishMag < 0.25) return null;
  const dirX = wishX / wishMag;
  const dirZ = wishZ / wishMag;

  let best: LedgeGrabHit | null = null;
  let bestDist = Infinity;

  for (const wall of GYM_PROPS.ledgeWalls) {
    // Narrow rim height window: hands/head near apex/descent past the top edge (never grabs early rise!)
    if (sim.y < wall.height - 1.52 || sim.y > wall.height - 0.52) continue;

    // Evaluate all 4 vertical faces (south/north/west/east)
    const faces = [
      {
        nx: 0, nz: 1,
        onSpan: sim.x >= wall.minX + 0.18 && sim.x <= wall.maxX - 0.18,
        dist: Math.abs(sim.z - wall.maxZ),
        gx: Math.max(wall.minX + 0.22, Math.min(wall.maxX - 0.22, sim.x)),
        gz: wall.maxZ,
      },
      {
        nx: 0, nz: -1,
        onSpan: sim.x >= wall.minX + 0.18 && sim.x <= wall.maxX - 0.18,
        dist: Math.abs(sim.z - wall.minZ),
        gx: Math.max(wall.minX + 0.22, Math.min(wall.maxX - 0.22, sim.x)),
        gz: wall.minZ,
      },
      {
        nx: 1, nz: 0,
        onSpan: sim.z >= wall.minZ + 0.18 && sim.z <= wall.maxZ - 0.18,
        dist: Math.abs(sim.x - wall.maxX),
        gx: wall.maxX,
        gz: Math.max(wall.minZ + 0.22, Math.min(wall.maxZ - 0.22, sim.z)),
      },
      {
        nx: -1, nz: 0,
        onSpan: sim.z >= wall.minZ + 0.18 && sim.z <= wall.maxZ - 0.18,
        dist: Math.abs(sim.x - wall.minX),
        gx: wall.minX,
        gz: Math.max(wall.minZ + 0.22, Math.min(wall.maxZ - 0.22, sim.z)),
      },
    ];

    for (const f of faces) {
      if (!f.onSpan || f.dist > 0.72) continue;
      // Only grab when actually pushing toward the wall face
      const intoWallDot = -(dirX * f.nx + dirZ * f.nz);
      if (intoWallDot <= 0.45) continue;
      if (f.dist < bestDist) {
        bestDist = f.dist;
        best = {
          wall,
          grabX: f.gx,
          grabZ: f.gz,
          normalX: f.nx,
          normalZ: f.nz,
          topY: wall.height,
          exitX: f.gx - f.nx * 0.62,
          exitZ: f.gz - f.nz * 0.62,
        };
      }
    }
  }
  return best;
}

export interface ClimbUpDrive {
  t: number;
  p1: number; // Fase 1 (0.0 -> 0.30): plantado y carga
  p2: number; // Fase 2 (0.30 -> 0.70): empuje de pierna + ascenso
  p3: number; // Fase 3 (0.70 -> 1.0): paso de cadera y cierre
  legPush: number; // extension progresiva acoplada a root.y y hips.y
  rootLift: number; // 0..1 fuera del muro hasta clearY
  stepIn: number; // 0..1 paso horizontal por encima de ledgeTopY
}

function computeClimbUpDrive(rawT: number): ClimbUpDrive {
  const t = Math.min(1, Math.max(0, rawT));
  const p1 = smoothStep01(t / 0.3);
  const p2 = smoothStep01((t - 0.3) / 0.4);
  const p3 = smoothStep01((t - 0.7) / 0.3);
  const legPush = p2;
  const rootLift = 0.04 * p1 + 0.96 * legPush;
  return { t, p1, p2, p3, legPush, rootLift, stepIn: p3 };
}

/**
 * Initiates CLIMB_UP from LEDGE_HANG (triggered by SUBIR button, W, or Space).
 * Disables hang sway immediately so CLIMB_UP runs isolated on a single phase channel.
 */
export function requestLedgeClimbUp(sim: GymCharacterState): boolean {
  if (!sim.ledgeActive || sim.ledgeClimbing) return false;
  sim.ledgeActive = false;
  sim.ledgeClimbing = true;
  sim.ledgeDropping = false;
  sim.ledgeClimbTimer = LEDGE_CLIMB_DURATION;
  sim.ledgeSwayX = 0;
  sim.ledgeSwayVel = 0;
  // Capture safe climb start height (never pops if triggered mid-attach)
  sim.ledgeClimbStartY = Math.min(sim.y, sim.ledgeTopY - 0.45);
  sim.vx = 0;
  sim.vy = 0;
  sim.vz = 0;
  sim.state = 'CLIMB_UP';
  return true;
}

/**
 * Clean release from LEDGE_HANG (LEDGE_DROP) with small outward push away from the wall.
 */
export function requestLedgeDrop(sim: GymCharacterState): boolean {
  if (!sim.ledgeActive || sim.ledgeClimbing) return false;
  sim.ledgeActive = false;
  sim.ledgeDropping = true;
  sim.ledgeDropTimer = LEDGE_DROP_DURATION;
  sim.ledgeCooldown = 0.42;
  sim.vx = sim.ledgeNormalX * 1.1;
  sim.vz = sim.ledgeNormalZ * 1.1;
  sim.vy = -1.1;
  sim.grounded = false;
  sim.jumpPhase = 'airborne';
  sim.airSubPhase = 'fall';
  sim.state = 'LEDGE_DROP';
  return true;
}

function startPunchStep(
  sim: GymCharacterState,
  step: number,
  mode: AttackMode,
  _dummy?: TestDummyState
): void {
  // Respect actual player facing & distance: never auto-turn toward the bag from afar or from behind.
  const safeStep = ((step % PUNCH_COMBO_SEQUENCE.length) + PUNCH_COMBO_SEQUENCE.length) % PUNCH_COMBO_SEQUENCE.length;
  const move = PUNCH_COMBO_SEQUENCE[safeStep];
  sim.attackMode = mode;
  sim.punchComboStep = safeStep;
  sim.punchMove = move;
  sim.punchDuration = mode === 'KICK' ? 0.52 : PUNCH_DURATIONS[move];
  sim.punchTimer = sim.punchDuration;
  // Left-arm strikes: JAB, HOOK_L (punchCombo = 1); Right-arm strikes: CROSS, HOOK_R, UPPERCUT (punchCombo = 0)
  sim.punchCombo = mode === 'KICK' ? (sim.punchCombo === 0 ? 1 : 0) : move === 'JAB' || move === 'HOOK_L' ? 1 : 0;
  sim.punchQueued = false;
  sim.punchHitFired = false;
  sim.punchComboWindow = 0;
  sim.attackPhase = 'windup';
  sim.state = 'PUNCH';
}

export function requestGymAttack(
  sim: GymCharacterState,
  mode: AttackMode = 'PUNCH',
  dummy?: TestDummyState
): boolean {
  if (sim.ladderActive || sim.ladderCresting || !sim.grounded || sim.ledgeActive || sim.ledgeClimbing) {
    return false;
  }

  // While a strike is active: queue next combo hit cleanly if tapped during/after anticipation
  if (sim.punchTimer > 0) {
    if (mode === 'PUNCH') {
      const t = 1 - sim.punchTimer / Math.max(0.01, sim.punchDuration);
      if (t >= 0.28) {
        sim.punchQueued = true;
        return true;
      }
    }
    return false;
  }

  // Start fresh at JAB if combo window expired, otherwise chain next strike in 5-hit sequence
  const nextStep =
    mode === 'PUNCH' && sim.punchComboWindow > 0
      ? (sim.punchComboStep + 1) % PUNCH_COMBO_SEQUENCE.length
      : 0;
  startPunchStep(sim, nextStep, mode, dummy);
  return true;
}

export function stepGymCharacter(
  sim: GymCharacterState,
  input: GymInput,
  dt: number
): void {
  sim.jumpEvent = false;
  sim.landEvent = 0;
  sim.punchHitEvent = false;

  if (sim.ladderCooldown > 0) {
    sim.ladderCooldown = Math.max(0, sim.ladderCooldown - dt);
  }

  // === CLIMB_EXIT / TOP-OUT (CLIMB_EXIT_DURATION = 0.65s, 2 smoothstep phases, zero exit impulse!) ===
  if (sim.ladderCresting) {
    sim.ladderCrestTimer = Math.max(0, sim.ladderCrestTimer - dt);
    const t = Math.min(1, Math.max(0, 1 - sim.ladderCrestTimer / CLIMB_EXIT_DURATION));
    const l = GYM_PROPS.ladder;

    // Phase 1 (0.0 -> 0.55): brace & lift vertically until feet clear orange plane; minimal horizontal advance
    // Phase 2 (0.55 -> 1.0): step gradually forward onto topDeckPos while torso straightens
    const tLift = smoothStep01(t / 0.55);
    const tStep = smoothStep01((t - 0.55) / 0.45);
    const zProgress = 0.12 * tLift + 0.88 * tStep;

    sim.x = l.x;
    sim.z = sim.ladderCrestStartZ + (l.exitZ - sim.ladderCrestStartZ) * zProgress;
    sim.y = sim.ladderCrestStartY + (l.topY - sim.ladderCrestStartY) * tLift;
    sim.yaw = Math.PI;
    sim.vx = 0;
    sim.vy = 0;
    sim.vz = 0;
    sim.horizontalSpeed = 0;
    sim.speedNorm = 0;
    sim.grounded = false;
    sim.ladderActive = false;
    sim.ladderPhase = 0;
    sim.nearLadder = false;
    sim.state = 'CLIMB_EXIT';

    if (sim.ladderCrestTimer <= 0) {
      sim.ladderActive = false;
      sim.ladderCresting = false;
      sim.ladderCrestTimer = 0;
      sim.ladderPhase = 0;
      sim.ladderCooldown = 0.30;
      sim.nearLadder = false;
      sim.x = l.x;
      sim.z = l.exitZ;
      sim.y = l.topY;
      sim.groundY = l.topY;
      sim.grounded = true;
      // Zero inherited impulse: let normal ground acceleration damp smoothly into IDLE / JOG / SPRINT
      sim.vx = 0;
      sim.vy = 0;
      sim.vz = 0;
      sim.horizontalSpeed = 0;
      sim.speedNorm = 0;
      sim.jumpPhase = 'none';
      sim.landTimer = 0;
      sim.jumpLandDuration = 0;
      const inMag = Math.min(1, Math.hypot(input.moveX, input.moveY));
      if (inMag > 0.15) {
        sim.state = input.sprint ? 'SPRINT' : 'JOG';
      } else {
        sim.state = 'IDLE';
      }
    }
    return;
  }

  // === ACTIVE RUNG-BY-RUNG VERTICAL CLIMB ===
  if (sim.ladderActive) {
    const l = GYM_PROPS.ladder;
    const shoulderOffsetY = 1.44; // exact ueMannequin hips(0.94)+spine(0.11)+chest(0.16)+clav/sh(0.23)
    const handReachOffsetY = 0.50; // upperArm(0.30)+bent forearm reach on top rungs
    sim.x = l.x;
    sim.z = l.grabStandZ;
    sim.yaw = Math.PI;
    sim.vx = 0;
    sim.vy = 0;
    sim.vz = 0;
    sim.horizontalSpeed = 0;
    sim.speedNorm = 0;
    sim.grounded = false;
    sim.nearLadder = false;
    sim.state = 'CLIMB';

    // Climb up/down using joystick forward/back OR jump key = up
    const climbDir =
      Math.abs(input.moveY) > 0.15
        ? Math.max(-1, Math.min(1, input.moveY))
        : input.jumpHeld
          ? 1
          : 0;

    const dy = climbDir * GYM_PHYSICS.ladderSpeed * dt;
    sim.y = Math.max(l.bottomY, sim.y + dy);
    sim.ladderPhase += dy * 5.23; // ~1 full arm/leg cycle per 2 rungs (0.6m)

    if (sim.y <= l.bottomY + 0.02 && climbDir < -0.15) {
      sim.ladderActive = false;
      sim.ladderCooldown = 0.3;
      sim.ladderPhase = 0;
      sim.y = l.bottomY;
      sim.groundY = l.bottomY;
      sim.grounded = true;
      sim.state = 'IDLE';
      return;
    }

    // Reliable top-out trigger based on REAL shoulder/hand height vs ladderTopY ([topY-0.15, topY+0.25])
    // Plus overshoot failsafe (> topY+0.25) so player can NEVER stay trapped in CLIMB at top edge!
    const shoulderY = sim.y + shoulderOffsetY;
    const leadHandY = shoulderY + handReachOffsetY;
    const inTopOutWindow =
      (shoulderY >= l.topY - 0.15 && shoulderY <= l.topY + 0.25 && climbDir >= 0) ||
      (leadHandY >= l.topY + 0.65 && sim.y >= l.topY - 1.55 && climbDir >= 0);
    const passedTopFailsafe = shoulderY > l.topY + 0.25;

    if (inTopOutWindow || passedTopFailsafe) {
      // Remember which arm was higher on the ladder so THAT arm drops down to brace on the orange rim
      sim.ladderExitLeadLeft = Math.sin(sim.ladderPhase) <= 0;
      sim.ladderActive = false;
      sim.ladderCresting = true;
      sim.ladderCrestTimer = GYM_PHYSICS.crestDuration;
      sim.ladderCrestStartY = sim.y;
      sim.ladderCrestStartZ = sim.z;
      sim.ladderPhase = 0; // release rung-cycle channel immediately on entering CLIMB_EXIT
      sim.nearLadder = false;
      sim.state = 'CLIMB_EXIT';
    }
    return;
  }

  // === LEDGE HANG / CLIMB_UP / LEDGE_DROP ===
  if (sim.ledgeCooldown > 0) {
    sim.ledgeCooldown = Math.max(0, sim.ledgeCooldown - dt);
  }

  if (sim.ledgeClimbing) {
    sim.ledgeClimbTimer = Math.max(0, sim.ledgeClimbTimer - dt);
    const drive = computeClimbUpDrive(1 - sim.ledgeClimbTimer / LEDGE_CLIMB_DURATION);
    const hangX = sim.ledgeGrabX + sim.ledgeNormalX * LEDGE_HANG_DIST;
    const hangZ = sim.ledgeGrabZ + sim.ledgeNormalZ * LEDGE_HANG_DIST;
    const startY = sim.ledgeClimbStartY || sim.ledgeTopY - LEDGE_HANG_OFFSET_Y;
    const clearY = sim.ledgeTopY + 0.04;

    if (drive.t <= 0.7) {
      // Fases 1–2 (0.0 -> 0.70): load & leg-push lift strictly OUTSIDE wall face (coupled to drive.legPush!)
      sim.x = hangX;
      sim.z = hangZ;
      sim.y = startY + (clearY - startY) * drive.rootLift;
    } else {
      // Fase 3 (0.70 -> 1.0): already above ledgeTopY -> hip passes over rim & feet settle onto deck
      sim.x = hangX + (sim.ledgeExitX - hangX) * drive.stepIn;
      sim.z = hangZ + (sim.ledgeExitZ - hangZ) * drive.stepIn;
      sim.y = clearY + (sim.ledgeTopY - clearY) * drive.stepIn;
    }
    sim.yaw = Math.atan2(-sim.ledgeNormalX, -sim.ledgeNormalZ);
    sim.vx = 0;
    sim.vy = 0;
    sim.vz = 0;
    sim.horizontalSpeed = 0;
    sim.speedNorm = 0;
    sim.grounded = false;
    sim.state = 'CLIMB_UP';

    if (sim.ledgeClimbTimer <= 0) {
      sim.ledgeClimbing = false;
      sim.x = sim.ledgeExitX;
      sim.z = sim.ledgeExitZ;
      sim.y = sim.ledgeTopY;
      sim.groundY = sim.ledgeTopY;
      sim.grounded = true;
      sim.jumpPhase = 'none';
      const inMag = Math.min(1, Math.hypot(input.moveX, input.moveY));
      if (inMag > 0.15) {
        const targetSpd = input.sprint ? GYM_PHYSICS.sprintSpeed : GYM_PHYSICS.jogSpeed;
        const fwdX = -Math.sin(input.cameraYaw);
        const fwdZ = -Math.cos(input.cameraYaw);
        const rightX = Math.cos(input.cameraYaw);
        const rightZ = -Math.sin(input.cameraYaw);
        sim.vx = (fwdX * input.moveY + rightX * input.moveX) * targetSpd * 0.55;
        sim.vz = (fwdZ * input.moveY + rightZ * input.moveX) * targetSpd * 0.55;
        sim.horizontalSpeed = Math.hypot(sim.vx, sim.vz);
        sim.speedNorm = Math.min(1, sim.horizontalSpeed / GYM_PHYSICS.sprintSpeed);
        sim.state = input.sprint ? 'SPRINT' : 'JOG';
      } else {
        sim.state = 'IDLE';
      }
    }
    return;
  }

  if (sim.ledgeActive) {
    // Hold character anchored to top edge with smooth soft-couple (~0.15s) & damped pendulum sway (NO auto climb!)
    sim.ledgeTimer += dt;
    const dampSpringAcc = -18 * sim.ledgeSwayX - 5.2 * sim.ledgeSwayVel;
    sim.ledgeSwayVel += dampSpringAcc * dt;
    sim.ledgeSwayX += sim.ledgeSwayVel * dt;

    const targetX = sim.ledgeGrabX + sim.ledgeNormalX * LEDGE_HANG_DIST;
    const targetZ = sim.ledgeGrabZ + sim.ledgeNormalZ * LEDGE_HANG_DIST;
    const targetY = sim.ledgeTopY - LEDGE_HANG_OFFSET_Y;
    const targetYaw = Math.atan2(-sim.ledgeNormalX, -sim.ledgeNormalZ);

    if (sim.ledgeTimer < LEDGE_ATTACH_DURATION) {
      const a = smoothStep01(sim.ledgeTimer / LEDGE_ATTACH_DURATION);
      sim.x = sim.ledgeAttachStartX + (targetX - sim.ledgeAttachStartX) * a;
      sim.z = sim.ledgeAttachStartZ + (targetZ - sim.ledgeAttachStartZ) * a;
      sim.y = sim.ledgeAttachStartY + (targetY - sim.ledgeAttachStartY) * a;
      let dyaw = targetYaw - sim.ledgeAttachStartYaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      sim.yaw = sim.ledgeAttachStartYaw + dyaw * a;
    } else {
      sim.x = targetX;
      sim.z = targetZ;
      sim.y = targetY;
      sim.yaw = targetYaw;
    }
    sim.vx = 0;
    sim.vy = 0;
    sim.vz = 0;
    sim.horizontalSpeed = 0;
    sim.speedNorm = 0;
    sim.grounded = false;
    sim.jumpPhase = 'none';
    sim.state = 'LEDGE_HANG';
    return;
  }

  if (sim.ledgeDropping) {
    sim.ledgeDropTimer = Math.max(0, sim.ledgeDropTimer - dt);
    if (sim.ledgeDropTimer <= 0 || sim.grounded) {
      sim.ledgeDropping = false;
    }
  }

  // === 5-HIT SEQUENTIAL COMBO TIMELINE (windup -> extend -> hold -> recover + chaining window) ===
  if (sim.punchTimer > 0) {
    sim.punchTimer = Math.max(0, sim.punchTimer - dt);
    const p = 1 - sim.punchTimer / Math.max(0.01, sim.punchDuration);

    if (!sim.punchHitFired && p >= 0.46) {
      sim.punchHitFired = true;
      sim.punchHitEvent = true;
      sim.punchComboWindow = PUNCH_COMBO_WINDOW;
    }

    // Responsive combo cancel right after impact hold when next hit is queued
    if (sim.punchQueued && sim.attackMode === 'PUNCH' && p >= 0.72) {
      const nextStep = (sim.punchComboStep + 1) % PUNCH_COMBO_SEQUENCE.length;
      startPunchStep(sim, nextStep, 'PUNCH');
    } else if (sim.punchTimer <= 0) {
      sim.attackPhase = 'NONE';
      sim.punchComboWindow = PUNCH_COMBO_WINDOW;
    } else if (p < 0.20) {
      sim.attackPhase = 'windup';
    } else if (p < 0.50) {
      sim.attackPhase = 'extend';
    } else if (p < 0.68) {
      sim.attackPhase = 'hold';
    } else {
      sim.attackPhase = 'recover';
    }
  } else {
    sim.attackPhase = 'NONE';
    if (sim.punchComboWindow > 0) {
      sim.punchComboWindow = Math.max(0, sim.punchComboWindow - dt);
      if (sim.punchComboWindow <= 0) {
        sim.punchComboStep = 0;
      }
    }
  }

  // === PLANAR MOVEMENT ===
  let inX = input.moveX;
  let inY = input.moveY;
  const mag = Math.hypot(inX, inY);
  if (mag > 1) {
    inX /= mag;
    inY /= mag;
  }
  const effMag = Math.min(1, mag);

  const fwdX = -Math.sin(input.cameraYaw);
  const fwdZ = -Math.cos(input.cameraYaw);
  const rightX = Math.cos(input.cameraYaw);
  const rightZ = -Math.sin(input.cameraYaw);

  const wishX = fwdX * inY + rightX * inX;
  const wishZ = fwdZ * inY + rightZ * inX;
  const maxSpeed = input.sprint ? GYM_PHYSICS.sprintSpeed : GYM_PHYSICS.jogSpeed;
  const punchSpeedFactor = sim.punchTimer > 0 ? 0.18 : 1.0;

  const isMountAir =
    !sim.grounded &&
    (sim.jumpVariant === 'JUMP_ON_LOW' || sim.jumpVariant === 'JUMP_ON_MID') &&
    sim.activeObstacleId !== null;
  const mountCap = sim.jumpVariant === 'JUMP_ON_MID' ? 2.25 : 3.25;
  const airTargetSpeed = isMountAir
    ? Math.min(maxSpeed * punchSpeedFactor, mountCap)
    : maxSpeed * punchSpeedFactor;

  // Preserve horizontal velocity vector on moving/vault jumps; crisp vertical feel on JUMP_IDLE
  const preserveMomentum =
    sim.jumpVariant === 'JUMP_MOVE' ||
    sim.jumpVariant === 'VAULT_LOW' ||
    sim.jumpVariant === 'JUMP_ON_LOW' ||
    sim.jumpVariant === 'JUMP_ON_MID';
  const airDragRate = isMountAir
    ? effMag > 0.08
      ? Math.hypot(sim.vx, sim.vz) > mountCap ? 9.5 : 5.5
      : 0.6
    : effMag > 0.08
      ? 6.8
      : preserveMomentum
        ? 1.6
        : 5.5;
  const rate = sim.grounded
    ? effMag > 0.05
      ? GYM_PHYSICS.accelGround
      : GYM_PHYSICS.decelGround
    : airDragRate;

  sim.vx = damp(sim.vx, wishX * airTargetSpeed, rate, dt);
  sim.vz = damp(sim.vz, wishZ * airTargetSpeed, rate, dt);

  if (effMag < 0.02 && Math.hypot(sim.vx, sim.vz) < 0.03) {
    sim.vx = 0;
    sim.vz = 0;
  }

  sim.x += sim.vx * dt;
  sim.z += sim.vz * dt;
  sim.horizontalSpeed = Math.hypot(sim.vx, sim.vz);

  if (sim.horizontalSpeed > 0.2 && sim.punchTimer <= 0) {
    sim.yaw = dampAngle(sim.yaw, Math.atan2(sim.vx, sim.vz), sim.grounded ? 15 : 7, dt);
  }

  // === COYOTE / ANTI-BUNNY-HOP JUMP COOLDOWN / JUMP START ===
  if (sim.grounded && sim.jumpCooldown > 0) {
    sim.jumpCooldown = Math.max(0, sim.jumpCooldown - dt);
  }
  sim.coyoteTimer = sim.grounded ? GYM_PHYSICS.coyoteTime : Math.max(0, sim.coyoteTimer - dt);

  // Strictly block airborne jump presses & landing-absorption presses (eliminates bunny-hop buffer bounce)
  if (!sim.grounded || sim.jumpCooldown > 0) {
    sim.jumpBufferTimer = 0;
  } else {
    sim.jumpBufferTimer = input.jumpJustPressed
      ? GYM_PHYSICS.jumpBufferTime
      : Math.max(0, sim.jumpBufferTimer - dt);
  }

  if (
    sim.grounded &&
    sim.jumpCooldown <= 0 &&
    sim.jumpBufferTimer > 0 &&
    sim.punchTimer <= 0
  ) {
    const hSpeed = Math.hypot(sim.vx, sim.vz);
    const launchNorm = Math.min(1, hSpeed / GYM_PHYSICS.sprintSpeed);
    // Strict activation rule: only evaluate obstacle jumps when moveInput.length() >= 0.25
    const hasMoveIntent = effMag >= 0.25;
    const obsAhead = hasMoveIntent ? detectObstacleAhead(sim, wishX, wishZ) : null;
    const obsVariant = obsAhead ? classifyObstacleJump(obsAhead.height) : null;
    sim.jumpTakeoffPhase = sim.gaitPhase;
    sim.jumpTakeoffDuration = GYM_PHYSICS.takeoffDuration;
    sim.jumpLaunchDelay = 0;
    sim.activeObstacleId = obsAhead ? obsAhead.id : null;

    if (obsAhead && obsVariant === 'VAULT_LOW') {
      // Low barrier (< 0.45 m): preserve existing horizontal velocity (no forced yank!) & clear cleanly
      sim.jumpVariant = 'VAULT_LOW';
      sim.jumpLaunchSpeed = launchNorm;
      sim.jumpLeadSide = hSpeed > 0.6 ? (Math.cos(sim.gaitPhase) >= 0 ? 0 : 1) : 0;
      sim.vy = 5.4;
      sim.jumpTakeoffDuration = 0.08;
    } else if (obsAhead && obsVariant === 'JUMP_ON_LOW') {
      // Knee block (0.45–0.65 m): preserve existing horizontal velocity (no auto-lunge toward center)
      sim.jumpVariant = 'JUMP_ON_LOW';
      sim.jumpLaunchSpeed = launchNorm;
      sim.jumpLeadSide = hSpeed > 0.6 ? (Math.cos(sim.gaitPhase) >= 0 ? 0 : 1) : 0;
      sim.vy = 6.2;
      sim.jumpTakeoffDuration = 0.1;
    } else if (obsAhead && obsVariant === 'JUMP_ON_MID') {
      // Waist/mid block (0.75–1.10 m): preserve existing horizontal velocity (no auto-lunge!); deeper load from slow start
      sim.jumpVariant = 'JUMP_ON_MID';
      sim.jumpLaunchSpeed = launchNorm;
      sim.jumpLeadSide = hSpeed > 0.6 ? (Math.cos(sim.gaitPhase) >= 0 ? 0 : 1) : 0;
      sim.vy = hSpeed >= 0.85 ? 8.3 : 8.0;
      sim.jumpTakeoffDuration = hSpeed >= 0.85 ? 0.11 : 0.17;
    } else if (hasMoveIntent) {
      // JUMP_MOVE: ALWAYS chosen when player has active movement input (moveInput >= 0.25) — NEVER stuck repeating JUMP_IDLE!
      // Preserves existing horizontal velocity vector from JOG/SPRINT without zeroing or braking.
      sim.jumpVariant = 'JUMP_MOVE';
      sim.activeObstacleId = null;
      sim.jumpLeadSide = hSpeed > 0.6 ? (Math.cos(sim.gaitPhase) >= 0 ? 0 : 1) : 0;
      sim.jumpTakeoffDuration = 0.095;
      sim.jumpLaunchDelay = 0;
      if (hSpeed >= 0.85) {
        sim.jumpLaunchSpeed = launchNorm;
        const boost = 1 + 0.04 + 0.08 * smoothStep01(launchNorm);
        const nextSpeed = Math.min(GYM_PHYSICS.sprintSpeed * 1.12, hSpeed * boost);
        sim.vx = (sim.vx / hSpeed) * nextSpeed;
        sim.vz = (sim.vz / hSpeed) * nextSpeed;
        sim.vy = GYM_PHYSICS.jumpVelocity * (0.98 + 0.08 * smoothStep01(launchNorm));
      } else {
        // Low starting speed while holding movement: keep moving along actual input vector without braking to 0
        const minMoveSpd = Math.max(hSpeed, maxSpeed * 0.45 * effMag);
        sim.vx = wishX * minMoveSpd;
        sim.vz = wishZ * minMoveSpd;
        sim.horizontalSpeed = Math.hypot(sim.vx, sim.vz);
        sim.jumpLaunchSpeed = Math.min(1, sim.horizontalSpeed / GYM_PHYSICS.sprintSpeed);
        sim.vy = GYM_PHYSICS.jumpVelocity * (0.96 + 0.06 * smoothStep01(sim.jumpLaunchSpeed));
      }
    } else {
      // JUMP_IDLE: neutral input -> ALWAYS vertical squat jump in place, zero horizontal impulse injected
      sim.jumpVariant = 'JUMP_IDLE';
      sim.jumpLaunchSpeed = 0;
      sim.activeObstacleId = null;
      sim.jumpLeadSide = 0;
      sim.jumpTakeoffDuration = 0.22;
      sim.jumpLaunchDelay = 0.11;
      sim.vx = 0;
      sim.vz = 0;
      sim.vy = GYM_PHYSICS.jumpVelocity * 0.94;
    }

    sim.grounded = false;
    sim.coyoteTimer = 0;
    sim.jumpBufferTimer = 0;
    sim.landTimer = 0;
    sim.jumpLandDuration = 0;
    sim.takeoffTimer = sim.jumpTakeoffDuration;
    sim.jumpPhase = 'takeoff';
    sim.airSubPhase = 'rise';
    sim.jumpEvent = true;
  }

  if (sim.takeoffTimer > 0) {
    sim.takeoffTimer = Math.max(0, sim.takeoffTimer - dt);
  }
  if (sim.jumpLaunchDelay > 0) {
    sim.jumpLaunchDelay = Math.max(0, sim.jumpLaunchDelay - dt);
  }

  // === GRAVITY (brief grounded squat load on JUMP_IDLE; smooth apex hang-time near vy=0) ===
  if (!sim.grounded && sim.jumpLaunchDelay <= 0) {
    const apexEase =
      input.jumpHeld && Math.abs(sim.vy) < 1.9
        ? 0.84 + 0.16 * smoothStep01(Math.abs(sim.vy) / 1.9)
        : 1.0;
    const baseG =
      sim.vy > 0 && !input.jumpHeld ? GYM_PHYSICS.gravity * 1.55 : GYM_PHYSICS.gravity;
    sim.vy -= baseG * apexEase * dt;
    sim.y += sim.vy * dt;
  }

  // === ARENA BOUNDS + DUMMY CYLINDER + PLATFORM SOLID BOX ===
  const half = GYM_PROPS.arenaHalfSize - GYM_PROPS.characterRadius;
  if (sim.x < -half) { sim.x = -half; if (sim.vx < 0) sim.vx = 0; }
  if (sim.x > half) { sim.x = half; if (sim.vx > 0) sim.vx = 0; }
  if (sim.z < -half) { sim.z = -half; if (sim.vz < 0) sim.vz = 0; }
  if (sim.z > half) { sim.z = half; if (sim.vz > 0) sim.vz = 0; }

  // Dummy circular collision (prevents walking inside the punching bag base)
  const dm = GYM_PROPS.dummy;
  const ddx = sim.x - dm.x;
  const ddz = sim.z - dm.z;
  const dDist = Math.hypot(ddx, ddz);
  const minDummyDist = dm.radius + GYM_PROPS.characterRadius;
  if (dDist < minDummyDist && sim.y < 1.9) {
    const nx = dDist > 1e-4 ? ddx / dDist : 0;
    const nz = dDist > 1e-4 ? ddz / dDist : 1;
    sim.x = dm.x + nx * minDummyDist;
    sim.z = dm.z + nz * minDummyDist;
  }

  // Elevated platform authoritative collision (supports standing on top y = 2.4 & clean side blocking)
  const plat = GYM_PROPS.platform;
  const r = GYM_PROPS.characterRadius;
  const footR = 0.22;
  let supportY = 0;
  const inPlatX = sim.x + r > plat.minX && sim.x - r < plat.maxX;
  const inPlatZ = sim.z + r > plat.minZ && sim.z - r < plat.maxZ;
  if (inPlatX && inPlatZ) {
    const feetOnX = sim.x + footR > plat.minX && sim.x - footR < plat.maxX;
    const feetOnZ = sim.z + footR > plat.minZ && sim.z - footR < plat.maxZ;
    if (feetOnX && feetOnZ && sim.y >= plat.height - 0.22 && sim.vy <= 0.2) {
      supportY = plat.height;
    } else if (sim.y < plat.height - 0.14) {
      const cx = Math.max(plat.minX, Math.min(sim.x, plat.maxX));
      const cz = Math.max(plat.minZ, Math.min(sim.z, plat.maxZ));
      const dx = sim.x - cx;
      const dz = sim.z - cz;
      const distSq = dx * dx + dz * dz;
      if (distSq < r * r) {
        if (distSq > 1e-6) {
          const dist = Math.sqrt(distSq);
          sim.x += (dx / dist) * (r - dist);
          sim.z += (dz / dist) * (r - dist);
          const nx = dx / dist;
          const nz = dz / dist;
          const vn = sim.vx * nx + sim.vz * nz;
          if (vn < 0) {
            sim.vx -= vn * nx;
            sim.vz -= vn * nz;
          }
        } else {
          sim.z = plat.maxZ + r;
          sim.vz = 0;
        }
      }
    }
  }

  // Authoritative obstacle collision (solid top support & side push-out; VAULT_LOW glides right over its hurdle!)
  for (const obs of GYM_PROPS.obstacles) {
    const isVaultingThis =
      !sim.grounded && sim.jumpVariant === 'VAULT_LOW' && sim.activeObstacleId === obs.id;
    const isMountingRiseThis =
      !sim.grounded &&
      (sim.jumpVariant === 'JUMP_ON_LOW' || sim.jumpVariant === 'JUMP_ON_MID') &&
      sim.activeObstacleId === obs.id &&
      sim.vy > 0;
    const inX = sim.x + r > obs.minX && sim.x - r < obs.maxX;
    const inZ = sim.z + r > obs.minZ && sim.z - r < obs.maxZ;
    if (!inX || !inZ) continue;

    const feetOnX = sim.x + footR > obs.minX && sim.x - footR < obs.maxX;
    const feetOnZ = sim.z + footR > obs.minZ && sim.z - footR < obs.maxZ;
    if (!isVaultingThis && feetOnX && feetOnZ && sim.y >= obs.height - 0.24 && sim.vy <= 0.25) {
      supportY = Math.max(supportY, obs.height);
    } else if (!isVaultingThis && !isMountingRiseThis && sim.y < obs.height - 0.14) {
      const cx = Math.max(obs.minX, Math.min(sim.x, obs.maxX));
      const cz = Math.max(obs.minZ, Math.min(sim.z, obs.maxZ));
      const dx = sim.x - cx;
      const dz = sim.z - cz;
      const distSq = dx * dx + dz * dz;
      if (distSq < r * r) {
        if (distSq > 1e-6) {
          const dist = Math.sqrt(distSq);
          sim.x += (dx / dist) * (r - dist);
          sim.z += (dz / dist) * (r - dist);
          const nx = dx / dist;
          const nz = dz / dist;
          const vn = sim.vx * nx + sim.vz * nz;
          if (vn < 0) {
            sim.vx -= vn * nx;
            sim.vz -= vn * nz;
          }
        } else {
          // Inside footprint center (e.g. walking from edge): push out along shallowest axis
          const penLeft = Math.abs(sim.x - obs.minX);
          const penRight = Math.abs(obs.maxX - sim.x);
          const penMinZ = Math.abs(sim.z - obs.minZ);
          const penMaxZ = Math.abs(obs.maxZ - sim.z);
          const minPen = Math.min(penLeft, penRight, penMinZ, penMaxZ);
          if (minPen === penMinZ) { sim.z = obs.minZ - r; sim.vz = Math.min(0, sim.vz); }
          else if (minPen === penMaxZ) { sim.z = obs.maxZ + r; sim.vz = Math.max(0, sim.vz); }
          else if (minPen === penLeft) { sim.x = obs.minX - r; sim.vx = Math.min(0, sim.vx); }
          else { sim.x = obs.maxX + r; sim.vx = Math.max(0, sim.vx); }
        }
      }
    }
  }

  // Authoritative high ledge wall collision (solid top support y = 2.15 & clean side blocking)
  for (const wall of GYM_PROPS.ledgeWalls) {
    const inX = sim.x + r > wall.minX && sim.x - r < wall.maxX;
    const inZ = sim.z + r > wall.minZ && sim.z - r < wall.maxZ;
    if (!inX || !inZ) continue;
    const feetOnX = sim.x + footR > wall.minX && sim.x - footR < wall.maxX;
    const feetOnZ = sim.z + footR > wall.minZ && sim.z - footR < wall.maxZ;
    if (feetOnX && feetOnZ && sim.y >= wall.height - 0.24 && sim.vy <= 0.25) {
      supportY = Math.max(supportY, wall.height);
    } else if (sim.y < wall.height - 0.14) {
      const cx = Math.max(wall.minX, Math.min(sim.x, wall.maxX));
      const cz = Math.max(wall.minZ, Math.min(sim.z, wall.maxZ));
      const dx = sim.x - cx;
      const dz = sim.z - cz;
      const distSq = dx * dx + dz * dz;
      if (distSq < r * r) {
        if (distSq > 1e-6) {
          const dist = Math.sqrt(distSq);
          sim.x += (dx / dist) * (r - dist);
          sim.z += (dz / dist) * (r - dist);
          const nx = dx / dist;
          const nz = dz / dist;
          const vn = sim.vx * nx + sim.vz * nz;
          if (vn < 0) {
            sim.vx -= vn * nx;
            sim.vz -= vn * nz;
          }
        } else {
          sim.z = wall.maxZ + r;
          sim.vz = Math.max(0, sim.vz);
        }
      }
    }
  }

  // Walkable standing staircase collision (step-up <= 0.36m auto-supports; tall sides/back block cleanly)
  for (const st of GYM_PROPS.stairSteps) {
    const feetInStair =
      sim.x + footR > st.minX &&
      sim.x - footR < st.maxX &&
      sim.z + footR > st.minZ &&
      sim.z - footR < st.maxZ;
    if (feetInStair && st.topY <= sim.y + 0.36) {
      if (st.topY > supportY) supportY = st.topY;
      continue;
    }
    const bodyInStair =
      sim.x + r > st.minX &&
      sim.x - r < st.maxX &&
      sim.z + r > st.minZ &&
      sim.z - r < st.maxZ;
    if (bodyInStair && st.topY > sim.y + 0.36 && sim.y < st.topY - 0.14) {
      const cx = Math.max(st.minX, Math.min(sim.x, st.maxX));
      const cz = Math.max(st.minZ, Math.min(sim.z, st.maxZ));
      const dx = sim.x - cx;
      const dz = sim.z - cz;
      const distSq = dx * dx + dz * dz;
      if (distSq < r * r && distSq > 1e-6) {
        const dist = Math.sqrt(distSq);
        sim.x += (dx / dist) * (r - dist);
        sim.z += (dz / dist) * (r - dist);
        const nx = dx / dist;
        const nz = dz / dist;
        const vn = sim.vx * nx + sim.vz * nz;
        if (vn < 0) {
          sim.vx -= vn * nx;
          sim.vz -= vn * nz;
        }
      }
    }
  }

  // Catch onto high ledge ONLY near/past jump apex with active forward intent pointing at the wall face
  const ledgeHit = detectLedgeGrab(sim, wishX, wishZ);
  if (ledgeHit) {
    // Ensure soft-couple start stays strictly OUTSIDE the wall face (no momentary wall clipping!)
    const outDist =
      (sim.x - ledgeHit.grabX) * ledgeHit.normalX +
      (sim.z - ledgeHit.grabZ) * ledgeHit.normalZ;
    const safePush = Math.max(0, LEDGE_HANG_DIST - outDist);

    sim.ledgeActive = true;
    sim.ledgeClimbing = false;
    sim.ledgeDropping = false;
    sim.ledgeTimer = 0;
    sim.ledgeGrabX = ledgeHit.grabX;
    sim.ledgeGrabY = ledgeHit.topY;
    sim.ledgeGrabZ = ledgeHit.grabZ;
    sim.ledgeNormalX = ledgeHit.normalX;
    sim.ledgeNormalZ = ledgeHit.normalZ;
    sim.ledgeTopY = ledgeHit.topY;
    sim.ledgeExitX = ledgeHit.exitX;
    sim.ledgeExitZ = ledgeHit.exitZ;
    sim.ledgeAttachStartX = sim.x + ledgeHit.normalX * safePush;
    sim.ledgeAttachStartY = sim.y;
    sim.ledgeAttachStartZ = sim.z + ledgeHit.normalZ * safePush;
    sim.ledgeAttachStartYaw = sim.yaw;
    sim.ledgeSwayX = 0.24; // natural damped hang sway impulse on catch
    sim.ledgeSwayVel = -0.35;
    sim.vx = 0;
    sim.vy = 0;
    sim.vz = 0;
    sim.horizontalSpeed = 0;
    sim.speedNorm = 0;
    sim.grounded = false;
    sim.takeoffTimer = 0;
    sim.jumpLaunchDelay = 0;
    sim.jumpPhase = 'none';
    sim.activeObstacleId = null;
    sim.state = 'LEDGE_HANG';
    return;
  }

  sim.groundY = supportY;

  // Authoritative touchdown check (NEVER lands on stale air when jumping off platform!)
  if (sim.y <= supportY + 0.005 && sim.vy <= 0) {
    const wasAir = !sim.grounded;
    const impactSpeed = Math.abs(sim.vy);
    sim.y = supportY;
    sim.vy = 0;
    sim.grounded = true;
    sim.takeoffTimer = 0;
    sim.jumpLaunchDelay = 0;
    if (wasAir) {
      // Enforce mandatory landing absorption cooldown and clear any buffered jump press
      sim.jumpBufferTimer = 0;
      sim.jumpCooldown =
        impactSpeed > 1.6
          ? GYM_PHYSICS.jumpCooldown
          : Math.min(GYM_PHYSICS.jumpCooldown, 0.14);
    }
    if (wasAir && impactSpeed > 1.6) {
      const strength = Math.min(1, Math.max(0.25, impactSpeed / 11.5));
      sim.jumpLandingVariant = sim.jumpVariant;
      sim.lastLandStrength = strength;
      if (sim.jumpVariant === 'JUMP_IDLE') {
        // Dedicated deep squat absorption + smooth recovery back to IDLE
        sim.jumpLandDuration = 0.34 + strength * 0.14;
      } else if (sim.jumpVariant === 'JUMP_ON_LOW') {
        sim.jumpLandDuration = 0.18 + strength * 0.08;
      } else if (sim.jumpVariant === 'JUMP_ON_MID') {
        sim.jumpLandDuration = 0.25 + strength * 0.12;
      } else {
        // JUMP_MOVE / VAULT_LOW: continuous brief cushion returning directly to cycle
        sim.jumpLandDuration = 0.23 + strength * 0.1;
      }
      sim.landTimer = sim.jumpLandDuration;
      if (sim.jumpVariant === 'JUMP_MOVE' || sim.jumpVariant === 'VAULT_LOW') {
        // Re-engage next running stride seamlessly from landing lead foot (zero hard brake!)
        sim.gaitPhase = sim.jumpLeadSide === 0 ? Math.PI * 0.25 : Math.PI * 1.25;
      }
      sim.activeObstacleId = null;
      sim.landEvent = strength;
    }
  } else if (sim.grounded && supportY < sim.y && sim.y - supportY <= 0.36 && sim.vy <= 0) {
    // Smooth step-down contact along walking stairs (avoids micro-airborne flicker on every step!)
    sim.y = supportY;
    sim.vy = 0;
    sim.grounded = true;
  } else if (sim.y > supportY + 0.06) {
    sim.grounded = false;
  }

  if (sim.landTimer > 0) {
    sim.landTimer = Math.max(0, sim.landTimer - dt);
  }

  // Update clean 3-phase jump machine
  if (!sim.grounded) {
    if (sim.takeoffTimer > 0 && sim.vy > 0) {
      sim.jumpPhase = 'takeoff';
    } else {
      sim.jumpPhase = 'airborne';
    }
    sim.airSubPhase = sim.vy > 1.5 ? 'rise' : sim.vy < -1.5 ? 'fall' : 'apex';
  } else if (sim.landTimer > 0) {
    sim.jumpPhase = 'land';
  } else {
    sim.jumpPhase = 'none';
  }

  // Gait phase & idle timer (single unified phase source shared by JOG & SPRINT!)
  const targetNorm = Math.min(1, sim.horizontalSpeed / GYM_PHYSICS.sprintSpeed);
  sim.speedNorm = damp(sim.speedNorm, targetNorm, 12, dt);
  if (sim.grounded && sim.horizontalSpeed > 0.2) {
    const jogRef = GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed;
    const sprintT = smoothStep01((sim.speedNorm - jogRef) / (1 - jogRef));
    const strideLen = JOG_CYCLE_LEN + sprintT * (SPRINT_CYCLE_LEN - JOG_CYCLE_LEN);
    sim.gaitPhase += (sim.horizontalSpeed * dt / strideLen) * Math.PI * 2;
  } else {
    sim.idleTime += dt;
  }

  // Separate damped torso-lean channel (independent of leg cycle, zero jitter):
  // deeper lean during push-off/absorption (Down), softened during flight (Up).
  const targetTorsoLean =
    sim.grounded && sim.speedNorm > 0.04
      ? computeTorsoLeanTarget(sim.gaitPhase, sim.speedNorm)
      : 0.025;
  // Staggered damped torso chain (zero rigid-block lock, zero sin() stacked on lerp):
  // hips drive fast -> waist lags slightly -> chest follows through -> head stabilizes gaze
  sim.torsoLean = damp(sim.torsoLean, targetTorsoLean, 11.5, dt);
  sim.torsoWaistLean = damp(
    sim.torsoWaistLean,
    targetTorsoLean * TORSO_LEAN_RATIOS.waist,
    8.8,
    dt
  );
  sim.torsoChestLean = damp(
    sim.torsoChestLean,
    targetTorsoLean * TORSO_LEAN_RATIOS.chest,
    6.4,
    dt
  );
  sim.torsoHeadPitch = damp(
    sim.torsoHeadPitch,
    targetTorsoLean * TORSO_LEAN_RATIOS.headComp,
    5.2,
    dt
  );

  sim.nearLadder = isNearLadder(sim);

  // Clean primary debug state label: IDLE / JOG / SPRINT / JUMP / PUNCH / CLIMB / LEDGE_HANG / CLIMB_UP / LEDGE_DROP
  if (sim.punchTimer > 0) {
    sim.state = 'PUNCH';
  } else if (sim.ledgeDropping) {
    sim.state = 'LEDGE_DROP';
  } else if (!sim.grounded) {
    sim.state = 'JUMP';
  } else if (sim.horizontalSpeed > 0.22) {
    sim.state =
      input.sprint || sim.horizontalSpeed > GYM_PHYSICS.jogSpeed + 1.0
        ? 'SPRINT'
        : 'JOG';
  } else {
    sim.state = 'IDLE';
  }

  // Keep foot plant state cleanly synced (no rigid slow-walk anchor drag in JOG/SPRINT)
  updateWalkFootPlant(sim, dt);
}

/**
 * Evaluates target pose with STRICT CHANNEL ISOLATION:
 * Each priority state owns its joints cleanly so no animation ever fights another!
 */
export function evaluateGymPose(sim: GymCharacterState, out: GymPose): void {
  // Clean baseline reset (prevents stale leftover angles)
  out.hipsX = 0;
  out.hipsY = 0;
  out.hipsPitch = 0;
  out.hipsRoll = 0;
  out.hipsYaw = 0;
  out.spinePitch = 0;
  out.spineRoll = 0;
  out.spineYaw = 0;
  out.chestPitch = 0;
  out.chestRoll = 0;
  out.chestYaw = 0;
  out.chestLift = 0;
  out.headPitch = 0;
  out.headYaw = 0;
  out.leftClavicleZ = 0;
  out.leftShoulderX = 0;
  out.leftShoulderY = 0;
  out.leftShoulderZ = 0.095;
  out.leftShoulderPushZ = 0;
  out.leftElbowX = -0.34;
  out.leftHandX = 0;
  out.rightClavicleZ = 0;
  out.rightShoulderX = 0;
  out.rightShoulderY = 0;
  out.rightShoulderZ = -0.095;
  out.rightShoulderPushZ = 0;
  out.rightElbowX = -0.34;
  out.rightHandX = 0;
  out.leftHipX = 0;
  out.leftHipZ = 0.02;
  out.leftKneeX = 0;
  out.leftFootX = 0;
  out.leftToeX = 0;
  out.rightHipX = 0;
  out.rightHipZ = -0.02;
  out.rightKneeX = 0;
  out.rightFootX = 0;
  out.rightToeX = 0;

  // === 0. EXCLUSIVE LEDGE_HANG, CLIMB_UP & LEDGE_DROP POSES ===
  if (sim.ledgeActive) {
    // Active parkour hang: palms locked on rim, knees softly flexed, feet/toes braced against wall face!
    const idleSway = Math.sin(sim.ledgeTimer * 1.9) * 0.025;
    const sway = sim.ledgeSwayX + idleSway;
    out.hipsY = -0.02 + Math.abs(sway) * 0.015;
    out.hipsPitch = -0.08 + sway * 0.22; // tilts pelvis slightly back so knees/toes brace forward without clipping
    out.hipsRoll = idleSway * 0.22;
    out.spinePitch = 0.09 - sway * 0.1;
    out.chestPitch = 0.12 - sway * 0.08;
    out.chestLift = 0.015 + Math.sin(sim.ledgeTimer * 1.8) * 0.006;
    out.headPitch = -0.34;
    out.leftClavicleZ = 0.18;
    out.rightClavicleZ = -0.18;
    // Hands gripping amber rim with slight asymmetric natural tension
    out.leftShoulderX = -2.56 + sway * 0.12;
    out.rightShoulderX = -2.52 + sway * 0.12;
    out.leftShoulderZ = 0.14;
    out.rightShoulderZ = -0.14;
    out.leftElbowX = -0.34 - Math.sin(sim.ledgeTimer * 1.9) * 0.05;
    out.rightElbowX = -0.4 - Math.cos(sim.ledgeTimer * 1.9) * 0.05;
    out.leftHandX = 0.58;
    out.rightHandX = 0.58;
    // Staggered wall-braced legs: toes/balls of feet reach forward toward vertical wall face (~0.30..0.32m < 0.34m!)
    out.rightHipX = -0.62 + sway * 0.35; // right foot planted slightly higher on wall
    out.rightHipZ = -0.04;
    out.rightKneeX = 0.84 - Math.max(0, sway) * 0.18;
    out.rightFootX = 0.44; // points toes forward-down flush to wall face
    out.rightToeX = -0.38; // toe bend gripping brick face

    out.leftHipX = -0.44 + sway * 0.32; // left foot braced lower for parkour stability
    out.leftHipZ = 0.04;
    out.leftKneeX = 0.58 - Math.max(0, sway) * 0.14;
    out.leftFootX = 0.42;
    out.leftToeX = -0.3;
    return;
  }

  if (sim.ledgeClimbing) {
    // Single-channel 3-phase CLIMB_UP (zero hang sway, zero floor clamps, zero sin() on lerp()):
    // Fase 1 (0.0 -> 0.30): plant right lead foot high on wall, coil knee & load hips with asymmetric arm pull
    // Fase 2 (0.30 -> 0.70): hips.y & root.y rise COUPLED to right knee/ankle extension while left foot steps higher!
    // Fase 3 (0.70 -> 1.0): swing right leg over amber rim, shift hips onto top deck & stabilize smoothly
    const { t, p1, p2, p3, legPush } = computeClimbUpDrive(
      1 - sim.ledgeClimbTimer / LEDGE_CLIMB_DURATION
    );

    // hipsY coils slightly down during load (-0.055), then drives upward directly with legPush (-0.055 -> +0.025)
    out.hipsY =
      t < 0.3
        ? -0.055 * p1
        : t < 0.7
          ? -0.055 + 0.08 * legPush
          : 0.025 * (1 - p3);
    out.hipsPitch = (0.08 * p1 + 0.14 * legPush) * (1 - p3);
    out.hipsRoll = (0.05 * p1 - 0.07 * legPush) * (1 - p3);
    out.spinePitch = (0.18 * p1 + 0.18 * legPush) * (1 - p3);
    out.chestPitch = (0.24 * p1 + 0.16 * legPush) * (1 - p3);
    out.chestYaw = (-0.14 * p1 + 0.18 * legPush) * (1 - p3);
    out.chestRoll = (-0.04 * p1 + 0.06 * legPush) * (1 - p3);
    out.headPitch = -0.3 * (1 - p3);
    out.chestLift = 0.018 * (1 - p3);

    // Asymmetric dynamic elbows (pure smoothStep01 — NO sin() layered on lerp(), NO rigid L-freeze!)
    const leftSh =
      t < 0.3
        ? -2.56 + p1 * 0.68
        : t < 0.7
          ? -1.88 + legPush * 0.92
          : -0.96 + p3 * 0.96;
    const rightSh =
      t < 0.3
        ? -2.52 + p1 * 1.12
        : t < 0.7
          ? -1.4 + legPush * 0.62
          : -0.78 + p3 * 0.78;

    const p2a = smoothStep01((t - 0.3) / 0.18);
    const p2b = smoothStep01((t - 0.48) / 0.22);
    const leftElb =
      t < 0.3
        ? -0.34 - p1 * 0.92 // (-0.34 -> -1.26)
        : t < 0.7
          ? t < 0.48
            ? -1.26 - p2a * 0.32 // bends deeper pressing forearm onto rim (-1.58)
            : -1.58 + p2b * 0.94 // pushes down extending arm (-0.64)
          : -0.64 + p3 * 0.3; // settles to relaxed -0.34
    const rightElb =
      t < 0.3
        ? -0.4 - p1 * 1.28 // deep asymmetric drive (-0.40 -> -1.68)
        : t < 0.7
          ? -1.68 + legPush * 1.1 // extends pushing down (-1.68 -> -0.58)
          : -0.58 + p3 * 0.24;

    out.leftClavicleZ = 0.16 * (1 - p3);
    out.rightClavicleZ = -0.14 * (1 - p3);
    out.leftShoulderX = leftSh;
    out.rightShoulderX = rightSh;
    out.leftShoulderZ = (0.18 + 0.08 * legPush) * (1 - p3) + 0.095 * p3;
    out.rightShoulderZ = (-0.16 - 0.06 * legPush) * (1 - p3) - 0.095 * p3;
    out.leftElbowX = leftElb;
    out.rightElbowX = rightElb;
    out.leftHandX = 0.56 * (1 - p3);
    out.rightHandX = 0.52 * (1 - p3);

    // Legs coupled directly to drive phase t:
    // Fase 1 (0.0 -> 0.30): RIGHT foot plants high & coils deeply; LEFT stays lower braced on wall
    // Fase 2 (0.30 -> 0.70): RIGHT knee & ankle EXTEND pushing body straight up; LEFT climbs higher seeking hold!
    // Fase 3 (0.70 -> 1.0): RIGHT leg passes cleanly over rim onto deck while LEFT steps up beside it
    if (t < 0.3) {
      out.rightHipX = -0.62 - p1 * 0.54; // -0.62 -> -1.16 (high plant & load)
      out.rightKneeX = 0.84 + p1 * 0.78; // 0.84 -> 1.62 (coiled spring)
      out.rightFootX = 0.44 - p1 * 0.3; // 0.44 -> 0.14 (flat sole brace)
      out.rightToeX = -0.38 - p1 * 0.1; // -0.38 -> -0.48

      out.leftHipX = -0.44 + p1 * 0.12; // -0.44 -> -0.32 (secondary support lower)
      out.leftKneeX = 0.58 - p1 * 0.1; // 0.58 -> 0.48
      out.leftFootX = 0.42 + p1 * 0.04;
      out.leftToeX = -0.3 - p1 * 0.04;
    } else if (t < 0.7) {
      out.rightHipX = -1.16 + legPush * 0.82; // -1.16 -> -0.34 (thigh drives down/extends!)
      out.rightKneeX = 1.62 - legPush * 1.2; // 1.62 -> 0.42 (knee EXTENDS driving hips/root up!)
      out.rightFootX = 0.14 + legPush * 0.46; // 0.14 -> 0.60 (ankle plantarflexes pushing off!)
      out.rightToeX = -0.48 + legPush * 0.26; // -0.48 -> -0.22

      out.leftHipX = -0.32 - legPush * 0.74; // -0.32 -> -1.06 (secondary foot CLIMBS higher up wall!)
      out.leftKneeX = 0.48 + legPush * 0.94; // 0.48 -> 1.42
      out.leftFootX = 0.46 - legPush * 0.28; // 0.46 -> 0.18
      out.leftToeX = -0.34 - legPush * 0.1;
    } else {
      const p3a = smoothStep01((t - 0.7) / 0.14);
      const p3b = smoothStep01((t - 0.84) / 0.16);
      // Right leg swings forward over top rim & lands solidly on deck
      out.rightHipX = t < 0.84 ? -0.34 - p3a * 0.54 : -0.88 * (1 - p3b);
      out.rightKneeX = t < 0.84 ? 0.42 + p3a * 0.54 : 0.96 * (1 - p3b) + 0.04 * p3b;
      out.rightFootX = t < 0.84 ? 0.6 - p3a * 0.72 : -0.12 * (1 - p3b);
      out.rightToeX = -0.22 * (1 - p3);

      // Left leg steps cleanly forward off wall rim to stand beside right foot
      out.leftHipX = -1.06 * (1 - p3);
      out.leftKneeX = 1.42 * (1 - p3) + 0.04 * p3;
      out.leftFootX = 0.18 * (1 - p3);
      out.leftToeX = -0.44 * (1 - p3);
    }
    return;
  }

  if (sim.ledgeDropping) {
    // Clean release drop from wall
    const p = 1 - sim.ledgeDropTimer / LEDGE_DROP_DURATION;
    const dropE = smoothStep01(p);
    out.hipsY = 0;
    out.spinePitch = 0.08 * dropE;
    out.chestPitch = 0.1 * dropE;
    out.headPitch = -0.1 * (1 - dropE);
    out.leftShoulderX = -2.1 + dropE * 1.45;
    out.rightShoulderX = -2.05 + dropE * 1.45;
    out.leftShoulderZ = 0.24;
    out.rightShoulderZ = -0.24;
    out.leftElbowX = -0.35;
    out.rightElbowX = -0.35;
    out.leftHipX = -0.18 * dropE;
    out.leftKneeX = 0.34 * dropE;
    out.rightHipX = -0.12 * dropE;
    out.rightKneeX = 0.28 * dropE;
    return;
  }

  // === 1. EXCLUSIVE CLIMB POSE (alternating opposite hand + foot rung grab) ===
  if (sim.ladderActive || sim.ladderCresting) {
    if (sim.ladderCresting) {
      // CLIMB_EXIT / top-out (CLIMB_EXIT_DURATION = 0.65s): rung-grab override DISABLED! Pure smoothStep01.
      // Phase 1 (0.0 -> 0.55): arms drop to orange top rim with bent elbows while body rises over edge.
      // Phase 2 (0.55 -> 1.0): torso straightens, legs step onto topDeckPos, arms relax to neutral.
      const t = Math.min(1, Math.max(0, 1 - sim.ladderCrestTimer / CLIMB_EXIT_DURATION));
      const tLift = smoothStep01(t / 0.55);
      const tStep = smoothStep01((t - 0.55) / 0.45);

      out.hipsY = -0.07 * (1 - tStep);
      out.hipsPitch = 0.14 * (1 - tStep);
      out.spinePitch = 0.34 * (1 - tStep);
      out.chestPitch = 0.28 * (1 - tStep);
      const sideSign = sim.ladderExitLeadLeft ? 1 : -1;
      out.chestYaw = sideSign * 0.16 * (1 - tStep);
      out.headPitch = -0.20 * (1 - tStep);

      // Lead arm (was higher on ladder): drops smoothly onto orange rim (0.0–0.55), then relaxes neutral (0.55–1.0)
      const leadShX =
        t < 0.55
          ? -1.06 + 0.38 * tLift // -1.06 -> -0.68 (pressing down on edge to lift body)
          : -0.68 * (1 - tStep); // -> 0.0 relaxed side
      const leadElbX =
        t < 0.55
          ? -0.92 - 0.34 * tLift // bent supporting elbow (-0.92 -> -1.26)
          : -1.26 + 0.92 * tStep; // smoothly relaxes to -0.34
      const leadHandX = 0.52 * (1 - tStep);
      const leadShZ = 0.16 * (1 - tStep) + 0.095 * tStep;

      // Free arm (other side): lowers cleanly into curved natural arc (0.0–0.55), then neutral (0.55–1.0)
      const freeShX =
        t < 0.55
          ? -0.84 + 0.54 * tLift // -0.84 -> -0.30
          : -0.30 * (1 - tStep); // -> 0.0 relaxed side
      const freeElbX =
        t < 0.55
          ? -0.68 - 0.34 * tLift // natural bend (-0.68 -> -1.02)
          : -1.02 + 0.68 * tStep; // -> -0.34
      const freeHandX = 0.18 * (1 - tStep);
      const freeShZ = 0.24 * (1 - tStep) + 0.095 * tStep;

      if (sim.ladderExitLeadLeft) {
        out.leftShoulderX = leadShX;
        out.leftElbowX = leadElbX;
        out.leftHandX = leadHandX;
        out.leftShoulderZ = leadShZ;
        out.rightShoulderX = freeShX;
        out.rightElbowX = freeElbX;
        out.rightHandX = freeHandX;
        out.rightShoulderZ = -freeShZ;
      } else {
        out.rightShoulderX = leadShX;
        out.rightElbowX = leadElbX;
        out.rightHandX = leadHandX;
        out.rightShoulderZ = -leadShZ;
        out.leftShoulderX = freeShX;
        out.leftElbowX = freeElbX;
        out.leftHandX = freeHandX;
        out.leftShoulderZ = freeShZ;
      }

      // Legs: lift knee cleanly over rim during 0.0–0.55, then step flat onto topDeckPos during 0.55–1.0
      const leadHipX =
        t < 0.55 ? -0.95 - 0.23 * tLift : -1.18 * (1 - tStep);
      const leadKneeX =
        t < 0.55 ? 1.24 + 0.24 * tLift : 1.48 * (1 - tStep) + 0.04 * tStep;
      const leadFootX =
        t < 0.55 ? -0.24 : -0.24 * (1 - tStep);
      const trailHipX =
        t < 0.55 ? -0.50 - 0.18 * tLift : -0.68 * (1 - tStep);
      const trailKneeX =
        t < 0.55 ? 0.78 + 0.22 * tLift : 1.00 * (1 - tStep) + 0.04 * tStep;
      const trailFootX =
        t < 0.55 ? -0.18 : -0.18 * (1 - tStep);

      if (sim.ladderExitLeadLeft) {
        out.rightHipX = leadHipX;
        out.rightKneeX = leadKneeX;
        out.rightFootX = leadFootX;
        out.leftHipX = trailHipX;
        out.leftKneeX = trailKneeX;
        out.leftFootX = trailFootX;
      } else {
        out.leftHipX = leadHipX;
        out.leftKneeX = leadKneeX;
        out.leftFootX = leadFootX;
        out.rightHipX = trailHipX;
        out.rightKneeX = trailKneeX;
        out.rightFootX = trailFootX;
      }
      return;
    }

    const s = Math.sin(sim.ladderPhase);
    const c = Math.cos(sim.ladderPhase);
    out.hipsY = c * 0.035;
    out.hipsRoll = s * 0.05;
    out.spinePitch = 0.14;
    out.headPitch = -0.38; // look up at rungs

    // Opposite arms reach up & pull down alternating rung by rung
    out.leftShoulderX = -1.92 + s * 0.48;
    out.leftShoulderZ = 0.18;
    out.leftElbowX = -0.45 - Math.max(0, -s) * 0.82;
    out.leftHandX = 0.25;

    out.rightShoulderX = -1.92 - s * 0.48;
    out.rightShoulderZ = -0.18;
    out.rightElbowX = -0.45 - Math.max(0, s) * 0.82;
    out.rightHandX = 0.25;

    // Legs step in counter-phase to hands (right hand high -> left knee high!)
    out.leftHipX = -0.52 - s * 0.42;
    out.leftKneeX = 0.82 + Math.max(0, s) * 0.56;
    out.leftFootX = -0.25;

    out.rightHipX = -0.52 + s * 0.42;
    out.rightKneeX = 0.82 + Math.max(0, -s) * 0.56;
    out.rightFootX = -0.25;
    return;
  }

  // === 2. EXCLUSIVE 5-HIT BOXING COMBO (JAB, CROSS, HOOK_L, HOOK_R, UPPERCUT) + GUARD + KICK ===
  if (sim.attackPhase !== 'NONE' && sim.punchTimer > 0) {
    const t = 1 - sim.punchTimer / Math.max(0.01, sim.punchDuration);

    if (sim.attackMode === 'KICK') {
      const isRight = sim.punchCombo === 0;
      const sign = isRight ? -1 : 1;
      const k = t < 0.22 ? smoothStep01(t / 0.22) : t < 0.6 ? 1 : 1 - smoothStep01((t - 0.6) / 0.4);
      out.hipsYaw = sign * -0.22 * k;
      out.spineYaw = sign * -0.20 * k;
      out.spinePitch = -0.16 * k;
      out.headYaw = -(out.hipsYaw + out.spineYaw);
      if (isRight) {
        out.rightHipX = -1.38 * k;
        out.rightKneeX = 0.08 * k;
        out.leftHipX = 0.14 * k;
      } else {
        out.leftHipX = -1.38 * k;
        out.leftKneeX = 0.08 * k;
        out.rightHipX = 0.14 * k;
      }
      out.leftShoulderX = -0.52;
      out.leftShoulderZ = 0.24;
      out.leftElbowX = -1.96;
      out.rightShoulderX = -0.52;
      out.rightShoulderZ = -0.24;
      out.rightElbowX = -1.96;
      return;
    }

    // Pure anticipation (0..0.20) -> fast cubic strike (0.20..0.50) -> clean impact hold (0.50..0.68) -> guard recover (0.68..1.0)
    // ZERO sin() layered onto lerp()!
    let k = 0; // -0.35 windup -> 1.0 peak strike -> 0.0 guard
    if (t < 0.20) {
      k = -0.35 * smoothStep01(t / 0.20);
    } else if (t < 0.50) {
      const raw = (t - 0.20) / 0.30;
      k = -0.35 + 1.35 * (1 - Math.pow(1 - raw, 3));
    } else if (t < 0.68) {
      k = 1.0;
    } else {
      k = 1.0 - smoothStep01((t - 0.68) / 0.32);
    }
    const peak01 = Math.max(0, k);
    const wind01 = Math.max(0, -k / 0.35);

    // Reusable high boxing guard (elbows tucked close to ribs, fists protecting cheekbones)
    const setLeftGuard = () => {
      out.leftClavicleZ = -0.06;
      out.leftShoulderX = -0.58;
      out.leftShoulderY = -0.22;
      out.leftShoulderZ = 0.24;
      out.leftShoulderPushZ = 0.02;
      out.leftElbowX = -2.02;
      out.leftHandX = 0.12;
    };
    const setRightGuard = () => {
      out.rightClavicleZ = 0.06;
      out.rightShoulderX = -0.58;
      out.rightShoulderY = 0.22;
      out.rightShoulderZ = -0.24;
      out.rightShoulderPushZ = 0.02;
      out.rightElbowX = -2.02;
      out.rightHandX = 0.12;
    };

    // Exact sole-to-ground compensation using ueMannequin geometry (HIPS_REST_Y=0.94, hip=-0.02, thigh=0.44, shin=0.42, sole=-0.060, heel z=-0.057, toe z=+0.167).
    // Keeps ankles naturally flat and guarantees neither foot sinks below groundY=0 during stance twists or knee dips.
    const groundPunchFeet = () => {
      out.leftFootX = Math.max(-0.45, Math.min(0.45, -(out.hipsPitch + out.leftHipX + out.leftKneeX)));
      out.rightFootX = Math.max(-0.45, Math.min(0.45, -(out.hipsPitch + out.rightHipX + out.rightKneeX)));
      const legDrop = (hipX: number, kneeX: number, footX: number): number => {
        const thighAng = out.hipsPitch + hipX;
        const shinAng = thighAng + kneeX;
        const footAng = shinAng + footX;
        const cosF = Math.cos(footAng);
        const sinF = Math.sin(footAng);
        const heelDrop = 0.060 * cosF - 0.057 * sinF;
        const toeDrop = 0.060 * cosF + 0.167 * sinF;
        return (
          0.02 +
          0.44 * Math.cos(thighAng) +
          0.42 * Math.cos(shinAng) +
          Math.max(0.060, heelDrop, toeDrop)
        );
      };
      out.hipsY =
        Math.max(
          legDrop(out.leftHipX, out.leftKneeX, out.leftFootX),
          legDrop(out.rightHipX, out.rightKneeX, out.rightFootX)
        ) - 0.94;
    };

    // Athletic boxing stance (subtle lead foot settlement + springy knees)
    out.leftHipX = -0.22;
    out.rightHipX = 0.20;
    out.leftKneeX = 0.24;
    out.rightKneeX = 0.22;

    const move = sim.punchMove;

    if (move === 'JAB') {
      // 1. JAB (straight left): crisp snap straight forward, slight right torso rotation, right hand guards chin
      const lean = 0.08 + 0.10 * peak01;
      out.hipsYaw = -0.14 * k; // slight clockwise (right) twist
      out.spineYaw = -0.34 * k;
      out.chestYaw = -0.16 * k;
      out.spinePitch = lean;
      out.headYaw = -(out.hipsYaw + out.spineYaw + out.chestYaw);
      out.headPitch = -lean * 0.5;
      out.leftClavicleZ = 0.08 * peak01;
      out.leftShoulderX = -0.58 + (-Math.PI / 2 - -0.58) * peak01 + 0.34 * wind01 - lean * peak01;
      out.leftShoulderY = 0;
      out.leftShoulderZ = 0.20 * (1 - peak01) + 0.04 * peak01;
      out.leftShoulderPushZ = 0.08 * peak01 - 0.025 * wind01;
      out.leftElbowX = -2.02 * (1 - peak01) + 0.0 * peak01; // full straight extension at hold
      out.leftHandX = 0.08 * (1 - peak01);
      setRightGuard();
      groundPunchFeet();
      return;
    }

    if (move === 'CROSS') {
      // 2. CROSS (straight right): strong hip/spine/chest twist left transferring weight forward, left guards chin
      const lean = 0.10 + 0.16 * peak01;
      out.hipsYaw = 0.26 * k; // strong counter-clockwise (left) hip drive
      out.spineYaw = 0.44 * k;
      out.chestYaw = 0.22 * k;
      out.spinePitch = lean;
      out.headYaw = -(out.hipsYaw + out.spineYaw + out.chestYaw);
      out.headPitch = -lean * 0.45;
      out.leftHipX = -0.28 - 0.08 * peak01;
      out.rightHipX = 0.24 + 0.08 * peak01;
      out.leftKneeX = 0.30;
      out.rightKneeX = 0.20;
      out.rightClavicleZ = -0.10 * peak01;
      out.rightShoulderX = -0.58 + (-Math.PI / 2 - -0.58) * peak01 + 0.36 * wind01 - lean * peak01;
      out.rightShoulderY = 0;
      out.rightShoulderZ = -0.20 * (1 - peak01) - 0.04 * peak01;
      out.rightShoulderPushZ = 0.095 * peak01 - 0.03 * wind01;
      out.rightElbowX = -2.02 * (1 - peak01) + 0.0 * peak01;
      out.rightHandX = 0.08 * (1 - peak01);
      setLeftGuard();
      groundPunchFeet();
      return;
    }

    if (move === 'HOOK_L') {
      // 3. HOOK_L: wide open outer horizontal sweep (elbow lifted level & flared out, open ~55° bend, torso pivots RIGHT)
      const lean = 0.08 + 0.08 * peak01;
      out.hipsYaw = -0.22 * k;
      out.spineYaw = -0.26 * k;
      out.chestYaw = -0.10 * k;
      out.spinePitch = lean;
      out.headYaw = -(out.hipsYaw + out.spineYaw + out.chestYaw) * 0.92;
      out.headPitch = -0.06;
      out.leftClavicleZ = -0.06 * (1 - peak01) + 0.16 * peak01;
      out.leftShoulderX = -0.58 + (-0.26 - -0.58) * peak01 + 0.42 * wind01;
      out.leftShoulderY = -0.22 + (-0.62 - -0.22) * peak01 + 0.42 * wind01;
      out.leftShoulderZ = 0.24 + (1.38 - 0.24) * peak01 + 1.24 * wind01;
      out.leftShoulderPushZ = 0.02 * (1 - peak01) + 0.085 * peak01 - 0.025 * wind01;
      out.leftElbowX = -2.02 + (-0.96 - -2.02) * peak01 + 0.96 * wind01;
      out.leftHandX = 0.1;
      setRightGuard();
      groundPunchFeet();
      return;
    }

    if (move === 'HOOK_R') {
      // 4. HOOK_R: wide open outer horizontal right hook (strong hip/spine/chest pivot LEFT, elbow lifted & extended)
      const lean = 0.08 + 0.08 * peak01;
      out.hipsYaw = 0.26 * k;
      out.spineYaw = 0.28 * k;
      out.chestYaw = 0.12 * k;
      out.spinePitch = lean;
      out.headYaw = -(out.hipsYaw + out.spineYaw + out.chestYaw) * 0.92;
      out.headPitch = -0.06;
      out.leftKneeX = 0.30;
      out.rightKneeX = 0.22;
      out.rightClavicleZ = 0.06 * (1 - peak01) - 0.16 * peak01;
      out.rightShoulderX = -0.58 + (-0.26 - -0.58) * peak01 + 0.42 * wind01;
      out.rightShoulderY = 0.22 + (0.62 - 0.22) * peak01 - 0.42 * wind01;
      out.rightShoulderZ = -0.24 + (-1.38 - -0.24) * peak01 - 1.24 * wind01;
      out.rightShoulderPushZ = 0.02 * (1 - peak01) + 0.09 * peak01 - 0.025 * wind01;
      out.rightElbowX = -2.02 + (-0.96 - -2.02) * peak01 + 0.96 * wind01;
      out.rightHandX = 0.1;
      setLeftGuard();
      groundPunchFeet();
      return;
    }

    // 5. UPPERCUT: knee/hip dip to load low (0..0.22) -> explosive leg drive + vertical upward arc (0.22..0.50) -> hold -> guard
    const dip = t < 0.22 ? smoothStep01(t / 0.22) : 1 - smoothStep01((t - 0.22) / 0.28);
    const up =
      t < 0.22
        ? 0
        : t < 0.52
          ? 1 - Math.pow(1 - (t - 0.22) / 0.30, 3)
          : t < 0.68
            ? 1.0
            : 1.0 - smoothStep01((t - 0.68) / 0.32);

    out.leftKneeX = 0.22 + 0.34 * dip - 0.12 * up;
    out.rightKneeX = 0.22 + 0.38 * dip - 0.14 * up;
    out.leftHipX = -0.26 - 0.16 * dip;
    out.rightHipX = 0.22 + 0.16 * dip;
    out.hipsYaw = 0.28 * up - 0.18 * dip;
    out.spineYaw = 0.38 * up - 0.24 * dip;
    out.chestYaw = 0.18 * up;
    out.spinePitch = 0.26 * dip - 0.14 * up; // drops chest low then drives upright-back slightly
    out.chestPitch = 0.12 * dip - 0.12 * up;
    out.headPitch = -0.14 * dip + 0.16 * up; // compensates head gaze cleanly forward
    out.headYaw = -(out.hipsYaw + out.spineYaw + out.chestYaw) * 0.9;

    out.rightClavicleZ = -0.10 * up;
    // Right arm drops low (shoulderX ~ +0.18 during dip), then rockets UP in tight vertical arc to chin/skyline front
    out.rightShoulderX = -0.58 + 0.76 * dip - 1.14 * up;
    out.rightShoulderY = 0.18 * up;
    out.rightShoulderZ = -0.22 * (1 - up) - 0.06 * up;
    out.rightShoulderPushZ = 0.07 * up;
    out.rightElbowX = -1.96 * (1 - up) - 1.16 * up + 0.18 * dip; // tight rising vertical hook-bent arc!
    out.rightHandX = 0.18 * up;
    setLeftGuard();
    groundPunchFeet();
    return;
  }

  // Brief high boxing guard between chained strikes (combo window active while standing/slow)
  if (sim.punchComboWindow > 0 && sim.grounded && sim.horizontalSpeed < 1.2 && sim.jumpPhase === 'none') {
    const gw = smoothStep01(sim.punchComboWindow / 0.18);
    out.leftHipX = -0.18 * gw;
    out.rightHipX = 0.16 * gw;
    out.leftKneeX = 0.18 * gw;
    out.rightKneeX = 0.16 * gw;
    out.leftFootX = -(out.hipsPitch + out.leftHipX + out.leftKneeX);
    out.rightFootX = -(out.hipsPitch + out.rightHipX + out.rightKneeX);
    const guardDrop = Math.max(
      0.02 + 0.44 * Math.cos(out.hipsPitch + out.leftHipX) + 0.42 * Math.cos(out.hipsPitch + out.leftHipX + out.leftKneeX) + 0.060,
      0.02 + 0.44 * Math.cos(out.hipsPitch + out.rightHipX) + 0.42 * Math.cos(out.hipsPitch + out.rightHipX + out.rightKneeX) + 0.060
    );
    out.hipsY = guardDrop - 0.94;
    out.spinePitch = 0.06 * gw;
    out.leftShoulderX = -0.58 * gw;
    out.leftShoulderY = -0.22 * gw;
    out.leftShoulderZ = 0.095 + 0.145 * gw;
    out.leftElbowX = -0.34 - 1.68 * gw;
    out.rightShoulderX = -0.58 * gw;
    out.rightShoulderY = 0.22 * gw;
    out.rightShoulderZ = -0.095 - 0.145 * gw;
    out.rightElbowX = -0.34 - 1.68 * gw;
    return;
  }

  // === 3. EXCLUSIVE JUMP POSE: JUMP_IDLE, JUMP_MOVE, VAULT_LOW, JUMP_ON_LOW, JUMP_ON_MID ===
  if (sim.jumpPhase === 'takeoff' || sim.jumpPhase === 'airborne') {
    const riseW = smoothStep01((sim.vy - 0.35) / 4.2);
    const fallW = smoothStep01((-sim.vy - 0.35) / 4.6);
    const apexW = Math.max(0, 1 - riseW - fallW);
    const takeoffW =
      sim.jumpPhase === 'takeoff'
        ? smoothStep01(sim.takeoffTimer / Math.max(0.05, sim.jumpTakeoffDuration))
        : 0;

    if (sim.jumpVariant === 'VAULT_LOW') {
      // Quick low hurdle vault: fast lead knee clearance, tucked trailing arc, keeps speed!
      const mirror = sim.jumpLeadSide === 1 ? -1 : 1;
      let hipY = 0.05 * riseW + 0.06 * apexW - 0.02 * fallW;
      let hipPitch = 0.08 * riseW + 0.06 * apexW + 0.05 * fallW;
      let spPitch = 0.11 * riseW + 0.08 * apexW + 0.06 * fallW;
      let chPitch = 0.14 * riseW + 0.1 * apexW + 0.08 * fallW;
      let hdPitch = -0.22 * riseW - 0.16 * apexW - 0.04 * fallW;

      let leadHipX = -1.1 * riseW - 0.96 * apexW - 0.42 * fallW;
      let leadKneeX = 1.24 * riseW + 1.12 * apexW + 0.44 * fallW;
      let leadFootX = 0.18 * riseW + 0.12 * apexW - 0.12 * fallW;
      let trailHipX = 0.34 * riseW - 0.22 * apexW - 0.26 * fallW;
      let trailKneeX = 0.72 * riseW + 1.26 * apexW + 0.74 * fallW;
      let trailFootX = 0.42 * riseW + 0.24 * apexW - 0.06 * fallW;

      let leadArmX = 0.38 * riseW - 0.04 * apexW - 0.22 * fallW;
      let leadElbX = -0.4 * riseW - 0.56 * apexW - 0.46 * fallW;
      let trailArmX = -0.52 * riseW - 0.28 * apexW - 0.2 * fallW;
      let trailElbX = -1.04 * riseW - 0.74 * apexW - 0.52 * fallW;
      let armOut = 0.16 * riseW + 0.22 * apexW + 0.24 * fallW;

      if (takeoffW > 0) {
        const inv = 1 - takeoffW;
        hipY = hipY * inv - 0.06 * takeoffW;
        hipPitch = hipPitch * inv + 0.06 * takeoffW;
        spPitch = spPitch * inv + 0.1 * takeoffW;
        chPitch = chPitch * inv + 0.12 * takeoffW;
        hdPitch = hdPitch * inv - 0.18 * takeoffW;
        leadHipX = leadHipX * inv - 0.52 * takeoffW;
        leadKneeX = leadKneeX * inv + 0.74 * takeoffW;
        trailHipX = trailHipX * inv + 0.18 * takeoffW;
        trailKneeX = trailKneeX * inv + 0.54 * takeoffW;
      }

      const leftLeads = sim.jumpLeadSide === 0;
      out.hipsX = 0; out.hipsY = hipY;
      out.hipsPitch = hipPitch; out.hipsRoll = 0.03 * apexW * mirror; out.hipsYaw = -0.06 * riseW * mirror;
      out.spinePitch = spPitch; out.spineRoll = -0.02 * apexW * mirror; out.spineYaw = 0.05 * riseW * mirror;
      out.chestPitch = chPitch; out.chestRoll = -0.02 * apexW * mirror; out.chestYaw = 0.06 * riseW * mirror;
      out.chestLift = 0.012 * apexW;
      out.headPitch = hdPitch; out.headYaw = -0.05 * riseW * mirror;
      out.leftHipX = (leftLeads ? leadHipX : trailHipX) - hipPitch * 0.4;
      out.leftHipZ = 0.02; out.leftKneeX = leftLeads ? leadKneeX : trailKneeX;
      out.leftFootX = leftLeads ? leadFootX : trailFootX; out.leftToeX = -0.14 * riseW;
      out.rightHipX = (leftLeads ? trailHipX : leadHipX) - hipPitch * 0.4;
      out.rightHipZ = -0.02; out.rightKneeX = leftLeads ? trailKneeX : leadKneeX;
      out.rightFootX = leftLeads ? trailFootX : leadFootX; out.rightToeX = -0.14 * riseW;
      out.leftClavicleZ = armOut * 0.12;
      out.leftShoulderX = leftLeads ? leadArmX : trailArmX; out.leftShoulderZ = armOut;
      out.leftShoulderPushZ = 0; out.leftElbowX = leftLeads ? leadElbX : trailElbX; out.leftHandX = 0;
      out.rightClavicleZ = -armOut * 0.12;
      out.rightShoulderX = leftLeads ? trailArmX : leadArmX; out.rightShoulderZ = -armOut;
      out.rightShoulderPushZ = 0; out.rightElbowX = leftLeads ? trailElbX : leadElbX; out.rightHandX = 0;
      return;
    }

    if (sim.jumpVariant === 'JUMP_ON_LOW') {
      // Clean simple hop onto knee-height block (0.45–0.65 m)
      const mirror = sim.jumpLeadSide === 1 ? -1 : 1;
      let hipY = 0.03 * riseW + 0.02 * apexW - 0.03 * fallW;
      let hipPitch = 0.05 * riseW + 0.03 * apexW + 0.05 * fallW;
      let spPitch = 0.07 * riseW + 0.04 * apexW + 0.07 * fallW;
      let chPitch = 0.09 * riseW + 0.05 * apexW + 0.09 * fallW;
      let hdPitch = -0.14 * riseW - 0.08 * apexW + 0.02 * fallW;

      let leadHipX = -0.84 * riseW - 0.66 * apexW - 0.34 * fallW;
      let leadKneeX = 1.06 * riseW + 0.88 * apexW + 0.44 * fallW;
      let trailHipX = -0.22 * riseW - 0.42 * apexW - 0.24 * fallW;
      let trailKneeX = 0.72 * riseW + 0.86 * apexW + 0.5 * fallW;

      let lArmX = -0.46 * riseW - 0.2 * apexW - 0.16 * fallW;
      let rArmX = -0.32 * riseW - 0.16 * apexW - 0.14 * fallW;
      let armOut = 0.16 * riseW + 0.22 * apexW + 0.22 * fallW;
      let lElbX = -0.78 * riseW - 0.58 * apexW - 0.46 * fallW;
      let rElbX = -0.64 * riseW - 0.54 * apexW - 0.44 * fallW;

      if (takeoffW > 0) {
        const inv = 1 - takeoffW;
        hipY = hipY * inv - 0.095 * takeoffW;
        hipPitch = hipPitch * inv + 0.07 * takeoffW;
        spPitch = spPitch * inv + 0.1 * takeoffW;
        chPitch = chPitch * inv + 0.13 * takeoffW;
        hdPitch = hdPitch * inv - 0.18 * takeoffW;
        leadHipX = leadHipX * inv - 0.38 * takeoffW;
        leadKneeX = leadKneeX * inv + 0.68 * takeoffW;
        trailHipX = trailHipX * inv - 0.32 * takeoffW;
        trailKneeX = trailKneeX * inv + 0.62 * takeoffW;
        lArmX = lArmX * inv + 0.46 * takeoffW;
        rArmX = rArmX * inv + 0.44 * takeoffW;
      }

      const leftLeads = sim.jumpLeadSide === 0;
      out.hipsX = 0; out.hipsY = hipY;
      out.hipsPitch = hipPitch; out.hipsRoll = 0.015 * riseW * mirror; out.hipsYaw = -0.04 * riseW * mirror;
      out.spinePitch = spPitch; out.spineRoll = 0; out.spineYaw = 0.03 * riseW * mirror;
      out.chestPitch = chPitch; out.chestRoll = 0; out.chestYaw = 0.03 * riseW * mirror;
      out.chestLift = 0.01 * riseW;
      out.headPitch = hdPitch; out.headYaw = 0;
      out.leftHipX = (leftLeads ? leadHipX : trailHipX) - hipPitch * 0.35;
      out.leftHipZ = 0.02; out.leftKneeX = leftLeads ? leadKneeX : trailKneeX;
      out.leftFootX = 0.16 * riseW - 0.12 * fallW; out.leftToeX = -0.1 * takeoffW;
      out.rightHipX = (leftLeads ? trailHipX : leadHipX) - hipPitch * 0.35;
      out.rightHipZ = -0.02; out.rightKneeX = leftLeads ? trailKneeX : leadKneeX;
      out.rightFootX = 0.16 * riseW - 0.12 * fallW; out.rightToeX = -0.1 * takeoffW;
      out.leftClavicleZ = armOut * 0.12;
      out.leftShoulderX = lArmX; out.leftShoulderZ = armOut; out.leftShoulderPushZ = 0;
      out.leftElbowX = lElbX; out.leftHandX = 0;
      out.rightClavicleZ = -armOut * 0.12;
      out.rightShoulderX = rArmX; out.rightShoulderZ = -armOut; out.rightShoulderPushZ = 0;
      out.rightElbowX = rElbX; out.rightHandX = 0;
      return;
    }

    if (sim.jumpVariant === 'JUMP_ON_MID') {
      // Waist-high block (0.75–1.10 m): deep crouch from IDLE, high chest knee tuck, curved upward arms (no rigid L!)
      const isIdleLaunch = sim.jumpLaunchSpeed < 0.08;
      const mirror = sim.jumpLeadSide === 1 ? -1 : 1;
      let hipY = 0.06 * riseW + 0.05 * apexW - 0.04 * fallW;
      let hipPitch = 0.08 * riseW + 0.05 * apexW + 0.06 * fallW;
      let spPitch = 0.11 * riseW + 0.07 * apexW + 0.08 * fallW;
      let chPitch = 0.15 * riseW + 0.09 * apexW + 0.1 * fallW;
      let hdPitch = -0.22 * riseW - 0.12 * apexW + 0.04 * fallW;

      // Marked knee tuck toward chest clears 0.95m cleanly
      let leadHipX = -1.16 * riseW - 0.96 * apexW - 0.48 * fallW;
      let leadKneeX = 1.38 * riseW + 1.24 * apexW + 0.62 * fallW;
      let trailHipX = -0.78 * riseW - 0.82 * apexW - 0.36 * fallW;
      let trailKneeX = 1.32 * riseW + 1.18 * apexW + 0.6 * fallW;

      // Arms sweep upward in a dynamic curved arc (never frozen in rigid L)
      let lArmX = -1.28 * riseW - 0.62 * apexW - 0.28 * fallW;
      let rArmX = -1.12 * riseW - 0.56 * apexW - 0.26 * fallW;
      let armOut = 0.24 * riseW + 0.28 * apexW + 0.26 * fallW;
      let lElbX = -0.68 * riseW - 0.88 * apexW - 0.52 * fallW;
      let rElbX = -0.58 * riseW - 0.82 * apexW - 0.5 * fallW;

      if (takeoffW > 0) {
        const inv = 1 - takeoffW;
        const crouchDepth = isIdleLaunch ? 0.165 : 0.11;
        hipY = hipY * inv - crouchDepth * takeoffW;
        hipPitch = hipPitch * inv + (isIdleLaunch ? 0.12 : 0.08) * takeoffW;
        spPitch = spPitch * inv + (isIdleLaunch ? 0.18 : 0.12) * takeoffW;
        chPitch = chPitch * inv + (isIdleLaunch ? 0.22 : 0.15) * takeoffW;
        hdPitch = hdPitch * inv - 0.28 * takeoffW;
        leadHipX = leadHipX * inv - (isIdleLaunch ? 0.62 : 0.46) * takeoffW;
        leadKneeX = leadKneeX * inv + (isIdleLaunch ? 0.96 : 0.78) * takeoffW;
        trailHipX = trailHipX * inv - (isIdleLaunch ? 0.58 : 0.36) * takeoffW;
        trailKneeX = trailKneeX * inv + (isIdleLaunch ? 0.94 : 0.72) * takeoffW;
        lArmX = lArmX * inv + (isIdleLaunch ? 0.68 : 0.54) * takeoffW;
        rArmX = rArmX * inv + (isIdleLaunch ? 0.66 : 0.5) * takeoffW;
        lElbX = lElbX * inv - 0.38 * takeoffW;
        rElbX = rElbX * inv - 0.38 * takeoffW;
      }

      const leftLeads = sim.jumpLeadSide === 0;
      out.hipsX = 0; out.hipsY = hipY;
      out.hipsPitch = hipPitch; out.hipsRoll = 0.02 * riseW * mirror; out.hipsYaw = -0.05 * riseW * mirror;
      out.spinePitch = spPitch; out.spineRoll = 0; out.spineYaw = 0.04 * riseW * mirror;
      out.chestPitch = chPitch; out.chestRoll = 0; out.chestYaw = 0.04 * riseW * mirror;
      out.chestLift = 0.016 * riseW;
      out.headPitch = hdPitch; out.headYaw = 0;
      out.leftHipX = (leftLeads ? leadHipX : trailHipX) - hipPitch * 0.4;
      out.leftHipZ = 0.025; out.leftKneeX = leftLeads ? leadKneeX : trailKneeX;
      out.leftFootX = 0.22 * riseW - 0.16 * fallW; out.leftToeX = -0.22 * takeoffW;
      out.rightHipX = (leftLeads ? trailHipX : leadHipX) - hipPitch * 0.4;
      out.rightHipZ = -0.025; out.rightKneeX = leftLeads ? trailKneeX : leadKneeX;
      out.rightFootX = 0.22 * riseW - 0.16 * fallW; out.rightToeX = -0.22 * takeoffW;
      out.leftClavicleZ = armOut * 0.2;
      out.leftShoulderX = lArmX; out.leftShoulderZ = armOut; out.leftShoulderPushZ = 0.02 * riseW;
      out.leftElbowX = lElbX; out.leftHandX = 0;
      out.rightClavicleZ = -armOut * 0.2;
      out.rightShoulderX = rArmX; out.rightShoulderZ = -armOut; out.rightShoulderPushZ = 0.02 * riseW;
      out.rightElbowX = rElbX; out.rightHandX = 0;
      return;
    }

    if (sim.jumpVariant === 'JUMP_IDLE') {
      // --- 5-phase biomechanical JUMP_IDLE ---
      // Phase 1 (0..0.52 of takeoff): deep squat anticipation (hips down, ~0.45 rad torso lean, arms swung back)
      // Phase 2 (0.52..1.0 of takeoff -> rise): explosive vertical extension, arms thrown overhead above shoulders
      // Phase 3 (airborne rise -> apex -> fall): natural asymmetric flexed knees, dynamic curved elbows
      const takeoffP =
        sim.jumpPhase === 'takeoff'
          ? 1 - sim.takeoffTimer / Math.max(0.05, sim.jumpTakeoffDuration)
          : 1;
      const inSquat = sim.jumpPhase === 'takeoff' && takeoffP < 0.56;
      const inExtend = sim.jumpPhase === 'takeoff' && takeoffP >= 0.56;
      const squatW = inSquat ? smoothStep01(takeoffP / 0.18) : 0;
      const extendBlend = inExtend ? smoothStep01((takeoffP - 0.56) / 0.44) : 0;
      const sqHold = inSquat ? 1 - smoothStep01((takeoffP - 0.38) / 0.18) : 0;
      const p1 = inSquat ? Math.max(squatW * 0.9, sqHold) : 0;
      const p2 = inExtend ? extendBlend : 0;

      // Phase 3 air target: asymmetric natural flexed knees + dynamic elbows transitioning from overhead reach to forward ready
      let airHipY = 0.045 * riseW + 0.02 * apexW - 0.025 * fallW;
      let airHipPitch = 0.02 * riseW + 0.04 * apexW + 0.06 * fallW;
      let airSpPitch = 0.03 * riseW + 0.05 * apexW + 0.08 * fallW;
      let airChPitch = 0.04 * riseW + 0.06 * apexW + 0.1 * fallW;
      let airHdPitch = -0.14 * riseW - 0.06 * apexW + 0.02 * fallW;
      let airChLift = 0.024 * riseW + 0.012 * apexW;

      // Asymmetric knee tuck in midair (left knee tucked noticeably higher/tighter than right)
      let lHipX = -0.28 * riseW - 0.96 * apexW - 0.44 * fallW;
      let lKneeX = 0.28 * riseW + 1.42 * apexW + 0.66 * fallW;
      let lFootX = 0.42 * riseW + 0.24 * apexW - 0.1 * fallW;
      let lToeX = -0.06 * riseW - 0.05 * apexW - 0.12 * fallW;

      let rHipX = -0.14 * riseW - 0.58 * apexW - 0.28 * fallW;
      let rKneeX = 0.16 * riseW + 0.94 * apexW + 0.46 * fallW;
      let rFootX = 0.46 * riseW + 0.28 * apexW - 0.08 * fallW;
      let rToeX = -0.08 * riseW - 0.05 * apexW - 0.12 * fallW;

      // Arms thrown HIGH overhead above shoulders on vertical launch/rise, curving gracefully through apex down for landing
      let lArmX = -2.45 * riseW - 1.78 * apexW - 0.78 * fallW;
      let rArmX = -2.38 * riseW - 1.7 * apexW - 0.72 * fallW;
      let armOut = 0.2 * riseW + 0.28 * apexW + 0.22 * fallW;
      let lElbX = -0.3 * riseW - 0.68 * apexW - 0.58 * fallW;
      let rElbX = -0.34 * riseW - 0.62 * apexW - 0.54 * fallW;

      // Blend smoothly from Phase 1 (deep squat ~0.45 rad lean, arms back) -> Phase 2 (explosive vertical extension, arms overhead)
      if (inSquat) {
        const inv = 1 - p1;
        airHipY = airHipY * inv - 0.255 * p1;
        airHipPitch = airHipPitch * inv + 0.12 * p1;
        airSpPitch = airSpPitch * inv + 0.15 * p1;
        airChPitch = airChPitch * inv + 0.18 * p1; // total = 0.45 rad forward lean
        airHdPitch = airHdPitch * inv - 0.34 * p1;
        airChLift = airChLift * inv - 0.01 * p1;
        lHipX = lHipX * inv - 0.62 * p1;
        lKneeX = lKneeX * inv + 1.14 * p1;
        lFootX = lFootX * inv - 0.44 * p1;
        lToeX = lToeX * inv - 0.22 * p1;
        rHipX = rHipX * inv - 0.6 * p1;
        rKneeX = rKneeX * inv + 1.1 * p1;
        rFootX = rFootX * inv - 0.44 * p1;
        rToeX = rToeX * inv - 0.22 * p1;
        lArmX = lArmX * inv + 0.74 * p1; // arms swung back in anticipation
        rArmX = rArmX * inv + 0.72 * p1;
        armOut = armOut * inv + 0.14 * p1;
        lElbX = lElbX * inv - 0.4 * p1;
        rElbX = rElbX * inv - 0.4 * p1;
      } else if (inExtend) {
        // Interpolate straight from squat bottom -> full vertical extension & overhead arm throw
        const inv = 1 - p2;
        airHipY = -0.255 * inv + 0.055 * p2;
        airHipPitch = 0.12 * inv + 0.01 * p2;
        airSpPitch = 0.15 * inv + 0.02 * p2;
        airChPitch = 0.18 * inv + 0.03 * p2;
        airHdPitch = -0.34 * inv - 0.16 * p2;
        airChLift = -0.01 * inv + 0.026 * p2;
        lHipX = -0.62 * inv - 0.06 * p2;
        lKneeX = 1.14 * inv + 0.08 * p2; // powerful full knee extension
        lFootX = -0.44 * inv + 0.48 * p2; // plantarflexion toe push-off
        lToeX = -0.22 * inv - 0.14 * p2;
        rHipX = -0.6 * inv - 0.04 * p2;
        rKneeX = 1.1 * inv + 0.08 * p2;
        rFootX = -0.44 * inv + 0.48 * p2;
        rToeX = -0.22 * inv - 0.14 * p2;
        lArmX = 0.74 * inv - 2.34 * p2; // arms flung high overhead above shoulders
        rArmX = 0.72 * inv - 2.3 * p2;
        armOut = 0.14 * inv + 0.2 * p2;
        lElbX = -0.4 * inv - 0.3 * p2;
        rElbX = -0.4 * inv - 0.3 * p2;
      }

      out.hipsX = 0;
      out.hipsY = airHipY;
      out.hipsPitch = airHipPitch;
      out.hipsRoll = 0.022 * apexW;
      out.hipsYaw = -0.035 * apexW;
      out.spinePitch = airSpPitch;
      out.spineRoll = -0.015 * apexW;
      out.spineYaw = 0.025 * apexW;
      out.chestPitch = airChPitch;
      out.chestRoll = -0.01 * apexW;
      out.chestYaw = 0.02 * apexW;
      out.chestLift = airChLift;
      out.headPitch = airHdPitch;
      out.headYaw = -0.015 * apexW;

      out.leftHipX = lHipX - airHipPitch * 0.35;
      out.leftHipZ = 0.03 + 0.02 * apexW; // natural hip width, knees not glued together
      out.leftKneeX = lKneeX;
      out.leftFootX = lFootX;
      out.leftToeX = lToeX;

      out.rightHipX = rHipX - airHipPitch * 0.35;
      out.rightHipZ = -0.03 - 0.02 * apexW;
      out.rightKneeX = rKneeX;
      out.rightFootX = rFootX;
      out.rightToeX = rToeX;

      out.leftClavicleZ = armOut * 0.22;
      out.leftShoulderX = lArmX;
      out.leftShoulderZ = armOut;
      out.leftShoulderPushZ = 0;
      out.leftElbowX = lElbX;
      out.leftHandX = 0;

      out.rightClavicleZ = -armOut * 0.22;
      out.rightShoulderX = rArmX;
      out.rightShoulderZ = -armOut;
      out.rightShoulderPushZ = 0;
      out.rightElbowX = rElbX;
      out.rightHandX = 0;
      return;
    }

    // --- 5-phase biomechanical JUMP_MOVE (micro-crouch -> asymmetric launch -> parkour air stride -> lead-foot prep) ---
    const mom = smoothStep01(sim.jumpLaunchSpeed);
    const phaseAsym = 0.78 + 0.22 * Math.abs(Math.cos(sim.jumpTakeoffPhase));
    const strideScale = (0.86 + 0.34 * mom) * phaseAsym;
    const mirror = sim.jumpLeadSide === 1 ? -1 : 1; // flips lead/trailing limbs cleanly
    const mvTakeoffP =
      sim.jumpPhase === 'takeoff'
        ? 1 - sim.takeoffTimer / Math.max(0.05, sim.jumpTakeoffDuration)
        : 1;
    const mvCrouchW = sim.jumpPhase === 'takeoff' && mvTakeoffP < 0.55
      ? smoothStep01(mvTakeoffP / 0.2) * (1 - smoothStep01((mvTakeoffP - 0.35) / 0.2))
      : 0;

    let hipY = 0.04 * riseW + 0.015 * apexW - 0.035 * fallW;
    let hipPitch = 0.06 * riseW + 0.03 * apexW + 0.05 * fallW;
    let spPitch = 0.09 * riseW + 0.045 * apexW + 0.075 * fallW;
    let chPitch = 0.12 * riseW + 0.06 * apexW + 0.1 * fallW;
    let hdPitch = -0.18 * riseW - 0.07 * apexW + 0.01 * fallW;
    let hipYaw = (-0.09 * riseW - 0.04 * apexW) * mirror * (0.65 + 0.35 * mom);
    let spYaw = (0.07 * riseW + 0.03 * apexW) * mirror * (0.65 + 0.35 * mom);
    let chYaw = (0.09 * riseW + 0.04 * apexW) * mirror * (0.65 + 0.35 * mom);
    let hdYaw = -(hipYaw + spYaw + chYaw) * 0.78;
    let chLift = 0.015 * riseW + 0.01 * apexW;

    // Asymmetric parkour/running air stride: lead knee tucked high, trailing leg extended back, lead foot reaches for landing first
    let leadHipX = (-0.98 * strideScale) * riseW - 0.84 * apexW - 0.54 * fallW;
    let leadKneeX = 1.2 * riseW + 1.08 * apexW + 0.34 * fallW;
    let leadFootX = 0.26 * riseW + 0.18 * apexW - 0.18 * fallW; // front heel/midfoot readies for contact first
    let leadToeX = -0.06 * riseW - 0.04 * apexW - 0.1 * fallW;

    let trailHipX = (0.42 * strideScale) * riseW + 0.16 * apexW - 0.08 * fallW;
    let trailKneeX = 0.34 * riseW + 0.68 * apexW + 0.74 * fallW;
    let trailFootX = 0.46 * riseW + 0.28 * apexW + 0.06 * fallW;
    let trailToeX = -0.24 * riseW - 0.1 * apexW - 0.04 * fallW;

    // Dynamic elbows: rear arm opens/extends behind torso, front arm drives compactly forward
    let leadArmX = (0.42 * phaseAsym) * riseW - 0.04 * apexW - 0.18 * fallW;
    let leadArmOut = 0.2 * riseW + 0.26 * apexW + 0.26 * fallW;
    let leadElbX = -0.34 * riseW - 0.54 * apexW - 0.48 * fallW;

    let trailArmX = (-0.58 * phaseAsym) * riseW - 0.26 * apexW - 0.28 * fallW;
    let trailArmOut = 0.16 * riseW + 0.25 * apexW + 0.26 * fallW;
    let trailElbX = -1.08 * riseW - 0.76 * apexW - 0.58 * fallW;

    if (mvCrouchW > 0) {
      // Phase 1: fast light micro-crouch over takeoff foot without killing inertia
      const inv = 1 - mvCrouchW;
      hipY = hipY * inv - 0.095 * mvCrouchW;
      hipPitch = hipPitch * inv + 0.08 * mvCrouchW;
      spPitch = spPitch * inv + 0.12 * mvCrouchW;
      chPitch = chPitch * inv + 0.15 * mvCrouchW;
      hdPitch = hdPitch * inv - 0.2 * mvCrouchW;
      hipYaw *= inv;
      spYaw *= inv;
      chYaw *= inv;
      hdYaw *= inv;
      leadHipX = leadHipX * inv - 0.44 * mvCrouchW;
      leadKneeX = leadKneeX * inv + 0.74 * mvCrouchW;
      leadFootX = leadFootX * inv - 0.22 * mvCrouchW;
      leadToeX = leadToeX * inv - 0.26 * mvCrouchW;
      trailHipX = trailHipX * inv + 0.08 * mvCrouchW;
      trailKneeX = trailKneeX * inv + 0.46 * mvCrouchW;
      trailFootX = trailFootX * inv + 0.1 * mvCrouchW;
      trailToeX = trailToeX * inv - 0.22 * mvCrouchW;
      leadArmX = leadArmX * inv + 0.52 * mvCrouchW;
      trailArmX = trailArmX * inv - 0.34 * mvCrouchW;
    }

    const leftLeads = sim.jumpLeadSide === 0;
    out.hipsX = 0;
    out.hipsY = hipY;
    out.hipsPitch = hipPitch;
    out.hipsRoll = 0.024 * riseW * mirror;
    out.hipsYaw = hipYaw;

    out.spinePitch = spPitch;
    out.spineRoll = -0.018 * riseW * mirror;
    out.spineYaw = spYaw;

    out.chestPitch = chPitch;
    out.chestRoll = -0.02 * riseW * mirror;
    out.chestYaw = chYaw;
    out.chestLift = chLift;

    out.headPitch = hdPitch;
    out.headYaw = hdYaw;

    out.leftHipX = (leftLeads ? leadHipX : trailHipX) - hipPitch * 0.4;
    out.leftHipZ = 0.025;
    out.leftKneeX = leftLeads ? leadKneeX : trailKneeX;
    out.leftFootX = leftLeads ? leadFootX : trailFootX;
    out.leftToeX = leftLeads ? leadToeX : trailToeX;

    out.rightHipX = (leftLeads ? trailHipX : leadHipX) - hipPitch * 0.4;
    out.rightHipZ = -0.025;
    out.rightKneeX = leftLeads ? trailKneeX : leadKneeX;
    out.rightFootX = leftLeads ? trailFootX : leadFootX;
    out.rightToeX = leftLeads ? trailToeX : leadToeX;

    out.leftClavicleZ = (leftLeads ? leadArmOut : trailArmOut) * 0.14;
    out.leftShoulderX = leftLeads ? leadArmX : trailArmX;
    out.leftShoulderZ = leftLeads ? leadArmOut : trailArmOut;
    out.leftShoulderPushZ = (leftLeads ? -leadArmX : -trailArmX) * 0.02;
    out.leftElbowX = leftLeads ? leadElbX : trailElbX;
    out.leftHandX = 0;

    out.rightClavicleZ = -(leftLeads ? trailArmOut : leadArmOut) * 0.14;
    out.rightShoulderX = leftLeads ? trailArmX : leadArmX;
    out.rightShoulderZ = -(leftLeads ? trailArmOut : leadArmOut);
    out.rightShoulderPushZ = (leftLeads ? -trailArmX : -leadArmX) * 0.02;
    out.rightElbowX = leftLeads ? trailElbX : leadElbX;
    out.rightHandX = 0;
    return;
  }

  // === 4. IDLE, GENSHIN-STYLE AGILE JOG & HIGH-IMPULSE SPRINT ===
  const speed = sim.speedNorm;
  if (speed > 0.04) {
    sampleJogSprintPose(sim.gaitPhase, speed, out);
    // Apply staggered elastic hips->waist->chest->head chain without altering world leg angles
    const prevHipsPitch = out.hipsPitch;
    out.hipsPitch = sim.torsoLean * TORSO_LEAN_RATIOS.hips;
    out.spinePitch = sim.torsoWaistLean;
    out.chestPitch = sim.torsoChestLean;
    out.headPitch = sim.torsoHeadPitch;
    const dHipPitch = out.hipsPitch - prevHipsPitch;
    out.leftHipX -= dHipPitch;
    out.rightHipX -= dHipPitch;
  } else {
    // Calm relaxed anatomical IDLE with subtle chest & clavicle breathing, close arms (~0.095 rad), and soft bent elbows
    const b = Math.sin(sim.idleTime * 2.0);
    const breath01 = b * 0.5 + 0.5;
    out.hipsY = b * 0.005;
    out.spinePitch = 0.01 + b * 0.006;
    out.chestPitch = 0.015 + b * 0.014;
    out.chestLift = breath01 * 0.008;
    out.headPitch = -0.02 - b * 0.01;
    out.leftClavicleZ = breath01 * 0.028;
    out.rightClavicleZ = -breath01 * 0.028;
    out.leftShoulderZ = 0.095 + breath01 * 0.012;
    out.rightShoulderZ = -0.095 - breath01 * 0.012;
    out.leftElbowX = -0.34 - breath01 * 0.025;
    out.rightElbowX = -0.34 - breath01 * 0.025;
    out.leftKneeX = 0.04;
    out.rightKneeX = 0.04;
  }

  // Phase 4 & 5: dedicated biomechanical landing absorption + smooth recovery matched to sub-variant
  if (sim.jumpPhase === 'land' && sim.landTimer > 0) {
    const landV = sim.jumpLandingVariant;
    const isIdleDeepLand = landV === 'JUMP_IDLE';
    const isShortLand = landV === 'JUMP_ON_LOW';
    const isMidLand = landV === 'JUMP_ON_MID';
    const isMoveLand = landV === 'JUMP_MOVE' || landV === 'VAULT_LOW';
    const dur = sim.jumpLandDuration > 0.05
      ? sim.jumpLandDuration
      : isIdleDeepLand
        ? 0.34 + sim.lastLandStrength * 0.14
        : isShortLand
          ? 0.18 + sim.lastLandStrength * 0.08
          : isMidLand
            ? 0.25 + sim.lastLandStrength * 0.12
            : 0.23 + sim.lastLandStrength * 0.1;
    const p = 1 - sim.landTimer / Math.max(0.05, dur);

    if (isIdleDeepLand) {
      // Deep squat absorption (Phase 4) -> smooth elastic recovery to IDLE (Phase 5)
      const env = p < 0.34 ? smoothStep01(p / 0.34) : 1 - smoothStep01((p - 0.34) / 0.66);
      const k = env * sim.lastLandStrength;
      out.hipsY -= k * 0.27;
      out.hipsPitch += k * 0.1;
      out.spinePitch += k * 0.13;
      out.chestPitch += k * 0.15; // slight forward balance (~0.38 rad total)
      out.headPitch -= k * 0.22;
      out.chestLift -= k * 0.012;
      out.leftHipX -= k * 0.54;
      out.rightHipX -= k * 0.52;
      out.leftKneeX += k * 1.1;
      out.rightKneeX += k * 1.06;
      out.leftFootX -= k * 0.38;
      out.rightFootX -= k * 0.36;
      out.leftToeX -= k * 0.2;
      out.rightToeX -= k * 0.2;
      // Arms forward for balance
      out.leftShoulderX -= k * 0.68;
      out.rightShoulderX -= k * 0.64;
      out.leftShoulderZ += k * 0.1;
      out.rightShoulderZ -= k * 0.1;
      out.leftElbowX -= k * 0.34;
      out.rightElbowX -= k * 0.32;
    } else if (isMoveLand) {
      // Continuous moving landing: front/lead foot makes contact first & absorbs more than trailing leg
      const env = p < 0.28 ? smoothStep01(p / 0.28) : 1 - smoothStep01((p - 0.28) / 0.72);
      const k = env * sim.lastLandStrength;
      const leftLeads = sim.jumpLeadSide === 0;
      const leadK = k * 1.18;
      const trailK = k * 0.54;
      out.hipsY -= k * 0.19;
      out.hipsPitch += k * 0.06;
      out.spinePitch += k * 0.11;
      out.chestPitch += k * 0.14;
      out.headPitch -= k * 0.16;
      out.chestLift -= k * 0.008;
      out.leftHipX -= (leftLeads ? leadK : trailK) * 0.3;
      out.rightHipX -= (leftLeads ? trailK : leadK) * 0.3;
      out.leftKneeX += (leftLeads ? leadK : trailK) * 0.72;
      out.rightKneeX += (leftLeads ? trailK : leadK) * 0.72;
      out.leftFootX -= (leftLeads ? leadK : trailK) * 0.22;
      out.rightFootX -= (leftLeads ? trailK : leadK) * 0.22;
      out.leftToeX -= k * 0.16;
      out.rightToeX -= k * 0.16;
      out.leftShoulderX -= k * 0.18;
      out.rightShoulderX -= k * 0.18;
      out.leftShoulderZ += k * 0.12;
      out.rightShoulderZ -= k * 0.12;
      out.leftElbowX -= k * 0.2;
      out.rightElbowX -= k * 0.2;
    } else {
      const env = p < 0.26 ? smoothStep01(p / 0.26) : 1 - smoothStep01((p - 0.26) / 0.74);
      const k = env * sim.lastLandStrength;
      out.hipsY -= k * (isMidLand ? 0.25 : 0.16);
      out.hipsPitch += k * (isMidLand ? 0.08 : 0.04);
      out.spinePitch += k * (isMidLand ? 0.14 : 0.08);
      out.chestPitch += k * (isMidLand ? 0.18 : 0.1);
      out.headPitch -= k * (isMidLand ? 0.2 : 0.1);
      out.chestLift -= k * (isMidLand ? 0.01 : 0.005);
      out.leftHipX -= k * (isMidLand ? 0.36 : 0.22);
      out.rightHipX -= k * (isMidLand ? 0.36 : 0.22);
      out.leftKneeX += k * (isMidLand ? 0.86 : 0.56);
      out.rightKneeX += k * (isMidLand ? 0.86 : 0.56);
      out.leftFootX -= k * (isMidLand ? 0.28 : 0.16);
      out.rightFootX -= k * (isMidLand ? 0.28 : 0.16);
      out.leftToeX -= k * (isMidLand ? 0.22 : 0.12);
      out.rightToeX -= k * (isMidLand ? 0.22 : 0.12);
      out.leftShoulderX -= k * (isMidLand ? 0.22 : 0.06);
      out.rightShoulderX -= k * (isMidLand ? 0.22 : 0.06);
      out.leftShoulderZ += k * (isMidLand ? 0.16 : 0.07);
      out.rightShoulderZ -= k * (isMidLand ? 0.16 : 0.07);
      out.leftElbowX -= k * (isMidLand ? 0.26 : 0.12);
      out.rightElbowX -= k * (isMidLand ? 0.26 : 0.12);
    }
  }
}

export const STAIR_SOLE_OFFSET = 0.004;

/**
 * Exact lowest sole Y (min of heel, midfoot, toe) matching ueMannequin.ts geometry.
 */
export function computeStairFootSoleWorldY(
  rootWorldY: number,
  hipsY: number,
  hipsPitch: number,
  hipX: number,
  kneeX: number,
  footX: number
): number {
  const a1 = hipsPitch + hipX;
  const a2 = a1 + kneeX;
  const a3 = a2 + footX;
  const ankleY =
    rootWorldY +
    0.92 +
    hipsY -
    WALK_THIGH_LEN * Math.cos(a1) -
    WALK_SHIN_LEN * Math.cos(a2);
  const cos3 = Math.cos(a3);
  const sin3 = Math.sin(a3);
  const heelY = ankleY - WALK_FOOT_SOLE_Y * cos3 + 0.055 * sin3;
  const midY = ankleY - WALK_FOOT_SOLE_Y * cos3;
  const toeY = ankleY - WALK_FOOT_SOLE_Y * cos3 - 0.165 * sin3;
  return Math.min(heelY, midY, toeY);
}

/**
 * Queries the walkable stair step (or base floor 0) directly beneath a world XZ point.
 * Ignores steps much higher than refY so standing on the floor beside a tall side wall
 * never falsely snaps a foot upward.
 */
export function queryStairSurfaceAt(
  worldX: number,
  worldZ: number,
  refY: number
): { topY: number; stepIndex: number } {
  let bestY = 0;
  let bestIndex = 0;
  for (const st of GYM_PROPS.stairSteps) {
    if (
      worldX >= st.minX &&
      worldX <= st.maxX &&
      worldZ >= st.minZ &&
      worldZ <= st.maxZ &&
      st.topY <= refY + 0.52 &&
      st.topY > bestY
    ) {
      bestY = st.topY;
      bestIndex = st.index;
    }
  }
  return { topY: bestY, stepIndex: bestIndex };
}

export const STAIR_HYSTERESIS_MARGIN = 0.05;
export const STAIR_STEP_DEBOUNCE = 0.045;

/**
 * Queries the stair surface with a spatial Z hysteresis collar around prevIndex
 * so feet stepping near a riser edge never oscillate rapidly between adjacent steps.
 */
export function queryStairSurfaceWithHysteresis(
  worldX: number,
  worldZ: number,
  refY: number,
  prevIndex: number
): { topY: number; stepIndex: number } {
  const raw = queryStairSurfaceAt(worldX, worldZ, refY);
  if (raw.stepIndex === prevIndex || prevIndex <= 0) {
    return raw;
  }
  const prevStep = GYM_PROPS.stairSteps.find((s) => s.index === prevIndex);
  if (!prevStep) {
    return raw;
  }
  const inPrevX = worldX >= prevStep.minX - 0.02 && worldX <= prevStep.maxX + 0.02;
  const inPrevZWithMargin =
    worldZ >= prevStep.minZ - STAIR_HYSTERESIS_MARGIN &&
    worldZ <= prevStep.maxZ + STAIR_HYSTERESIS_MARGIN;
  const isAdjacentOrEdge =
    Math.abs(raw.stepIndex - prevIndex) === 1 || (raw.stepIndex === 0 && prevIndex === 1);
  if (isAdjacentOrEdge && inPrevX && inPrevZWithMargin && prevStep.topY <= refY + 0.52) {
    return { topY: prevStep.topY, stepIndex: prevStep.index };
  }
  return raw;
}

/**
 * Updates independent left/right foot step awareness with anti-bounce hysteresis & debounce,
 * glides stairVisualY smoothly across 0.22m risers (zero 1-frame snap or camera jump),
 * applies stable damped pelvis compensation + strict sole clamp (ZERO tremor or sin() noise!),
 * and releases knee flexion cleanly in IDLE (both level and uneven steps like 0/1).
 */
export function applyPerFootStepIK(
  sim: GymCharacterState,
  pose: GymPose,
  dt: number,
  overrideFootOffset?: { leftZ: number; rightZ: number; leftX?: number; rightX?: number },
  sampledFeetWorld?: { lx: number; lz: number; rx: number; rz: number }
): void {
  const active =
    sim.grounded &&
    !sim.ladderActive &&
    !sim.ladderCresting &&
    !sim.ledgeActive &&
    !sim.ledgeClimbing &&
    sim.jumpPhase === 'none';

  // Ensure all tremor/effort fields stay strictly zero (zero vibration on hips/spine/chest/head)
  sim.stairEffortPhase = 0;
  sim.stairEffortPitch = 0;
  sim.stairEffortRoll = 0;

  let targetLeftY = 0;
  let targetRightY = 0;
  let targetLeftIdx = 0;
  let targetRightIdx = 0;

  const commitWithDebounce = (
    cand: { topY: number; stepIndex: number },
    prevIdx: number,
    prevCandIdx: number,
    prevCandTimer: number
  ): { stepIndex: number; topY: number; candIdx: number; candTimer: number } => {
    if (cand.stepIndex === prevIdx) {
      return {
        stepIndex: prevIdx,
        topY: cand.topY,
        candIdx: prevIdx,
        candTimer: 0,
      };
    }
    // Instant snap only when jumping >= 2 steps or exiting far away from Floor; debounce adjacent riser changes
    const isSmallSwitch = Math.abs(cand.stepIndex - prevIdx) === 1;
    if (!isSmallSwitch || dt <= 0) {
      return {
        stepIndex: cand.stepIndex,
        topY: cand.topY,
        candIdx: cand.stepIndex,
        candTimer: 0,
      };
    }
    const nextTimer = cand.stepIndex === prevCandIdx ? prevCandTimer + dt : dt;
    if (nextTimer >= STAIR_STEP_DEBOUNCE) {
      return {
        stepIndex: cand.stepIndex,
        topY: cand.topY,
        candIdx: cand.stepIndex,
        candTimer: 0,
      };
    }
    const heldStep = prevIdx > 0 ? GYM_PROPS.stairSteps.find((s) => s.index === prevIdx) : undefined;
    return {
      stepIndex: prevIdx,
      topY: heldStep ? heldStep.topY : 0,
      candIdx: cand.stepIndex,
      candTimer: nextTimer,
    };
  };

  if (active) {
    let lwx: number;
    let lwz: number;
    let rwx: number;
    let rwz: number;

    if (sampledFeetWorld && !overrideFootOffset) {
      lwx = sampledFeetWorld.lx;
      lwz = sampledFeetWorld.lz;
      rwx = sampledFeetWorld.rx;
      rwz = sampledFeetWorld.rz;
    } else {
      const sinY = Math.sin(sim.yaw);
      const cosY = Math.cos(sim.yaw);
      // Right-handed local XZ -> world XZ (+Z forward, +X left)
      const lx = overrideFootOffset?.leftX ?? 0.105;
      const rx = overrideFootOffset?.rightX ?? -0.105;
      const lA1 = pose.hipsPitch + pose.leftHipX;
      const lA2 = lA1 + pose.leftKneeX;
      const rA1 = pose.hipsPitch + pose.rightHipX;
      const rA2 = rA1 + pose.rightKneeX;
      const lz =
        overrideFootOffset?.leftZ ??
        -(WALK_THIGH_LEN * Math.sin(lA1) + WALK_SHIN_LEN * Math.sin(lA2));
      const rz =
        overrideFootOffset?.rightZ ??
        -(WALK_THIGH_LEN * Math.sin(rA1) + WALK_SHIN_LEN * Math.sin(rA2));

      lwx = sim.x + cosY * lx + sinY * lz;
      lwz = sim.z - sinY * lx + cosY * lz;
      rwx = sim.x + cosY * rx + sinY * rz;
      rwz = sim.z - sinY * rx + cosY * rz;
    }

    const lRaw = queryStairSurfaceWithHysteresis(lwx, lwz, sim.y, sim.leftStepIndex);
    const rRaw = queryStairSurfaceWithHysteresis(rwx, rwz, sim.y, sim.rightStepIndex);
    const lCommit = overrideFootOffset
      ? { stepIndex: lRaw.stepIndex, topY: lRaw.topY, candIdx: lRaw.stepIndex, candTimer: 0 }
      : commitWithDebounce(lRaw, sim.leftStepIndex, sim.leftStepCandIndex, sim.leftStepCandTimer);
    const rCommit = overrideFootOffset
      ? { stepIndex: rRaw.stepIndex, topY: rRaw.topY, candIdx: rRaw.stepIndex, candTimer: 0 }
      : commitWithDebounce(rRaw, sim.rightStepIndex, sim.rightStepCandIndex, sim.rightStepCandTimer);

    targetLeftY = lCommit.topY;
    targetLeftIdx = lCommit.stepIndex;
    sim.leftStepCandIndex = lCommit.candIdx;
    sim.leftStepCandTimer = lCommit.candTimer;

    targetRightY = rCommit.topY;
    targetRightIdx = rCommit.stepIndex;
    sim.rightStepCandIndex = rCommit.candIdx;
    sim.rightStepCandTimer = rCommit.candTimer;
  } else {
    sim.leftStepCandIndex = 0;
    sim.leftStepCandTimer = 0;
    sim.rightStepCandIndex = 0;
    sim.rightStepCandTimer = 0;
  }

  sim.leftFootStepY = targetLeftY;
  sim.leftStepIndex = targetLeftIdx;
  sim.rightFootStepY = targetRightY;
  sim.rightStepIndex = targetRightIdx;

  // Glide stairVisualY smoothly across walkable stair risers (eliminates 0.22m 1-frame snap/bounce!)
  const onStairs = active && (targetLeftIdx > 0 || targetRightIdx > 0);
  const nearStairHeightDelta = Math.abs(sim.y - sim.stairVisualY);
  if (active && (onStairs || nearStairHeightDelta > 0.002) && nearStairHeightDelta <= 0.55) {
    sim.stairVisualY = damp(sim.stairVisualY, sim.y, 16, dt);
    if (Math.abs(sim.y - sim.stairVisualY) < 0.001) {
      sim.stairVisualY = sim.y;
    }
  } else {
    sim.stairVisualY = sim.y;
  }

  const refRootY = sim.stairVisualY;
  const isIdleStance =
    active &&
    sim.state === 'IDLE' &&
    sim.horizontalSpeed <= 0.12 &&
    sim.landTimer <= 0 &&
    sim.attackPhase === 'NONE';

  const rawLeftCompBase = active ? Math.max(-0.36, Math.min(0.36, targetLeftY - refRootY)) : 0;
  const rawRightCompBase = active ? Math.max(-0.36, Math.min(0.36, targetRightY - refRootY)) : 0;
  const heightDiff = Math.abs(rawLeftCompBase - rawRightCompBase);
  const isIdleLevel = isIdleStance && heightDiff < 0.02;
  const isIdleSplit = isIdleStance && heightDiff >= 0.02;

  // In IDLE on level ground (0/0, 1/1, ..., 6/6), smoothly release every stair offset straight to 0.
  // In IDLE on uneven steps (e.g. 0/1), hold hips at exact minStepY natural standing height (zero -0.036m squat!)
  // so the lower leg stands naturally straight while the upper foot rests flush on its step without sinking or floating.
  const rawLeftComp = isIdleLevel ? 0 : rawLeftCompBase;
  const rawRightComp = isIdleLevel ? 0 : rawRightCompBase;
  const minStepComp = Math.min(rawLeftComp, rawRightComp);
  const rawPelvisShift = !active
    ? 0
    : isIdleLevel
      ? 0
      : isIdleSplit
        ? Math.max(-0.36, Math.min(0.36, minStepComp + 0.006))
        : Math.abs(rawLeftComp) > 0.004 || Math.abs(rawRightComp) > 0.004
          ? Math.min(0, minStepComp) - (heightDiff > 0.04 ? 0.036 : 0)
          : 0;

  // Smooth, stable non-bouncing damp rates (no sin(), no oscillation!)
  const compRate = isIdleStance ? 18 : 22;
  const pelvisRate = isIdleStance ? 18 : 16;
  sim.leftFootCompY = damp(sim.leftFootCompY, rawLeftComp, compRate, dt);
  sim.rightFootCompY = damp(sim.rightFootCompY, rawRightComp, compRate, dt);
  sim.stairPelvisShiftY = damp(sim.stairPelvisShiftY, rawPelvisShift, pelvisRate, dt);

  if (
    Math.abs(sim.leftFootCompY) < 0.002 &&
    Math.abs(sim.rightFootCompY) < 0.002 &&
    Math.abs(sim.stairPelvisShiftY) < 0.002
  ) {
    return;
  }

  // Compensate pelvis height smoothly relative to stairVisualY (pure damp, zero tremor!)
  pose.hipsY += sim.stairPelvisShiftY;
  const hipPivotRelY = 0.92 + pose.hipsY; // HIPS_REST_Y(0.94) - hipOffset(0.02) + hipsY

  // Preserve current world sagittal foot reach (including hipsPitch!) and keep subtle swing lift above tread
  const lA1 = pose.hipsPitch + pose.leftHipX;
  const lA2 = lA1 + pose.leftKneeX;
  const rA1 = pose.hipsPitch + pose.rightHipX;
  const rA2 = rA1 + pose.rightKneeX;
  const lReachZ = isIdleStance
    ? 0
    : -(WALK_THIGH_LEN * Math.sin(lA1) + WALK_SHIN_LEN * Math.sin(lA2));
  const rReachZ = isIdleStance
    ? 0
    : -(WALK_THIGH_LEN * Math.sin(rA1) + WALK_SHIN_LEN * Math.sin(rA2));

  // Read how high the JOG/SPRINT cycle naturally wants each swinging foot above the floor
  const lBaseSoleY = isIdleStance
    ? 0
    : Math.max(
        0,
        computeStairFootSoleWorldY(
          0,
          pose.hipsY - sim.stairPelvisShiftY,
          pose.hipsPitch,
          pose.leftHipX,
          pose.leftKneeX,
          pose.leftFootX
        )
      );
  const rBaseSoleY = isIdleStance
    ? 0
    : Math.max(
        0,
        computeStairFootSoleWorldY(
          0,
          pose.hipsY - sim.stairPelvisShiftY,
          pose.hipsPitch,
          pose.rightHipX,
          pose.rightKneeX,
          pose.rightFootX
        )
      );
  const moveLiftScale = !isIdleStance && sim.horizontalSpeed > 0.35 ? 0.55 : 0;
  const lSwingLift = Math.min(0.11, lBaseSoleY * moveLiftScale);
  const rSwingLift = Math.min(0.11, rBaseSoleY * moveLiftScale);

  // Differentiated knee/ankle response during motion; level flat soles in IDLE
  const lStepDeltaY = targetLeftY - (refRootY + pose.hipsY);
  const rStepDeltaY = targetRightY - (refRootY + pose.hipsY);
  const relSplit = Math.max(-0.26, Math.min(0.26, sim.leftFootCompY - sim.rightFootCompY));

  const movingAnkleGain = isIdleStance ? 0 : sim.horizontalSpeed > 0.25 ? 1 : 0.45;
  // Upper step (higher delta) slightly dorsiflexes ankle; lower step adds subtle push-off plantarflexion
  const lStepAnkle = Math.max(-0.14, Math.min(0.14, -relSplit * 0.42 + (lStepDeltaY > 0.08 ? -0.05 : 0.03)));
  const rStepAnkle = Math.max(-0.14, Math.min(0.14, relSplit * 0.42 + (rStepDeltaY > 0.08 ? -0.05 : 0.03)));

  const lBaseWorldFoot = isIdleStance
    ? 0
    : Math.max(-0.22, Math.min(0.22, lA2 + pose.leftFootX)) * (sim.horizontalSpeed > 0.25 ? 1 : 0);
  const rBaseWorldFoot = isIdleStance
    ? 0
    : Math.max(-0.22, Math.min(0.22, rA2 + pose.rightFootX)) * (sim.horizontalSpeed > 0.25 ? 1 : 0);
  const lWorldFoot = Math.max(-0.28, Math.min(0.28, lBaseWorldFoot + lStepAnkle * movingAnkleGain));
  const rWorldFoot = Math.max(-0.28, Math.min(0.28, rBaseWorldFoot + rStepAnkle * movingAnkleGain));

  // Helper that allows the supporting lower leg in IDLE uneven stance to extend nearly straight
  // (up to 0.8585m instead of 0.853m soft clamp) without hyperextending or squatting
  const solveIdleStraightLeg = (targetY: number): { hipX: number; kneeX: number; footX: number } => {
    const d = Math.max(0.24, Math.min(0.8585, Math.abs(targetY)));
    const cosHip = Math.max(
      -1,
      Math.min(
        1,
        (WALK_THIGH_LEN * WALK_THIGH_LEN + d * d - WALK_SHIN_LEN * WALK_SHIN_LEN) /
          (2 * WALK_THIGH_LEN * d)
      )
    );
    const hipX = -Math.acos(cosHip);
    const cosKnee = Math.max(
      -1,
      Math.min(
        1,
        (WALK_THIGH_LEN * WALK_THIGH_LEN + WALK_SHIN_LEN * WALK_SHIN_LEN - d * d) /
          (2 * WALK_THIGH_LEN * WALK_SHIN_LEN)
      )
    );
    const kneeX = Math.max(0.04, Math.PI - Math.acos(cosKnee));
    return { hipX, kneeX, footX: -(hipX + kneeX) };
  };

  let lTargetY = sim.leftFootCompY + lSwingLift + WALK_FOOT_SOLE_Y + STAIR_SOLE_OFFSET - hipPivotRelY;
  let rTargetY = sim.rightFootCompY + rSwingLift + WALK_FOOT_SOLE_Y + STAIR_SOLE_OFFSET - hipPivotRelY;

  const lIsLowerIdle = isIdleSplit && rawLeftComp <= rawRightComp;
  const rIsLowerIdle = isIdleSplit && rawRightComp < rawLeftComp;

  let ikL = lIsLowerIdle
    ? solveIdleStraightLeg(lTargetY)
    : solveTwoBoneLegIK(lReachZ, lTargetY, lWorldFoot);
  let ikR = rIsLowerIdle
    ? solveIdleStraightLeg(rTargetY)
    : solveTwoBoneLegIK(rReachZ, rTargetY, rWorldFoot);

  pose.leftHipX = ikL.hipX - pose.hipsPitch;
  pose.leftKneeX = ikL.kneeX;
  pose.leftFootX = ikL.footX;

  pose.rightHipX = ikR.hipX - pose.hipsPitch;
  pose.rightKneeX = ikR.kneeX;
  pose.rightFootX = ikR.footX;

  // Strict analytical sole clamp: ensure neither sole can ever sit below stepTopY + STAIR_SOLE_OFFSET
  if (active) {
    const lMinFloor = targetLeftY + STAIR_SOLE_OFFSET;
    const rMinFloor = targetRightY + STAIR_SOLE_OFFSET;
    for (let pass = 0; pass < 2; pass++) {
      const lSoleY = computeStairFootSoleWorldY(
        refRootY,
        pose.hipsY,
        pose.hipsPitch,
        pose.leftHipX,
        pose.leftKneeX,
        pose.leftFootX
      );
      if (lSoleY < lMinFloor) {
        lTargetY += lMinFloor - lSoleY + 0.002;
        ikL = lIsLowerIdle
          ? solveIdleStraightLeg(lTargetY)
          : solveTwoBoneLegIK(lReachZ, lTargetY, lWorldFoot * 0.65);
        pose.leftHipX = ikL.hipX - pose.hipsPitch;
        pose.leftKneeX = ikL.kneeX;
        pose.leftFootX = ikL.footX;
      }
      const rSoleY = computeStairFootSoleWorldY(
        refRootY,
        pose.hipsY,
        pose.hipsPitch,
        pose.rightHipX,
        pose.rightKneeX,
        pose.rightFootX
      );
      if (rSoleY < rMinFloor) {
        rTargetY += rMinFloor - rSoleY + 0.002;
        ikR = rIsLowerIdle
          ? solveIdleStraightLeg(rTargetY)
          : solveTwoBoneLegIK(rReachZ, rTargetY, rWorldFoot * 0.65);
        pose.rightHipX = ikR.hipX - pose.hipsPitch;
        pose.rightKneeX = ikR.kneeX;
        pose.rightFootX = ikR.footX;
      }
    }
  }
}

/**
 * Smooth exponential damping with zero GC.
 * Punching arm & torso twist track rapidly so hits snap cleanly without lag or wobble.
 */
export function dampGymPose(
  current: GymPose,
  target: GymPose,
  dt: number,
  isPunching: boolean,
  isRightPunch: boolean,
  lockedStanceFoot: StanceFoot | null = null,
  crispJump = false,
  onStairs = false
): void {
  const bodyRate = crispJump ? 24 : 15;
  const legRate = crispJump ? 24 : onStairs ? 24 : bodyRate;
  const punchRate = 30;
  const guardRate = 26;
  const lRate = isPunching ? (isRightPunch ? guardRate : punchRate) : bodyRate;
  const rRate = isPunching ? (isRightPunch ? punchRate : guardRate) : bodyRate;
  const twistRate = isPunching ? punchRate : bodyRate;

  const stancePelvisRate = lockedStanceFoot !== null ? 28 : 18;
  const spineLagRate = isPunching ? punchRate : 12.5;
  const chestLagRate = isPunching ? punchRate : 9.5;
  const headLagRate = isPunching ? punchRate : 7.5;
  current.hipsX = damp(current.hipsX, target.hipsX, stancePelvisRate, dt);
  // Elastic crisp vertical response on hipsY (never sluggish mush, zero 1-frame micro-jump)
  const hipsYRate = lockedStanceFoot !== null ? 24 : onStairs ? 22 : 19;
  current.hipsY = damp(current.hipsY, target.hipsY, hipsYRate, dt);
  current.hipsPitch = damp(current.hipsPitch, target.hipsPitch, stancePelvisRate, dt);
  current.hipsRoll = damp(current.hipsRoll, target.hipsRoll, stancePelvisRate, dt);
  current.hipsYaw = damp(current.hipsYaw, target.hipsYaw, lockedStanceFoot !== null ? stancePelvisRate : (isPunching ? punchRate : 18), dt);

  // Staggered anti-rigidity cascade: pelvis (18) -> waist (12.5) -> chest (9.5) -> head (7.5)
  current.spinePitch = damp(current.spinePitch, target.spinePitch, spineLagRate, dt);
  current.spineRoll = damp(current.spineRoll, target.spineRoll, spineLagRate, dt);
  current.spineYaw = damp(current.spineYaw, target.spineYaw, spineLagRate, dt);

  current.chestPitch = damp(current.chestPitch, target.chestPitch, chestLagRate, dt);
  current.chestRoll = damp(current.chestRoll, target.chestRoll, chestLagRate, dt);
  current.chestYaw = damp(current.chestYaw, target.chestYaw, chestLagRate, dt);
  current.chestLift = damp(current.chestLift, target.chestLift, chestLagRate, dt);

  current.headPitch = damp(current.headPitch, target.headPitch, headLagRate, dt);
  current.headYaw = damp(current.headYaw, target.headYaw, isPunching ? twistRate : headLagRate, dt);

  current.leftClavicleZ = damp(current.leftClavicleZ, target.leftClavicleZ, lRate, dt);
  current.leftShoulderX = damp(current.leftShoulderX, target.leftShoulderX, lRate, dt);
  current.leftShoulderY = damp(current.leftShoulderY, target.leftShoulderY, lRate, dt);
  current.leftShoulderZ = damp(current.leftShoulderZ, target.leftShoulderZ, lRate, dt);
  current.leftShoulderPushZ = damp(current.leftShoulderPushZ, target.leftShoulderPushZ, lRate, dt);
  current.leftElbowX = damp(current.leftElbowX, target.leftElbowX, lRate, dt);
  current.leftHandX = damp(current.leftHandX, target.leftHandX, lRate, dt);

  current.rightClavicleZ = damp(current.rightClavicleZ, target.rightClavicleZ, rRate, dt);
  current.rightShoulderX = damp(current.rightShoulderX, target.rightShoulderX, rRate, dt);
  current.rightShoulderY = damp(current.rightShoulderY, target.rightShoulderY, rRate, dt);
  current.rightShoulderZ = damp(current.rightShoulderZ, target.rightShoulderZ, rRate, dt);
  current.rightShoulderPushZ = damp(current.rightShoulderPushZ, target.rightShoulderPushZ, rRate, dt);
  current.rightElbowX = damp(current.rightElbowX, target.rightElbowX, rRate, dt);
  current.rightHandX = damp(current.rightHandX, target.rightHandX, rRate, dt);

  if (lockedStanceFoot === 'LEFT') {
    current.leftHipX = target.leftHipX;
    current.leftHipZ = target.leftHipZ;
    current.leftKneeX = target.leftKneeX;
    current.leftFootX = target.leftFootX;
    current.leftToeX = target.leftToeX;
  } else {
    current.leftHipX = damp(current.leftHipX, target.leftHipX, legRate, dt);
    current.leftHipZ = damp(current.leftHipZ, target.leftHipZ, legRate, dt);
    current.leftKneeX = damp(current.leftKneeX, target.leftKneeX, legRate, dt);
    current.leftFootX = damp(current.leftFootX, target.leftFootX, legRate, dt);
    current.leftToeX = damp(current.leftToeX, target.leftToeX, legRate, dt);
  }

  if (lockedStanceFoot === 'RIGHT') {
    current.rightHipX = target.rightHipX;
    current.rightHipZ = target.rightHipZ;
    current.rightKneeX = target.rightKneeX;
    current.rightFootX = target.rightFootX;
    current.rightToeX = target.rightToeX;
  } else {
    current.rightHipX = damp(current.rightHipX, target.rightHipX, legRate, dt);
    current.rightHipZ = damp(current.rightHipZ, target.rightHipZ, legRate, dt);
    current.rightKneeX = damp(current.rightKneeX, target.rightKneeX, legRate, dt);
    current.rightFootX = damp(current.rightFootX, target.rightFootX, legRate, dt);
    current.rightToeX = damp(current.rightToeX, target.rightToeX, legRate, dt);
  }
}
