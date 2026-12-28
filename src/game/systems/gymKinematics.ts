/**
 * Pure decoupled Animation Gym kinematics, physics & exclusive-channel pose engine.
 * Zero Three.js imports so all physics and animation curves are unit-testable with node:test.
 */

import {
  clamp01,
  evaluateFallDamage,
  FALL_MODEL_CONFIG,
  smoothStep01 as modelSmoothStep01,
} from './fallDamageModel';

export type GymState =
  | 'IDLE'
  | 'JOG'
  | 'JOG_TURN'
  | 'SPRINT'
  | 'SPRINT_TURN'
  | 'JUMP'
  | 'PUNCH'
  | 'KICK'
  | 'CLIMB'
  | 'CLIMB_EXIT'
  | 'LEDGE_HANG'
  | 'CLIMB_UP'
  | 'LEDGE_DROP'
  | 'CROUCH_IDLE'
  | 'CROUCH_WALK'
  | 'CROUCH_EXIT'
  | 'SLIDE'
  | 'SLIDE_EXIT'
  | 'LAND_ABSORB'
  | 'LAND_HEAVY_DAMAGE'
  | 'FALL_DEATH'
  | 'DEAD';
export type FallSeverity = 'NONE' | 'HARD' | 'STAGGER' | 'DEAD';
export type CrouchSubState =
  | 'CROUCH_IDLE'
  | 'CROUCH_WALK_FWD'
  | 'CROUCH_WALK_BWD'
  | 'CROUCH_STRAFE_L'
  | 'CROUCH_STRAFE_R'
  | 'CROUCH_EXIT';
export type AttackMode = 'PUNCH' | 'KICK';
export type PunchMove = 'JAB' | 'CROSS' | 'HOOK_L' | 'HOOK_R' | 'UPPERCUT';
export type KickMove =
  | 'KICK_ROUND_L'
  | 'KICK_ROUND_R'
  | 'KICK_SPIN_R'
  | 'KICK_SPIN_L';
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

export const KICK_COMBO_SEQUENCE: readonly KickMove[] = [
  'KICK_ROUND_L',
  'KICK_ROUND_R',
  'KICK_ROUND_L',
  'KICK_SPIN_R',
  'KICK_SPIN_L',
];
export const KICK_COMBO_WINDOW = 0.56; // chaining window (~0.45–0.65s) after impact peak
export const KICK_DURATIONS: Record<KickMove, number> = {
  KICK_ROUND_L: 0.54,
  KICK_ROUND_R: 0.54,
  KICK_SPIN_R: 0.68,
  KICK_SPIN_L: 0.68,
};
export const KICK_BAG_REACH: Record<KickMove, number> = {
  KICK_ROUND_L: 1.12,
  KICK_ROUND_R: 1.12,
  KICK_SPIN_R: 1.24,
  KICK_SPIN_L: 1.24,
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
  crouchHeld: boolean;
  crouchJustPressed: boolean;
  cameraYaw: number;
}

export interface ExternalTerrainAdapter {
  getHeight: (x: number, z: number) => number;
  isWalkable: (x: number, z: number) => boolean;
  minHeight?: number;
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

export interface FootStairSupport {
  stepIndex: number;
  stepY: number;
  anchorStepIndex: number; // explicit per-foot retained step index
  anchorY: number; // explicit per-foot retained topY
  lockedUntilRelease: boolean;
  candIndex: number;
  candTimer: number;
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

  // Running/jogging curve turn state (shortest-angle steering, interior bank & stride asymmetry)
  turnAngle: number; // smoothed shortest signed angle between yaw and desired heading (+ = LEFT, - = RIGHT)
  turnRate: number; // smoothed angular velocity (rad/s, + = LEFT, - = RIGHT)
  turnBank: number; // smoothed curve lean magnitude with sign (+ = lean LEFT, - = lean RIGHT)
  turnHoldTimer: number; // brief release hysteresis so HUD never flickers
  isTurning: boolean;

  // Health, progressive fall-height/damage tracking, continuous landing severity & lethal FALL_DEATH
  hp: number;
  maxHp: number;
  stamina: number;
  maxStamina: number;
  staminaRegenDelay: number;
  staminaExhausted: boolean;
  armorOrReduction?: number; // optional future mitigation fraction in [0, 1]
  dead: boolean;
  deathTimer: number; // counts down from FALL_CONFIG.deathDuration -> 0
  deathSide: -1 | 1;
  fallStartY: number;
  fallTracking: boolean;
  lastFallDistance: number;
  lastImpactSpeed: number;
  lastFallDamage: number;
  landSeverity: FallSeverity;
  landSeverityValue: number; // continuous severity [0..1]
  landDamageRatio: number; // fallDamage / Math.max(1, maxHp)
  landHeightRatio: number; // clamp01((fallDistance - safe) / (lethal - safe))
  landDuration: number; // exact continuous duration of active LAND_ABSORB / stagger
  landActionLocked: boolean; // true only when damageRatio >= actionLockDamageRatio
  hardLandTimer: number;
  staggerTimer: number;
  fallDamageEvent: number;
  fallDeathEvent: boolean;
  teleportCooldown: number;
  teleportEvent: string | null;

  // Primary live debug state
  state: GymState;

  // Crouch / omnidirectional crouch-walk / exit / sprint-slide state + dynamic collider height
  crouching: boolean;
  crouchBlockedByCeiling: boolean;
  crouchBlend: number; // 0 = standing, 1 = deep crouched (smooth ~0.22s transition)
  crouchMoveX: number; // smoothed local lateral ratio (-1 = strafe L, +1 = strafe R)
  crouchMoveZ: number; // smoothed local forward ratio (+1 = fwd, -1 = bwd)
  crouchDirLabel: CrouchSubState;
  crouchStepSide: 'L' | 'R'; // active stepping foot in alternating crouch strafe (L->R->L->R or R->L->R->L)
  crouchExitTimer: number;
  slideTimer: number;
  slideDuration: number;
  slideExitTimer: number;
  slideExitToCrouch: boolean;
  slideCooldown: number;
  slideDirX: number;
  slideDirZ: number;
  slideSpeed: number;
  slideLeadLeft: boolean;
  colliderHeight: number;

  // Modular attack state machine (5-hit boxing combo + 5-hit kick & spin-kick combo)
  attackMode: AttackMode;
  attackPhase: AttackPhase;
  punchMove: PunchMove;
  punchComboStep: number; // 0..4 index into PUNCH_COMBO_SEQUENCE
  punchComboWindow: number; // chaining window timer (~0.52s) before resetting to guard/IDLE
  kickMove: KickMove;
  kickComboStep: number; // 0..4 index into KICK_COMBO_SEQUENCE
  kickComboWindow: number; // chaining window timer (~0.56s) before resetting to guard/IDLE
  kickQueuedMove: KickMove | null; // explicit next kick when triggering spin kick directly
  kickSpinToggle: 0 | 1; // 0 = next direct spin kick is SPIN_R, 1 = SPIN_L
  punchQueued: boolean; // buffered tap during active strike for responsive combo chaining
  punchTimer: number;
  punchDuration: number;
  punchCombo: 0 | 1; // 0 = right limb, 1 = left limb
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

  // Per-foot independent stair step support (0 = Floor, 1..N = stair step index)
  leftSupport: FootStairSupport;
  rightSupport: FootStairSupport;
  // Mirrored flat scalars for HUD/telemetry compatibility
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
  hipsZ: number;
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
  headRoll: number;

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
  leftHipY: number;
  leftHipZ: number;
  leftKneeX: number;
  leftFootX: number;
  leftFootZ: number;
  leftToeX: number;

  rightHipX: number;
  rightHipY: number;
  rightHipZ: number;
  rightKneeX: number;
  rightFootX: number;
  rightFootZ: number;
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
  // 3 dedicated fall-test platforms (soft cushion, heavy damage + stagger, lethal prone death)
  fallPlatforms: [
    {
      id: 'plat_soft',
      tier: 'SOFT' as const,
      label: 'NV.1 · 2.6m',
      color: 0x38bdf8,
      x: 10.6,
      z: -3.2,
      width: 2.8,
      depth: 2.8,
      height: 2.6,
      get minX() { return this.x - this.width / 2; },
      get maxX() { return this.x + this.width / 2; },
      get minZ() { return this.z - this.depth / 2; },
      get maxZ() { return this.z + this.depth / 2; },
    },
    {
      id: 'plat_heavy',
      tier: 'HEAVY' as const,
      label: 'NV.2 · 4.6m',
      color: 0xf59e0b,
      x: 14.4,
      z: -3.2,
      width: 2.8,
      depth: 2.8,
      height: 4.6,
      get minX() { return this.x - this.width / 2; },
      get maxX() { return this.x + this.width / 2; },
      get minZ() { return this.z - this.depth / 2; },
      get maxZ() { return this.z + this.depth / 2; },
    },
    {
      id: 'plat_lethal',
      tier: 'LETHAL' as const,
      label: 'NV.3 · 8.4m',
      color: 0xef4444,
      x: 18.8,
      z: -3.6,
      width: 3.2,
      depth: 3.2,
      height: 8.4,
      get minX() { return this.x - this.width / 2; },
      get maxX() { return this.x + this.width / 2; },
      get minZ() { return this.z - this.depth / 2; },
      get maxZ() { return this.z + this.depth / 2; },
    },
  ],
  // Base ground teleporters warping directly onto the top of each fall-test platform (~0.8s cooldown)
  teleporters: [
    {
      id: 'tp_soft',
      platformId: 'plat_soft',
      label: '2.6m',
      color: 0x38bdf8,
      x: 10.6,
      z: -0.9,
      radius: 0.72,
      targetX: 10.6,
      targetY: 2.6,
      targetZ: -3.2,
    },
    {
      id: 'tp_heavy',
      platformId: 'plat_heavy',
      label: '4.6m',
      color: 0xf59e0b,
      x: 14.4,
      z: -0.9,
      radius: 0.76,
      targetX: 14.4,
      targetY: 4.6,
      targetZ: -3.2,
    },
    {
      id: 'tp_lethal',
      platformId: 'plat_lethal',
      label: '8.4m',
      color: 0xef4444,
      x: 18.8,
      z: -1.1,
      radius: 0.8,
      targetX: 18.8,
      targetY: 8.4,
      targetZ: -3.6,
    },
  ],
  // Interactive 2-seat wooden gym bench in open right-foreground facing +Z toward the camera
  bench: {
    id: 'bench_gym',
    x: 3.4,
    z: 1.6,
    width: 2.1,
    depth: 0.62,
    seatHeight: 0.48,
    backrestHeight: 0.9,
    get minX() { return this.x - this.width / 2; },
    get maxX() { return this.x + this.width / 2; },
    get minZ() { return this.z - this.depth / 2; },
    get maxZ() { return this.z + this.depth / 2; },
  },
  // Compact FARMER zone in open left-foreground (zero overlap with walls/hurdle/dummy/spawn)
  farm: {
    id: 'farm_zone',
    x: -6.2,
    z: 3.1,
    width: 3.6,
    depth: 3.2,
    bedHeight: 0.24,
    beds: [
      {
        id: 'farm_bed_0',
        x: -7.25,
        z: 3.1,
        width: 1.02,
        depth: 2.2,
        height: 0.24,
        get minX() { return this.x - this.width / 2; },
        get maxX() { return this.x + this.width / 2; },
        get minZ() { return this.z - this.depth / 2; },
        get maxZ() { return this.z + this.depth / 2; },
      },
      {
        id: 'farm_bed_1',
        x: -5.15,
        z: 3.1,
        width: 1.02,
        depth: 2.2,
        height: 0.24,
        get minX() { return this.x - this.width / 2; },
        get maxX() { return this.x + this.width / 2; },
        get minZ() { return this.z - this.depth / 2; },
        get maxZ() { return this.z + this.depth / 2; },
      },
    ],
    crate: {
      id: 'farm_crate',
      x: -6.2,
      z: 1.72,
      width: 0.72,
      depth: 0.5,
      height: 0.42,
      get minX() { return this.x - this.width / 2; },
      get maxX() { return this.x + this.width / 2; },
      get minZ() { return this.z - this.depth / 2; },
      get maxZ() { return this.z + this.depth / 2; },
    },
    // Single source of truth for rendered low farm fences & solid player/NPC AABB colliders
    fences: [
      {
        id: 'farm_fence_north',
        x: -6.2,
        z: 1.35,
        width: 3.66,
        depth: 0.14,
        height: 0.58,
        get minX() { return this.x - this.width / 2; },
        get maxX() { return this.x + this.width / 2; },
        get minZ() { return this.z - this.depth / 2; },
        get maxZ() { return this.z + this.depth / 2; },
      },
      {
        id: 'farm_fence_west',
        x: -7.95,
        z: 2.9,
        width: 0.14,
        depth: 3.2,
        height: 0.58,
        get minX() { return this.x - this.width / 2; },
        get maxX() { return this.x + this.width / 2; },
        get minZ() { return this.z - this.depth / 2; },
        get maxZ() { return this.z + this.depth / 2; },
      },
    ],
    restSpot: { x: -6.2, z: 5.35, yaw: Math.PI },
  },
} as const;

export const FOOT_SOLE_HEIGHT = 0.06; // exact ankle-pivot -> sole-bottom offset matching ueMannequin.ts

export interface WalkableSurface {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  visualPadX: number; // visual top-cap overhang beyond physics box
  visualPadZ: number;
  topY: number;
  isStair: boolean;
  stepIndex: number; // 0 for flat floor/obstacles, 1..N for stairs
}

export interface OverheadBox {
  id: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export const GYM_OVERHEAD_BOXES: readonly OverheadBox[] = [];

/**
 * Single authoritative array of ALL walkable elevated surfaces shared by
 * player.y physics AND per-foot sole grounding (Box3 clamp):
 * hurdle_low, block_knee, block_mid, wall_ledge, platform, and every stair step.
 */
export const walkableSurfaces: readonly WalkableSurface[] = [
  {
    id: 'platform',
    minX: GYM_PROPS.platform.minX,
    maxX: GYM_PROPS.platform.maxX,
    minZ: GYM_PROPS.platform.minZ,
    maxZ: GYM_PROPS.platform.maxZ,
    visualPadX: 0.04,
    visualPadZ: 0.04,
    topY: GYM_PROPS.platform.height,
    isStair: false,
    stepIndex: 0,
  },
  ...GYM_PROPS.obstacles.map((obs) => ({
    id: obs.id,
    minX: obs.minX,
    maxX: obs.maxX,
    minZ: obs.minZ,
    maxZ: obs.maxZ,
    visualPadX: obs.kind === 'hurdle' ? 0 : 0.02,
    visualPadZ: obs.kind === 'hurdle' ? 0 : 0.02,
    topY: obs.height,
    isStair: false,
    stepIndex: 0,
  })),
  ...GYM_PROPS.ledgeWalls.map((wall) => ({
    id: wall.id,
    minX: wall.minX,
    maxX: wall.maxX,
    minZ: wall.minZ,
    maxZ: wall.maxZ,
    visualPadX: 0.05,
    visualPadZ: 0.05,
    topY: wall.height,
    isStair: false,
    stepIndex: 0,
  })),
  ...GYM_PROPS.stairSteps.map((st) => ({
    id: `stair_step_${st.index}`,
    minX: st.minX,
    maxX: st.maxX,
    minZ: st.minZ,
    maxZ: st.maxZ,
    visualPadX: 0.015,
    visualPadZ: 0.01,
    topY: st.topY,
    isStair: true,
    stepIndex: st.index,
  })),
  ...GYM_PROPS.fallPlatforms.map((fp) => ({
    id: fp.id,
    minX: fp.minX,
    maxX: fp.maxX,
    minZ: fp.minZ,
    maxZ: fp.maxZ,
    visualPadX: 0.04,
    visualPadZ: 0.04,
    topY: fp.height,
    isStair: false,
    stepIndex: 0,
  })),
];

/**
 * Single authoritative surface query used by player.y, leftFoot, and rightFoot.
 * Returns the highest walkable surface beneath (x, z) reachable from currentY
 * (or base floor { topY: 0, id: 'floor', isStair: false, stepIndex: 0 }).
 */
export function getSurfaceHeightAt(
  x: number,
  z: number,
  currentY: number,
  footprintRadius = 0,
  maxStepUp = 0.36,
  includeVisualCap = false
): { topY: number; id: string; isStair: boolean; stepIndex: number } {
  let bestTopY = 0;
  let bestId = 'floor';
  let bestIsStair = false;
  let bestStepIndex = 0;

  for (let i = 0; i < walkableSurfaces.length; i++) {
    const s = walkableSurfaces[i];
    const px = includeVisualCap ? s.visualPadX : 0;
    const pz = includeVisualCap ? s.visualPadZ : 0;
    const inX = x + footprintRadius >= s.minX - px && x - footprintRadius <= s.maxX + px;
    const inZ = z + footprintRadius >= s.minZ - pz && z - footprintRadius <= s.maxZ + pz;
    if (!inX || !inZ) continue;
    if (s.topY <= currentY + maxStepUp && s.topY > bestTopY) {
      bestTopY = s.topY;
      bestId = s.id;
      bestIsStair = s.isStair;
      bestStepIndex = s.stepIndex;
    }
  }

  return {
    topY: bestTopY,
    id: bestId,
    isStair: bestIsStair,
    stepIndex: bestStepIndex,
  };
}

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
  crouchSpeed: 3.15,
  crouchStrafeSpeed: 1.12,
  crouchExitDuration: 0.24,
  slideDuration: 0.62,
  slideExitDuration: 0.24,
  slideInitialSpeed: 12.2,
  slideFriction: 11.8,
  slideCooldown: 0.42,
  slideMinSpeed: 7.9,
  standingHeight: 1.8,
  crouchHeight: 1.15,
  slideHeight: 0.72,
} as const;

export const STAMINA_CONFIG = {
  maxStamina: 100,
  sprintDrainPerSec: 11,
  jumpCost: 5,
  slideCost: 14,
  punchCost: 6,
  kickCost: 9,
  regenDelaySec: 0.7,
  regenIdlePerSec: 20,
  regenCrouchPerSec: 20,
  regenWalkPerSec: 12,
  exhaustRecoverRatio: 0.2,
} as const;

export function canAffordAttackStamina(
  sim: GymCharacterState,
  mode: AttackMode
): boolean {
  const cost = mode === 'KICK' ? STAMINA_CONFIG.kickCost : STAMINA_CONFIG.punchCost;
  return !sim.staminaExhausted && sim.stamina >= cost;
}

function spendStamina(sim: GymCharacterState, amount: number): void {
  if (amount <= 0) return;
  sim.stamina = Math.max(0, sim.stamina - amount);
  sim.staminaRegenDelay = STAMINA_CONFIG.regenDelaySec;
  if (sim.stamina <= 0) {
    sim.stamina = 0;
    sim.staminaExhausted = true;
  }
}

export const TURN_CONFIG = {
  minSpeed: 1.4,
  enterTurnAngle: 0.22, // ~12.6° input-to-heading delta
  enterTurnRate: 1.15, // rad/s sustained curve turning
  exitTurnAngle: 0.1, // hysteresis to avoid flickering JOG <-> JOG_TURN
  exitTurnRate: 0.65,
  maxTurnRate: 4.5,
  jogSteerRate: 12.2, // agile curved turn in JOG (rad/s exponential rate)
  sprintSteerRate: 9.0, // wider athletic carve in SPRINT
  jogBankMax: 0.22, // ~12.6° total curve lean in JOG
  sprintBankMax: 0.36, // ~20.6° total curve lean in SPRINT
  minHipAbduct: 0.06, // prevents inner knee/foot scissoring on curves
  bankDamp: 12.5,
  rateDamp: 12.5,
  holdTime: 0.16,
} as const;

export interface FallConfig {
  maxHp: number;
  hardFallDistance: number; // m -> LAND_SOFT_ABSORB (walking off 2.4–2.6m platform triggers quick cushion)
  hardFallSpeed: number; // m/s fallback trigger
  staggerFallDistance: number; // m -> LAND_HEAVY_DAMAGE (jumping off 2.4m or walking off 4.6m triggers damage + stun)
  staggerFallSpeed: number; // m/s fallback trigger
  lethalFallDistance: number; // m -> FALL_DEATH / DEAD (walking/jumping off 8.4m lethal tower)
  lethalFallSpeed: number; // m/s fallback trigger
  hardLandDuration: number;
  staggerDuration: number;
  deathDuration: number;
  hardDamage: number;
  staggerMinDamage: number;
  staggerMaxDamage: number;
  teleportCooldown: number;
}

export const FALL_CONFIG: FallConfig = {
  maxHp: FALL_MODEL_CONFIG.defaultMaxHp,
  hardFallDistance: FALL_MODEL_CONFIG.safeFallHeight,
  hardFallSpeed: FALL_MODEL_CONFIG.absorbTriggerSpeed,
  staggerFallDistance: 3.6,
  staggerFallSpeed: 12.6,
  lethalFallDistance: FALL_MODEL_CONFIG.lethalFallHeight,
  lethalFallSpeed: FALL_MODEL_CONFIG.lethalFallSpeed,
  hardLandDuration: 0.34,
  staggerDuration: 0.92,
  deathDuration: FALL_MODEL_CONFIG.deathDuration,
  hardDamage: 0,
  staggerMinDamage: 24,
  staggerMaxDamage: 86,
  teleportCooldown: FALL_MODEL_CONFIG.teleportCooldown,
};

export function computeFallOutcome(
  fallDistance: number,
  impactSpeed: number,
  cfg: FallConfig = FALL_CONFIG
): { severity: FallSeverity; damage: number } {
  const res = evaluateFallDamage(
    {
      fallDistance,
      impactSpeed,
      hp: cfg.maxHp,
      maxHp: cfg.maxHp,
      armorOrReduction: 0,
    },
    {
      ...FALL_MODEL_CONFIG,
      defaultMaxHp: cfg.maxHp,
      safeFallHeight: cfg.hardFallDistance,
      absorbTriggerSpeed: cfg.hardFallSpeed,
      lethalFallHeight: cfg.lethalFallDistance,
      lethalFallSpeed: cfg.lethalFallSpeed,
      baseLethalDamage: cfg.maxHp,
      deathDuration: cfg.deathDuration,
      teleportCooldown: cfg.teleportCooldown,
    }
  );
  const severity: FallSeverity =
    res.tier === 'DEAD'
      ? 'DEAD'
      : res.tier === 'STAGGER'
        ? 'STAGGER'
        : res.tier === 'ABSORB'
          ? 'HARD'
          : 'NONE';
  return { severity, damage: res.fallDamage };
}

/**
 * Returns true if the character has enough vertical clearance to stand up at (sim.x, sim.z).
 * Checks any overhead boxes whose underside sits between crouchHeight and standingHeight above sim.y.
 */
export function hasOverheadClearance(
  sim: Pick<GymCharacterState, 'x' | 'y' | 'z'>,
  ceilings: readonly OverheadBox[] = GYM_OVERHEAD_BOXES
): boolean {
  const r = GYM_PROPS.characterRadius * 0.8;
  const lowY = sim.y + GYM_PHYSICS.crouchHeight * 0.5;
  const highY = sim.y + GYM_PHYSICS.standingHeight;
  for (let i = 0; i < ceilings.length; i++) {
    const b = ceilings[i];
    const inX = sim.x + r > b.minX && sim.x - r < b.maxX;
    const inZ = sim.z + r > b.minZ && sim.z - r < b.maxZ;
    if (!inX || !inZ) continue;
    if (b.minY < highY && b.maxY > lowY) {
      return false;
    }
  }
  return true;
}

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
  hipsX: 0, hipsY: 0, hipsZ: 0, hipsPitch: 0, hipsRoll: 0, hipsYaw: 0,
  spinePitch: 0, spineRoll: 0, spineYaw: 0,
  chestPitch: 0, chestRoll: 0, chestYaw: 0, chestLift: 0,
  headPitch: 0, headYaw: 0, headRoll: 0,
  leftClavicleZ: 0, leftShoulderX: 0, leftShoulderY: 0, leftShoulderZ: 0, leftShoulderPushZ: 0, leftElbowX: 0, leftHandX: 0,
  rightClavicleZ: 0, rightShoulderX: 0, rightShoulderY: 0, rightShoulderZ: 0, rightShoulderPushZ: 0, rightElbowX: 0, rightHandX: 0,
  leftHipX: 0, leftHipY: 0, leftHipZ: 0, leftKneeX: 0, leftFootX: 0, leftFootZ: 0, leftToeX: 0,
  rightHipX: 0, rightHipY: 0, rightHipZ: 0, rightKneeX: 0, rightFootX: 0, rightFootZ: 0, rightToeX: 0,
};

const _locomotionRunTmp: GymPose = { ..._locomotionJogTmp };
const _slideExitTmpA: GymPose = { ..._locomotionJogTmp };
const _slideExitTmpB: GymPose = { ..._locomotionJogTmp };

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
    hipsZ: 0,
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
    headRoll: 0,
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
    leftHipY: 0,
    leftHipZ: 0,
    leftKneeX: 0,
    leftFootX: 0,
    leftFootZ: 0,
    leftToeX: 0,
    rightHipX: 0,
    rightHipY: 0,
    rightHipZ: 0,
    rightKneeX: 0,
    rightFootX: 0,
    rightFootZ: 0,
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
    turnAngle: 0,
    turnRate: 0,
    turnBank: 0,
    turnHoldTimer: 0,
    isTurning: false,
    hp: FALL_CONFIG.maxHp,
    maxHp: FALL_CONFIG.maxHp,
    stamina: STAMINA_CONFIG.maxStamina,
    maxStamina: STAMINA_CONFIG.maxStamina,
    staminaRegenDelay: 0,
    staminaExhausted: false,
    armorOrReduction: 0,
    dead: false,
    deathTimer: 0,
    deathSide: 1,
    fallStartY: 0,
    fallTracking: false,
    lastFallDistance: 0,
    lastImpactSpeed: 0,
    lastFallDamage: 0,
    landSeverity: 'NONE',
    landSeverityValue: 0,
    landDamageRatio: 0,
    landHeightRatio: 0,
    landDuration: 0,
    landActionLocked: false,
    hardLandTimer: 0,
    staggerTimer: 0,
    fallDamageEvent: 0,
    fallDeathEvent: false,
    teleportCooldown: 0,
    teleportEvent: null,
    state: 'IDLE',
    crouching: false,
    crouchBlockedByCeiling: false,
    crouchBlend: 0,
    crouchMoveX: 0,
    crouchMoveZ: 0,
    crouchDirLabel: 'CROUCH_IDLE',
    crouchStepSide: 'L',
    crouchExitTimer: 0,
    slideTimer: 0,
    slideDuration: GYM_PHYSICS.slideDuration,
    slideExitTimer: 0,
    slideExitToCrouch: false,
    slideCooldown: 0,
    slideDirX: 0,
    slideDirZ: -1,
    slideSpeed: 0,
    slideLeadLeft: true,
    colliderHeight: GYM_PHYSICS.standingHeight,
    attackMode: 'PUNCH',
    attackPhase: 'NONE',
    punchMove: 'JAB',
    punchComboStep: 0,
    punchComboWindow: 0,
    kickMove: 'KICK_ROUND_L',
    kickComboStep: 0,
    kickComboWindow: 0,
    kickQueuedMove: null,
    kickSpinToggle: 0,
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
    leftSupport: { stepIndex: 0, stepY: 0, anchorStepIndex: 0, anchorY: 0, lockedUntilRelease: false, candIndex: 0, candTimer: 0 },
    rightSupport: { stepIndex: 0, stepY: 0, anchorStepIndex: 0, anchorY: 0, lockedUntilRelease: false, candIndex: 0, candTimer: 0 },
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
  sim: Pick<GymCharacterState, 'x' | 'y' | 'z' | 'yaw' | 'punchMove' | 'kickMove' | 'attackMode'>,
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

  // Also enforce collision-radius edge gap so hits never connect past realistic limb reach
  const maxReach =
    sim.attackMode === 'KICK'
      ? KICK_BAG_REACH[sim.kickMove]
      : PUNCH_BAG_REACH[sim.punchMove];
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
  attackerZ: number,
  power = 1
): void {
  const dx = dummy.x - attackerX;
  const dz = dummy.z - attackerZ;
  const len = Math.hypot(dx, dz) || 1;
  dummy.dirX = dx / len;
  dummy.dirZ = dz / len;
  dummy.angularVel = Math.max(dummy.angularVel, 7.6 * power);
  dummy.flashTimer = Math.min(0.24, 0.16 * Math.max(1, power * 0.92));
}

export function stepDummy(dummy: TestDummyState, dt: number): void {
  // Spring-damper upright recoil
  const k = 42;
  const c = 6.2;
  const accel = -k * dummy.angle - c * dummy.angularVel;
  dummy.angularVel += accel * dt;
  dummy.angle += dummy.angularVel * dt;
  if (dummy.angle > 0.92) {
    dummy.angle = 0.92;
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
  if (sim.dead || sim.staggerTimer > 0 || sim.ladderCresting) return false;
  if (sim.ladderActive) {
    // Clean release from ladder
    sim.ladderActive = false;
    sim.ladderCooldown = 0.35;
    sim.grounded = sim.y <= 0.02;
    sim.fallTracking = !sim.grounded;
    sim.fallStartY = sim.y;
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
  sim.fallTracking = false;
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
  if (sim.dead || !sim.ledgeActive || sim.ledgeClimbing) return false;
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
  sim.fallTracking = false;
  sim.state = 'CLIMB_UP';
  return true;
}

/**
 * Clean release from LEDGE_HANG (LEDGE_DROP) with small outward push away from the wall.
 */
export function requestLedgeDrop(sim: GymCharacterState): boolean {
  if (sim.dead || !sim.ledgeActive || sim.ledgeClimbing) return false;
  sim.ledgeActive = false;
  sim.ledgeDropping = true;
  sim.ledgeDropTimer = LEDGE_DROP_DURATION;
  sim.ledgeCooldown = 0.42;
  sim.vx = sim.ledgeNormalX * 1.1;
  sim.vz = sim.ledgeNormalZ * 1.1;
  sim.vy = -1.1;
  sim.grounded = false;
  sim.fallTracking = true;
  sim.fallStartY = sim.y;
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
  sim.punchDuration = PUNCH_DURATIONS[move];
  sim.punchTimer = sim.punchDuration;
  // Left-arm strikes: JAB, HOOK_L (punchCombo = 1); Right-arm strikes: CROSS, HOOK_R, UPPERCUT (punchCombo = 0)
  sim.punchCombo = move === 'JAB' || move === 'HOOK_L' ? 1 : 0;
  sim.punchQueued = false;
  sim.kickQueuedMove = null;
  sim.punchHitFired = false;
  sim.punchComboWindow = 0;
  sim.kickComboWindow = 0;
  sim.attackPhase = 'windup';
  sim.state = 'PUNCH';
  spendStamina(sim, STAMINA_CONFIG.punchCost);
}

function startKickStep(
  sim: GymCharacterState,
  step: number,
  explicitMove?: KickMove
): void {
  const safeStep = explicitMove
    ? Math.max(0, KICK_COMBO_SEQUENCE.indexOf(explicitMove))
    : ((step % KICK_COMBO_SEQUENCE.length) + KICK_COMBO_SEQUENCE.length) % KICK_COMBO_SEQUENCE.length;
  const move = explicitMove ?? KICK_COMBO_SEQUENCE[safeStep];
  sim.attackMode = 'KICK';
  sim.kickComboStep = safeStep;
  sim.kickMove = move;
  sim.punchDuration = KICK_DURATIONS[move];
  sim.punchTimer = sim.punchDuration;
  // Left-leg sweeps: ROUND_L, SPIN_L (1); Right-leg sweeps: ROUND_R, SPIN_R (0)
  sim.punchCombo = move === 'KICK_ROUND_L' || move === 'KICK_SPIN_L' ? 1 : 0;
  if (move === 'KICK_SPIN_R') sim.kickSpinToggle = 1;
  if (move === 'KICK_SPIN_L') sim.kickSpinToggle = 0;
  sim.punchQueued = false;
  sim.kickQueuedMove = null;
  sim.punchHitFired = false;
  sim.punchComboWindow = 0;
  sim.kickComboWindow = 0;
  sim.attackPhase = 'windup';
  sim.state = 'KICK';
  spendStamina(sim, STAMINA_CONFIG.kickCost);
}

export function requestGymAttack(
  sim: GymCharacterState,
  mode: AttackMode = 'PUNCH',
  dummy?: TestDummyState,
  explicitKickMove?: KickMove
): boolean {
  if (
    sim.dead ||
    sim.staggerTimer > 0 ||
    sim.ladderActive ||
    sim.ladderCresting ||
    !sim.grounded ||
    sim.ledgeActive ||
    sim.ledgeClimbing ||
    !canAffordAttackStamina(sim, mode)
  ) {
    return false;
  }

  // While a strike is active: queue next combo hit cleanly if tapped during/after anticipation
  if (sim.punchTimer > 0) {
    const t = 1 - sim.punchTimer / Math.max(0.01, sim.punchDuration);
    if (mode === sim.attackMode && t >= 0.28) {
      sim.punchQueued = true;
      sim.kickQueuedMove = mode === 'KICK' ? (explicitKickMove ?? null) : null;
      return true;
    }
    return false;
  }

  if (mode === 'KICK') {
    if (sim.slideTimer > 0) return false;
    if (sim.crouching) {
      if (!hasOverheadClearance(sim)) return false;
      sim.crouching = false;
      sim.colliderHeight = GYM_PHYSICS.standingHeight;
    }
    const nextStep =
      !explicitKickMove && sim.kickComboWindow > 0
        ? (sim.kickComboStep + 1) % KICK_COMBO_SEQUENCE.length
        : 0;
    startKickStep(sim, nextStep, explicitKickMove);
    return true;
  }

  if (sim.slideTimer > 0) {
    return false;
  }
  if (sim.crouching) {
    if (!hasOverheadClearance(sim)) return false;
    sim.crouching = false;
    sim.colliderHeight = GYM_PHYSICS.standingHeight;
  }

  // Start fresh at JAB if combo window expired, otherwise chain next strike in 5-hit sequence
  const nextStep =
    sim.punchComboWindow > 0
      ? (sim.punchComboStep + 1) % PUNCH_COMBO_SEQUENCE.length
      : 0;
  startPunchStep(sim, nextStep, 'PUNCH', dummy);
  return true;
}

export function requestSpinKick(
  sim: GymCharacterState,
  side?: 'L' | 'R'
): boolean {
  const chosen: KickMove =
    side === 'L'
      ? 'KICK_SPIN_L'
      : side === 'R'
        ? 'KICK_SPIN_R'
        : sim.kickSpinToggle === 0
          ? 'KICK_SPIN_R'
          : 'KICK_SPIN_L';
  return requestGymAttack(sim, 'KICK', undefined, chosen);
}

export function stepGymCharacter(
  sim: GymCharacterState,
  input: GymInput,
  dt: number,
  ceilings: readonly OverheadBox[] = GYM_OVERHEAD_BOXES,
  externalTerrain?: ExternalTerrainAdapter
): void {
  sim.jumpEvent = false;
  sim.landEvent = 0;
  sim.punchHitEvent = false;
  sim.fallDamageEvent = 0;
  sim.fallDeathEvent = false;
  sim.teleportEvent = null;

  // === DEAD / FALL_DEATH: locked flat on surface until explicit Reiniciar ===
  if (sim.dead) {
    sim.deathTimer = Math.max(0, sim.deathTimer - dt);
    sim.vx = 0;
    sim.vy = 0;
    sim.vz = 0;
    sim.horizontalSpeed = 0;
    sim.speedNorm = 0;
    sim.grounded = true;
    sim.y = sim.groundY;
    sim.fallTracking = false;
    sim.jumpBufferTimer = 0;
    sim.punchTimer = 0;
    sim.punchQueued = false;
    sim.kickQueuedMove = null;
    sim.attackPhase = 'NONE';
    sim.slideTimer = 0;
    sim.slideExitTimer = 0;
    sim.crouching = false;
    sim.crouchExitTimer = 0;
    sim.hardLandTimer = 0;
    sim.staggerTimer = 0;
    sim.turnAngle = 0;
    sim.turnRate = 0;
    sim.turnBank = 0;
    sim.turnHoldTimer = 0;
    sim.isTurning = false;
    sim.colliderHeight = 0.36;
    sim.state = sim.deathTimer > 0 ? 'FALL_DEATH' : 'DEAD';
    return;
  }

  if (sim.hardLandTimer > 0) {
    sim.hardLandTimer = Math.max(0, sim.hardLandTimer - dt);
  }
  if (sim.staggerTimer > 0) {
    sim.staggerTimer = Math.max(0, sim.staggerTimer - dt);
  }

  if (sim.ladderCooldown > 0) {
    sim.ladderCooldown = Math.max(0, sim.ladderCooldown - dt);
  }
  if (sim.slideCooldown > 0) {
    sim.slideCooldown = Math.max(0, sim.slideCooldown - dt);
  }
  if (sim.teleportCooldown > 0) {
    sim.teleportCooldown = Math.max(0, sim.teleportCooldown - dt);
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
      const canSprintLedge = !sim.staminaExhausted && sim.stamina > 0;
      const sprintAfterLedge = input.sprint && canSprintLedge;
      if (inMag > 0.15) {
        const targetSpd = sprintAfterLedge ? GYM_PHYSICS.sprintSpeed : GYM_PHYSICS.jogSpeed;
        const fwdX = -Math.sin(input.cameraYaw);
        const fwdZ = -Math.cos(input.cameraYaw);
        const rightX = Math.cos(input.cameraYaw);
        const rightZ = -Math.sin(input.cameraYaw);
        sim.vx = (fwdX * input.moveY + rightX * input.moveX) * targetSpd * 0.55;
        sim.vz = (fwdZ * input.moveY + rightZ * input.moveX) * targetSpd * 0.55;
        sim.horizontalSpeed = Math.hypot(sim.vx, sim.vz);
        sim.speedNorm = Math.min(1, sim.horizontalSpeed / GYM_PHYSICS.sprintSpeed);
        sim.state = sprintAfterLedge ? 'SPRINT' : 'JOG';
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

  // === 5-HIT SEQUENTIAL COMBO TIMELINE (PUNCH & KICK: windup -> extend -> hold -> recover + chaining window) ===
  if (sim.punchTimer > 0) {
    sim.punchTimer = Math.max(0, sim.punchTimer - dt);
    const p = 1 - sim.punchTimer / Math.max(0.01, sim.punchDuration);
    const isKick = sim.attackMode === 'KICK';
    const hitP = isKick ? 0.48 : 0.46;

    if (!sim.punchHitFired && p >= hitP) {
      sim.punchHitFired = true;
      sim.punchHitEvent = true;
      if (isKick) {
        sim.kickComboWindow = KICK_COMBO_WINDOW;
      } else {
        sim.punchComboWindow = PUNCH_COMBO_WINDOW;
      }
    }

    // Responsive combo cancel right after impact hold when next hit is queued (never jam if low stamina)
    if (sim.punchQueued && p >= 0.72) {
      const nextMode: AttackMode = isKick ? 'KICK' : 'PUNCH';
      if (canAffordAttackStamina(sim, nextMode)) {
        if (isKick) {
          const nextStep = (sim.kickComboStep + 1) % KICK_COMBO_SEQUENCE.length;
          startKickStep(sim, nextStep, sim.kickQueuedMove ?? undefined);
        } else {
          const nextStep = (sim.punchComboStep + 1) % PUNCH_COMBO_SEQUENCE.length;
          startPunchStep(sim, nextStep, 'PUNCH');
        }
      } else {
        sim.punchQueued = false;
        sim.kickQueuedMove = null;
      }
    } else if (sim.punchTimer <= 0) {
      sim.attackPhase = 'NONE';
      if (isKick) {
        sim.kickComboWindow = KICK_COMBO_WINDOW;
      } else {
        sim.punchComboWindow = PUNCH_COMBO_WINDOW;
      }
    } else if (p < (isKick ? 0.22 : 0.20)) {
      sim.attackPhase = 'windup';
    } else if (p < (isKick ? 0.48 : 0.50)) {
      sim.attackPhase = 'extend';
    } else if (p < (isKick ? 0.57 : 0.68)) {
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
    if (sim.kickComboWindow > 0) {
      sim.kickComboWindow = Math.max(0, sim.kickComboWindow - dt);
      if (sim.kickComboWindow <= 0) {
        sim.kickComboStep = 0;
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
  // === CROUCH / CROUCH_WALK (4-WAY) / CROUCH_EXIT / SLIDE / SLIDE_EXIT TRANSITIONS ===
  const canStand = hasOverheadClearance(sim, ceilings);
  const preSpeed = Math.hypot(sim.vx, sim.vz);
  const effectiveSprint = input.sprint && !sim.staminaExhausted && sim.stamina > 0;
  const isSprintingNow =
    effectiveSprint ||
    sim.state === 'SPRINT' ||
    sim.state === 'SPRINT_TURN' ||
    preSpeed >= GYM_PHYSICS.slideMinSpeed;

  const isStaggerLocked = sim.staggerTimer > 0 && sim.landActionLocked;
  const activeAbsorbDur = Math.max(0.05, sim.landDuration || FALL_CONFIG.hardLandDuration);
  const isHardLandSlideLock =
    sim.hardLandTimer > activeAbsorbDur * 0.45 && sim.landSeverityValue >= 0.25;
  if (
    sim.grounded &&
    !isStaggerLocked &&
    sim.punchTimer <= 0 &&
    sim.slideTimer <= 0 &&
    sim.slideExitTimer <= 0 &&
    !sim.ladderActive &&
    !sim.ladderCresting &&
    !sim.ledgeActive &&
    !sim.ledgeClimbing
  ) {
    if (
      input.crouchJustPressed &&
      isSprintingNow &&
      !sim.staminaExhausted &&
      sim.stamina > 0 &&
      !isHardLandSlideLock &&
      sim.slideCooldown <= 0 &&
      preSpeed > 2.0
    ) {
      // Enter SLIDE with locked forward vector & initial speed impulse
      spendStamina(sim, STAMINA_CONFIG.slideCost);
      const dirLen = preSpeed > 1e-4 ? preSpeed : 0;
      sim.slideDirX = dirLen > 0 ? sim.vx / dirLen : Math.sin(sim.yaw);
      sim.slideDirZ = dirLen > 0 ? sim.vz / dirLen : Math.cos(sim.yaw);
      sim.yaw = Math.atan2(sim.slideDirX, sim.slideDirZ);
      sim.slideDuration = GYM_PHYSICS.slideDuration;
      sim.slideTimer = sim.slideDuration;
      sim.slideExitTimer = 0;
      sim.slideExitToCrouch = false;
      sim.crouchExitTimer = 0;
      sim.slideSpeed = Math.max(preSpeed * 1.08, GYM_PHYSICS.slideInitialSpeed);
      sim.slideLeadLeft = Math.cos(sim.gaitPhase) >= 0;
      sim.vx = sim.slideDirX * sim.slideSpeed;
      sim.vz = sim.slideDirZ * sim.slideSpeed;
      sim.crouching = input.crouchHeld || !canStand;
      sim.crouchBlockedByCeiling = false;
      sim.crouchBlend = 1;
      sim.colliderHeight = GYM_PHYSICS.slideHeight;
    } else if (input.crouchHeld) {
      sim.crouching = true;
      sim.crouchExitTimer = 0;
      sim.crouchBlockedByCeiling = false;
      sim.colliderHeight = GYM_PHYSICS.crouchHeight;
    } else if (sim.crouching) {
      if (canStand) {
        // Begin smooth CROUCH_EXIT (legs extend first, then torso)
        sim.crouching = false;
        sim.crouchBlockedByCeiling = false;
        sim.crouchExitTimer = GYM_PHYSICS.crouchExitDuration;
      } else {
        sim.crouchBlockedByCeiling = true;
        sim.crouchExitTimer = 0;
        sim.colliderHeight = GYM_PHYSICS.crouchHeight;
      }
    } else if (sim.crouchExitTimer > 0) {
      sim.crouchExitTimer = Math.max(0, sim.crouchExitTimer - dt);
      const exitT = 1 - sim.crouchExitTimer / Math.max(0.01, GYM_PHYSICS.crouchExitDuration);
      sim.colliderHeight =
        GYM_PHYSICS.crouchHeight +
        (GYM_PHYSICS.standingHeight - GYM_PHYSICS.crouchHeight) * smoothStep01(exitT);
    } else {
      sim.crouchBlockedByCeiling = false;
      sim.colliderHeight = GYM_PHYSICS.standingHeight;
    }
  } else if (sim.slideTimer > 0) {
    sim.slideTimer = Math.max(0, sim.slideTimer - dt);
    const slideT = 1 - sim.slideTimer / Math.max(0.01, sim.slideDuration);
    // Progressive friction: fast glide early, firmer braking near end of slide
    const frictionScale = 0.72 + slideT * 1.25;
    sim.slideSpeed = Math.max(0, sim.slideSpeed - GYM_PHYSICS.slideFriction * frictionScale * dt);
    sim.vx = sim.slideDirX * sim.slideSpeed;
    sim.vz = sim.slideDirZ * sim.slideSpeed;
    sim.yaw = dampAngle(sim.yaw, Math.atan2(sim.slideDirX, sim.slideDirZ), 18, dt);
    sim.colliderHeight = GYM_PHYSICS.slideHeight;
    if (sim.slideTimer <= 0 || !sim.grounded) {
      sim.slideTimer = 0;
      sim.slideCooldown = GYM_PHYSICS.slideCooldown;
      const toCrouch = sim.grounded && (input.crouchHeld || !canStand);
      sim.slideExitToCrouch = toCrouch;
      if (sim.grounded) {
        sim.slideExitTimer = GYM_PHYSICS.slideExitDuration;
      } else {
        sim.slideExitTimer = 0;
      }
      if (toCrouch) {
        sim.crouching = true;
        sim.crouchBlend = 1;
        sim.crouchBlockedByCeiling = !input.crouchHeld && !canStand;
      } else {
        sim.crouching = false;
        sim.crouchBlockedByCeiling = false;
        if (!sim.grounded) {
          sim.crouchBlend = 0;
          sim.colliderHeight = GYM_PHYSICS.standingHeight;
        }
      }
    }
  } else if (sim.slideExitTimer > 0) {
    if (input.crouchHeld && sim.grounded) {
      sim.slideExitToCrouch = true;
      sim.crouching = true;
      sim.crouchBlockedByCeiling = false;
    } else if (!canStand && sim.grounded) {
      sim.slideExitToCrouch = true;
      sim.crouching = true;
      sim.crouchBlockedByCeiling = true;
    }
    sim.slideExitTimer = Math.max(0, sim.slideExitTimer - dt);
    const exitT = 1 - sim.slideExitTimer / Math.max(0.01, GYM_PHYSICS.slideExitDuration);
    const targetH = sim.slideExitToCrouch ? GYM_PHYSICS.crouchHeight : GYM_PHYSICS.standingHeight;
    sim.colliderHeight =
      GYM_PHYSICS.slideHeight + (targetH - GYM_PHYSICS.slideHeight) * smoothStep01(exitT);
    if (sim.slideExitTimer <= 0 || !sim.grounded) {
      sim.slideExitTimer = 0;
      sim.colliderHeight = sim.crouching ? GYM_PHYSICS.crouchHeight : GYM_PHYSICS.standingHeight;
      sim.crouchBlend = sim.crouching ? 1 : 0;
    }
  } else if (!sim.grounded) {
    sim.crouchExitTimer = 0;
    sim.colliderHeight = sim.crouching ? GYM_PHYSICS.crouchHeight : GYM_PHYSICS.standingHeight;
  }

  // Smooth crouchBlend envelope (~0.22s enter/exit without pelvis snap)
  const targetCrouchBlend = sim.crouching || sim.slideTimer > 0 ? 1 : 0;
  if (sim.crouchExitTimer > 0) {
    sim.crouchBlend = sim.crouchExitTimer / Math.max(0.01, GYM_PHYSICS.crouchExitDuration);
  } else if (sim.slideExitTimer > 0 && !sim.slideExitToCrouch) {
    sim.crouchBlend = sim.slideExitTimer / Math.max(0.01, GYM_PHYSICS.slideExitDuration);
  } else {
    sim.crouchBlend = damp(sim.crouchBlend, targetCrouchBlend, 14, dt);
    if (Math.abs(sim.crouchBlend - targetCrouchBlend) < 0.002) {
      sim.crouchBlend = targetCrouchBlend;
    }
  }

  const charFwdX = Math.sin(sim.yaw);
  const charFwdZ = Math.cos(sim.yaw);
  const charRightX = -Math.cos(sim.yaw);
  const charRightZ = Math.sin(sim.yaw);
  const wishLocalZ = wishX * charFwdX + wishZ * charFwdZ;
  const wishLocalX = wishX * charRightX + wishZ * charRightZ;
  const isCrouchStrafeNow =
    sim.crouching &&
    sim.grounded &&
    (effMag > 0.05
      ? Math.abs(wishLocalX) > Math.abs(wishLocalZ) * 1.1
      : Math.abs(sim.crouchMoveX) > Math.abs(sim.crouchMoveZ) * 1.1);
  const activeCrouchMaxSpeed = isCrouchStrafeNow
    ? GYM_PHYSICS.crouchStrafeSpeed
    : GYM_PHYSICS.crouchSpeed;

  const maxSpeed = sim.crouching
    ? activeCrouchMaxSpeed
    : effectiveSprint
      ? GYM_PHYSICS.sprintSpeed
      : GYM_PHYSICS.jogSpeed;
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

  if (sim.slideTimer <= 0) {
    const absorbMoveScale = 1 - 0.7 * modelSmoothStep01(sim.landSeverityValue);
    const moveLock = isStaggerLocked
      ? 0
      : sim.hardLandTimer > Math.max(0.05, sim.landDuration || FALL_CONFIG.hardLandDuration) * 0.35
        ? Math.max(0.22, absorbMoveScale)
        : 1;
    const tx = wishX * airTargetSpeed * moveLock;
    const tz = wishZ * airTargetSpeed * moveLock;
    const effRate = isStaggerLocked ? 14 : rate;
    sim.vx = damp(sim.vx, tx, effRate, dt);
    sim.vz = damp(sim.vz, tz, effRate, dt);

    if ((effMag < 0.02 || isStaggerLocked) && Math.hypot(sim.vx, sim.vz) < 0.03) {
      sim.vx = 0;
      sim.vz = 0;
    }
  }

  const prevStepX = sim.x;
  const prevStepZ = sim.z;
  sim.x += sim.vx * dt;
  sim.z += sim.vz * dt;
  // Short grounded forward mass-transfer impulse during KICK strike snap (stronger on SPIN kicks)
  if (sim.punchTimer > 0 && sim.attackMode === 'KICK' && sim.grounded) {
    const kt = 1 - sim.punchTimer / Math.max(0.01, sim.punchDuration);
    if (kt >= 0.22 && kt <= 0.48) {
      const isSpinKick = sim.kickMove === 'KICK_SPIN_R' || sim.kickMove === 'KICK_SPIN_L';
      const phaseU = (kt - 0.22) / 0.26;
      const driveSpeed = (isSpinKick ? 1.45 : 0.85) * Math.sin(phaseU * Math.PI);
      sim.x += Math.sin(sim.yaw) * driveSpeed * dt;
      sim.z += Math.cos(sim.yaw) * driveSpeed * dt;
    }
  }
  sim.horizontalSpeed = Math.hypot(sim.vx, sim.vz);

  // Decoupled free-orbit yaw: NEVER lock mannequin yaw to cameraYaw in CROUCH_IDLE.
  // Orient toward movement vector only when moving forward; strafing/backing keeps facing steady so lateral/back cycles read cleanly.
  const prevYaw = sim.yaw;
  let activeLocomotionTurn = false;
  let rawTurnAngle = 0;
  if (sim.punchTimer <= 0 && sim.slideTimer <= 0 && sim.slideExitTimer <= 0 && sim.horizontalSpeed > 0.2) {
    if (sim.crouching && sim.grounded) {
      const isStrafeOrBack = Math.abs(inX) > Math.abs(inY) * 1.1 || inY < -0.15;
      if (!isStrafeOrBack && effMag > 0.08) {
        sim.yaw = dampAngle(sim.yaw, Math.atan2(sim.vx, sim.vz), 10, dt);
      }
    } else {
      const hasSteerWish = sim.grounded && !isStaggerLocked && effMag > 0.08;
      const velYaw = Math.atan2(sim.vx, sim.vz);
      const wishYaw = hasSteerWish ? Math.atan2(wishX, wishZ) : velYaw;
      rawTurnAngle = normalizeAngle(wishYaw - prevYaw);
      const jogRefTurn = GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed;
      const sprintBlendTurn = smoothStep01(
        (Math.min(1, sim.horizontalSpeed / GYM_PHYSICS.sprintSpeed) - jogRefTurn) /
          Math.max(0.05, 1 - jogRefTurn)
      );
      const steerRate = sim.grounded
        ? TURN_CONFIG.jogSteerRate +
          (TURN_CONFIG.sprintSteerRate - TURN_CONFIG.jogSteerRate) * sprintBlendTurn
        : 7;
      // Steer smoothly toward velocity while letting rapid input deltas initiate visible bank lean immediately
      const targetYaw = hasSteerWish
        ? dampAngle(velYaw, wishYaw, 10, dt)
        : velYaw;
      sim.yaw = dampAngle(sim.yaw, targetYaw, steerRate, dt);
      activeLocomotionTurn =
        sim.grounded &&
        !sim.crouching &&
        !isStaggerLocked &&
        sim.hardLandTimer <= 0 &&
        sim.horizontalSpeed >= TURN_CONFIG.minSpeed;
    }
  }

  // Shortest-angle curve turn detection, velocity-scaled bank lean & hysteresis state latch
  if (activeLocomotionTurn) {
    const yawDelta = normalizeAngle(sim.yaw - prevYaw);
    const instTurnRate = Math.max(
      -TURN_CONFIG.maxTurnRate,
      Math.min(TURN_CONFIG.maxTurnRate, dt > 1e-4 ? yawDelta / dt : 0)
    );
    sim.turnRate = damp(sim.turnRate, instTurnRate, TURN_CONFIG.rateDamp, dt);
    sim.turnAngle = damp(sim.turnAngle, rawTurnAngle, TURN_CONFIG.rateDamp, dt);

    const jogRefTurn = GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed;
    const speedNormNow = Math.min(1, sim.horizontalSpeed / GYM_PHYSICS.sprintSpeed);
    const sprintFactor = smoothStep01(
      (speedNormNow - jogRefTurn) / Math.max(0.05, 1 - jogRefTurn)
    );
    const speedGate = smoothStep01(
      (sim.horizontalSpeed - TURN_CONFIG.minSpeed) /
        Math.max(0.5, GYM_PHYSICS.jogSpeed - TURN_CONFIG.minSpeed)
    );
    const rateNorm = Math.max(-1, Math.min(1, sim.turnRate / TURN_CONFIG.maxTurnRate));
    const angleLead = Math.max(-1, Math.min(1, sim.turnAngle / 1.0));
    // Blend actual angular rate with steering lead so bank leans in promptly without snapping
    const turnSignal = Math.max(-1, Math.min(1, rateNorm * 0.85 + angleLead * 0.72));
    const bankMax =
      TURN_CONFIG.jogBankMax +
      (TURN_CONFIG.sprintBankMax - TURN_CONFIG.jogBankMax) * sprintFactor;
    sim.turnBank = damp(sim.turnBank, turnSignal * bankMax * speedGate, TURN_CONFIG.bankDamp, dt);

    const absAngle = Math.max(Math.abs(rawTurnAngle), Math.abs(sim.turnAngle));
    const absRate = Math.max(Math.abs(instTurnRate), Math.abs(sim.turnRate));
    const enterHit =
      absAngle >= TURN_CONFIG.enterTurnAngle || absRate >= TURN_CONFIG.enterTurnRate;
    const keepHit =
      absAngle >= TURN_CONFIG.exitTurnAngle || absRate >= TURN_CONFIG.exitTurnRate;
    if (enterHit) {
      sim.isTurning = true;
      sim.turnHoldTimer = TURN_CONFIG.holdTime;
    } else if (sim.isTurning) {
      if (keepHit) {
        sim.turnHoldTimer = Math.max(sim.turnHoldTimer, 0.06);
      } else {
        sim.turnHoldTimer = Math.max(0, sim.turnHoldTimer - dt);
        if (sim.turnHoldTimer <= 0) {
          sim.isTurning = false;
        }
      }
    }
  } else {
    sim.turnRate = damp(sim.turnRate, 0, TURN_CONFIG.rateDamp, dt);
    sim.turnAngle = damp(sim.turnAngle, 0, TURN_CONFIG.rateDamp, dt);
    sim.turnBank = damp(sim.turnBank, 0, TURN_CONFIG.bankDamp, dt);
    sim.turnHoldTimer = 0;
    sim.isTurning = false;
    if (Math.abs(sim.turnRate) < 0.02) sim.turnRate = 0;
    if (Math.abs(sim.turnAngle) < 0.005) sim.turnAngle = 0;
    if (Math.abs(sim.turnBank) < 0.002) sim.turnBank = 0;
  }

  // Smooth local 2D crouch movement vector relative to character facing yaw
  const crouchInv = 1 / Math.max(0.1, activeCrouchMaxSpeed);
  const targetLocalZ = sim.crouching ? Math.max(-1, Math.min(1, (sim.vx * charFwdX + sim.vz * charFwdZ) * crouchInv)) : 0;
  const targetLocalX = sim.crouching ? Math.max(-1, Math.min(1, (sim.vx * charRightX + sim.vz * charRightZ) * crouchInv)) : 0;
  sim.crouchMoveZ = damp(sim.crouchMoveZ, targetLocalZ, 12, dt);
  sim.crouchMoveX = damp(sim.crouchMoveX, targetLocalX, 12, dt);
  if (Math.abs(sim.crouchMoveZ) < 0.01) sim.crouchMoveZ = 0;
  if (Math.abs(sim.crouchMoveX) < 0.01) sim.crouchMoveX = 0;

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
    !isStaggerLocked &&
    !sim.staminaExhausted &&
    sim.stamina > 0 &&
    sim.jumpCooldown <= 0 &&
    sim.jumpBufferTimer > 0 &&
    sim.punchTimer <= 0 &&
    canStand
  ) {
    spendStamina(sim, STAMINA_CONFIG.jumpCost);
    if (sim.slideTimer > 0 || sim.slideExitTimer > 0) {
      sim.slideTimer = 0;
      sim.slideExitTimer = 0;
      sim.slideCooldown = GYM_PHYSICS.slideCooldown;
    }
    sim.crouching = false;
    sim.crouchExitTimer = 0;
    sim.crouchBlend = 0;
    sim.crouchBlockedByCeiling = false;
    sim.colliderHeight = GYM_PHYSICS.standingHeight;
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
    sim.fallTracking = true;
    sim.fallStartY = sim.y;
    sim.coyoteTimer = 0;
    sim.jumpBufferTimer = 0;
    sim.landTimer = 0;
    sim.hardLandTimer = 0;
    sim.staggerTimer = 0;
    sim.landSeverity = 'NONE';
    sim.landSeverityValue = 0;
    sim.landDamageRatio = 0;
    sim.landHeightRatio = 0;
    sim.landDuration = 0;
    sim.landActionLocked = false;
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

  // === ARENA BOUNDS + DUMMY CYLINDER + PLATFORM SOLID BOX (or external continuous terrain) ===
  let supportY = 0;
  if (externalTerrain) {
    const minH = externalTerrain.minHeight ?? -0.35;
    const isValidPos = (x: number, z: number) =>
      externalTerrain.isWalkable(x, z) && externalTerrain.getHeight(x, z) >= minH;
    const curX = sim.x;
    const curZ = sim.z;
    if (!isValidPos(curX, curZ)) {
      if (isValidPos(curX, prevStepZ)) {
        sim.z = prevStepZ;
        sim.vz = 0;
      } else if (isValidPos(prevStepX, curZ)) {
        sim.x = prevStepX;
        sim.vx = 0;
      } else {
        sim.x = prevStepX;
        sim.z = prevStepZ;
        sim.vx = 0;
        sim.vz = 0;
      }
      sim.horizontalSpeed = Math.hypot(sim.vx, sim.vz);
    }
    supportY = externalTerrain.getHeight(sim.x, sim.z);
  } else {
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

  // Farm zone solid AABB collision (beds + crops, harvest crate, low perimeter fences)
  const farmR = GYM_PROPS.characterRadius;
  const farmBoxes = [
    ...GYM_PROPS.farm.beds.map((b) => ({
      minX: b.minX,
      maxX: b.maxX,
      minZ: b.minZ,
      maxZ: b.maxZ,
      blockTopY: b.height + 0.48,
    })),
    {
      minX: GYM_PROPS.farm.crate.minX,
      maxX: GYM_PROPS.farm.crate.maxX,
      minZ: GYM_PROPS.farm.crate.minZ,
      maxZ: GYM_PROPS.farm.crate.maxZ,
      blockTopY: GYM_PROPS.farm.crate.height + 0.2,
    },
    ...GYM_PROPS.farm.fences.map((f) => ({
      minX: f.minX,
      maxX: f.maxX,
      minZ: f.minZ,
      maxZ: f.maxZ,
      blockTopY: f.height + 0.2,
    })),
  ];
  for (let fi = 0; fi < farmBoxes.length; fi++) {
    const fb = farmBoxes[fi];
    if (sim.y >= fb.blockTopY) continue;
    const cx = Math.max(fb.minX, Math.min(sim.x, fb.maxX));
    const cz = Math.max(fb.minZ, Math.min(sim.z, fb.maxZ));
    const dx = sim.x - cx;
    const dz = sim.z - cz;
    const distSq = dx * dx + dz * dz;
    if (distSq >= farmR * farmR) continue;
    if (distSq > 1e-6) {
      const dist = Math.sqrt(distSq);
      const nx = dx / dist;
      const nz = dz / dist;
      sim.x += nx * (farmR - dist);
      sim.z += nz * (farmR - dist);
      const vn = sim.vx * nx + sim.vz * nz;
      if (vn < 0) {
        sim.vx -= vn * nx;
        sim.vz -= vn * nz;
      }
    } else {
      const penLeft = Math.abs(sim.x - fb.minX);
      const penRight = Math.abs(fb.maxX - sim.x);
      const penMinZ = Math.abs(sim.z - fb.minZ);
      const penMaxZ = Math.abs(fb.maxZ - sim.z);
      const minPen = Math.min(penLeft, penRight, penMinZ, penMaxZ);
      if (minPen === penMaxZ) { sim.z = fb.maxZ + farmR; sim.vz = Math.max(0, sim.vz); }
      else if (minPen === penMinZ) { sim.z = fb.minZ - farmR; sim.vz = Math.min(0, sim.vz); }
      else if (minPen === penRight) { sim.x = fb.maxX + farmR; sim.vx = Math.max(0, sim.vx); }
      else { sim.x = fb.minX - farmR; sim.vx = Math.min(0, sim.vx); }
    }
  }

  // Elevated platform authoritative collision (legacy ladder platform + 3 fall-test height platforms)
  const r = GYM_PROPS.characterRadius;
  const footR = 0.22;
  const edgeR = sim.grounded ? 0.06 : footR;
  const solidPlatforms = [GYM_PROPS.platform, ...GYM_PROPS.fallPlatforms];
  for (let pi = 0; pi < solidPlatforms.length; pi++) {
    const plat = solidPlatforms[pi];
    const inPlatX = sim.x + r > plat.minX && sim.x - r < plat.maxX;
    const inPlatZ = sim.z + r > plat.minZ && sim.z - r < plat.maxZ;
    if (!inPlatX || !inPlatZ) continue;
    const feetOnX = sim.x + edgeR > plat.minX && sim.x - edgeR < plat.maxX;
    const feetOnZ = sim.z + edgeR > plat.minZ && sim.z - edgeR < plat.maxZ;
    if (feetOnX && feetOnZ && sim.y >= plat.height - 0.22 && sim.vy <= 0.2) {
      supportY = Math.max(supportY, plat.height);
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

    // Use unified getSurfaceHeightAt as authoritative top support (ignores hurdle while vaulting over it)
    const surf = getSurfaceHeightAt(sim.x, sim.z, sim.y, edgeR, sim.vy <= 0.25 ? 0.24 : 0.0);
    if (!isVaultingThis && surf.id === obs.id && sim.y >= obs.height - 0.24 && sim.vy <= 0.25) {
      supportY = Math.max(supportY, surf.topY);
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

  // Authoritative high ledge wall collision (solid top support via getSurfaceHeightAt & clean side blocking)
  for (const wall of GYM_PROPS.ledgeWalls) {
    const inX = sim.x + r > wall.minX && sim.x - r < wall.maxX;
    const inZ = sim.z + r > wall.minZ && sim.z - r < wall.maxZ;
    if (!inX || !inZ) continue;
    const wallSurf = getSurfaceHeightAt(sim.x, sim.z, sim.y, edgeR, sim.vy <= 0.25 ? 0.24 : 0.0);
    if (wallSurf.id === wall.id && sim.y >= wall.height - 0.24 && sim.vy <= 0.25) {
      supportY = Math.max(supportY, wallSurf.topY);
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

  // Walkable standing staircase collision via unified getSurfaceHeightAt (step-up <= 0.36m auto-supports)
  const stairSurf = getSurfaceHeightAt(sim.x, sim.z, sim.y, edgeR, 0.36);
  if (stairSurf.isStair) {
    supportY = Math.max(supportY, stairSurf.topY);
  }
  for (const st of GYM_PROPS.stairSteps) {
    const feetInStair =
      sim.x + edgeR > st.minX &&
      sim.x - edgeR < st.maxX &&
      sim.z + edgeR > st.minZ &&
      sim.z - edgeR < st.maxZ;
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
    sim.fallTracking = false;
    sim.takeoffTimer = 0;
    sim.jumpLaunchDelay = 0;
    sim.jumpPhase = 'none';
    sim.activeObstacleId = null;
    sim.state = 'LEDGE_HANG';
    return;
  }
  }

  sim.groundY = supportY;

  // Authoritative touchdown check (NEVER lands on stale air when jumping off platform!)
  if (sim.y <= supportY + 0.005 && sim.vy <= 0) {
    const wasAir = !sim.grounded;
    const impactSpeed = Math.abs(sim.vy);
    const fallDistance =
      wasAir && sim.fallTracking ? Math.max(0, sim.fallStartY - supportY) : 0;
    sim.y = supportY;
    sim.vy = 0;
    sim.grounded = true;
    sim.takeoffTimer = 0;
    sim.jumpLaunchDelay = 0;
    if (wasAir) {
      sim.fallTracking = false;
      sim.lastFallDistance = fallDistance;
      sim.lastImpactSpeed = impactSpeed;
      sim.lastFallDamage = 0;

      const evalRes = evaluateFallDamage({
        fallDistance,
        impactSpeed,
        hp: sim.hp,
        maxHp: sim.maxHp,
        armorOrReduction: sim.armorOrReduction ?? 0,
      });
      sim.landSeverity =
        evalRes.tier === 'DEAD'
          ? 'DEAD'
          : evalRes.tier === 'STAGGER'
            ? 'STAGGER'
            : evalRes.tier === 'ABSORB'
              ? 'HARD'
              : 'NONE';
      sim.landSeverityValue = evalRes.severity;
      sim.landDamageRatio = evalRes.damageRatio;
      sim.landHeightRatio = evalRes.heightRatio;
      sim.landDuration = evalRes.duration;
      sim.landActionLocked = evalRes.locksActions;

      // Enforce mandatory landing absorption cooldown and clear any buffered jump press
      sim.jumpBufferTimer = 0;
      sim.jumpCooldown =
        impactSpeed > 1.6
          ? GYM_PHYSICS.jumpCooldown
          : Math.min(GYM_PHYSICS.jumpCooldown, 0.14);

      // === FALL_DEATH / cumulative lethal damage ===
      if (evalRes.isLethal) {
        sim.hp = 0;
        sim.lastFallDamage = evalRes.fallDamage;
        sim.fallDamageEvent = evalRes.fallDamage;
        sim.fallDeathEvent = true;
        sim.dead = true;
        sim.landSeverity = 'DEAD';
        sim.landSeverityValue = 1;
        sim.landActionLocked = true;
        sim.deathTimer = evalRes.duration;
        sim.deathSide = Math.sin(sim.yaw) >= 0 ? 1 : -1;
        sim.vx = 0;
        sim.vz = 0;
        sim.horizontalSpeed = 0;
        sim.speedNorm = 0;
        sim.punchTimer = 0;
        sim.punchQueued = false;
        sim.kickQueuedMove = null;
        sim.attackPhase = 'NONE';
        sim.slideTimer = 0;
        sim.slideExitTimer = 0;
        sim.crouching = false;
        sim.crouchExitTimer = 0;
        sim.hardLandTimer = 0;
        sim.staggerTimer = 0;
        sim.landTimer = 0;
        sim.jumpLandDuration = 0;
        sim.jumpPhase = 'none';
        sim.activeObstacleId = null;
        sim.colliderHeight = 0.36;
        sim.lastLandStrength = 1;
        sim.landEvent = 1;
        sim.state = sim.deathTimer > 0 ? 'FALL_DEATH' : 'DEAD';
        return;
      }

      // === Progressive non-lethal fall landing (LAND_ABSORB vs action-locked LAND_HEAVY_DAMAGE) ===
      if (evalRes.tier === 'STAGGER') {
        sim.hp = Math.max(1, sim.hp - evalRes.fallDamage);
        sim.lastFallDamage = evalRes.fallDamage;
        sim.fallDamageEvent = evalRes.fallDamage;
        sim.staggerTimer = evalRes.duration;
        sim.hardLandTimer = 0;
        sim.landTimer = evalRes.duration;
        sim.jumpLandDuration = evalRes.duration;
        sim.jumpCooldown = Math.max(sim.jumpCooldown, evalRes.duration * 0.85);
        const velKeep = 0.62 - 0.44 * modelSmoothStep01(evalRes.severity);
        sim.vx *= velKeep;
        sim.vz *= velKeep;
        sim.horizontalSpeed = Math.hypot(sim.vx, sim.vz);
        sim.punchTimer = 0;
        sim.punchQueued = false;
        sim.kickQueuedMove = null;
        sim.attackPhase = 'NONE';
        sim.slideTimer = 0;
        sim.slideExitTimer = 0;
        sim.crouching = false;
        sim.crouchExitTimer = 0;
        sim.colliderHeight = GYM_PHYSICS.standingHeight;
        sim.lastLandStrength = Math.max(0.65, evalRes.severity);
        sim.activeObstacleId = null;
        sim.landEvent = Math.max(0.7, evalRes.severity);
        sim.state = 'LAND_HEAVY_DAMAGE';
      } else if (evalRes.tier === 'ABSORB') {
        if (evalRes.fallDamage > 0) {
          sim.hp = Math.max(1, sim.hp - evalRes.fallDamage);
          sim.lastFallDamage = evalRes.fallDamage;
          sim.fallDamageEvent = evalRes.fallDamage;
        }
        sim.hardLandTimer = evalRes.duration;
        sim.staggerTimer = 0;
        sim.landTimer = evalRes.duration;
        sim.jumpLandDuration = evalRes.duration;
        sim.jumpCooldown = Math.max(sim.jumpCooldown, 0.16 + evalRes.severity * 0.18);
        const velKeep = 0.88 - 0.34 * modelSmoothStep01(evalRes.severity);
        sim.vx *= velKeep;
        sim.vz *= velKeep;
        sim.horizontalSpeed = Math.hypot(sim.vx, sim.vz);
        sim.lastLandStrength = 0.45 + 0.55 * evalRes.severity;
        sim.activeObstacleId = null;
        sim.landEvent = 0.48 + 0.42 * evalRes.severity;
        sim.state = 'LAND_ABSORB';
      }
    }
    if (wasAir && impactSpeed > 1.6 && sim.landSeverity === 'NONE') {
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
  } else if (
    sim.grounded &&
    supportY < sim.y &&
    sim.y - supportY <= (externalTerrain ? 0.85 : 0.36) &&
    sim.vy <= 0
  ) {
    // Smooth step-down contact along walking stairs / continuous slopes (avoids micro-airborne flicker!)
    sim.y = supportY;
    sim.vy = 0;
    sim.grounded = true;
    sim.fallTracking = false;
  } else if (sim.y > supportY + 0.06) {
    if (sim.grounded || !sim.fallTracking) {
      sim.fallStartY = sim.y;
      sim.fallTracking = true;
    } else if (sim.y > sim.fallStartY) {
      sim.fallStartY = sim.y;
    }
    sim.grounded = false;
    // Clear any stale stair step override / pelvis shift immediately when walking off an edge or falling
    sim.leftSupport.stepIndex = 0;
    sim.leftSupport.stepY = 0;
    sim.leftSupport.anchorStepIndex = 0;
    sim.leftSupport.anchorY = 0;
    sim.leftSupport.lockedUntilRelease = false;
    sim.leftSupport.candIndex = 0;
    sim.leftSupport.candTimer = 0;
    sim.rightSupport.stepIndex = 0;
    sim.rightSupport.stepY = 0;
    sim.rightSupport.anchorStepIndex = 0;
    sim.rightSupport.anchorY = 0;
    sim.rightSupport.lockedUntilRelease = false;
    sim.rightSupport.candIndex = 0;
    sim.rightSupport.candTimer = 0;
    sim.leftStepIndex = 0;
    sim.rightStepIndex = 0;
    sim.leftFootStepY = 0;
    sim.rightFootStepY = 0;
    sim.leftStepCandIndex = 0;
    sim.leftStepCandTimer = 0;
    sim.rightStepCandIndex = 0;
    sim.rightStepCandTimer = 0;
    sim.leftFootCompY = 0;
    sim.rightFootCompY = 0;
    sim.stairPelvisShiftY = 0;
    sim.stairVisualY = sim.y;
  }

  if (externalTerrain && sim.grounded) {
    sim.stairVisualY = sim.y;
  }

  if (sim.landTimer > 0) {
    sim.landTimer = Math.max(0, sim.landTimer - dt);
  }

  // === Base teleporter pads for height-test platforms (0.8s cooldown, clean support reset) ===
  if (
    !externalTerrain &&
    sim.grounded &&
    !sim.dead &&
    sim.teleportCooldown <= 0 &&
    !sim.ladderActive &&
    !sim.ladderCresting &&
    !sim.ledgeActive &&
    !sim.ledgeClimbing &&
    sim.hardLandTimer <= 0 &&
    sim.staggerTimer <= 0 &&
    sim.landTimer <= 0 &&
    sim.y < 0.25
  ) {
    for (let ti = 0; ti < GYM_PROPS.teleporters.length; ti++) {
      const tp = GYM_PROPS.teleporters[ti];
      const dx = sim.x - tp.x;
      const dz = sim.z - tp.z;
      if (dx * dx + dz * dz <= tp.radius * tp.radius) {
        sim.x = tp.targetX;
        sim.y = tp.targetY;
        sim.z = tp.targetZ;
        sim.yaw = 0; // face south toward open gym / drop-off edge
        sim.groundY = tp.targetY;
        sim.stairVisualY = tp.targetY;
        sim.grounded = true;
        sim.vy = 0;
        sim.vx = 0;
        sim.vz = 0;
        sim.horizontalSpeed = 0;
        sim.speedNorm = 0;
        sim.turnAngle = 0;
        sim.turnRate = 0;
        sim.turnBank = 0;
        sim.turnHoldTimer = 0;
        sim.isTurning = false;
        sim.fallTracking = false;
        sim.fallStartY = tp.targetY;
        sim.jumpPhase = 'none';
        sim.airSubPhase = 'rise';
        sim.landTimer = 0;
        sim.hardLandTimer = 0;
        sim.staggerTimer = 0;
        sim.slideTimer = 0;
        sim.slideExitTimer = 0;
        sim.crouchExitTimer = 0;
        sim.activeObstacleId = null;
        sim.leftStepIndex = 0;
        sim.rightStepIndex = 0;
        sim.leftFootStepY = 0;
        sim.rightFootStepY = 0;
        sim.leftFootCompY = 0;
        sim.rightFootCompY = 0;
        sim.stairPelvisShiftY = 0;
        sim.leftSupport.stepIndex = 0;
        sim.leftSupport.stepY = 0;
        sim.leftSupport.anchorStepIndex = 0;
        sim.leftSupport.anchorY = 0;
        sim.leftSupport.lockedUntilRelease = false;
        sim.leftSupport.candIndex = 0;
        sim.leftSupport.candTimer = 0;
        sim.rightSupport.stepIndex = 0;
        sim.rightSupport.stepY = 0;
        sim.rightSupport.anchorStepIndex = 0;
        sim.rightSupport.anchorY = 0;
        sim.rightSupport.lockedUntilRelease = false;
        sim.rightSupport.candIndex = 0;
        sim.rightSupport.candTimer = 0;
        sim.teleportCooldown = FALL_CONFIG.teleportCooldown;
        sim.teleportEvent = tp.id;
        break;
      }
    }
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
  if (sim.grounded && sim.horizontalSpeed > 0.2 && sim.slideTimer <= 0) {
    const jogRef = GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed;
    const sprintT = smoothStep01((sim.speedNorm - jogRef) / (1 - jogRef));
    const isStrafeCrouch = sim.crouching && Math.abs(sim.crouchMoveX) > Math.abs(sim.crouchMoveZ) * 1.1;
    // Matched exactly to 2 * CROUCH_STRAFE_HALF_STEP (2 * 0.22m = 0.44m) so planted stance foot holds world X!
    const strideLen = isStrafeCrouch
      ? 0.44
      : sim.crouching
        ? 1.25
        : JOG_CYCLE_LEN + sprintT * (SPRINT_CYCLE_LEN - JOG_CYCLE_LEN);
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

  sim.nearLadder = externalTerrain ? false : isNearLadder(sim);

  // Clean primary debug state label + exact directional crouch sub-state
  if (sim.dead) {
    sim.state = sim.deathTimer > 0 ? 'FALL_DEATH' : 'DEAD';
  } else if (sim.staggerTimer > 0) {
    sim.state = 'LAND_HEAVY_DAMAGE';
  } else if (sim.hardLandTimer > 0 && sim.grounded) {
    sim.state = 'LAND_ABSORB';
  } else if (sim.punchTimer > 0) {
    sim.state = sim.attackMode === 'KICK' ? 'KICK' : 'PUNCH';
  } else if (sim.ledgeDropping) {
    sim.state = 'LEDGE_DROP';
  } else if (!sim.grounded) {
    sim.state = 'JUMP';
  } else if (sim.slideTimer > 0) {
    sim.state = 'SLIDE';
  } else if (sim.slideExitTimer > 0) {
    sim.state = 'SLIDE_EXIT';
    sim.crouchDirLabel = sim.slideExitToCrouch ? 'CROUCH_IDLE' : 'CROUCH_EXIT';
  } else if (sim.crouchExitTimer > 0) {
    sim.state = 'CROUCH_EXIT';
    sim.crouchDirLabel = 'CROUCH_EXIT';
  } else if (sim.crouching) {
    if (sim.horizontalSpeed > 0.16) {
      sim.state = 'CROUCH_WALK';
      const wrappedPhase = ((sim.gaitPhase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const firstHalf = wrappedPhase < Math.PI;
      if (Math.abs(sim.crouchMoveX) > Math.abs(sim.crouchMoveZ) * 1.1) {
        sim.crouchDirLabel = sim.crouchMoveX >= 0 ? 'CROUCH_STRAFE_R' : 'CROUCH_STRAFE_L';
        // Alternate active stepping foot cleanly per direction:
        // CROUCH_STRAFE_L: L -> R -> L -> R | CROUCH_STRAFE_R: R -> L -> R -> L
        sim.crouchStepSide =
          sim.crouchDirLabel === 'CROUCH_STRAFE_L'
            ? firstHalf
              ? 'L'
              : 'R'
            : firstHalf
              ? 'R'
              : 'L';
      } else {
        sim.crouchDirLabel = sim.crouchMoveZ >= -0.05 ? 'CROUCH_WALK_FWD' : 'CROUCH_WALK_BWD';
        sim.crouchStepSide = firstHalf ? 'L' : 'R';
      }
    } else {
      sim.state = 'CROUCH_IDLE';
      sim.crouchDirLabel = 'CROUCH_IDLE';
    }
  } else if (sim.horizontalSpeed > 0.22) {
    const isSprintSpeed = effectiveSprint || sim.horizontalSpeed > GYM_PHYSICS.jogSpeed + 1.0;
    if (sim.isTurning && sim.horizontalSpeed >= TURN_CONFIG.minSpeed) {
      sim.state = isSprintSpeed ? 'SPRINT_TURN' : 'JOG_TURN';
    } else {
      sim.state = isSprintSpeed ? 'SPRINT' : 'JOG';
    }
  } else {
    sim.state = 'IDLE';
  }

  // === STAMINA: drain during SPRINT, regen after regenDelay in IDLE/CROUCH/WALK ===
  const drainingSprint =
    sim.grounded &&
    !sim.crouching &&
    sim.slideTimer <= 0 &&
    !sim.ladderActive &&
    !sim.ledgeActive &&
    !sim.ledgeClimbing &&
    effectiveSprint &&
    effMag > 0.08 &&
    sim.horizontalSpeed > 1.2 &&
    sim.punchTimer <= 0;
  if (drainingSprint) {
    spendStamina(sim, STAMINA_CONFIG.sprintDrainPerSec * dt);
  } else if (sim.staminaRegenDelay > 0) {
    sim.staminaRegenDelay = Math.max(0, sim.staminaRegenDelay - dt);
  } else if (sim.grounded && sim.slideTimer <= 0 && sim.stamina < sim.maxStamina) {
    const regenRate = sim.crouching
      ? STAMINA_CONFIG.regenCrouchPerSec
      : sim.horizontalSpeed <= 0.22
        ? STAMINA_CONFIG.regenIdlePerSec
        : STAMINA_CONFIG.regenWalkPerSec;
    sim.stamina = Math.min(sim.maxStamina, sim.stamina + regenRate * dt);
    if (
      sim.staminaExhausted &&
      sim.stamina >= sim.maxStamina * STAMINA_CONFIG.exhaustRecoverRatio
    ) {
      sim.staminaExhausted = false;
    }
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
  out.hipsZ = 0;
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
  out.headRoll = 0;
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
  out.leftHipY = 0;
  out.leftHipZ = 0.02;
  out.leftKneeX = 0;
  out.leftFootX = 0;
  out.leftFootZ = 0;
  out.leftToeX = 0;
  out.rightHipX = 0;
  out.rightHipY = 0;
  out.rightHipZ = -0.02;
  out.rightKneeX = 0;
  out.rightFootX = 0;
  out.rightFootZ = 0;
  out.rightToeX = 0;

  // === -1. EXCLUSIVE DEAD (FALL_DEATH) PRONE REST POSE ===
  if (sim.dead || sim.state === 'FALL_DEATH' || sim.state === 'DEAD') {
    const rawT =
      FALL_CONFIG.deathDuration > 0.01
        ? Math.min(1, Math.max(0, 1 - sim.deathTimer / FALL_CONFIG.deathDuration))
        : 1;
    // Short damped collapse (ease-out cubic, zero spring bounce, zero crazy spin)
    const inv = 1 - rawT;
    const e = 1 - inv * inv * inv;
    const s = sim.deathSide;
    out.hipsY = -0.76 * e;
    out.hipsPitch = 1.55 * e;
    out.hipsRoll = 0.06 * s * e;
    out.hipsYaw = 0.04 * s * e;
    out.spinePitch = 0.01 * e;
    out.chestPitch = 0.01 * e;
    out.headPitch = -0.04 * e;
    out.headYaw = 0.98 * s * e;
    if (s >= 0) {
      // Relaxed prone arms resting flush along floor (no splayed T-pose or raised arm)
      out.leftShoulderX = -2.96 * e;
      out.leftShoulderY = 0;
      out.leftShoulderZ = 0.095 + (0.32 - 0.095) * e;
      out.leftElbowX = -0.34 + 0.32 * e;
      out.rightShoulderX = -0.10 * e;
      out.rightShoulderY = 0;
      out.rightShoulderZ = -0.095 + (-0.22 + 0.095) * e;
      out.rightElbowX = -0.34 + 0.32 * e;
      out.leftHipX = 0;
      out.leftHipZ = 0.02 + 0.08 * e;
      out.leftKneeX = 0.08 * e;
      out.leftFootX = 0.65 * e;
      out.rightHipX = 0;
      out.rightHipZ = -0.02 - 0.12 * e;
      out.rightKneeX = 0.12 * e;
      out.rightFootX = 0.68 * e;
    } else {
      out.rightShoulderX = -2.96 * e;
      out.rightShoulderY = 0;
      out.rightShoulderZ = -0.095 + (-0.32 + 0.095) * e;
      out.rightElbowX = -0.34 + 0.32 * e;
      out.leftShoulderX = -0.10 * e;
      out.leftShoulderY = 0;
      out.leftShoulderZ = 0.095 + (0.22 - 0.095) * e;
      out.leftElbowX = -0.34 + 0.32 * e;
      out.rightHipX = 0;
      out.rightHipZ = -0.02 - 0.08 * e;
      out.rightKneeX = 0.08 * e;
      out.rightFootX = 0.65 * e;
      out.leftHipX = 0;
      out.leftHipZ = 0.02 + 0.12 * e;
      out.leftKneeX = 0.12 * e;
      out.leftFootX = 0.68 * e;
    }
    return;
  }

  // === -0.5. PROGRESSIVE CONTINUOUS LAND_ABSORB / LAND_HEAVY_DAMAGE POSE ===
  if (
    sim.staggerTimer > 0 ||
    sim.hardLandTimer > 0 ||
    sim.state === 'LAND_HEAVY_DAMAGE' ||
    sim.state === 'LAND_ABSORB'
  ) {
    const isStagger = sim.staggerTimer > 0 || sim.state === 'LAND_HEAVY_DAMAGE';
    const activeTimer = isStagger ? sim.staggerTimer : sim.hardLandTimer;
    const activeDur = Math.max(
      0.05,
      sim.landDuration || (isStagger ? FALL_CONFIG.staggerDuration : FALL_CONFIG.hardLandDuration)
    );
    const p = clamp01(1 - activeTimer / activeDur);
    // Perceptual continuous curve mapped smoothly across severity ∈ [0, 1] (zero discrete jumps!)
    const sev = clamp01(sim.landSeverityValue);
    const vis = modelSmoothStep01(Math.pow(sev, 0.7));
    const asym = modelSmoothStep01(Math.max(0, (sev - 0.18) / 0.62));

    // Envelope smoothly stretches from crisp athletic cushion to deep heavy hold
    const inEnd = 0.22 - 0.08 * vis;
    const holdEnd = 0.28 + 0.24 * vis;
    const initDip = 0.34 + 0.14 * vis;
    const k =
      p < inEnd
        ? initDip + (1 - initDip) * (1 - Math.pow(1 - p / Math.max(0.01, inEnd), 3))
        : p < holdEnd
          ? 1
          : 1 - smoothStep01((p - holdEnd) / Math.max(0.1, 1 - holdEnd));

    // Progressive hip drop (FK-verified curve matching leg cos(θ) shortening -> zero sink at every severity!)
    out.hipsY = -(0.045 + 0.192 * Math.pow(vis, 1.35)) * k * k;
    out.hipsPitch = (0.12 + 0.22 * vis) * k;
    out.hipsRoll = -0.065 * asym * k;
    out.hipsYaw = 0.17 * asym * k;
    out.spinePitch = (0.10 + 0.19 * vis) * k;
    out.chestPitch = (0.11 + 0.17 * vis) * k;
    out.chestRoll = 0.085 * asym * k;
    out.headPitch = (-0.22 + (0.36 * (1 - p * 0.55) - 0.12 * p) * asym) * k;
    out.headYaw = -0.16 * asym * k;

    // Legs fold continuously from light athletic flex to deep non-lethal squat
    out.leftHipX = -(0.50 + 0.70 * vis) * k;
    out.rightHipX = -(0.50 + 0.56 * vis) * k;
    out.leftHipZ = (0.075 + 0.05 * vis) * k;
    out.rightHipZ = -(0.075 + 0.07 * vis) * k;
    out.leftKneeX = (0.76 + 0.94 * vis) * k;
    out.rightKneeX = (0.76 + 0.78 * vis) * k;
    out.leftFootX = -(0.36 + 0.44 * vis) * k;
    out.rightFootX = -(0.36 + 0.41 * vis) * k;

    // Arms blend continuously from symmetric counterbalance -> low left brace + right chest guard
    out.leftShoulderX = -(0.46 + 0.72 * vis) * k;
    out.rightShoulderX = -(0.46 + 0.28 * vis) * k;
    out.leftShoulderZ = 0.095 + (0.18 + 0.15 * vis) * k;
    out.rightShoulderZ = -0.095 - (0.18 + 0.04 * vis) * k;
    out.rightShoulderY = 0.22 * asym * k;
    out.leftElbowX = -0.34 - (0.20 + 0.18 * vis) * k;
    out.rightElbowX = -0.34 - (0.20 + 0.72 * asym) * k;
    return;
  }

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
      // Pure 4-stage biomechanical kick curve (ZERO sin() on lerp!):
      // chamber/coil (0..0.24) -> cubic snap/spin (0.24..0.52) -> peak hold (0.52..0.66) -> smooth retract (0.66..1.0)
      const active01 =
        t < 0.20
          ? smoothStep01(t / 0.20)
          : t < 0.72
            ? 1
            : 1 - smoothStep01((t - 0.72) / 0.28);
      const chamber01 =
        t < 0.24
          ? smoothStep01(t / 0.24)
          : t < 0.44
            ? 1 - smoothStep01((t - 0.24) / 0.20)
            : t >= 0.66 && t < 0.84
              ? 0.45 * smoothStep01((t - 0.66) / 0.18)
              : t >= 0.84
                ? 0.45 * (1 - smoothStep01((t - 0.84) / 0.16))
                : 0;
      const strike01 =
        t < 0.24
          ? 0
          : t < 0.52
            ? 1 - Math.pow(1 - (t - 0.24) / 0.28, 3)
            : t < 0.66
              ? 1
              : 1 - smoothStep01((t - 0.66) / 0.34);

      const move = sim.kickMove;
      const isLeftKick = move === 'KICK_ROUND_L' || move === 'KICK_SPIN_L';
      const isSpin = move === 'KICK_SPIN_R' || move === 'KICK_SPIN_L';
      // Mirror sign: +1 = LEFT kick (opens +X LEFT, sweeps RIGHT -X); -1 = RIGHT kick (opens -X RIGHT, sweeps LEFT +X)
      const side = isLeftKick ? 1 : -1;

      // Standing-leg flush grounding (micro-flex knee carries weight, flat sole stays on surface)
      const groundKickSupportFoot = () => {
        if (isLeftKick) {
          out.rightFootX = -(out.hipsPitch + out.rightHipX + out.rightKneeX);
          out.rightFootZ = 0;
          const a1 = out.hipsPitch + out.rightHipX;
          const a2 = a1 + out.rightKneeX;
          const supportH = 0.02 + 0.44 * Math.cos(a1) + 0.42 * Math.cos(a2) + 0.060;
          out.hipsY = supportH - 0.94;
        } else {
          out.leftFootX = -(out.hipsPitch + out.leftHipX + out.leftKneeX);
          out.leftFootZ = 0;
          const a1 = out.hipsPitch + out.leftHipX;
          const a2 = a1 + out.leftKneeX;
          const supportH = 0.02 + 0.44 * Math.cos(a1) + 0.42 * Math.cos(a2) + 0.060;
          out.hipsY = supportH - 0.94;
        }
      };

      // Compact martial-arts guard & decisive counterweight pull (stronger hip-whip counterbalance, never T-pose)
      const setSweepGuard = (whipAmt: number, compactSpin: boolean) => {
        if (isLeftKick) {
          out.leftClavicleZ = -0.04;
          out.leftShoulderX = compactSpin ? -0.52 + 0.34 * whipAmt : -0.48 + 0.58 * whipAmt;
          out.leftShoulderY = -0.18;
          out.leftShoulderZ = compactSpin ? 0.20 + 0.14 * whipAmt : 0.20 + 0.22 * whipAmt;
          out.leftElbowX = compactSpin ? -2.02 + 0.42 * whipAmt : -1.88 + 0.76 * whipAmt;
          out.leftHandX = 0.1;

          out.rightClavicleZ = 0.05;
          out.rightShoulderX = -0.78;
          out.rightShoulderY = 0.24;
          out.rightShoulderZ = -0.20;
          out.rightElbowX = -2.12;
          out.rightHandX = 0.12;
        } else {
          out.rightClavicleZ = 0.04;
          out.rightShoulderX = compactSpin ? -0.52 + 0.34 * whipAmt : -0.48 + 0.58 * whipAmt;
          out.rightShoulderY = 0.18;
          out.rightShoulderZ = compactSpin ? -0.20 - 0.14 * whipAmt : -0.20 - 0.22 * whipAmt;
          out.rightElbowX = compactSpin ? -2.02 + 0.42 * whipAmt : -1.88 + 0.76 * whipAmt;
          out.rightHandX = 0.1;

          out.leftClavicleZ = -0.05;
          out.leftShoulderX = -0.78;
          out.leftShoulderY = -0.24;
          out.leftShoulderZ = 0.20;
          out.leftElbowX = -2.12;
          out.leftHandX = 0.12;
        }
      };

      // Asymmetric explosive tempo (zero uniform lerp, zero sin() on lerp()):
      // 1) chamber: 0.00..0.22 (fast load into tight bent knee 1.56 rad, ~32° hip open)
      // 2) snap:    0.22..0.48 (explosive cubic ease-out whip straight into full knee extension!)
      // 3) hold:    0.48..0.57 (~49ms round / ~61ms spin micro-freeze lock for punchy impact!)
      // 4) recover: 0.57..1.00 (firm decisive retract back to grounded guard)
      let env = 0;
      let chamberW = 0;
      let sweepW = 0;
      let crossW = 0;
      if (t < 0.22) {
        const u = smoothStep01(t / 0.22);
        env = u;
        chamberW = u;
      } else if (t < 0.48) {
        const raw = (t - 0.22) / 0.26;
        const snap = 1 - Math.pow(1 - raw, 3.2);
        env = 1;
        chamberW = 1 - snap;
        sweepW = snap;
        crossW = Math.max(0, (raw - 0.55) / 0.45);
      } else if (t < 0.57) {
        // Micro-freeze impact lock (zero wobble!)
        env = 1;
        chamberW = 0;
        sweepW = 1;
        crossW = 1;
      } else {
        const rec = 1 - Math.pow((t - 0.57) / 0.43, 1.35);
        env = rec;
        sweepW = rec;
        crossW = rec;
      }

      const hipSweepLead = -side * (0.28 * chamberW + 0.72 * sweepW + 0.12 * crossW);

      if (!isSpin) {
        // KICK_ROUND_R (side=-1): hips lead LEFT (+X); spine (36%) + chest (30%) = 66% coupled follow!
        // KICK_ROUND_L (side=+1): exact mirror!
        out.hipsYaw = hipSweepLead;
        // Soft lateral counter-lean opposite kicking leg keeps CoM centered over support foot
        out.hipsRoll = side * (0.10 * chamberW + 0.15 * sweepW);
        out.hipsPitch = -0.06 * chamberW - 0.10 * sweepW;
        out.spineYaw = hipSweepLead * 0.36;
        out.spineRoll = side * (0.05 * chamberW + 0.08 * sweepW);
        out.spinePitch = -0.05 * sweepW;
        out.chestYaw = hipSweepLead * 0.30;
        out.chestRoll = side * (0.03 * chamberW + 0.05 * sweepW);
        // Head stays compensated toward the front/target
        out.headYaw = -(out.hipsYaw + out.spineYaw + out.chestYaw) * 0.88;
        out.headPitch = 0.05 * sweepW;
      } else {
        // Full 360° spinning kick with explosive snap & impact micro-hold:
        // KICK_SPIN_R (CW, left support): winds 0 -> -3.55, snaps to -5.60 (-2π + 0.68), locks -5.60..-5.66, finishes -2π
        // KICK_SPIN_L (CCW, right support): exact mirror!
        const spinSign = isLeftKick ? 1 : -1;
        let spinTargetYaw = 0;
        if (t < 0.22) {
          spinTargetYaw = spinSign * 3.55 * smoothStep01(t / 0.22);
        } else if (t < 0.48) {
          const snap = 1 - Math.pow(1 - (t - 0.22) / 0.26, 3.2);
          spinTargetYaw = spinSign * (3.55 + 2.05 * snap);
        } else if (t < 0.57) {
          const holdU = (t - 0.48) / 0.09;
          spinTargetYaw = spinSign * (5.60 + 0.06 * holdU);
        } else {
          spinTargetYaw =
            spinSign * (5.66 + (Math.PI * 2 - 5.66) * smoothStep01((t - 0.57) / 0.43));
        }
        out.hipsYaw = spinTargetYaw;
        out.hipsRoll = side * (0.10 * chamberW + 0.15 * sweepW);
        out.hipsPitch = -0.06 * chamberW - 0.10 * sweepW;
        // Couple spine (36%) + chest (30%) = 66% to active kick lead turn (avoids owl-twist!)
        out.spineYaw = hipSweepLead * 0.36;
        out.spineRoll = side * (0.05 * chamberW + 0.08 * sweepW);
        out.spinePitch = -0.05 * sweepW;
        out.chestYaw = hipSweepLead * 0.30;
        out.chestRoll = side * (0.03 * chamberW + 0.05 * sweepW);
        out.headYaw = -spinSign * 0.24 * env - (out.spineYaw + out.chestYaw) * 0.45;
        out.headPitch = 0.06 * sweepW;
      }

      // Contained thigh opening (~32°–37°: max ~0.64 rad, NO split / NO forced "V")
      // Explosive knee extension from 1.56 rad (chamber) straight out to 0.10 rad (impact snap)!
      const kickHipX = -0.86 * chamberW - 1.12 * sweepW + 0.06 * crossW;
      const kickHipY = side * (0.34 * chamberW - 0.48 * sweepW - 0.12 * crossW);
      const kickHipZ = side * (0.56 * chamberW + 0.64 * sweepW - 0.06 * crossW);
      const kickKneeX = 1.56 * chamberW + 0.10 * sweepW + 0.04 * crossW;
      const kickFootX = 0.58 * chamberW + 0.72 * sweepW;
      const kickFootZ = side * (0.16 * chamberW + 0.22 * sweepW);
      const kickToeX = 0.16 * (chamberW + sweepW);

      // Standing pivot leg stays plumb vertical (counter-abducts pelvis roll) with athletic micro-bend
      const supportHipX = 0.08 * env;
      const supportHipZ = -out.hipsRoll;
      const supportKneeX = 0.16 * env;

      if (isLeftKick) {
        out.leftHipX = kickHipX;
        out.leftHipY = kickHipY;
        out.leftHipZ = kickHipZ;
        out.leftKneeX = kickKneeX;
        out.leftFootX = kickFootX;
        out.leftFootZ = kickFootZ;
        out.leftToeX = kickToeX;

        out.rightHipX = supportHipX;
        out.rightHipY = 0;
        out.rightHipZ = supportHipZ;
        out.rightKneeX = supportKneeX;
      } else {
        out.rightHipX = kickHipX;
        out.rightHipY = kickHipY;
        out.rightHipZ = kickHipZ;
        out.rightKneeX = kickKneeX;
        out.rightFootX = kickFootX;
        out.rightFootZ = kickFootZ;
        out.rightToeX = kickToeX;

        out.leftHipX = supportHipX;
        out.leftHipY = 0;
        out.leftHipZ = supportHipZ;
        out.leftKneeX = supportKneeX;
      }

      setSweepGuard(sweepW, isSpin);
      groundKickSupportFoot();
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

  // Brief high guard between chained strikes (PUNCH or KICK combo window active while standing/slow)
  const activeGuardWindow = Math.max(sim.punchComboWindow, sim.kickComboWindow);
  if (activeGuardWindow > 0 && sim.grounded && sim.horizontalSpeed < 1.2 && sim.jumpPhase === 'none') {
    const gw = smoothStep01(activeGuardWindow / 0.18);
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

  // === 3.5. EXCLUSIVE SLIDE, SLIDE_EXIT, CROUCH_IDLE, 4-WAY CROUCH_WALK & CROUCH_EXIT ===
  const writeBaseballSlidePose = (env: number, p: GymPose): void => {
    const s = sim.slideLeadLeft ? 1 : -1;
    // Tactical / athletic figure-4 slide:
    // - Pelvis low (~0.295m) with compact ~27.5° yaw (-0.48 rad) aligned toward slide heading
    // - Torso reclined backward ~33° (-0.58 rad total) with counter-rotated chest & forward gaze
    // - Lead leg straight forward along +Z with ~13.8° micro-bend (0.24 rad), sole skimming above floor
    // - Trail leg folded horizontally forward-under the lead knee in compact figure-4 (no V-sprawl)
    // - Support-side hand low beside hip stabilizing; opposite arm tucked compactly near chest guard
    p.hipsY = -0.645 * env;
    p.hipsZ = -0.02 * env;
    p.hipsPitch = -0.40 * env;
    p.hipsRoll = -0.04 * s * env;
    p.hipsYaw = -0.48 * s * env;
    p.spinePitch = -0.10 * env;
    p.chestPitch = -0.08 * env;
    p.spineYaw = 0.25 * s * env;
    p.chestYaw = 0.23 * s * env;
    p.headPitch = 0.58 * env;
    p.headYaw = 0;

    // Lead leg extended along slide vector (+Z) with ~13.8° (0.24 rad) micro-flexion, skimming flush
    const leadHipX = -1.06 * env;
    const leadHipY = 0;
    const leadHipZ = 0.43 * s * env;
    const leadKneeX = 0.24 * env;
    const leadFootX = 0.52 * env;

    // Trail leg tucked horizontally beneath/beside lead leg in clean figure-4
    const trailHipX = -1.40 * env;
    const trailHipY = -1.12 * s * env;
    const trailHipZ = -0.30 * s * env;
    const trailKneeX = 2.02 * env;
    const trailFootX = 0.10 * env;

    if (sim.slideLeadLeft) {
      p.leftHipX = leadHipX;
      p.leftHipY = leadHipY;
      p.leftHipZ = leadHipZ;
      p.leftKneeX = leadKneeX;
      p.leftFootX = leadFootX;
      p.leftToeX = -0.14 * env;
      p.rightHipX = trailHipX;
      p.rightHipY = trailHipY;
      p.rightHipZ = trailHipZ;
      p.rightKneeX = trailKneeX;
      p.rightFootX = trailFootX;
      p.rightToeX = -0.08 * env;
      // Right (support) hand low beside hip near ground; left arm tucked in compact chest guard
      p.rightShoulderX = 0.20 * env;
      p.rightShoulderY = 0.04 * env;
      p.rightShoulderZ = -0.34 * env;
      p.rightElbowX = -0.04 * env;
      p.leftShoulderX = -0.18 * env;
      p.leftShoulderY = -0.24 * env;
      p.leftShoulderZ = 0.14 * env;
      p.leftElbowX = -1.62 * env;
    } else {
      p.rightHipX = leadHipX;
      p.rightHipY = leadHipY;
      p.rightHipZ = leadHipZ;
      p.rightKneeX = leadKneeX;
      p.rightFootX = leadFootX;
      p.rightToeX = -0.14 * env;
      p.leftHipX = trailHipX;
      p.leftHipY = trailHipY;
      p.leftHipZ = trailHipZ;
      p.leftKneeX = trailKneeX;
      p.leftFootX = trailFootX;
      p.leftToeX = -0.08 * env;
      // Mirrored low stabilizing brace hand & compact chest guard arm
      p.leftShoulderX = 0.20 * env;
      p.leftShoulderY = -0.04 * env;
      p.leftShoulderZ = 0.34 * env;
      p.leftElbowX = -0.04 * env;
      p.rightShoulderX = -0.18 * env;
      p.rightShoulderY = 0.24 * env;
      p.rightShoulderZ = -0.14 * env;
      p.rightElbowX = -1.62 * env;
    }
  };

  const writeCrouchPose = (
    crouchEnv: number,
    moveX: number,
    moveZ: number,
    exitLegProgress: number | null,
    p: GymPose
  ): void => {
    const L1 = 0.44;
    const L2 = 0.42;
    const hipsRest = 0.94;
    const socketOff = 0.02;
    const soleH = 0.06;

    const u = ((sim.gaitPhase / (Math.PI * 2)) % 1 + 1) % 1;
    const phase = u * Math.PI * 2;
    const localMag = Math.min(1, Math.hypot(moveX, moveZ));
    const moveBlend =
      exitLegProgress !== null
        ? 0
        : Math.min(
            1,
            Math.max(
              localMag,
              sim.horizontalSpeed > 0.16
                ? sim.horizontalSpeed / Math.max(0.1, GYM_PHYSICS.crouchSpeed)
                : 0
            )
          );
    const wFwd = localMag > 0.05 ? Math.max(0, moveZ) / localMag : moveBlend;
    const wBwd = localMag > 0.05 ? Math.max(0, -moveZ) / localMag : 0;
    const wRight = localMag > 0.05 ? Math.max(0, moveX) / localMag : 0;
    const wLeft = localMag > 0.05 ? Math.max(0, -moveX) / localMag : 0;
    const breath = Math.sin(sim.idleTime * 2.2) * 0.5 + 0.5;

    // On CROUCH_EXIT, legs extend first (legEnv drops faster) and torso unfolds slightly after
    const legEnv =
      exitLegProgress !== null
        ? 1 - smoothStep01(exitLegProgress / 0.72)
        : smoothStep01(crouchEnv);
    const torsoEnv =
      exitLegProgress !== null
        ? 1 - smoothStep01((exitLegProgress - 0.18) / 0.82)
        : smoothStep01(crouchEnv);

    // Smooth support-hand envelope driven by damped local input (zero velocity-spike snap on lift-off/re-plant)
    const supportEnv =
      smoothStep01(1 - localMag) *
      (exitLegProgress !== null ? 1 - smoothStep01(exitLegProgress / 0.38) : torsoEnv);

    // Low 3-point crouch in CROUCH_IDLE (hips.y ≈ 0.42m so rear-side hand plants on ground),
    // smoothly unfolding to ~0.52–0.55m during CROUCH_WALK_*
    const strafeBlendPre = Math.min(1, wLeft + wRight);
    const walkHipsY = -0.42 + 0.03 * strafeBlendPre * moveBlend;
    const idleHipsY = walkHipsY - 0.1 * supportEnv;
    const walkBob = Math.abs(Math.sin(phase)) * 0.012 * moveBlend; // <= 0.025m strict vertical stability
    p.hipsY = (idleHipsY - (1 - moveBlend) * 0.004 * breath + walkBob) * legEnv;
    // Shift pelvis backward to balance center of mass (slightly further back on BWD walk)
    p.hipsZ = (-0.055 - 0.005 * supportEnv - 0.022 * wBwd + 0.01 * wFwd) * legEnv;

    // Moderate ~27°–29° lean during CROUCH_WALK_*, smoothly deepening to ~63° in 3-point CROUCH_IDLE
    const leanScale = 1 + 0.08 * wFwd + 0.06 * wBwd;
    const extraPitch = 0.635 * supportEnv;
    const extraRoll = 0.24 * supportEnv;
    const extraYaw = 0.14 * supportEnv;
    p.hipsPitch = 0.145 * leanScale * torsoEnv + extraPitch * 0.26;
    p.spinePitch =
      (0.165 * leanScale + (1 - moveBlend) * 0.006 * breath) * torsoEnv + extraPitch * 0.37;
    p.chestPitch =
      (0.155 * leanScale + (1 - moveBlend) * 0.008 * breath) * torsoEnv + extraPitch * 0.37;
    p.headPitch = -(p.hipsPitch + p.spinePitch + p.chestPitch) * 0.86;
    p.chestLift = (1 - moveBlend) * breath * 0.005 * torsoEnv;

    // Smooth lateral weight shift, subtle vertical bob (<= 0.02m) & torso counter-roll across 4-way crouch
    const strafeBlend = strafeBlendPre;
    const fbBlend = Math.min(1, wFwd + wBwd);
    const strafeWeight = strafeBlend * moveBlend;
    const strideSin = Math.sin(phase) * moveBlend;

    // Two-beat alternating lateral step cycle (CROUCH_STRAFE_L: L->R->L->R toward +X; CROUCH_STRAFE_R: R->L->R->L toward -X):
    // travelXSign = +1 when moving character-LEFT (+X in rig local space), -1 when moving character-RIGHT (-X)
    const travelXSign = wLeft >= wRight ? 1 : -1;
    const pNorm = ((phase % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const isLeadBeat = pNorm < Math.PI;
    const beatT = isLeadBeat ? pNorm / Math.PI : (pNorm - Math.PI) / Math.PI;
    const beatSw = smoothStep01(beatT);
    const beatArc = Math.sin(Math.PI * beatT);

    // Distinct pelvis lateral transfer (±0.052m along travel axis) coupled directly to active support-leg switch:
    // - Half A (swing = lead, support = trail): weight transfers smoothly from planted trail (-0.052) onto landing lead (+0.052)
    // - Half B (swing = trail, support = lead): weight transfers smoothly from planted lead (+0.052) back toward center/trail (-0.052)
    const hipsAlongTravel = isLeadBeat
      ? -0.052 + 0.104 * beatSw
      : 0.052 - 0.104 * beatSw;
    const strafeHipsX = strafeWeight > 0.01 ? travelXSign * hipsAlongTravel * strafeWeight : 0;
    p.hipsX = (strideSin * 0.024 * fbBlend + strafeHipsX) * legEnv;

    // Slight pelvis hip-hike toward swinging side for natural clearance + upper-torso counter-inclination
    const strafeHipRoll = travelXSign * Math.sin(phase) * 0.048 * strafeWeight;
    p.hipsRoll = (-strideSin * 0.028 * fbBlend + strafeHipRoll) * torsoEnv + extraRoll * 0.15;
    p.spineRoll = -strafeHipRoll * 0.72 * torsoEnv + extraRoll * 0.45;
    p.chestRoll = -strafeHipRoll * 0.55 * torsoEnv + extraRoll * 0.4;
    p.headRoll = -extraRoll * 0.72;
    const strafeHipsYaw = travelXSign * Math.cos(phase) * 0.055 * strafeWeight;
    p.hipsYaw = (-strideSin * 0.065 * fbBlend + strafeHipsYaw) * torsoEnv + extraYaw * 0.1;
    p.spineYaw = (strideSin * 0.048 * fbBlend - strafeHipsYaw * 0.55) * torsoEnv + extraYaw * 0.45;
    p.chestYaw = (strideSin * 0.045 * fbBlend - strafeHipsYaw * 0.45) * torsoEnv + extraYaw * 0.45;

    // Exact 2-bone crouch IK (used by CROUCH_IDLE, FWD, BWD, CROUCH_EXIT — 100% preserved)
    const socketWorldY = hipsRest + p.hipsY - socketOff * Math.cos(p.hipsPitch);
    const solveLeg = (
      footForwardZ: number,
      footLiftY: number,
      abductRad: number,
      worldFootPitch: number
    ) => {
      const cosAbd = Math.cos(abductRad);
      // Ball-of-foot pivot sits at (y=-0.060, z=+0.094) relative to ankle when heel lifts
      const ballDrop =
        worldFootPitch > 0.01
          ? 0.094 * Math.sin(worldFootPitch) + soleH * Math.cos(worldFootPitch)
          : soleH;
      const abdDropLift = Math.max(0, abductRad - 0.18) * 0.12;
      const ankleY = ballDrop + 0.018 + footLiftY + abdDropLift;
      const dy = (socketWorldY - ankleY) / cosAbd;
      const dz = footForwardZ - p.hipsZ;
      const dist = Math.min(L1 + L2 - 0.012, Math.max(0.2, Math.hypot(dy, dz)));
      const cosKnee = Math.max(-1, Math.min(1, (dist * dist - L1 * L1 - L2 * L2) / (2 * L1 * L2)));
      const kneeX = Math.acos(cosKnee);
      const baseAngle = Math.atan2(dz, dy);
      const alpha = Math.atan2(L2 * Math.sin(kneeX), L1 + L2 * Math.cos(kneeX));
      const worldThighX = -(baseAngle + alpha);
      const worldShinX = worldThighX + kneeX;
      return {
        hipX: worldThighX - p.hipsPitch,
        kneeX,
        footX: -worldShinX + worldFootPitch - footLiftY * 0.55,
        toeX: worldFootPitch > 0.01 ? -worldFootPitch : 0,
      };
    };

    // Exact zero-GC 3D closed-form IK for alternating lateral strafe steps:
    // Solves exact (targetFootX, ankleY, targetFootZ) in hips local frame under Three.js XYZ Euler order
    // and keeps the foot sole level (or cleanly pitched on push-off) at any lateral width.
    const solveLeg3DStrafe = (
      side: 1 | -1,
      targetFootX: number,
      targetFootZ: number,
      footLiftY: number,
      worldFootPitch: number
    ) => {
      const cHP = Math.cos(p.hipsPitch);
      const sHP = Math.sin(p.hipsPitch);
      const cHY = Math.cos(p.hipsYaw);
      const sHY = Math.sin(p.hipsYaw);
      const cHR = Math.cos(p.hipsRoll);
      const sHR = Math.sin(p.hipsRoll);

      // Hip socket local (side*0.105, -0.02, 0) transformed by R_hips = Rx(hipsPitch)*Ry(hipsYaw)*Rz(hipsRoll)
      const lx = side * 0.105;
      const ly = -socketOff;
      // Rz(hipsRoll)
      const r1x = lx * cHR - ly * sHR;
      const r1y = lx * sHR + ly * cHR;
      // Ry(hipsYaw)
      const r2x = r1x * cHY;
      const r2y = r1y;
      const r2z = -r1x * sHY;
      // Rx(hipsPitch)
      const sx = p.hipsX + r2x;
      const sy = hipsRest + p.hipsY + (r2y * cHP - r2z * sHP);
      const sz = p.hipsZ + (r2y * sHP + r2z * cHP);

      const ballDrop =
        worldFootPitch > 0.01
          ? 0.094 * Math.sin(worldFootPitch) + soleH * Math.cos(worldFootPitch)
          : soleH;
      const ankleY = ballDrop + 0.014 + footLiftY;

      // Vector from hip socket to ankle in character space
      const wx = targetFootX - sx;
      const wy = ankleY - sy;
      const wz = targetFootZ - sz;

      // Transform into hips local space via R_hips^T = Rz(-hipsRoll) * Ry(-hipsYaw) * Rx(-hipsPitch)
      // Rx(-hipsPitch)
      const a1x = wx;
      const a1y = wy * cHP + wz * sHP;
      const a1z = -wy * sHP + wz * cHP;
      // Ry(-hipsYaw)
      const a2x = a1x * cHY - a1z * sHY;
      const a2y = a1y;
      const a2z = a1x * sHY + a1z * cHY;
      // Rz(-hipsRoll)
      const hx = a2x * cHR + a2y * sHR;
      const hy = -a2x * sHR + a2y * cHR;
      const hz = a2z;

      const dist = Math.min(L1 + L2 - 0.01, Math.max(0.22, Math.hypot(hx, hy, hz)));
      const cosKnee = Math.max(-1, Math.min(1, (dist * dist - L1 * L1 - L2 * L2) / (2 * L1 * L2)));
      const kneeX = Math.acos(cosKnee);
      const yMag = L1 + L2 * Math.cos(kneeX);
      const shinProj = L2 * Math.sin(kneeX);
      // Neutral hip yaw (hipY = 0): NEVER rotate knees inward (fixes valgus pinch!) and avoid excess bow-leg splay.
      // Keeps thighs, knees, and toes tracking cleanly over each foot's lane.
      const hipY = 0;
      const cY = 1;
      const sY = 0;
      const reqSinZ = hx / Math.max(0.05, yMag);
      // Enforce minimum outward abduction bias per side so knee never collapses inside hip midline
      const clampedSinZ = Math.max(-0.85, Math.min(0.85, reqSinZ));
      const hipZ =
        side > 0
          ? Math.max(0.08, Math.asin(clampedSinZ))
          : Math.min(-0.08, Math.asin(clampedSinZ));
      const y1 = -yMag * Math.cos(hipZ);
      const z1 = -shinProj;
      let hipX = Math.atan2(hz, hy) - Math.atan2(z1, y1);
      if (hipX > Math.PI) hipX -= Math.PI * 2;
      if (hipX < -Math.PI) hipX += Math.PI * 2;

      // Pull desired foot up-vector (0, cos(worldFootPitch), sin(worldFootPitch)) into shin space
      // via R_shin^T = Rx(-kneeX) * Rz(-hipZ) * Ry(-hipY) * Rx(-hipX) * R_hips^T
      let vx = 0;
      let vy = Math.cos(worldFootPitch);
      let vz = Math.sin(worldFootPitch);
      // Rx(-hipsPitch)
      let t1 = vy * cHP + vz * sHP;
      let t2 = -vy * sHP + vz * cHP;
      vy = t1;
      vz = t2;
      // Ry(-hipsYaw)
      t1 = vx * cHY - vz * sHY;
      t2 = vx * sHY + vz * cHY;
      vx = t1;
      vz = t2;
      // Rz(-hipsRoll)
      t1 = vx * cHR + vy * sHR;
      t2 = -vx * sHR + vy * cHR;
      vx = t1;
      vy = t2;
      // Rx(-hipX)
      const cHX = Math.cos(hipX);
      const sHX = Math.sin(hipX);
      t1 = vy * cHX + vz * sHX;
      t2 = -vy * sHX + vz * cHX;
      vy = t1;
      vz = t2;
      // Ry(-hipY)
      t1 = vx * cY - vz * sY;
      t2 = vx * sY + vz * cY;
      vx = t1;
      vz = t2;
      // Rz(-hipZ)
      const cHZ = Math.cos(hipZ);
      const sHZ = Math.sin(hipZ);
      t1 = vx * cHZ + vy * sHZ;
      t2 = -vx * sHZ + vy * cHZ;
      vx = t1;
      vy = t2;
      // Rx(-kneeX)
      const cKX = Math.cos(kneeX);
      const sKX = Math.sin(kneeX);
      t1 = vy * cKX + vz * sKX;
      t2 = -vy * sKX + vz * cKX;
      vy = t1;
      vz = t2;

      const footZ = -Math.asin(Math.max(-0.85, Math.min(0.85, vx)));
      const footX = Math.atan2(vz, vy) - footLiftY * 0.25;
      const toeX = worldFootPitch > 0.01 ? -worldFootPitch : 0;
      return { hipX, hipY, hipZ, kneeX, footX, footZ, toeX };
    };

    // Asymmetric staggered base in CROUCH_IDLE:
    // - ~0.30–0.34m lateral X separation
    // - ~0.26m fore/aft Z stagger (front foot flat full-sole, rear foot on metatarsal with heel lifted!)
    const idleLZ = 0.135 + 0.025 * supportEnv;
    const idleRZ = -0.125 - 0.055 * supportEnv;
    const idleBackHeelPitch = 0.54 - 0.04 * supportEnv; // ~29°–31° heel lift on rear metatarsal

    const dirSign = wBwd > wFwd ? -1 : 1;
    const strideZ = 0.145 * dirSign * (wFwd + wBwd);
    const lSwing = Math.max(0, Math.sin(phase)) * moveBlend;
    const rSwing = Math.max(0, Math.sin(phase + Math.PI)) * moveBlend;

    const baseAbduct = 0.21;
    const lAbduct = Math.max(0.175 * legEnv, (baseAbduct + wFwd * lSwing * 0.07) * legEnv);
    const rAbduct = Math.max(0.175 * legEnv, (baseAbduct + wFwd * rSwing * 0.07) * legEnv);

    const lZ = (1 - moveBlend) * idleLZ + Math.cos(phase) * strideZ * moveBlend;
    const rZ = (1 - moveBlend) * idleRZ + Math.cos(phase + Math.PI) * strideZ * moveBlend;

    const lPitch = wBwd * lSwing * 0.34 * legEnv;
    const rPitch =
      ((1 - moveBlend) * idleBackHeelPitch +
        wBwd * rSwing * 0.34 +
        moveBlend * Math.max(0, -Math.cos(phase + Math.PI)) * 0.22 * (wFwd + wBwd)) *
      legEnv;

    const lLift = lSwing * 0.042 * fbBlend * legEnv;
    const rLift = rSwing * 0.042 * fbBlend * legEnv;
    const lLeg = solveLeg(lZ, lLift, Math.max(0, lAbduct), lPitch);
    const rLeg = solveLeg(rZ, rLift, Math.max(0, rAbduct), rPitch);

    let leftHipX = lLeg.hipX * legEnv;
    let leftHipY = 0;
    let leftHipZ = Math.max(0, lAbduct);
    let leftKneeX = lLeg.kneeX * legEnv;
    let leftFootX = lLeg.footX * legEnv;
    let leftFootZ = -Math.max(0, lAbduct) * 0.5;
    let leftToeX = lLeg.toeX * legEnv;

    let rightHipX = rLeg.hipX * legEnv;
    let rightHipY = 0;
    let rightHipZ = -Math.max(0, rAbduct);
    let rightKneeX = rLeg.kneeX * legEnv;
    let rightFootX = rLeg.footX * legEnv;
    let rightFootZ = Math.max(0, rAbduct) * 0.5;
    let rightToeX = rLeg.toeX * legEnv;

    // World-anchored alternating lateral strafe step solver (HALF_STEP = 0.22m, strideLen = 0.44m):
    // - CROUCH_STRAFE_L (travelXSign = +1):
    //     Half A (swing=L, support=R): R tracks linearly -0.22m in local X (0m/s world slip!), L lifts & steps +0.22m (+0.13 -> +0.35m).
    //     Half B (swing=R, support=L): L tracks linearly -0.22m in local X (0m/s world slip!), R lifts & steps +0.22m (-0.35 -> -0.13m).
    // - CROUCH_STRAFE_R (travelXSign = -1): Exact mirror R -> L -> R -> L toward -X local.
    // Hard local-space separation clamp: footGapX >= 0.26m and kneeGapX >= 0.26m across the full cycle (zero pinch/cross!).
    if (strafeWeight > 0.01) {
      const halfStep = 0.22;
      const minFootLane = 0.13;
      const leadAlong = isLeadBeat ? minFootLane + halfStep * beatSw : minFootLane + halfStep - halfStep * beatT;
      const trailAlong = isLeadBeat ? -minFootLane - halfStep * beatT : -(minFootLane + halfStep) + halfStep * beatSw;

      const leadLiftY = isLeadBeat ? beatArc * 0.068 : 0;
      const trailLiftY = isLeadBeat ? 0 : beatArc * 0.072;

      const leadPitchS = isLeadBeat ? beatArc * 0.16 : 0;
      const trailPitchS = isLeadBeat
        ? smoothStep01((beatT - 0.68) / 0.32) * 0.18
        : (1 - smoothStep01(beatT / 0.32)) * 0.18;

      let leftTargetX = travelXSign > 0 ? leadAlong : -trailAlong;
      let rightTargetX = travelXSign > 0 ? trailAlong : -leadAlong;
      // Hard foot lane clamp: left foot stays in +X lane, right foot stays in -X lane (minGapX >= 0.26m)
      const minFootGap = 0.26;
      if (leftTargetX - rightTargetX < minFootGap) {
        const push = (minFootGap - (leftTargetX - rightTargetX)) * 0.5;
        leftTargetX += push;
        rightTargetX -= push;
      }
      leftTargetX = Math.max(minFootLane, leftTargetX);
      rightTargetX = Math.min(-minFootLane, rightTargetX);

      // Subtle athletic Z stagger keeps both legs cleanly spaced without crossing
      const leadFootZ = 0.055 + (isLeadBeat ? beatArc * 0.02 : 0);
      const trailFootZ = -0.055 + (isLeadBeat ? 0 : beatArc * 0.025);

      const sLeft =
        travelXSign > 0
          ? solveLeg3DStrafe(1, leftTargetX, leadFootZ, leadLiftY, leadPitchS)
          : solveLeg3DStrafe(1, leftTargetX, trailFootZ, trailLiftY, trailPitchS);
      const sRight =
        travelXSign > 0
          ? solveLeg3DStrafe(-1, rightTargetX, trailFootZ, trailLiftY, trailPitchS)
          : solveLeg3DStrafe(-1, rightTargetX, leadFootZ, leadLiftY, leadPitchS);

      // Hard rig-local knee separation clamp (minKneeGapX >= 0.26m) using exact thigh-end X
      const computeKneeLocalX = (side: 1 | -1, hipX: number, hipY: number, hipZ: number): number => {
        const cZ = Math.cos(hipZ);
        const sZ = Math.sin(hipZ);
        const cY = Math.cos(hipY);
        const sY = Math.sin(hipY);
        // Rz(hipZ)*[0,-L1,0] = [L1*sZ, -L1*cZ, 0]; Ry(hipY) -> X = L1*sZ*cY; Rx leaves X unchanged
        void hipX;
        void sY;
        const cHR = Math.cos(p.hipsRoll);
        const sHR = Math.sin(p.hipsRoll);
        const lx = side * 0.105 + L1 * sZ * cY;
        const ly = -socketOff - L1 * cZ;
        return p.hipsX + (lx * cHR - ly * sHR) * Math.cos(p.hipsYaw);
      };
      const minKneeGap = 0.26;
      const lKX = computeKneeLocalX(1, sLeft.hipX, sLeft.hipY, sLeft.hipZ);
      const rKX = computeKneeLocalX(-1, sRight.hipX, sRight.hipY, sRight.hipZ);
      if (lKX - rKX < minKneeGap) {
        const openDelta = Math.min(0.28, (minKneeGap - (lKX - rKX)) / (2 * L1 * 0.85));
        sLeft.hipZ = Math.min(0.9, sLeft.hipZ + openDelta);
        sRight.hipZ = Math.max(-0.9, sRight.hipZ - openDelta);
        sLeft.footZ -= openDelta * 0.65;
        sRight.footZ += openDelta * 0.65;
      }

      const sw = strafeWeight * legEnv;
      leftHipX = leftHipX + (sLeft.hipX - leftHipX) * sw;
      leftHipY = leftHipY + (sLeft.hipY - leftHipY) * sw;
      leftHipZ = leftHipZ + (sLeft.hipZ - leftHipZ) * sw;
      leftKneeX = leftKneeX + (sLeft.kneeX - leftKneeX) * sw;
      leftFootX = leftFootX + (sLeft.footX - leftFootX) * sw;
      leftFootZ = leftFootZ + (sLeft.footZ - leftFootZ) * sw;
      leftToeX = leftToeX + (sLeft.toeX - leftToeX) * sw;

      rightHipX = rightHipX + (sRight.hipX - rightHipX) * sw;
      rightHipY = rightHipY + (sRight.hipY - rightHipY) * sw;
      rightHipZ = rightHipZ + (sRight.hipZ - rightHipZ) * sw;
      rightKneeX = rightKneeX + (sRight.kneeX - rightKneeX) * sw;
      rightFootX = rightFootX + (sRight.footX - rightFootX) * sw;
      rightFootZ = rightFootZ + (sRight.footZ - rightFootZ) * sw;
      rightToeX = rightToeX + (sRight.toeX - rightToeX) * sw;
    }

    p.leftHipX = leftHipX;
    p.leftHipY = leftHipY;
    p.leftHipZ = leftHipZ;
    p.leftKneeX = leftKneeX;
    p.leftFootX = leftFootX;
    p.leftFootZ = leftFootZ;
    p.leftToeX = leftToeX;

    p.rightHipX = rightHipX;
    p.rightHipY = rightHipY;
    p.rightHipZ = rightHipZ;
    p.rightKneeX = rightKneeX;
    p.rightFootX = rightFootX;
    p.rightFootZ = rightFootZ;
    p.rightToeX = rightToeX;

    // 3-point crouch support hand in CROUCH_IDLE (rear/right side planted on surface, left relaxed on thigh)
    // transitioning smoothly into contraphase arm swing across CROUCH_WALK_* (zero chest bunching or snap).
    const idleBreath = supportEnv * breath;
    const swingAmp = (0.26 * fbBlend + 0.22 * strafeBlend) * moveBlend;
    const armSwing = Math.cos(phase) * swingAmp; // left leg fwd (+cos) -> left arm back (+X), right arm fwd (-X)
    const walkShAbd = 0.235 + 0.03 * strafeBlend * moveBlend; // ~13.5°–15.2° open shoulders while moving
    const walkLShX = -0.26 + armSwing;
    const walkRShX = -0.3 - armSwing;
    const walkLElX = -0.94 - Math.max(0, -armSwing) * 0.38;
    const walkRElX = -0.96 - Math.max(0, armSwing) * 0.38;

    // Grounded right hand (tripod support forward-outward of rear knee; min.y ≈ surfaceY + 0.014m)
    const supShX = -1.32 + idleBreath * 0.014;
    const supShY = -0.06;
    const supShZ = -0.3;
    const supElX = -0.1 - idleBreath * 0.016;
    const supHandX = -0.2;

    // Relaxed left balance arm resting beside/above front left knee/thigh (no clenched fist near chin)
    const balShX = -0.82 + idleBreath * 0.016;
    const balShY = 0.02;
    const balShZ = 0.185;
    const balElX = -0.98 - idleBreath * 0.02;

    const blendLShX = walkLShX * (1 - supportEnv) + balShX * supportEnv;
    const blendLShY = 0.05 * (1 - supportEnv) + balShY * supportEnv;
    const blendLShZ = walkShAbd * (1 - supportEnv) + balShZ * supportEnv;
    const blendLElX = walkLElX * (1 - supportEnv) + balElX * supportEnv;

    const blendRShX = walkRShX * (1 - supportEnv) + supShX * supportEnv;
    const blendRShY = -0.05 * (1 - supportEnv) + supShY * supportEnv;
    const blendRShZ = -walkShAbd * (1 - supportEnv) + supShZ * supportEnv;
    const blendRElX = walkRElX * (1 - supportEnv) + supElX * supportEnv;

    p.leftShoulderX = blendLShX * torsoEnv;
    p.leftShoulderY = blendLShY * torsoEnv;
    p.leftShoulderZ = 0.095 + (blendLShZ - 0.095) * torsoEnv;
    p.leftElbowX = -0.34 + (blendLElX - -0.34) * torsoEnv;
    p.leftHandX = 0;

    p.rightShoulderX = blendRShX * torsoEnv;
    p.rightShoulderY = blendRShY * torsoEnv;
    p.rightShoulderZ = -0.095 + (blendRShZ - -0.095) * torsoEnv;
    p.rightElbowX = -0.34 + (blendRElX - -0.34) * torsoEnv;
    p.rightHandX = supHandX * supportEnv;
  };

  if (sim.slideTimer > 0 || sim.state === 'SLIDE') {
    const t =
      sim.slideDuration > 0.01
        ? Math.min(1, Math.max(0, 1 - sim.slideTimer / sim.slideDuration))
        : 0.5;
    const enter = smoothStep01((t + 0.04) / 0.14);
    const tail = 1 - smoothStep01((t - 0.86) / 0.14);
    const env = Math.max(0.45, Math.min(enter, tail));
    writeBaseballSlidePose(env, out);
    return;
  }

  if (sim.slideExitTimer > 0 || sim.state === 'SLIDE_EXIT') {
    const t = Math.min(
      1,
      Math.max(0, 1 - sim.slideExitTimer / Math.max(0.01, GYM_PHYSICS.slideExitDuration))
    );
    const k = smoothStep01(t);
    const kLift = smoothStep01(t / 0.55); // rise hips & tuck extended lead knee early to avoid ground sweep
    writeBaseballSlidePose(1, _slideExitTmpA);
    if (sim.slideExitToCrouch) {
      writeCrouchPose(1, 0, 0, null, _slideExitTmpB);
    } else {
      writeCrouchPose(1 - k, 0, 0, k, _slideExitTmpB);
    }
    const lerp = (a: number, b: number) => a + (b - a) * k;
    const lerpLift = (a: number, b: number) => a + (b - a) * kLift;
    out.hipsX = lerp(_slideExitTmpA.hipsX, _slideExitTmpB.hipsX);
    out.hipsY = lerpLift(_slideExitTmpA.hipsY, _slideExitTmpB.hipsY);
    out.hipsZ = lerp(_slideExitTmpA.hipsZ, _slideExitTmpB.hipsZ);
    out.hipsPitch = lerp(_slideExitTmpA.hipsPitch, _slideExitTmpB.hipsPitch);
    out.hipsRoll = lerp(_slideExitTmpA.hipsRoll, _slideExitTmpB.hipsRoll);
    out.hipsYaw = lerp(_slideExitTmpA.hipsYaw, _slideExitTmpB.hipsYaw);
    out.spinePitch = lerp(_slideExitTmpA.spinePitch, _slideExitTmpB.spinePitch);
    out.spineYaw = lerp(_slideExitTmpA.spineYaw, _slideExitTmpB.spineYaw);
    out.chestPitch = lerp(_slideExitTmpA.chestPitch, _slideExitTmpB.chestPitch);
    out.chestYaw = lerp(_slideExitTmpA.chestYaw, _slideExitTmpB.chestYaw);
    out.headPitch = lerp(_slideExitTmpA.headPitch, _slideExitTmpB.headPitch);
    out.headYaw = lerp(_slideExitTmpA.headYaw, _slideExitTmpB.headYaw);
    out.leftShoulderX = lerp(_slideExitTmpA.leftShoulderX, _slideExitTmpB.leftShoulderX);
    out.leftShoulderY = lerp(_slideExitTmpA.leftShoulderY, _slideExitTmpB.leftShoulderY);
    out.leftShoulderZ = lerp(_slideExitTmpA.leftShoulderZ, _slideExitTmpB.leftShoulderZ);
    out.leftElbowX = lerp(_slideExitTmpA.leftElbowX, _slideExitTmpB.leftElbowX);
    out.rightShoulderX = lerp(_slideExitTmpA.rightShoulderX, _slideExitTmpB.rightShoulderX);
    out.rightShoulderY = lerp(_slideExitTmpA.rightShoulderY, _slideExitTmpB.rightShoulderY);
    out.rightShoulderZ = lerp(_slideExitTmpA.rightShoulderZ, _slideExitTmpB.rightShoulderZ);
    out.rightElbowX = lerp(_slideExitTmpA.rightElbowX, _slideExitTmpB.rightElbowX);
    out.leftHipX = sim.slideLeadLeft
      ? lerpLift(_slideExitTmpA.leftHipX, _slideExitTmpB.leftHipX)
      : lerp(_slideExitTmpA.leftHipX, _slideExitTmpB.leftHipX);
    out.leftHipY = lerp(_slideExitTmpA.leftHipY, _slideExitTmpB.leftHipY);
    out.leftHipZ = lerp(_slideExitTmpA.leftHipZ, _slideExitTmpB.leftHipZ);
    out.leftKneeX = sim.slideLeadLeft
      ? lerpLift(_slideExitTmpA.leftKneeX, _slideExitTmpB.leftKneeX)
      : lerp(_slideExitTmpA.leftKneeX, _slideExitTmpB.leftKneeX);
    out.leftFootX = lerp(_slideExitTmpA.leftFootX, _slideExitTmpB.leftFootX);
    out.leftFootZ = lerp(_slideExitTmpA.leftFootZ, _slideExitTmpB.leftFootZ);
    out.leftToeX = lerp(_slideExitTmpA.leftToeX, _slideExitTmpB.leftToeX);
    out.rightHipX = !sim.slideLeadLeft
      ? lerpLift(_slideExitTmpA.rightHipX, _slideExitTmpB.rightHipX)
      : lerp(_slideExitTmpA.rightHipX, _slideExitTmpB.rightHipX);
    out.rightHipY = lerp(_slideExitTmpA.rightHipY, _slideExitTmpB.rightHipY);
    out.rightHipZ = lerp(_slideExitTmpA.rightHipZ, _slideExitTmpB.rightHipZ);
    out.rightKneeX = !sim.slideLeadLeft
      ? lerpLift(_slideExitTmpA.rightKneeX, _slideExitTmpB.rightKneeX)
      : lerp(_slideExitTmpA.rightKneeX, _slideExitTmpB.rightKneeX);
    out.rightFootX = lerp(_slideExitTmpA.rightFootX, _slideExitTmpB.rightFootX);
    out.rightFootZ = lerp(_slideExitTmpA.rightFootZ, _slideExitTmpB.rightFootZ);
    out.rightToeX = lerp(_slideExitTmpA.rightToeX, _slideExitTmpB.rightToeX);
    return;
  }

  if (sim.crouchExitTimer > 0 || sim.state === 'CROUCH_EXIT') {
    const t = Math.min(
      1,
      Math.max(0, 1 - sim.crouchExitTimer / Math.max(0.01, GYM_PHYSICS.crouchExitDuration))
    );
    writeCrouchPose(1, 0, 0, t, out);
    return;
  }

  if (sim.crouching || sim.state === 'CROUCH_IDLE' || sim.state === 'CROUCH_WALK') {
    writeCrouchPose(Math.max(0.25, sim.crouchBlend), sim.crouchMoveX, sim.crouchMoveZ, null, out);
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

    // Curve locomotion biomechanics: interior lean/bank, head horizon counter-roll,
    // asymmetric leg arc/pivot with anti-cross abduction guard, and asymmetric arm counterbalance.
    if (Math.abs(sim.turnBank) > 0.002 && sim.grounded) {
      const bank = sim.turnBank; // + = LEFT turn, - = RIGHT turn
      const turnMag = Math.min(1, Math.abs(bank) / TURN_CONFIG.sprintBankMax);
      const turnSign = bank >= 0 ? 1 : -1;

      // In right-handed +Z forward rig, negative rotation.z leans +Y toward +X (LEFT)
      const hipsBank = -bank * 0.42;
      const spineBank = -bank * 0.32;
      const chestBank = -bank * 0.26;
      out.hipsRoll += hipsBank;
      out.spineRoll += spineBank;
      out.chestRoll += chestBank;
      out.hipsYaw += bank * 0.07;
      out.chestYaw += bank * 0.22;
      out.headYaw += Math.max(-0.42, Math.min(0.42, sim.turnAngle * 0.3 + bank * 0.72));
      out.headRoll = -(hipsBank + spineBank + chestBank) * 0.55;

      // Slight pelvis compression & lateral weight shift into the turn
      out.hipsY -= turnMag * 0.024;
      out.hipsX += turnSign * turnMag * 0.025;

      // Asymmetric legs: outer leg takes slightly longer/higher arc, inner leg shortens & pivots subtly
      const leftIsInside = turnSign > 0;
      const innerScale = 1 - 0.14 * turnMag;
      const outerScale = 1 + 0.16 * turnMag;
      const lScale = leftIsInside ? innerScale : outerScale;
      const rScale = leftIsInside ? outerScale : innerScale;
      out.leftHipX *= lScale;
      out.rightHipX *= rScale;
      out.leftKneeX *= leftIsInside ? 1 - 0.06 * turnMag : 1 + 0.08 * turnMag;
      out.rightKneeX *= leftIsInside ? 1 + 0.08 * turnMag : 1 - 0.06 * turnMag;

      // Subtle steering yaw into the curve + wide outward abduction so knees/feet stay cleanly separated
      out.leftHipY += Math.max(-0.1, Math.min(0.1, bank * (leftIsInside ? 0.12 : 0.06)));
      out.rightHipY += Math.max(-0.1, Math.min(0.1, bank * (leftIsInside ? 0.06 : 0.12)));
      out.leftHipZ = Math.max(
        TURN_CONFIG.minHipAbduct,
        out.leftHipZ + turnMag * (leftIsInside ? 0.075 : 0.11)
      );
      out.rightHipZ = Math.min(
        -TURN_CONFIG.minHipAbduct,
        out.rightHipZ - turnMag * (leftIsInside ? 0.11 : 0.075)
      );

      // Asymmetric arms: inner arm tucks slightly closer/shorter; outer arm swings wider as counterbalance
      if (leftIsInside) {
        out.leftShoulderX *= 1 - 0.24 * turnMag;
        out.leftElbowX -= 0.14 * turnMag;
        out.leftShoulderZ = Math.max(0.095, out.leftShoulderZ + 0.03 * turnMag);
        out.rightShoulderX *= 1 + 0.16 * turnMag;
        out.rightShoulderZ = Math.min(-0.095, out.rightShoulderZ - 0.15 * turnMag);
      } else {
        out.rightShoulderX *= 1 - 0.24 * turnMag;
        out.rightElbowX -= 0.14 * turnMag;
        out.rightShoulderZ = Math.min(-0.095, out.rightShoulderZ - 0.03 * turnMag);
        out.leftShoulderX *= 1 + 0.16 * turnMag;
        out.leftShoulderZ = Math.max(0.095, out.leftShoulderZ + 0.15 * turnMag);
      }
    }
  } else {
    // Calm relaxed anatomical IDLE with subtle chest & clavicle breathing, close arms (~0.095 rad), and soft bent elbows
    const b = Math.sin(sim.idleTime * 2.0);
    const breath01 = b * 0.5 + 0.5;
    out.hipsY = breath01 * 0.005;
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
    out.leftFootX = -0.04;
    out.rightFootX = -0.04;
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

export const STAIR_SOLE_OFFSET = 0.025; // positive sole padding above elevated stepTopY (prevents tread/nosing clipping)
export const STAIR_FLOOR_SOLE_OFFSET = 0.004; // flush grounding when resting on base Floor (stepIndex === 0)
export const CROUCH_HAND_SOLE_PADDING = 0.012; // positive padding keeping CROUCH_IDLE support hand flush above walkableSurfaces
export const STAIR_NOSING_OVERHANG = 0.015; // covers visual cap (+0.01m) and amber nosing (+0.0105m) past st.maxZ

/**
 * Computes forward look-ahead distance along the stair ascent direction (-Z)
 * so swinging/contact feet clear the vertical front edge of the next riser BEFORE crossing.
 */
export function computeStairAscentLead(vz: number, horizontalSpeed: number): number {
  if (vz >= -0.25 || horizontalSpeed <= 0.35) {
    return STAIR_NOSING_OVERHANG;
  }
  const ascentSpeed = -vz;
  return Math.min(0.20, Math.max(0.06, ascentSpeed * 0.022));
}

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
  const hit = getSurfaceHeightAt(worldX, worldZ, refY, 0, 0.52, false);
  return hit.isStair ? { topY: hit.topY, stepIndex: hit.stepIndex } : { topY: 0, stepIndex: 0 };
}

/**
 * Queries the highest stair step support plane for immediate final sole clamping,
 * accounting for visual nosing overhang and optional forward ascent lead along +Z edge (maxZ).
 */
export function queryStairClampTargetAt(
  worldX: number,
  worldZ: number,
  refY: number,
  frontLead = STAIR_NOSING_OVERHANG
): { topY: number; stepIndex: number } {
  let bestY = 0;
  let bestIndex = 0;
  for (let i = 0; i < walkableSurfaces.length; i++) {
    const s = walkableSurfaces[i];
    if (!s.isStair) continue;
    if (
      worldX >= s.minX - 0.02 &&
      worldX <= s.maxX + 0.02 &&
      worldZ >= s.minZ - 0.01 &&
      worldZ <= s.maxZ + frontLead &&
      s.topY <= refY + 0.56 &&
      s.topY > bestY
    ) {
      bestY = s.topY;
      bestIndex = s.stepIndex;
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
 * anticipates front riser edges during JOG/SPRINT ascent so feet never pierce below topY,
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

  const isAscendingFast = sim.vz < -0.25 && sim.horizontalSpeed > 0.35;
  const ascentLead = isAscendingFast ? computeStairAscentLead(sim.vz, sim.horizontalSpeed) : STAIR_NOSING_OVERHANG;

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
    // Commit upward step transitions immediately when ascending fast (eliminates 3-frame riser sink!)
    const isStepUpFast = isAscendingFast && cand.stepIndex > prevIdx;
    // Instant snap only when jumping >= 2 steps, ascending fast, or exiting far away from Floor;
    // debounce adjacent riser drops/hovers to eliminate bounce.
    const isSmallSwitch = Math.abs(cand.stepIndex - prevIdx) === 1;
    if (!isSmallSwitch || isStepUpFast || dt <= 0) {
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

  const isIdleStance =
    active &&
    sim.state === 'IDLE' &&
    sim.horizontalSpeed <= 0.12 &&
    sim.landTimer <= 0 &&
    sim.attackPhase === 'NONE';

  // Normalized locomotion cycle phase per leg (RUN_MASTER_KEYS swing window ≈ [0.50, 0.96])
  const cycleT = ((sim.gaitPhase / (Math.PI * 2)) % 1 + 1) % 1;
  const tL = cycleT;
  const tR = (cycleT + 0.5) % 1;
  const lInSwing = sim.horizontalSpeed > 0.35 && tL >= 0.48 && tL <= 0.96;
  const rInSwing = sim.horizontalSpeed > 0.35 && tR >= 0.48 && tR <= 0.96;

  const stepTopForIndex = (idx: number): number => {
    if (idx <= 0) return 0;
    const found = GYM_PROPS.stairSteps.find((s) => s.index === idx);
    return found ? found.topY : 0;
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

    const lSup = sim.leftSupport;
    const rSup = sim.rightSupport;
    const prevLIdx = lSup.stepIndex;
    const prevRIdx = rSup.stepIndex;

    // Exact raw footprints (without look-ahead) for honest trailFoot lock release
    const lRawExact = queryStairSurfaceWithHysteresis(lwx, lwz, sim.y, prevLIdx);
    const rRawExact = queryStairSurfaceWithHysteresis(rwx, rwz, sim.y, prevRIdx);

    const isFootInAnchorXZ = (wx: number, wz: number, idx: number): boolean => {
      if (idx <= 0) return false;
      const st = GYM_PROPS.stairSteps.find((s) => s.index === idx);
      if (!st) return false;
      // 0.025m margin covers visual tread overhang & amber nosing
      return (
        wx >= st.minX - 0.025 &&
        wx <= st.maxX + 0.025 &&
        wz >= st.minZ - 0.025 &&
        wz <= st.maxZ + 0.025
      );
    };

    if (overrideFootOffset) {
      // Explicit test/override offsets bypass dynamic gait lock sequencing
      lSup.stepIndex = lRawExact.stepIndex;
      lSup.stepY = lRawExact.topY;
      lSup.anchorStepIndex = lRawExact.stepIndex;
      lSup.anchorY = lRawExact.topY;
      lSup.lockedUntilRelease = false;
      lSup.candIndex = lRawExact.stepIndex;
      lSup.candTimer = 0;

      rSup.stepIndex = rRawExact.stepIndex;
      rSup.stepY = rRawExact.topY;
      rSup.anchorStepIndex = rRawExact.stepIndex;
      rSup.anchorY = rRawExact.topY;
      rSup.lockedUntilRelease = false;
      rSup.candIndex = rRawExact.stepIndex;
      rSup.candTimer = 0;
    } else if (isIdleStance) {
      // Preserve valid per-foot StepAnchor splits (e.g. 2/1, 3/2, 0/1, 1/2, 3/4) in IDLE — never equalize feet!
      // If a foot hangs out-of-bounds in XZ outside its anchor step (or beyond natural stride reach), release it
      // immediately to the real surface beneath (real gravity, no air-float).
      const canRetainSplitAnchor = (wx: number, idx: number): boolean => {
        if (idx <= 0) return false;
        const st = GYM_PROPS.stairSteps.find((s) => s.index === idx);
        if (!st) return false;
        // Strict lateral X check so stepping off the side edge ALWAYS drops to Floor (0) immediately
        if (wx < st.minX - 0.025 || wx > st.maxX + 0.025) return false;
        // Retain across the riser as long as pelvis Z can naturally stand/reach onto the tread (<= 0.24m)
        const dz =
          sim.z < st.minZ ? st.minZ - sim.z : sim.z > st.maxZ ? sim.z - st.maxZ : 0;
        return dz <= 0.24;
      };
      const isSplitPrev = prevLIdx !== prevRIdx;
      const lInBounds =
        prevLIdx > 0 &&
        (isFootInAnchorXZ(lwx, lwz, prevLIdx) ||
          (isSplitPrev && canRetainSplitAnchor(lwx, prevLIdx)));
      const rInBounds =
        prevRIdx > 0 &&
        (isFootInAnchorXZ(rwx, rwz, prevRIdx) ||
          (isSplitPrev && canRetainSplitAnchor(rwx, prevRIdx)));
      const lValid = lInBounds && Math.abs(stepTopForIndex(prevLIdx) - sim.y) <= 0.42;
      const rValid = rInBounds && Math.abs(stepTopForIndex(prevRIdx) - sim.y) <= 0.42;
      const bothNowOffStairs = lRawExact.stepIndex === 0 && rRawExact.stepIndex === 0 && sim.groundY <= 0.01;

      if (bothNowOffStairs || (!lValid && prevLIdx > 0)) {
        const nextL = bothNowOffStairs ? 0 : lRawExact.stepIndex;
        const nextLY = bothNowOffStairs ? 0 : lRawExact.topY;
        lSup.stepIndex = nextL;
        lSup.stepY = nextLY;
        lSup.anchorStepIndex = nextL;
        lSup.anchorY = nextLY;
        lSup.lockedUntilRelease = false;
      } else {
        lSup.anchorStepIndex = lSup.stepIndex;
        lSup.anchorY = lSup.stepY;
      }
      if (bothNowOffStairs || (!rValid && prevRIdx > 0)) {
        const nextR = bothNowOffStairs ? 0 : rRawExact.stepIndex;
        const nextRY = bothNowOffStairs ? 0 : rRawExact.topY;
        rSup.stepIndex = nextR;
        rSup.stepY = nextRY;
        rSup.anchorStepIndex = nextR;
        rSup.anchorY = nextRY;
        rSup.lockedUntilRelease = false;
      } else {
        rSup.anchorStepIndex = rSup.stepIndex;
        rSup.anchorY = rSup.stepY;
      }
      lSup.candIndex = lSup.stepIndex;
      lSup.candTimer = 0;
      rSup.candIndex = rSup.stepIndex;
      rSup.candTimer = 0;

      // Initialize when feet arrive cleanly onto a step from uninitialized flat ground
      if (prevLIdx === 0 && prevRIdx === 0 && (lRawExact.stepIndex > 0 || rRawExact.stepIndex > 0)) {
        lSup.stepIndex = lRawExact.stepIndex;
        lSup.stepY = lRawExact.topY;
        lSup.anchorStepIndex = lRawExact.stepIndex;
        lSup.anchorY = lRawExact.topY;
        rSup.stepIndex = rRawExact.stepIndex;
        rSup.stepY = rRawExact.topY;
        rSup.anchorStepIndex = rRawExact.stepIndex;
        rSup.anchorY = rRawExact.topY;
      }
    } else {
      // Determine single active forward/swinging foot cleanly (never both when level!)
      const sinY = Math.sin(sim.yaw);
      const cosY = Math.cos(sim.yaw);
      const lProj = (lwx - sim.x) * sinY + (lwz - sim.z) * cosY;
      const rProj = (rwx - sim.x) * sinY + (rwz - sim.z) * cosY;
      const leftLeads =
        lInSwing !== rInSwing ? lInSwing : Math.abs(lProj - rProj) > 0.01 ? lProj > rProj : true;

      // Decide candidate surface independently per leg:
      // - Locked trailFoot uses ONLY its exact footprint (NO ascent look-ahead!).
      // - Only the single unlocked leader/swinging foot gets front-edge look-ahead during ascent.
      let lCand = lRawExact;
      let rCand = rRawExact;
      if (isAscendingFast) {
        if (!lSup.lockedUntilRelease && leftLeads && prevLIdx <= prevRIdx) {
          const lLead = queryStairClampTargetAt(lwx, lwz, sim.y, ascentLead);
          if (lLead.topY > lCand.topY) lCand = lLead;
        } else if (!rSup.lockedUntilRelease && !leftLeads && prevRIdx <= prevLIdx) {
          const rLead = queryStairClampTargetAt(rwx, rwz, sim.y, ascentLead);
          if (rLead.topY > rCand.topY) rCand = rLead;
        }
      }

      // Cap leader to at most 1 step ahead/behind trailFoot so feet strictly alternate (0/1 -> 1/1 -> 2/1, never 0/2!)
      const capStepDelta = (
        cand: { stepIndex: number; topY: number },
        prevSelf: number,
        otherLocked: boolean,
        prevOther: number
      ): { stepIndex: number; topY: number } => {
        if (cand.stepIndex > prevSelf) {
          const maxAllowed = otherLocked ? prevOther + 1 : prevOther + 1;
          if (cand.stepIndex > maxAllowed) {
            return { stepIndex: maxAllowed, topY: stepTopForIndex(maxAllowed) };
          }
        } else if (cand.stepIndex < prevSelf) {
          const minAllowed = Math.max(0, prevOther - 1);
          if (cand.stepIndex < minAllowed) {
            return { stepIndex: minAllowed, topY: stepTopForIndex(minAllowed) };
          }
        }
        return cand;
      };
      lCand = capStepDelta(lCand, prevLIdx, rSup.lockedUntilRelease, prevRIdx);
      rCand = capStepDelta(rCand, prevRIdx, lSup.lockedUntilRelease, prevLIdx);

      // Release condition for trailing foot:
      // stays anchored on k - 1 (or Floor) until its OWN swing cycle crosses the riser edge
      // (or anti-stretch failsafe if the root jumps >= 2 risers past it).
      const checkRelease = (
        sup: FootStairSupport,
        exactCand: { stepIndex: number; topY: number },
        inSwing: boolean,
        otherIdx: number
      ): boolean => {
        if (!sup.lockedUntilRelease) return true;
        const stepDiffUp = exactCand.stepIndex - sup.stepIndex;
        const stepDiffDown = sup.stepIndex - exactCand.stepIndex;
        if (stepDiffUp >= 2 || stepDiffDown >= 2) {
          sup.lockedUntilRelease = false;
          return true;
        }
        // Release when trail foot's OWN gait cycle swings across the edge toward the leader's step
        if (inSwing && exactCand.stepIndex !== sup.stepIndex) {
          sup.lockedUntilRelease = false;
          return true;
        }
        // Catch-up release when moving slowly and already sitting clearly over the next step
        if (
          !inSwing &&
          exactCand.stepIndex === otherIdx &&
          Math.abs(exactCand.stepIndex - sup.stepIndex) === 1 &&
          sim.horizontalSpeed <= 0.35
        ) {
          sup.lockedUntilRelease = false;
          return true;
        }
        return false;
      };

      const lCanMove = checkRelease(lSup, lRawExact, lInSwing, prevRIdx);
      const rCanMove = checkRelease(rSup, rRawExact, rInSwing, prevLIdx);

      const lCommit = lCanMove
        ? commitWithDebounce(lCand, prevLIdx, lSup.candIndex, lSup.candTimer)
        : { stepIndex: prevLIdx, topY: stepTopForIndex(prevLIdx), candIdx: prevLIdx, candTimer: 0 };
      const rCommit = rCanMove
        ? commitWithDebounce(rCand, prevRIdx, rSup.candIndex, rSup.candTimer)
        : { stepIndex: prevRIdx, topY: stepTopForIndex(prevRIdx), candIdx: prevRIdx, candTimer: 0 };

      const lSteppedUp = lCommit.stepIndex > prevLIdx;
      const rSteppedUp = rCommit.stepIndex > prevRIdx;
      const lSteppedDown = lCommit.stepIndex < prevLIdx;
      const rSteppedDown = rCommit.stepIndex < prevRIdx;

      if (lSteppedUp && rSteppedUp) {
        // STRICT ALTERNATION: forbid both feet from stepping up to k on the exact same frame!
        if (leftLeads) {
          lSup.stepIndex = Math.min(lCommit.stepIndex, prevRIdx + 1);
          lSup.stepY = stepTopForIndex(lSup.stepIndex);
          lSup.lockedUntilRelease = false;
          lSup.candIndex = lSup.stepIndex;
          lSup.candTimer = 0;
          rSup.stepIndex = prevRIdx;
          rSup.stepY = stepTopForIndex(prevRIdx);
          rSup.lockedUntilRelease = true;
          rSup.candIndex = prevRIdx;
          rSup.candTimer = 0;
        } else {
          rSup.stepIndex = Math.min(rCommit.stepIndex, prevLIdx + 1);
          rSup.stepY = stepTopForIndex(rSup.stepIndex);
          rSup.lockedUntilRelease = false;
          rSup.candIndex = rSup.stepIndex;
          rSup.candTimer = 0;
          lSup.stepIndex = prevLIdx;
          lSup.stepY = stepTopForIndex(prevLIdx);
          lSup.lockedUntilRelease = true;
          lSup.candIndex = prevLIdx;
          lSup.candTimer = 0;
        }
      } else if (lSteppedDown && rSteppedDown) {
        // Symmetric alternation descending stairs
        if (leftLeads) {
          lSup.stepIndex = Math.max(lCommit.stepIndex, Math.max(0, prevRIdx - 1));
          lSup.stepY = stepTopForIndex(lSup.stepIndex);
          lSup.lockedUntilRelease = false;
          lSup.candIndex = lSup.stepIndex;
          lSup.candTimer = 0;
          rSup.stepIndex = prevRIdx;
          rSup.stepY = stepTopForIndex(prevRIdx);
          rSup.lockedUntilRelease = true;
          rSup.candIndex = prevRIdx;
          rSup.candTimer = 0;
        } else {
          rSup.stepIndex = Math.max(rCommit.stepIndex, Math.max(0, prevLIdx - 1));
          rSup.stepY = stepTopForIndex(rSup.stepIndex);
          rSup.lockedUntilRelease = false;
          rSup.candIndex = rSup.stepIndex;
          rSup.candTimer = 0;
          lSup.stepIndex = prevLIdx;
          lSup.stepY = stepTopForIndex(prevLIdx);
          lSup.lockedUntilRelease = true;
          lSup.candIndex = prevLIdx;
          lSup.candTimer = 0;
        }
      } else {
        // Independent single-foot commit with strict |L - R| <= 1 guard
        let nextL = lCommit.stepIndex;
        let nextR = rCommit.stepIndex;
        if (nextL > nextR + 1) nextL = nextR + 1;
        if (nextR > nextL + 1) nextR = nextL + 1;

        lSup.stepIndex = nextL;
        lSup.stepY = stepTopForIndex(nextL);
        lSup.candIndex = nextL === lCommit.stepIndex ? lCommit.candIdx : nextL;
        lSup.candTimer = nextL === lCommit.stepIndex ? lCommit.candTimer : 0;

        rSup.stepIndex = nextR;
        rSup.stepY = stepTopForIndex(nextR);
        rSup.candIndex = nextR === rCommit.stepIndex ? rCommit.candIdx : nextR;
        rSup.candTimer = nextR === rCommit.stepIndex ? rCommit.candTimer : 0;

        // Lock trailing foot on its previous step (k - 1 or Floor) whenever leader steps ahead/down
        if (lSup.stepIndex > rSup.stepIndex && lSteppedUp) {
          lSup.lockedUntilRelease = false;
          rSup.lockedUntilRelease = true;
        } else if (rSup.stepIndex > lSup.stepIndex && rSteppedUp) {
          rSup.lockedUntilRelease = false;
          lSup.lockedUntilRelease = true;
        } else if (lSup.stepIndex < rSup.stepIndex && lSteppedDown) {
          lSup.lockedUntilRelease = false;
          rSup.lockedUntilRelease = true;
        } else if (rSup.stepIndex < lSup.stepIndex && rSteppedDown) {
          rSup.lockedUntilRelease = false;
          lSup.lockedUntilRelease = true;
        } else if (lSup.stepIndex === rSup.stepIndex) {
          // Both caught up cleanly after trail leg swung onto the step
          lSup.lockedUntilRelease = false;
          rSup.lockedUntilRelease = false;
        }
      }
    }

    lSup.anchorStepIndex = lSup.stepIndex;
    lSup.anchorY = lSup.stepY;
    rSup.anchorStepIndex = rSup.stepIndex;
    rSup.anchorY = rSup.stepY;

    targetLeftY = lSup.anchorY;
    targetLeftIdx = lSup.anchorStepIndex;
    sim.leftStepCandIndex = lSup.candIndex;
    sim.leftStepCandTimer = lSup.candTimer;

    targetRightY = rSup.anchorY;
    targetRightIdx = rSup.anchorStepIndex;
    sim.rightStepCandIndex = rSup.candIndex;
    sim.rightStepCandTimer = rSup.candTimer;
  } else {
    sim.leftSupport.stepIndex = 0;
    sim.leftSupport.stepY = 0;
    sim.leftSupport.anchorStepIndex = 0;
    sim.leftSupport.anchorY = 0;
    sim.leftSupport.lockedUntilRelease = false;
    sim.leftSupport.candIndex = 0;
    sim.leftSupport.candTimer = 0;
    sim.rightSupport.stepIndex = 0;
    sim.rightSupport.stepY = 0;
    sim.rightSupport.anchorStepIndex = 0;
    sim.rightSupport.anchorY = 0;
    sim.rightSupport.lockedUntilRelease = false;
    sim.rightSupport.candIndex = 0;
    sim.rightSupport.candTimer = 0;
    sim.leftStepCandIndex = 0;
    sim.leftStepCandTimer = 0;
    sim.rightStepCandIndex = 0;
    sim.rightStepCandTimer = 0;
    sim.leftFootCompY = 0;
    sim.rightFootCompY = 0;
    sim.stairPelvisShiftY = 0;
    sim.stairVisualY = sim.y;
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

  // Keep SLIDE / SLIDE_EXIT / FALL_DEATH / DEAD / LAND_HEAVY_DAMAGE / LAND_ABSORB poses intact
  // (post-render clampRigFeetToStairs handles surface height safely)
  if (
    sim.dead ||
    sim.state === 'FALL_DEATH' ||
    sim.state === 'DEAD' ||
    sim.state === 'LAND_HEAVY_DAMAGE' ||
    sim.staggerTimer > 0 ||
    sim.state === 'LAND_ABSORB' ||
    sim.hardLandTimer > 0 ||
    sim.state === 'SLIDE' ||
    sim.slideTimer > 0 ||
    sim.state === 'SLIDE_EXIT' ||
    sim.slideExitTimer > 0
  ) {
    sim.stairPelvisShiftY = 0;
    return;
  }

  // Keep flat-ground CROUCH_IDLE / CROUCH_WALK / CROUCH_EXIT low and wide without residual moving-stair pelvis shift
  if (
    (sim.crouching || sim.crouchExitTimer > 0 || sim.state === 'CROUCH_IDLE' || sim.state === 'CROUCH_WALK' || sim.state === 'CROUCH_EXIT') &&
    targetLeftIdx === 0 &&
    targetRightIdx === 0
  ) {
    sim.leftFootCompY = 0;
    sim.rightFootCompY = 0;
    sim.stairPelvisShiftY = 0;
    return;
  }

  // === SURGICAL IDLE CUT: zero every residual stair flexion / crouch / effort accumulator ===
  if (isIdleStance) {
    sim.stairEffortPhase = 0;
    sim.stairEffortPitch = 0;
    sim.stairEffortRoll = 0;
    sim.leftFootCompY = 0;
    sim.rightFootCompY = 0;

    const onAnyStep = targetLeftIdx > 0 || targetRightIdx > 0;
    if (!onAnyStep) {
      // Base Floor (0/0): release pelvis shift cleanly to 0 immediately on exit so hips never float!
      sim.stairPelvisShiftY = 0;
      return;
    }

    // Elevated step(s) in IDLE:
    // - Level steps (1/1 .. 6/6): sit FLUSH (+STAIR_FLOOR_SOLE_OFFSET = 0.004m) with straight knees and ZERO float!
    // - Uneven split (e.g. 2/1, 3/2, 0/1, 3/4): keep BOTH feet horizontally inside their own StepAnchor tread across the riser
    //   so the lower trailing foot never snaps forward across the riser on the next frame (which collapsed 3/4 -> 4/4!).
    //   Anchor hips.y to the LOWER foot's anchorY + 0.004m (compensating tiny diagonal leg shortening so lower leg stays flush),
    //   and solve two-bone IK on the UPPER leg onto its higher anchorY — preserving a real visible vertical step!
    const lPad = STAIR_FLOOR_SOLE_OFFSET;
    const rPad = STAIR_FLOOR_SOLE_OFFSET;
    const lowerAnchorY = Math.min(targetLeftY, targetRightY);
    const isSplit = targetLeftIdx !== targetRightIdx;

    let lowerReachZ = 0;
    let upperReachZ = 0.11;
    const upperIsLeft = targetLeftY > targetRightY + 0.01;
    const rightIsUpper = targetRightY > targetLeftY + 0.01;
    if (isSplit && (upperIsLeft || rightIsUpper)) {
      const upperIdx = upperIsLeft ? targetLeftIdx : targetRightIdx;
      const lowerIdx = upperIsLeft ? targetRightIdx : targetLeftIdx;
      const upperStep = GYM_PROPS.stairSteps.find((s) => s.index === upperIdx);
      const lowerStep = lowerIdx > 0 ? GYM_PROPS.stairSteps.find((s) => s.index === lowerIdx) : undefined;
      const cosY = Math.cos(sim.yaw);
      if (upperStep && Math.abs(cosY) > 0.35) {
        // Check whether character is laterally facing the stair riser (not standing beside the side edge)
        const alignedWithStairWidth =
          sim.x >= upperStep.minX + 0.04 && sim.x <= upperStep.maxX - 0.04;
        // Stairs ascend toward -Z: riser facing downhill (+Z) is upperStep.maxZ
        const riserZ = upperStep.maxZ;
        if (alignedWithStairWidth || lowerIdx > 0) {
          // Uphill (cosY < 0): toes extend 0.165m toward riser, so keep ankle >= 0.21m back for full shoe visibility.
          const riserClearance = cosY < 0 ? 0.21 : 0.11;
          const lowerWorldTargetZ = lowerStep
            ? Math.min(lowerStep.maxZ - 0.06, Math.max(lowerStep.minZ + 0.06, riserZ + riserClearance))
            : riserZ + riserClearance;
          lowerReachZ = Math.max(-0.26, Math.min(0.26, (lowerWorldTargetZ - sim.z) * cosY));
        } else {
          // Side-edge split (e.g. 0/1 beside step 1): lower foot drops straight down to Floor!
          lowerReachZ = 0;
        }
        const upperWorldTargetZ = Math.min(
          upperStep.maxZ - 0.09,
          Math.max(upperStep.minZ + 0.07, riserZ - 0.14)
        );
        upperReachZ = Math.max(-0.24, Math.min(0.24, (upperWorldTargetZ - sim.z) * cosY));
      }
    }

    // Account for exact vertical shortening when the lower straight leg angles slightly back/forward onto its tread
    const straightLen = WALK_THIGH_LEN + WALK_SHIN_LEN;
    const lowerTheta =
      isSplit && Math.abs(lowerReachZ) > 0.01
        ? Math.asin(Math.max(-0.32, Math.min(0.32, -lowerReachZ / straightLen)))
        : 0;
    const diagDrop = straightLen * (1 - Math.cos(lowerTheta));
    const supportTopY = lowerAnchorY + STAIR_FLOOR_SOLE_OFFSET - diagDrop;
    const targetPelvisShift = Math.max(-0.36, Math.min(0.36, supportTopY - refRootY));

    sim.stairPelvisShiftY = damp(sim.stairPelvisShiftY, targetPelvisShift, 18, dt);
    if (Math.abs(sim.stairPelvisShiftY - targetPelvisShift) < 0.001) {
      sim.stairPelvisShiftY = targetPelvisShift;
    }

    pose.hipsY += sim.stairPelvisShiftY;

    // Level baseline: both legs extended naturally with flat horizontal soles
    pose.leftHipX = -pose.hipsPitch;
    pose.leftKneeX = 0.04;
    pose.leftFootX = -0.04;
    pose.rightHipX = -pose.hipsPitch;
    pose.rightKneeX = 0.04;
    pose.rightFootX = -0.04;

    // Split step (L !== R): place lower supporting leg straight & flush on its lower tread,
    // and flex ONLY the upper leg onto its higher anchorY via two-bone IK
    if (isSplit) {
      const hipPivotRelY = 0.92 + pose.hipsY;
      const setLowerStraightLeg = (isLeft: boolean): void => {
        if (Math.abs(lowerTheta) <= 0.005) return;
        const a1 = lowerTheta - 0.02;
        const knee = 0.04;
        const foot = -(a1 + knee);
        if (isLeft) {
          pose.leftHipX = a1 - pose.hipsPitch;
          pose.leftKneeX = knee;
          pose.leftFootX = foot;
        } else {
          pose.rightHipX = a1 - pose.hipsPitch;
          pose.rightKneeX = knee;
          pose.rightFootX = foot;
        }
      };

      const solveIdleUpperLeg = (
        isLeft: boolean,
        targetTopY: number,
        pad: number,
        reachZ: number
      ): void => {
        const minSoleY = targetTopY + pad;
        let tgtY = targetTopY - refRootY + WALK_FOOT_SOLE_Y + pad - hipPivotRelY;
        let ik = solveTwoBoneLegIK(reachZ, tgtY, 0);
        for (let pass = 0; pass < 2; pass++) {
          const soleY = computeStairFootSoleWorldY(
            refRootY,
            pose.hipsY,
            pose.hipsPitch,
            ik.hipX - pose.hipsPitch,
            ik.kneeX,
            ik.footX
          );
          if (soleY < minSoleY) {
            tgtY += minSoleY - soleY + 0.001;
            ik = solveTwoBoneLegIK(reachZ, tgtY, 0);
          }
        }
        if (isLeft) {
          pose.leftHipX = ik.hipX - pose.hipsPitch;
          pose.leftKneeX = ik.kneeX;
          pose.leftFootX = ik.footX;
        } else {
          pose.rightHipX = ik.hipX - pose.hipsPitch;
          pose.rightKneeX = ik.kneeX;
          pose.rightFootX = ik.footX;
        }
      };

      if (upperIsLeft) {
        setLowerStraightLeg(false);
        solveIdleUpperLeg(true, targetLeftY, lPad, upperReachZ);
      } else if (rightIsUpper) {
        setLowerStraightLeg(true);
        solveIdleUpperLeg(false, targetRightY, rPad, upperReachZ);
      }
    }
    return;
  }

  const rawLeftComp = active ? Math.max(-0.36, Math.min(0.36, targetLeftY - refRootY)) : 0;
  const rawRightComp = active ? Math.max(-0.36, Math.min(0.36, targetRightY - refRootY)) : 0;
  const heightDiff = Math.abs(rawLeftComp - rawRightComp);
  const minStepComp = Math.min(rawLeftComp, rawRightComp);
  const rawPelvisShift = !active
    ? 0
    : Math.abs(rawLeftComp) > 0.004 || Math.abs(rawRightComp) > 0.004
      ? Math.min(0, minStepComp) - (heightDiff > 0.04 ? 0.036 : 0)
      : 0;

  // Smooth, stable non-bouncing damp rates (no sin(), no oscillation!)
  sim.leftFootCompY = damp(sim.leftFootCompY, rawLeftComp, 22, dt);
  sim.rightFootCompY = damp(sim.rightFootCompY, rawRightComp, 22, dt);
  sim.stairPelvisShiftY = damp(sim.stairPelvisShiftY, rawPelvisShift, 16, dt);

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
  const lReachZ = -(WALK_THIGH_LEN * Math.sin(lA1) + WALK_SHIN_LEN * Math.sin(lA2));
  const rReachZ = -(WALK_THIGH_LEN * Math.sin(rA1) + WALK_SHIN_LEN * Math.sin(rA2));

  // Read how high the JOG/SPRINT cycle naturally wants each swinging foot above the floor.
  // Locked trailing foot stays planted/supported on its own lower step (k - 1 or Floor) with zero extra lift!
  const lBaseSoleY = sim.leftSupport.lockedUntilRelease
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
  const rBaseSoleY = sim.rightSupport.lockedUntilRelease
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
  const moveLiftScale = sim.horizontalSpeed > 0.35 ? 0.55 : 0;
  const lSwingLift = sim.leftSupport.lockedUntilRelease ? 0 : Math.min(0.11, lBaseSoleY * moveLiftScale);
  const rSwingLift = sim.rightSupport.lockedUntilRelease ? 0 : Math.min(0.11, rBaseSoleY * moveLiftScale);

  // Differentiated knee/ankle response during motion
  const lStepDeltaY = targetLeftY - (refRootY + pose.hipsY);
  const rStepDeltaY = targetRightY - (refRootY + pose.hipsY);
  const relSplit = Math.max(-0.26, Math.min(0.26, sim.leftFootCompY - sim.rightFootCompY));

  const movingAnkleGain = sim.horizontalSpeed > 0.25 ? 1 : 0.45;
  // Upper step (higher delta) slightly dorsiflexes ankle; lower step adds subtle push-off plantarflexion
  const lStepAnkle = Math.max(-0.14, Math.min(0.14, -relSplit * 0.42 + (lStepDeltaY > 0.08 ? -0.05 : 0.03)));
  const rStepAnkle = Math.max(-0.14, Math.min(0.14, relSplit * 0.42 + (rStepDeltaY > 0.08 ? -0.05 : 0.03)));

  const lBaseWorldFoot =
    Math.max(-0.22, Math.min(0.22, lA2 + pose.leftFootX)) * (sim.horizontalSpeed > 0.25 ? 1 : 0);
  const rBaseWorldFoot =
    Math.max(-0.22, Math.min(0.22, rA2 + pose.rightFootX)) * (sim.horizontalSpeed > 0.25 ? 1 : 0);
  const lWorldFoot = Math.max(-0.28, Math.min(0.28, lBaseWorldFoot + lStepAnkle * movingAnkleGain));
  const rWorldFoot = Math.max(-0.28, Math.min(0.28, rBaseWorldFoot + rStepAnkle * movingAnkleGain));

  // Apply positive solePadding (0.025m) ONLY on each foot's OWN elevated step (Floor stays flush)
  const lSolePad = targetLeftIdx > 0 ? STAIR_SOLE_OFFSET : STAIR_FLOOR_SOLE_OFFSET;
  const rSolePad = targetRightIdx > 0 ? STAIR_SOLE_OFFSET : STAIR_FLOOR_SOLE_OFFSET;
  let lTargetY = sim.leftFootCompY + lSwingLift + WALK_FOOT_SOLE_Y + lSolePad - hipPivotRelY;
  let rTargetY = sim.rightFootCompY + rSwingLift + WALK_FOOT_SOLE_Y + rSolePad - hipPivotRelY;

  let ikL = solveTwoBoneLegIK(lReachZ, lTargetY, lWorldFoot);
  let ikR = solveTwoBoneLegIK(rReachZ, rTargetY, rWorldFoot);

  pose.leftHipX = ikL.hipX - pose.hipsPitch;
  pose.leftKneeX = ikL.kneeX;
  pose.leftFootX = ikL.footX;

  pose.rightHipX = ikR.hipX - pose.hipsPitch;
  pose.rightKneeX = ikR.kneeX;
  pose.rightFootX = ikR.footX;

  // Strict analytical sole clamp: ensure neither sole can ever sit below stepTopY + solePadding
  if (active) {
    const lMinFloor = targetLeftY + lSolePad;
    const rMinFloor = targetRightY + rSolePad;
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
        ikL = solveTwoBoneLegIK(lReachZ, lTargetY, lWorldFoot * 0.65);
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
        ikR = solveTwoBoneLegIK(rReachZ, rTargetY, rWorldFoot * 0.65);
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
  onStairs = false,
  fastSlide = false,
  crispStrafe = false,
  fastDeath = false
): void {
  const bodyRate = fastDeath ? 24 : fastSlide ? 26 : crispJump ? 24 : 15;
  const legRate = fastDeath ? 24 : fastSlide ? 28 : crispStrafe ? 34 : crispJump ? 24 : onStairs ? 24 : isPunching ? 30 : bodyRate;
  const punchRate = 30;
  const guardRate = 26;
  const lRate = isPunching ? (isRightPunch ? guardRate : punchRate) : bodyRate;
  const rRate = isPunching ? (isRightPunch ? punchRate : guardRate) : bodyRate;
  const twistRate = isPunching ? punchRate : bodyRate;

  const stancePelvisRate = lockedStanceFoot !== null || crispStrafe ? 28 : fastSlide || fastDeath ? 26 : 18;
  const spineLagRate = isPunching ? punchRate : fastDeath ? 22 : fastSlide ? 22 : 12.5;
  const chestLagRate = isPunching ? punchRate : fastDeath ? 20 : fastSlide ? 18 : 9.5;
  const headLagRate = isPunching ? punchRate : fastDeath ? 16 : fastSlide ? 15 : 7.5;
  current.hipsX = damp(current.hipsX, target.hipsX, stancePelvisRate, dt);
  // Elastic crisp vertical response on hipsY (never sluggish mush, zero 1-frame micro-jump)
  const hipsYRate = lockedStanceFoot !== null ? 24 : fastSlide || fastDeath ? 26 : onStairs ? 22 : 19;
  current.hipsY = damp(current.hipsY, target.hipsY, hipsYRate, dt);
  current.hipsZ = damp(current.hipsZ, target.hipsZ, stancePelvisRate, dt);
  current.hipsPitch = damp(current.hipsPitch, target.hipsPitch, stancePelvisRate, dt);
  current.hipsRoll = damp(current.hipsRoll, target.hipsRoll, stancePelvisRate, dt);
  // Prevent ±360° backward unwind after full-body spinning kicks (KICK_SPIN_L / KICK_SPIN_R)
  if (Math.abs(target.hipsYaw) < 0.85 && Math.abs(current.hipsYaw) > Math.PI) {
    current.hipsYaw = Math.atan2(Math.sin(current.hipsYaw), Math.cos(current.hipsYaw));
  }
  current.hipsYaw = damp(current.hipsYaw, target.hipsYaw, lockedStanceFoot !== null || fastSlide || fastDeath ? stancePelvisRate : (isPunching ? punchRate : 18), dt);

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
  current.headRoll = damp(current.headRoll, target.headRoll, headLagRate, dt);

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
    current.leftHipY = target.leftHipY;
    current.leftHipZ = target.leftHipZ;
    current.leftKneeX = target.leftKneeX;
    current.leftFootX = target.leftFootX;
    current.leftFootZ = target.leftFootZ;
    current.leftToeX = target.leftToeX;
  } else {
    current.leftHipX = damp(current.leftHipX, target.leftHipX, legRate, dt);
    current.leftHipY = damp(current.leftHipY, target.leftHipY, legRate, dt);
    current.leftHipZ = damp(current.leftHipZ, target.leftHipZ, legRate, dt);
    current.leftKneeX = damp(current.leftKneeX, target.leftKneeX, legRate, dt);
    current.leftFootX = damp(current.leftFootX, target.leftFootX, legRate, dt);
    current.leftFootZ = damp(current.leftFootZ, target.leftFootZ, legRate, dt);
    current.leftToeX = damp(current.leftToeX, target.leftToeX, legRate, dt);
  }

  if (lockedStanceFoot === 'RIGHT') {
    current.rightHipX = target.rightHipX;
    current.rightHipY = target.rightHipY;
    current.rightHipZ = target.rightHipZ;
    current.rightKneeX = target.rightKneeX;
    current.rightFootX = target.rightFootX;
    current.rightFootZ = target.rightFootZ;
    current.rightToeX = target.rightToeX;
  } else {
    current.rightHipX = damp(current.rightHipX, target.rightHipX, legRate, dt);
    current.rightHipY = damp(current.rightHipY, target.rightHipY, legRate, dt);
    current.rightHipZ = damp(current.rightHipZ, target.rightHipZ, legRate, dt);
    current.rightKneeX = damp(current.rightKneeX, target.rightKneeX, legRate, dt);
    current.rightFootX = damp(current.rightFootX, target.rightFootX, legRate, dt);
    current.rightFootZ = damp(current.rightFootZ, target.rightFootZ, legRate, dt);
    current.rightToeX = damp(current.rightToeX, target.rightToeX, legRate, dt);
  }
}

/**
 * Applies melee combat damage (e.g. from an NPC counterattack) to the player character,
 * reusing the exact FALL_DEATH prone collapse transition when HP reaches 0.
 */
export function applyPlayerCombatDamage(
  sim: GymCharacterState,
  damage: number
): { killed: boolean; damage: number } {
  if (sim.dead || damage <= 0) {
    return { killed: false, damage: 0 };
  }
  const applied = Math.max(1, Math.round(damage));
  sim.hp = Math.max(0, sim.hp - applied);

  if (sim.hp <= 0) {
    sim.hp = 0;
    sim.fallDeathEvent = true;
    sim.dead = true;
    sim.landSeverity = 'DEAD';
    sim.landSeverityValue = 1;
    sim.landActionLocked = true;
    sim.deathTimer = 0.72;
    sim.deathSide = Math.sin(sim.yaw) >= 0 ? 1 : -1;
    sim.vx = 0;
    sim.vz = 0;
    sim.horizontalSpeed = 0;
    sim.speedNorm = 0;
    sim.punchTimer = 0;
    sim.punchQueued = false;
    sim.kickQueuedMove = null;
    sim.attackPhase = 'NONE';
    sim.slideTimer = 0;
    sim.slideExitTimer = 0;
    sim.crouching = false;
    sim.crouchExitTimer = 0;
    sim.hardLandTimer = 0;
    sim.staggerTimer = 0;
    sim.landTimer = 0;
    sim.jumpLandDuration = 0;
    sim.jumpPhase = 'none';
    sim.activeObstacleId = null;
    sim.colliderHeight = 0.36;
    sim.lastLandStrength = 1;
    sim.landEvent = 1;
    sim.state = 'FALL_DEATH';
    return { killed: true, damage: applied };
  }

  return { killed: false, damage: applied };
}

