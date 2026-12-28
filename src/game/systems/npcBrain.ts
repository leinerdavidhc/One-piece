import { GYM_PROPS, damp, getSurfaceHeightAt, type GymPose } from './gymKinematics';
import {
  BAG_TRAIN_STATION,
  FARMER_CHAT_LINES,
  FARM_WORK_STATIONS,
  FRESH_AIR_SPOTS,
  GENERAL_CHAT_LINES,
  GUARD_PATROL_STATIONS,
  INSPECT_POIS,
  NPC_ROUTINE_TIMING,
  OBSERVE_AREA_STATIONS,
  QUEST_GIVER_ANCHOR,
  MARINE_RECRUITER_ANCHOR,
  applyFarmerWorkToBed,
  chooseNextRoutinePhase,
  createDefaultNeeds,
  stepNpcNeeds,
  type FarmZoneState,
  type NpcNeeds,
  type NpcRole,
  type NpcRoutinePhase,
} from './npcSchedules';

export type { NpcNeeds, NpcRole, NpcRoutinePhase, FarmZoneState };

export type NpcAiState =
  | 'IDLE'
  | 'GREET'
  | 'TALK'
  | 'ROAM'
  | 'GO_TO_BENCH'
  | 'SIT_DOWN'
  | 'SITTING'
  | 'STAND_UP'
  | 'SOCIALIZE'
  | 'NPC_CHAT'
  | 'WORK_TEND'
  | 'WORK_HARVEST'
  | 'TAKE_BREATHER'
  | 'INSPECT_POI'
  | 'TRAIN_BAG'
  | 'OBSERVE_AREA'
  | 'WARN'
  | 'WATCH_REACT'
  | 'FIGHT'
  | 'FLEE'
  | 'CORNERED'
  | 'KNOCKED_OUT';

export type NpcBehaviorMode = 'AUTO' | 'HUIDA' | 'PELEA';

export type NpcCombatStance = 'NONE' | 'FIGHT' | 'FLEE';

export type NpcCombatPhase =
  | 'NONE'
  | 'FIGHT_APPROACH'
  | 'TELEGRAPH'
  | 'NPC_ATTACK'
  | 'COOLDOWN';

export interface NpcAttackHitEvent {
  damage: number;
  type: 'PUNCH' | 'KICK';
}

export interface NpcBagHitEvent {
  power: number;
  type: 'PUNCH' | 'KICK';
  x: number;
  z: number;
}

export type NpcWorldEventSeverity = 'HIT' | 'KILL';

export type NpcWitnessReaction = 'FIGHT' | 'FLEE' | 'WATCH_REACT' | 'IGNORE';

export interface WitnessReactionWeights {
  fight: number;
  flee: number;
  watch: number;
  ignore: number;
}

export interface NpcWitnessEvent {
  type: 'WITNESS_ASSAULT' | 'WITNESS_KILL';
  perpetrator: 'PLAYER';
  victimId: string;
  victimName: string;
  position: { x: number; z: number };
  severity: NpcWorldEventSeverity;
  timestamp: number;
}

export interface NpcPersonality {
  /** 0..1 — higher means more likely to stand ground / WARN instead of FLEE */
  bravery: number;
  /** 0..1 — higher means slower anger buildup and more forgiving space warnings */
  patience: number;
  /** 0..1 — higher means stronger anger response when struck or crowded */
  pride: number;
}

export interface NpcEmotions {
  /** 0..100 */
  fear: number;
  /** 0..100 */
  anger: number;
  /** 0..100 */
  trust: number;
}

export interface NpcMemory {
  hitsTaken: number;
  hasBeenAttacked: boolean;
  lastAttackType: 'PUNCH' | 'KICK' | null;
  grudgeLevel: number; // 0..100 persisted lightweight resentment
  lastHitAt: number;
  lastSpokenAt: number;
  lastWarnAt: number;
  lastCrouchCommentAt: number;
  playerWasCrouching: boolean;
  lastGreetingAt: number;
  greetedOnce: boolean;
}

export interface NpcState {
  id: string;
  name: string;
  role: NpcRole;
  needs: NpcNeeds;
  routinePhase: NpcRoutinePhase;
  activeStationId: string | null;
  workBedIndex: number | null;
  routineCycle: number;
  personality: NpcPersonality;
  emotions: NpcEmotions;
  hp: number;
  maxHp: number;
  aiState: NpcAiState;
  memory: NpcMemory;

  // Spatial kinematics
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx: number;
  vy: number;
  vz: number;
  speed: number;
  radius: number;
  grounded: boolean;
  jumping: boolean;
  jumpCooldown: number;
  jumpStartY: number;

  // Navigation / stuck recovery
  stuckTimer: number;
  progressCheckTimer: number;
  lastProgressX: number;
  lastProgressZ: number;
  stuckRetries: number;
  collisionStreak: number;
  flankWaypointX: number | null;
  flankWaypointZ: number | null;
  flankTimer: number;
  escapeDirX: number;
  escapeDirZ: number;
  escapeDirTimer: number;
  steerSideLock: -1 | 0 | 1;
  steerSideLockTimer: number;
  spinTimer: number;
  spinYawAccum: number;
  spinRefX: number;
  spinRefZ: number;
  spinPauseTimer: number;
  corneredRetryTimer: number;

  // Pursuit persistence & calm delay
  isBeingPursued: boolean;
  calmTimer: number;
  lastDistanceToPlayer: number;

  // Combat counterattack FSM (FIGHT) & conflict-scoped stance commitment
  behaviorMode: NpcBehaviorMode;
  combatStance: NpcCombatStance;
  combatLocked: boolean;
  combatReleaseTimer: number;
  combatPhase: NpcCombatPhase;
  combatTimer: number;
  attackType: 'PUNCH' | 'KICK';
  attackDidHit: boolean;
  attackCooldownTimer: number;

  // Autonomous routine, interactive bench sitting & NPC-to-NPC social chat
  benchSlotId: string | null;
  sitProgress: number; // 0 = standing, 1 = seated
  routineTimer: number;
  dwellTimer: number;
  routineCooldown: number;
  atStation: boolean;
  roamTargetX: number | null;
  roamTargetZ: number | null;
  socialCooldown: number;
  chatPartnerId: string | null;
  chatTurnIndex: number;
  chatTurnTimer: number;
  chatLine: string;

  // Internal timers & animation phase
  stateTimer: number;
  animTime: number;
  walkPhase: number;
  hitFlashTimer: number;
  hitRecoilTimer: number;
  knockoutProgress: number;
  fleeCooldown: number;
  lastLine: string;
  lineTimer: number;
  nearPlayer: boolean;
  distanceToPlayer: number;
  trainBagStrikesLeft: number;
  trainBagCooldown: number;
  headLookYaw: number;
  headLookPitch: number;
  lookAtAlertTimer: number;
  lookAtAlertX: number;
  lookAtAlertZ: number;
  witnessDecisionCooldownTimer: number;
  lastWitnessEventAt: number;
  lastWitnessSeverity: NpcWorldEventSeverity | null;
  anchorX: number | null;
  anchorZ: number | null;
  anchorRadiusM: number;
  questProtected: boolean;
  questHitCooldownTimer: number;
  dialogOpen: boolean;
}

export interface NpcPlayerSnapshot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  vx?: number;
  vz?: number;
  speed?: number;
  crouching: boolean;
  dead: boolean;
  jumping?: boolean;
  hitDummyRecent?: boolean;
  attackMode?: 'PUNCH' | 'KICK';
  punchMove?: string;
  kickMove?: string;
}

export interface NpcObstacleBox {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height?: number;
}

export type NpcDialogueTrigger =
  | 'GREET'
  | 'CLOSE_CONTACT'
  | 'CROUCH_COMMENT'
  | 'TALK'
  | 'HIT_WARN'
  | 'HIT_FIGHT'
  | 'HIT_FLEE'
  | 'GRUDGE_WARN'
  | 'CORNERED'
  | 'FIGHT_VICTORY'
  | 'KNOCKED_OUT'
  | 'CALM_DOWN';

export interface NpcDialogueContext {
  trigger: NpcDialogueTrigger;
  playerCrouching: boolean;
  hitsTaken: number;
  hpRatio: number;
}

/**
 * Pluggable dialogue interface (100% offline rule/template implementation by default).
 * Allows connecting an optional external provider later without changing npcBrain or 3D scene.
 */
export interface NpcDialogueProvider {
  generateLine(npc: NpcState, context: NpcDialogueContext): string;
}

export interface NpcStepResult {
  lineEmitted: string | null;
  trigger: NpcDialogueTrigger | null;
  stateChanged: boolean;
  attackHitEvent: NpcAttackHitEvent | null;
  bagHitEvent: NpcBagHitEvent | null;
}

export interface NpcHitResult {
  applied: boolean;
  damage: number;
  nextState: NpcAiState;
  line: string;
  trigger: NpcDialogueTrigger;
}

export interface NpcHitCheck {
  hit: boolean;
  distance: number;
  dot: number;
}

export interface PersistedNpcRecord {
  id: string;
  name: string;
  role?: NpcRole;
  needs?: NpcNeeds;
  routinePhase?: NpcRoutinePhase;
  personality: NpcPersonality;
  emotions: NpcEmotions;
  hp: number;
  maxHp: number;
  aiState: NpcAiState;
  behaviorMode?: NpcBehaviorMode;
  memory: NpcMemory;
  x: number;
  z: number;
  yaw: number;
}

export interface BenchSlot {
  id: string;
  benchId: string;
  seatX: number;
  seatY: number;
  seatZ: number;
  seatYaw: number;
  approachX: number;
  approachZ: number;
  occupiedByNpcId: string | null;
}

export const NPC_STORAGE_KEY = 'animation_gym_npc_v1';
export const NPCS_STORAGE_KEY = 'animation_gym_npcs_v3';
const NPCS_STORAGE_KEY_V2 = 'animation_gym_npcs_v2';

export const NPC_CONFIG = {
  lockOnRange: 14.0,
  lockOnAssistRange: 4.5,
  autoLockDurationSec: 5.0,
  autoLockGazeDurationSec: 0.9,
  autoLockGazeMinDot: 0.72,
  autoLockGazeReleaseDot: 0.58,
  autoLockHysteresisMargin: 0.14,
  roamSpeed: 1.85,
  benchApproachSpeed: 1.95,
  sitDownDurationSec: 0.65,
  standUpDurationSec: 0.6,
  sitMinSec: 6.5,
  sitMaxSec: 10.5,
  socialRange: 2.55,
  socialCooldownSec: 18.0,
  chatTurnSec: 2.3,
  talkRange: 3.1,
  greetRange: 4.4,
  contactRange: 1.38,
  witnessHitRangeM: 16.0,
  witnessKillRangeM: 22.0,
  witnessDecisionCooldownSec: 1.6,
  witnessWatchDurationHitSec: 2.8,
  witnessWatchDurationKillSec: 4.2,
  fleeSafeRange: 15.5,
  pursuitRange: 15.0,
  pursuitCloseRange: 8.5,
  pursuitRecentHitSec: 2.5,
  calmDelaySec: 7.0,
  combatStanceReleaseSec: 16.0,
  grudgeDecayPerSec: 0.12,
  fleeSpeed: 4.35,
  fightApproachSpeed: 3.8,
  fightStopDist: 1.15,
  fightPunchRange: 1.48,
  fightKickRange: 1.72,
  fightPunchDamage: 14,
  fightKickDamage: 20,
  fightTelegraphPunchSec: 0.28,
  fightTelegraphKickSec: 0.34,
  fightAttackDurationSec: 0.28,
  fightCooldownPunchSec: 0.85,
  fightCooldownKickSec: 1.05,
  fightBackoffSpeed: 1.4,
  fightMaxHitHeightDiff: 1.35,
  jumpVelocity: 6.2,
  gravity: 18.5,
  jumpableHeight: 1.05,
  jumpCooldownSec: 1.6,
  stuckCheckWindowSec: 0.4,
  stuckMinProgressM: 0.12,
  stuckMaxRetries: 3,
  flankDurationSec: 2.0,
  probeDistanceM: 1.95,
  corneredRetrySec: 1.2,
  baseReachPunch: 1.52,
  baseReachKick: 1.72,
  baseReachSpin: 1.88,
  fearDecayPerSec: 3.4,
  angerDecayPerSec: 2.8,
  trustRecoverPerSec: 0.45,
  greetCooldownSec: 12,
  contactCooldownSec: 7.5,
  crouchCommentCooldownSec: 10,
  hitRecoilSec: 0.24,
  lineToastSec: 4.0,
} as const;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function clamp100(v: number): number {
  return clamp(v, 0, 100);
}

function shortestAngle(from: number, to: number): number {
  let diff = (to - from + Math.PI) % (Math.PI * 2);
  if (diff < 0) diff += Math.PI * 2;
  return diff - Math.PI;
}

/** Frame-rate independent shortest-angle damp that ignores tiny deltas below deadzone. */
export function dampYawWithDeadzone(
  currentYaw: number,
  targetYaw: number,
  lambda: number,
  dt: number,
  deadzoneRad: number = NPC_ROUTINE_TIMING.yawDeadzoneRad
): number {
  const diff = shortestAngle(currentYaw, targetYaw);
  if (Math.abs(diff) < deadzoneRad) return currentYaw;
  const alpha = 1 - Math.exp(-lambda * dt);
  return currentYaw + diff * alpha;
}

/** Computes exact world-space pelvis Y for seated/transitioning NPCs anchored to bench seatHeight. */
export function computeNpcSeatAnchorY(
  sitProgress: number,
  seatHeight: number,
  standingPelvisY: number = NPC_ROUTINE_TIMING.standingPelvisY
): number {
  const clamped = clamp(sitProgress, 0, 1);
  const eased = clamped * clamped * (3 - 2 * clamped);
  const seatedPelvisY = seatHeight + NPC_ROUTINE_TIMING.seatPelvisOffsetM;
  return standingPelvisY + (seatedPelvisY - standingPelvisY) * eased;
}

function isStationRoutineState(state: NpcAiState): boolean {
  return (
    state === 'WORK_TEND' ||
    state === 'WORK_HARVEST' ||
    state === 'TAKE_BREATHER' ||
    state === 'INSPECT_POI' ||
    state === 'TRAIN_BAG' ||
    state === 'OBSERVE_AREA'
  );
}

/** Releases the conflict-scoped stance lock so a future conflict can roll freshly. */
export function clearNpcCombatStance(npc: NpcState): void {
  npc.combatStance = 'NONE';
  npc.combatLocked = false;
  npc.combatReleaseTimer = 0;
}

function pickLine(pool: readonly string[], seed: number): string {
  const idx = Math.abs(Math.floor(seed)) % pool.length;
  return pool[idx];
}

const DEFAULT_DIALOGUES: Record<NpcDialogueTrigger, readonly string[]> = {
  GREET: [
    'Hola, bienvenido al gimnasio de pruebas.',
    'Buenas. Si quieres practicar, mantén buena distancia.',
    'Ey, ¿qué tal? Estoy revisando el área.',
  ],
  CLOSE_CONTACT: [
    'Oye, dame un poco de espacio personal.',
    'Demasiado cerca, da un paso atrás por favor.',
    'Eh, tranquilo... respeta la distancia.',
  ],
  CROUCH_COMMENT: [
    '¿Entrenando sigilo o agachado para esquivar?',
    'Buena postura baja, pero no te acerques así de golpe.',
    '¿Por qué caminas agachado? Me pones nervioso.',
  ],
  TALK: [
    'Estoy aquí probando reacciones locales, sin misiones.',
    'Mientras mantengas calma, nos llevamos bien.',
    '¿Necesitas algo? Prueba hablar o entrenar con el saco.',
  ],
  HIT_WARN: [
    '¡Oye! ¿Qué te pasa? ¡Para ya!',
    '¡Basta! Si sigues así me voy a defender.',
    '¡Cuidado con las manos! Última advertencia.',
  ],
  HIT_FIGHT: [
    '¡Ahora verás! ¡Te vas a arrepentir!',
    '¡Se acabó la paciencia! ¡En guardia!',
    '¡Tú te lo buscaste! ¡Defiéndete!',
  ],
  HIT_FLEE: [
    '¡Aléjate de mí! ¡Me largo de aquí!',
    '¡Estás loco! ¡Déjame en paz!',
    '¡No quiero problemas, me voy!',
  ],
  GRUDGE_WARN: [
    '¡No me vuelvas a pegar! ¡Aléjate!',
    '¡Aléjate! No olvido lo que me hiciste.',
    '¡Ni te acerques después de atacarme!',
  ],
  CORNERED: [
    '¡No tengo salida! ¡Déjame pasar!',
    '¡Me tienes acorralado! ¡Tranquilo!',
    '¡Basta, no puedo ir a ningún lado!',
  ],
  FIGHT_VICTORY: [
    'Te advertí que no siguieras.',
    'Baja las manos la próxima vez.',
  ],
  KNOCKED_OUT: [
    'No puede... moverse.',
    '...',
  ],
  CALM_DOWN: [
    'Uf... parece que ya te calmaste.',
    'Está bien, bajemos el ritmo.',
  ],
};

export const defaultNpcDialogueProvider: NpcDialogueProvider = {
  generateLine(npc: NpcState, context: NpcDialogueContext): string {
    const seed =
      npc.memory.hitsTaken +
      Math.round(npc.emotions.fear + npc.emotions.anger) +
      Math.round(npc.memory.lastSpokenAt * 3);

    if (context.trigger === 'KNOCKED_OUT') {
      return DEFAULT_DIALOGUES.KNOCKED_OUT[0];
    }

    if (context.trigger === 'GRUDGE_WARN') {
      if (npc.memory.lastAttackType === 'KICK') {
        return '¡No me vuelvas a patear! ¡Aléjate de mí!';
      }
      if (npc.memory.lastAttackType === 'PUNCH') {
        return '¡No me vuelvas a golpear! Mantén tu distancia.';
      }
      return pickLine(DEFAULT_DIALOGUES.GRUDGE_WARN, seed);
    }

    if (context.trigger === 'TALK') {
      if (npc.aiState === 'FIGHT') {
        return '¡En guardia! No hay nada que hablar ahora.';
      }
      if (npc.aiState === 'CORNERED') {
        return '¡Déjame espacio para salir! No quiero pelear.';
      }
      if (npc.aiState === 'FLEE' || npc.emotions.fear >= 65) {
        return '¡No te acerques! Aún estoy muy alterado por los golpes.';
      }
      if (npc.aiState === 'WARN' || npc.emotions.anger >= 55) {
        return 'No estoy de humor para charlar ahora. Baja la guardia.';
      }
      // Lightweight grudge memory prioritizes distrust/reproach over casual greetings
      if (npc.memory.hasBeenAttacked || npc.memory.grudgeLevel >= 15) {
        if (npc.memory.lastAttackType === 'KICK') {
          return '¡Aléjate! Todavía recuerdo esa patada. No me vuelvas a pegar.';
        }
        return '¡No me vuelvas a pegar! No confío en ti después de lo que hiciste.';
      }
      if (context.playerCrouching) {
        return '¿Hablamos desde el suelo? Ponte cómodo si quieres.';
      }
      if (npc.emotions.trust >= 65) {
        return 'Todo en orden por aquí. Buen ritmo de entrenamiento.';
      }
      return pickLine(DEFAULT_DIALOGUES.TALK, seed);
    }

    return pickLine(DEFAULT_DIALOGUES[context.trigger], seed);
  },
};

export function generateNpcDialogue(
  npc: NpcState,
  context: NpcDialogueContext,
  provider: NpcDialogueProvider = defaultNpcDialogueProvider
): string {
  return provider.generateLine(npc, context);
}

export function createInitialNpc(
  overrides?: Partial<Pick<NpcState, 'id' | 'name' | 'role' | 'x' | 'z' | 'maxHp' | 'personality'>>
): NpcState {
  const maxHp = overrides?.maxHp ?? 100;
  const x = overrides?.x ?? -2.2;
  const z = overrides?.z ?? 2.0;
  const role: NpcRole = overrides?.role ?? 'GUARD';
  const p = overrides?.personality ?? {
    bravery: 0.45,
    patience: 0.55,
    pride: 0.6,
  };
  return {
    id: overrides?.id ?? 'npc_mateo',
    name: overrides?.name ?? 'Mateo',
    role,
    needs: createDefaultNeeds(role),
    routinePhase: role === 'FARMER' ? 'WORK' : role === 'CITIZEN' ? 'REST_BENCH' : 'ROAM',
    activeStationId: null,
    workBedIndex: null,
    routineCycle: 0,
    personality: {
      bravery: clamp(p.bravery, 0, 1),
      patience: clamp(p.patience, 0, 1),
      pride: clamp(p.pride, 0, 1),
    },
    emotions: {
      fear: 0,
      anger: 0,
      trust: 50,
    },
    hp: maxHp,
    maxHp,
    aiState: 'IDLE',
    memory: {
      hitsTaken: 0,
      hasBeenAttacked: false,
      lastAttackType: null,
      grudgeLevel: 0,
      lastHitAt: -999,
      lastSpokenAt: -999,
      lastWarnAt: -999,
      lastCrouchCommentAt: -999,
      playerWasCrouching: false,
      lastGreetingAt: -999,
      greetedOnce: false,
    },
    x,
    y: 0,
    z,
    // Face slightly toward default player spawn (0, 2.2)
    yaw: Math.atan2(0 - x, 2.2 - z),
    vx: 0,
    vy: 0,
    vz: 0,
    speed: 0,
    radius: 0.4,
    grounded: true,
    jumping: false,
    jumpCooldown: 0,
    jumpStartY: 0,
    stuckTimer: 0,
    progressCheckTimer: 0,
    lastProgressX: x,
    lastProgressZ: z,
    stuckRetries: 0,
    collisionStreak: 0,
    flankWaypointX: null,
    flankWaypointZ: null,
    flankTimer: 0,
    escapeDirX: 0,
    escapeDirZ: 0,
    escapeDirTimer: 0,
    steerSideLock: 0,
    steerSideLockTimer: 0,
    spinTimer: 0,
    spinYawAccum: 0,
    spinRefX: x,
    spinRefZ: z,
    spinPauseTimer: 0,
    corneredRetryTimer: 0,
    trainBagStrikesLeft: 0,
    trainBagCooldown: 0,
    headLookYaw: 0,
    headLookPitch: 0,
    lookAtAlertTimer: 0,
    lookAtAlertX: x,
    lookAtAlertZ: z,
    witnessDecisionCooldownTimer: 0,
    lastWitnessEventAt: -999,
    lastWitnessSeverity: null,
    anchorX: null,
    anchorZ: null,
    anchorRadiusM: 0,
    questProtected: role === 'QUEST_GIVER' || role === 'MARINE_RECRUITER',
    questHitCooldownTimer: 0,
    isBeingPursued: false,
    calmTimer: 0,
    lastDistanceToPlayer: Math.hypot(0 - x, 2.2 - z),
    behaviorMode: 'AUTO',
    combatStance: 'NONE',
    combatLocked: false,
    combatReleaseTimer: 0,
    combatPhase: 'NONE',
    combatTimer: 0,
    attackType: 'PUNCH',
    attackDidHit: false,
    attackCooldownTimer: 0,
    benchSlotId: null,
    sitProgress: 0,
    routineTimer: 3.5,
    dwellTimer: 0,
    routineCooldown: 0,
    atStation: false,
    roamTargetX: null,
    roamTargetZ: null,
    socialCooldown: 4.0,
    chatPartnerId: null,
    chatTurnIndex: 0,
    chatTurnTimer: 0,
    chatLine: '',
    stateTimer: 0,
    animTime: 0,
    walkPhase: 0,
    hitFlashTimer: 0,
    hitRecoilTimer: 0,
    knockoutProgress: 0,
    fleeCooldown: 0,
    lastLine: '',
    lineTimer: 0,
    nearPlayer: false,
    distanceToPlayer: Math.hypot(0 - x, 2.2 - z),
    dialogOpen: false,
  };
}

/** Creates the 2 interactive seat slots tied to GYM_PROPS.bench. */
export function createGymBenchSlots(): BenchSlot[] {
  const b = GYM_PROPS.bench;
  const approachZ = b.maxZ + 0.36;
  return [
    {
      id: 'bench_slot_0',
      benchId: b.id,
      seatX: b.x - 0.52,
      seatY: b.seatHeight,
      seatZ: b.z + 0.04,
      seatYaw: 0, // facing +Z toward the camera
      approachX: b.x - 0.52,
      approachZ,
      occupiedByNpcId: null,
    },
    {
      id: 'bench_slot_1',
      benchId: b.id,
      seatX: b.x + 0.52,
      seatY: b.seatHeight,
      seatZ: b.z + 0.04,
      seatYaw: 0,
      approachX: b.x + 0.52,
      approachZ,
      occupiedByNpcId: null,
    },
  ];
}

export function releaseNpcBenchSlot(
  npc: NpcState,
  benchSlots?: BenchSlot[]
): void {
  if (!npc.benchSlotId) return;
  if (benchSlots) {
    for (let i = 0; i < benchSlots.length; i++) {
      if (
        benchSlots[i].id === npc.benchSlotId ||
        benchSlots[i].occupiedByNpcId === npc.id
      ) {
        benchSlots[i].occupiedByNpcId = null;
      }
    }
  }
  npc.benchSlotId = null;
}

export function findFreeBenchSlot(
  benchSlots: readonly BenchSlot[],
  npcId: string
): BenchSlot | null {
  for (let i = 0; i < benchSlots.length; i++) {
    const s = benchSlots[i];
    if (s.occupiedByNpcId === npcId || s.occupiedByNpcId === null) return s;
  }
  return null;
}

/** Creates the 3 default offline gym NPCs (GUARD, CITIZEN, FARMER) with distinct roles & routines. */
export function createDefaultNpcs(): NpcState[] {
  const mateo = createInitialNpc({
    id: 'npc_mateo',
    name: 'Mateo',
    role: 'GUARD',
    x: -2.2,
    z: 2.0,
    personality: { bravery: 0.45, patience: 0.55, pride: 0.6 },
  });
  mateo.routineTimer = 4.5;
  mateo.socialCooldown = 2.5;
  mateo.routinePhase = 'ROAM';

  const lucia = createInitialNpc({
    id: 'npc_lucia',
    name: 'Lucía',
    role: 'CITIZEN',
    x: 2.85,
    z: 3.1,
    personality: { bravery: 0.68, patience: 0.72, pride: 0.78 },
  });
  lucia.aiState = 'GO_TO_BENCH';
  lucia.routinePhase = 'REST_BENCH';
  lucia.routineTimer = 1.0;
  lucia.socialCooldown = 2.5;
  lucia.yaw = Math.atan2(0 - lucia.x, 2.2 - lucia.z);

  const startFarmStation = FARM_WORK_STATIONS[0];
  const tomas = createInitialNpc({
    id: 'npc_tomas',
    name: 'Tomás',
    role: 'FARMER',
    x: startFarmStation.x,
    z: startFarmStation.z,
    personality: { bravery: 0.56, patience: 0.76, pride: 0.62 },
  });
  tomas.aiState = 'WORK_TEND';
  tomas.routinePhase = 'WORK';
  tomas.activeStationId = startFarmStation.id;
  tomas.workBedIndex = startFarmStation.bedIndex ?? 0;
  tomas.atStation = true;
  tomas.walkPhase = 0;
  tomas.stateTimer = 4.2;
  tomas.routineTimer = 4.2;
  tomas.socialCooldown = 4.0;
  tomas.yaw = startFarmStation.yaw;

  const elena = createInitialNpc({
    id: 'npc_elena',
    name: 'Elena',
    role: 'QUEST_GIVER',
    x: QUEST_GIVER_ANCHOR.x,
    z: QUEST_GIVER_ANCHOR.z,
    personality: { bravery: 0.65, patience: 0.95, pride: 0.35 },
  });
  elena.aiState = 'IDLE';
  elena.routinePhase = 'OBSERVE_AREA';
  elena.anchorX = QUEST_GIVER_ANCHOR.x;
  elena.anchorZ = QUEST_GIVER_ANCHOR.z;
  elena.anchorRadiusM = QUEST_GIVER_ANCHOR.maxRadiusM;
  elena.questProtected = true;
  elena.yaw = QUEST_GIVER_ANCHOR.yaw;
  elena.routineTimer = 3.0;
  elena.socialCooldown = 999;

  const recruiter = createInitialNpc({
    id: 'npc_recruiter',
    name: 'Oficial Marco',
    role: 'MARINE_RECRUITER',
    x: MARINE_RECRUITER_ANCHOR.x,
    z: MARINE_RECRUITER_ANCHOR.z,
    personality: { bravery: 0.9, patience: 0.9, pride: 0.72 },
  });
  recruiter.aiState = 'IDLE';
  recruiter.routinePhase = 'OBSERVE_AREA';
  recruiter.anchorX = MARINE_RECRUITER_ANCHOR.x;
  recruiter.anchorZ = MARINE_RECRUITER_ANCHOR.z;
  recruiter.anchorRadiusM = MARINE_RECRUITER_ANCHOR.maxRadiusM;
  recruiter.questProtected = true;
  recruiter.yaw = MARINE_RECRUITER_ANCHOR.yaw;
  recruiter.routineTimer = 4.0;
  recruiter.socialCooldown = 999;

  return [mateo, lucia, tomas, elena, recruiter];
}

const NPC_CHAT_LINES: readonly [string, string, string] = GENERAL_CHAT_LINES;

/**
 * Cycles or selects an alive NPC target within `maxRange` (default 14m) for LOCK_ON.
 * Pass `currentLockedId = null` to lock the closest NPC; pass current ID to cycle to the next.
 */
export function selectLockOnTarget(
  npcs: readonly NpcState[],
  playerX: number,
  playerZ: number,
  currentLockedId: string | null,
  maxRange = NPC_CONFIG.lockOnRange
): NpcState | null {
  const candidates = npcs
    .filter((n) => n.aiState !== 'KNOCKED_OUT')
    .map((n) => ({
      npc: n,
      dist: Math.hypot(n.x - playerX, n.z - playerZ),
    }))
    .filter((c) => c.dist <= maxRange)
    .sort((a, b) => a.dist - b.dist || a.npc.id.localeCompare(b.npc.id));

  if (candidates.length === 0) return null;
  if (!currentLockedId) return candidates[0].npc;

  const idx = candidates.findIndex((c) => c.npc.id === currentLockedId);
  if (idx === -1) return candidates[0].npc;
  if (candidates.length === 1) return null; // toggle off when only 1 target is in range
  return candidates[(idx + 1) % candidates.length].npc;
}

export interface AutoLockGazeResult {
  lockedId: string | null;
  timer: number;
  changed: boolean;
}

/**
 * Pure AUTO_LOCK selector combining camera/look gaze alignment, hysteresis margin,
 * hit-lock timer retention, and automatic release on KO, out-of-range, or expiry.
 */
export function selectAutoLockByGaze(
  npcs: readonly NpcState[],
  originX: number,
  originZ: number,
  lookX: number,
  lookZ: number,
  currentLockedId: string | null,
  currentTimer: number,
  dt: number,
  maxRange = NPC_CONFIG.lockOnRange
): AutoLockGazeResult {
  const safeDt = Math.max(0, Math.min(0.25, dt));
  let nextTimer = Math.max(0, currentTimer - safeDt);
  const lookLen = Math.hypot(lookX, lookZ);
  const hasLook = lookLen > 0.001;
  const lx = hasLook ? lookX / lookLen : 0;
  const lz = hasLook ? lookZ / lookLen : -1;

  let currentEntry: { id: string; dist: number; dot: number; score: number } | null = null;
  let bestGaze: { id: string; dist: number; dot: number; score: number } | null = null;

  for (let i = 0; i < npcs.length; i++) {
    const n = npcs[i];
    if (n.aiState === 'KNOCKED_OUT' || n.questProtected) continue;
    const dx = n.x - originX;
    const dz = n.z - originZ;
    const dist = Math.hypot(dx, dz);
    if (dist > maxRange + (n.id === currentLockedId ? 0.6 : 0)) continue;

    const dot = dist > 0.001 ? (dx / dist) * lx + (dz / dist) * lz : 1;
    // Small proximity bonus so closer NPCs break alignment ties predictably
    const score = dot - (dist / Math.max(1, maxRange)) * 0.15;

    if (n.id === currentLockedId) {
      currentEntry = { id: n.id, dist, dot, score };
    }
    if (
      hasLook &&
      dist <= maxRange &&
      dot >= NPC_CONFIG.autoLockGazeMinDot &&
      (!bestGaze || score > bestGaze.score)
    ) {
      bestGaze = { id: n.id, dist, dot, score };
    }
  }

  // If no valid current lock remains (KO / out of range / none), acquire best gaze target if any
  if (!currentEntry) {
    if (bestGaze) {
      return {
        lockedId: bestGaze.id,
        timer: NPC_CONFIG.autoLockGazeDurationSec,
        changed: currentLockedId !== bestGaze.id,
      };
    }
    return {
      lockedId: null,
      timer: 0,
      changed: currentLockedId !== null,
    };
  }

  // Keep current target while recently hit or inside the looser retention cone
  const inRetentionCone = hasLook && currentEntry.dot >= NPC_CONFIG.autoLockGazeReleaseDot;
  if (bestGaze && bestGaze.id !== currentEntry.id) {
    const beatsHysteresis =
      bestGaze.score > currentEntry.score + NPC_CONFIG.autoLockHysteresisMargin;
    // Allow gaze switch immediately if hit timer is low; during fresh hit lock (<1.5s elapsed) hold target firmly
    const hitLockExpiredOrFlexible =
      nextTimer <= NPC_CONFIG.autoLockDurationSec - 1.5;
    if (beatsHysteresis && (hitLockExpiredOrFlexible || !inRetentionCone)) {
      return {
        lockedId: bestGaze.id,
        timer: NPC_CONFIG.autoLockGazeDurationSec,
        changed: true,
      };
    }
  }

  // Refresh short grace timer while actively looking inside the retention cone
  if (inRetentionCone) {
    nextTimer = Math.max(nextTimer, NPC_CONFIG.autoLockGazeDurationSec);
  }

  // Expire lock if neither hit timer nor gaze retention is active
  if (nextTimer <= 0) {
    if (bestGaze) {
      return {
        lockedId: bestGaze.id,
        timer: NPC_CONFIG.autoLockGazeDurationSec,
        changed: currentLockedId !== bestGaze.id,
      };
    }
    return {
      lockedId: null,
      timer: 0,
      changed: true,
    };
  }

  return {
    lockedId: currentEntry.id,
    timer: nextTimer,
    changed: false,
  };
}

const ROAM_WAYPOINTS: ReadonlyArray<{ x: number; z: number }> = [
  { x: -1.8, z: 3.4 },
  { x: 0.6, z: 3.9 },
  { x: 2.3, z: 3.2 },
  { x: -3.2, z: 1.6 },
  { x: 0.2, z: 1.5 },
  { x: 2.0, z: 4.5 },
];

export function buildGymNpcObstacles(): NpcObstacleBox[] {
  const boxes: NpcObstacleBox[] = [
    {
      id: 'dummy',
      minX: GYM_PROPS.dummy.x - GYM_PROPS.dummy.radius,
      maxX: GYM_PROPS.dummy.x + GYM_PROPS.dummy.radius,
      minZ: GYM_PROPS.dummy.z - GYM_PROPS.dummy.radius,
      maxZ: GYM_PROPS.dummy.z + GYM_PROPS.dummy.radius,
      height: 1.75,
    },
    {
      id: 'platform',
      minX: GYM_PROPS.platform.minX,
      maxX: GYM_PROPS.platform.maxX,
      minZ: GYM_PROPS.platform.minZ,
      maxZ: GYM_PROPS.platform.maxZ,
      height: GYM_PROPS.platform.height,
    },
    {
      id: 'stairs_footprint',
      minX: 5.5,
      maxX: 7.7,
      minZ: -5.2,
      maxZ: -0.8,
      height: 1.32,
    },
  ];
  for (const o of GYM_PROPS.obstacles) {
    boxes.push({
      id: o.id,
      minX: o.minX,
      maxX: o.maxX,
      minZ: o.minZ,
      maxZ: o.maxZ,
      height: o.height,
    });
  }
  for (const w of GYM_PROPS.ledgeWalls) {
    boxes.push({
      id: w.id,
      minX: w.minX,
      maxX: w.maxX,
      minZ: w.minZ,
      maxZ: w.maxZ,
      height: w.height,
    });
  }
  for (const p of GYM_PROPS.fallPlatforms) {
    boxes.push({
      id: p.id,
      minX: p.minX,
      maxX: p.maxX,
      minZ: p.minZ,
      maxZ: p.maxZ,
      height: p.height,
    });
  }
  boxes.push({
    id: GYM_PROPS.bench.id,
    minX: GYM_PROPS.bench.minX,
    maxX: GYM_PROPS.bench.maxX,
    minZ: GYM_PROPS.bench.minZ,
    maxZ: GYM_PROPS.bench.maxZ,
    height: GYM_PROPS.bench.backrestHeight,
  });
  for (let i = 0; i < GYM_PROPS.farm.beds.length; i++) {
    const bed = GYM_PROPS.farm.beds[i];
    boxes.push({
      id: bed.id,
      minX: bed.minX,
      maxX: bed.maxX,
      minZ: bed.minZ,
      maxZ: bed.maxZ,
      height: bed.height + 0.48,
    });
  }
  const fc = GYM_PROPS.farm.crate;
  boxes.push({
    id: fc.id,
    minX: fc.minX,
    maxX: fc.maxX,
    minZ: fc.minZ,
    maxZ: fc.maxZ,
    height: fc.height + 0.2,
  });
  for (let i = 0; i < GYM_PROPS.farm.fences.length; i++) {
    const fn = GYM_PROPS.farm.fences[i];
    boxes.push({
      id: fn.id,
      minX: fn.minX,
      maxX: fn.maxX,
      minZ: fn.minZ,
      maxZ: fn.maxZ,
      height: fn.height + 0.2,
    });
  }
  return boxes;
}

/** Realistic frontal reach & cone check matching PUNCH / KICK / SPIN animations. */
export function computePlayerNpcHitCheck(
  player: NpcPlayerSnapshot,
  npc: NpcState,
  isLockedTarget = false
): NpcHitCheck {
  if (player.dead || npc.aiState === 'KNOCKED_OUT') {
    return { hit: false, distance: 999, dot: -1 };
  }
  const dy = Math.abs(player.y - npc.y);
  if (dy > 1.35) {
    return { hit: false, distance: 999, dot: -1 };
  }
  const dx = npc.x - player.x;
  const dz = npc.z - player.z;
  const dist = Math.hypot(dx, dz);
  const isKick = player.attackMode === 'KICK';
  const isSpin =
    isKick && (player.kickMove === 'KICK_SPIN_R' || player.kickMove === 'KICK_SPIN_L');
  const baseReach = isSpin
    ? NPC_CONFIG.baseReachSpin
    : isKick
      ? NPC_CONFIG.baseReachKick
      : NPC_CONFIG.baseReachPunch;
  const maxReach = isLockedTarget ? baseReach + 0.18 : baseReach;

  if (dist > maxReach) {
    return { hit: false, distance: dist, dot: -1 };
  }
  if (dist < 0.001) {
    return { hit: true, distance: 0, dot: 1 };
  }
  const fx = Math.sin(player.yaw);
  const fz = Math.cos(player.yaw);
  const dot = (dx / dist) * fx + (dz / dist) * fz;
  const minDot = isLockedTarget ? 0.15 : player.punchMove === 'UPPERCUT' ? 0.62 : 0.48;
  return {
    hit: dot >= minDot,
    distance: dist,
    dot,
  };
}

/**
 * Applies combat impact to NPC, updating HP, personality-weighted emotions, memory, and state.
 */
export function applyNpcHit(
  npc: NpcState,
  damage: number,
  attackerX: number,
  attackerZ: number,
  nowSec: number,
  provider: NpcDialogueProvider = defaultNpcDialogueProvider,
  attackType: 'PUNCH' | 'KICK' = 'PUNCH',
  benchSlots?: BenchSlot[],
  rng: () => number = Math.random
): NpcHitResult {
  if (npc.aiState === 'KNOCKED_OUT') {
    return {
      applied: false,
      damage: 0,
      nextState: 'KNOCKED_OUT',
      line: '',
      trigger: 'KNOCKED_OUT',
    };
  }

  // Protected QUEST_GIVER: brief defensive recoil + scolding cooldown; never FIGHT/FLEE/KO
  if (npc.questProtected) {
    npc.hitFlashTimer = 0.16;
    npc.hitRecoilTimer = NPC_CONFIG.hitRecoilSec * 0.85;
    npc.questHitCooldownTimer = 2.0;
    npc.stateTimer = 1.8;
    npc.aiState = 'WATCH_REACT';
    npc.lookAtAlertTimer = 2.2;
    npc.lookAtAlertX = attackerX;
    npc.lookAtAlertZ = attackerZ;
    npc.vx = 0;
    npc.vz = 0;
    npc.speed = 0;
    const scoldLine =
      npc.role === 'MARINE_RECRUITER'
        ? '¡Alto ahí, ciudadano! Guarde sus golpes para el examen.'
        : '¡Ey, tranquilo! Aquí estoy para encargos, no para pelear.';
    npc.lastLine = scoldLine;
    npc.lineTimer = NPC_CONFIG.lineToastSec;
    return {
      applied: true,
      damage: 0,
      nextState: 'WATCH_REACT',
      line: scoldLine,
      trigger: 'CLOSE_CONTACT',
    };
  }

  // Immediately vacate occupied bench seat and break any ongoing NPC chat when struck
  if (
    npc.benchSlotId ||
    npc.aiState === 'SITTING' ||
    npc.aiState === 'SIT_DOWN' ||
    npc.aiState === 'STAND_UP'
  ) {
    if (npc.aiState === 'SITTING' || npc.aiState === 'SIT_DOWN') {
      npc.z = Math.max(npc.z, GYM_PROPS.bench.maxZ + 0.36);
    }
    releaseNpcBenchSlot(npc, benchSlots);
    npc.sitProgress = 0;
  }
  npc.chatPartnerId = null;
  npc.chatLine = '';
  npc.chatTurnTimer = 0;
  npc.activeStationId = null;
  npc.workBedIndex = null;
  npc.atStation = false;
  npc.dwellTimer = 0;
  npc.routineCooldown = 0;
  npc.socialCooldown = Math.max(npc.socialCooldown, NPC_CONFIG.socialCooldownSec);

  const dmg = Math.max(1, Math.round(damage));
  npc.hp = Math.max(0, npc.hp - dmg);
  npc.memory.hitsTaken += 1;
  npc.memory.hasBeenAttacked = true;
  npc.memory.lastAttackType = attackType;
  npc.memory.grudgeLevel = clamp100(npc.memory.grudgeLevel + (attackType === 'KICK' ? 30 : 22));
  npc.memory.lastHitAt = nowSec;
  npc.calmTimer = NPC_CONFIG.calmDelaySec;
  npc.isBeingPursued = true;
  npc.hitFlashTimer = 0.18;
  npc.hitRecoilTimer = NPC_CONFIG.hitRecoilSec;
  npc.dialogOpen = false;

  const { bravery, patience, pride } = npc.personality;
  const dmgFactor = dmg / Math.max(1, npc.maxHp);
  const fearGain = (22 + dmgFactor * 95) * (1.25 - bravery * 0.85);
  const angerGain = (16 + dmgFactor * 60) * (0.65 + pride * 0.75) * (1.15 - patience * 0.45);

  npc.emotions.fear = clamp100(npc.emotions.fear + fearGain);
  npc.emotions.anger = clamp100(npc.emotions.anger + angerGain);
  npc.emotions.trust = clamp100(npc.emotions.trust - (14 + dmgFactor * 35));

  // Small physical knockback impulse away from attacker
  const dx = npc.x - attackerX;
  const dz = npc.z - attackerZ;
  const d = Math.hypot(dx, dz) || 1;
  npc.x += (dx / d) * 0.16;
  npc.z += (dz / d) * 0.16;

  if (npc.hp <= 0) {
    npc.aiState = 'KNOCKED_OUT';
    clearNpcCombatStance(npc);
    npc.combatPhase = 'NONE';
    npc.combatTimer = 0;
    npc.attackDidHit = false;
    npc.vx = 0;
    npc.vz = 0;
    npc.speed = 0;
    npc.stateTimer = 0;
    const line = generateNpcDialogue(
      npc,
      {
        trigger: 'KNOCKED_OUT',
        playerCrouching: npc.memory.playerWasCrouching,
        hitsTaken: npc.memory.hitsTaken,
        hpRatio: 0,
      },
      provider
    );
    npc.lastLine = line;
    npc.lineTimer = NPC_CONFIG.lineToastSec;
    return {
      applied: true,
      damage: dmg,
      nextState: 'KNOCKED_OUT',
      line,
      trigger: 'KNOCKED_OUT',
    };
  }

  // Evaluate weighted probabilistic reaction between FIGHT and FLEE (respecting explicit HUIDA/PELEA overrides)
  const hpRatio = npc.hp / Math.max(1, npc.maxHp);
  const roleFightBonus = npc.role === 'GUARD' ? 28 : npc.role === 'FARMER' ? 6 : 0;
  const aggroScore =
    npc.emotions.anger * 0.95 +
    bravery * 45 +
    pride * 35 +
    roleFightBonus +
    Math.min(4, npc.memory.hitsTaken) * 10;
  const panicScore =
    npc.emotions.fear * 0.95 +
    (hpRatio < 0.35 ? 36 : 0) +
    (1 - bravery) * 32;

  let nextState: 'FIGHT' | 'FLEE';
  if (npc.combatLocked && npc.combatStance !== 'NONE') {
    // Conflict stance is locked: never re-roll or flip between FIGHT and FLEE mid-conflict
    nextState = npc.combatStance;
  } else if (npc.behaviorMode === 'PELEA') {
    nextState = 'FIGHT';
    npc.combatStance = 'FIGHT';
    npc.combatLocked = true;
  } else if (npc.behaviorMode === 'HUIDA') {
    nextState = 'FLEE';
    npc.combatStance = 'FLEE';
    npc.combatLocked = true;
  } else {
    const fightWeight = Math.max(10, aggroScore);
    const fleeWeight = Math.max(10, panicScore);
    const draw = clamp(rng(), 0, 0.9999999) * (fightWeight + fleeWeight);
    nextState = draw < fightWeight ? 'FIGHT' : 'FLEE';
    npc.combatStance = nextState;
    npc.combatLocked = true;
  }
  npc.combatReleaseTimer = NPC_CONFIG.combatStanceReleaseSec;

  const trigger: NpcDialogueTrigger = nextState === 'FIGHT' ? 'HIT_FIGHT' : 'HIT_FLEE';
  const wasFighting = npc.aiState === 'FIGHT';

  npc.aiState = nextState;
  npc.trainBagStrikesLeft = 0;
  if (nextState === 'FIGHT') {
    if (!wasFighting || npc.combatPhase === 'NONE') {
      npc.combatPhase = 'FIGHT_APPROACH';
      npc.combatTimer = 0;
      npc.attackDidHit = false;
      npc.attackCooldownTimer = Math.min(npc.attackCooldownTimer, 0.25);
    }
    npc.stateTimer = 8.0;
    npc.fleeCooldown = 0;
    npc.flankWaypointX = null;
    npc.flankWaypointZ = null;
    npc.flankTimer = 0;
  } else {
    npc.combatPhase = 'NONE';
    npc.combatTimer = 0;
    npc.attackDidHit = false;
    npc.stateTimer = 6.0;
    npc.fleeCooldown = 4.0;
  }
  npc.memory.lastWarnAt = nowSec;
  npc.memory.lastSpokenAt = nowSec;

  const line = generateNpcDialogue(
    npc,
    {
      trigger,
      playerCrouching: npc.memory.playerWasCrouching,
      hitsTaken: npc.memory.hitsTaken,
      hpRatio,
    },
    provider
  );
  npc.lastLine = line;
  npc.lineTimer = NPC_CONFIG.lineToastSec;

  return {
    applied: true,
    damage: dmg,
    nextState,
    line,
    trigger,
  };
}

/**
 * Sets quick-test / tactical NPC behavior mode (`AUTO | HUIDA | PELEA`),
 * persisting seamlessly via serializeNpcState.
 */
export function setNpcBehaviorMode(
  npc: NpcState,
  mode: NpcBehaviorMode,
  playerDead = false,
  provider: NpcDialogueProvider = defaultNpcDialogueProvider
): void {
  npc.behaviorMode = mode;
  if (npc.aiState === 'KNOCKED_OUT') return;

  if (mode === 'HUIDA' && npc.aiState === 'FIGHT') {
    npc.aiState = 'FLEE';
    npc.combatStance = 'FLEE';
    npc.combatLocked = true;
    npc.combatReleaseTimer = NPC_CONFIG.combatStanceReleaseSec;
    npc.combatPhase = 'NONE';
    npc.combatTimer = 0;
    npc.attackDidHit = false;
    npc.atStation = false;
    npc.dwellTimer = 0;
    npc.routineCooldown = 0;
    npc.stateTimer = 6.0;
    npc.fleeCooldown = 4.0;
    npc.calmTimer = NPC_CONFIG.calmDelaySec;
    npc.emotions.fear = clamp100(Math.max(npc.emotions.fear, 65));
    resetNpcStuckTracking(npc);
    const line = generateNpcDialogue(
      npc,
      {
        trigger: 'HIT_FLEE',
        playerCrouching: npc.memory.playerWasCrouching,
        hitsTaken: npc.memory.hitsTaken,
        hpRatio: npc.hp / Math.max(1, npc.maxHp),
      },
      provider
    );
    npc.lastLine = line;
    npc.lineTimer = NPC_CONFIG.lineToastSec;
  } else if (mode === 'PELEA' && !playerDead) {
    npc.aiState = 'FIGHT';
    npc.combatStance = 'FIGHT';
    npc.combatLocked = true;
    npc.combatReleaseTimer = NPC_CONFIG.combatStanceReleaseSec;
    npc.combatPhase = 'FIGHT_APPROACH';
    npc.combatTimer = 0;
    npc.attackDidHit = false;
    npc.attackCooldownTimer = 0;
    npc.atStation = false;
    npc.dwellTimer = 0;
    npc.routineCooldown = 0;
    npc.dialogOpen = false;
    npc.stateTimer = 8.0;
    npc.fleeCooldown = 0;
    npc.calmTimer = NPC_CONFIG.calmDelaySec;
    npc.emotions.anger = clamp100(Math.max(npc.emotions.anger, 60));
    resetNpcStuckTracking(npc);
    const line = generateNpcDialogue(
      npc,
      {
        trigger: 'HIT_FIGHT',
        playerCrouching: npc.memory.playerWasCrouching,
        hitsTaken: npc.memory.hitsTaken,
        hpRatio: npc.hp / Math.max(1, npc.maxHp),
      },
      provider
    );
    npc.lastLine = line;
    npc.lineTimer = NPC_CONFIG.lineToastSec;
  }
}

/**
 * Computes weighted probabilities for a witness NPC reacting to an assault or kill.
 * Weights scale with role, proximity to victim, severity, personality, and current emotions.
 */
export function computeWitnessReactionWeights(
  bystander: NpcState,
  event: NpcWitnessEvent,
  distToIncident: number
): WitnessReactionWeights {
  const isKill = event.severity === 'KILL';
  const maxRange = isKill ? NPC_CONFIG.witnessKillRangeM : NPC_CONFIG.witnessHitRangeM;
  const prox = clamp(1 - distToIncident / Math.max(0.01, maxRange), 0, 1);
  const bravery = bystander.personality.bravery;
  const angerFactor = bystander.emotions.anger / 100;
  const fearFactor = bystander.emotions.fear / 100;
  const grudgeFactor = bystander.memory.grudgeLevel / 100;

  let fight = 0;
  let flee = 0;
  let watch = 0;
  let ignore = 0;

  if (bystander.role === 'GUARD') {
    const closeGuard = distToIncident <= (isKill ? 8.5 : 6.0);
    fight = (isKill ? 60 : 46) + prox * 22 + bravery * 14 + (angerFactor + grudgeFactor) * 18;
    flee = (isKill ? 12 : 8) + (1 - bravery) * 10 + fearFactor * 14;
    watch = (isKill ? 20 : 32) - prox * 8;
    ignore = closeGuard ? 0 : isKill ? 5 : 10;
  } else if (bystander.role === 'FARMER') {
    fight = (isKill ? 24 : 18) + prox * 14 + bravery * 16 + (angerFactor + grudgeFactor) * 16;
    flee = (isKill ? 46 : 32) + (1 - bravery) * 18 + fearFactor * 18;
    watch = (isKill ? 24 : 34) + (1 - prox) * 6;
    ignore = isKill ? 4 : 14;
  } else {
    // CITIZEN
    fight = (isKill ? 18 : 12) + prox * 12 + bravery * 14 + (angerFactor + grudgeFactor) * 14;
    flee = (isKill ? 50 : 38) + (1 - bravery) * 20 + fearFactor * 20;
    watch = (isKill ? 26 : 34) + (1 - prox) * 6;
    ignore = isKill ? 4 : 14;
  }

  return {
    fight: Math.max(0, fight),
    flee: Math.max(0, flee),
    watch: Math.max(0, watch),
    ignore: Math.max(0, ignore),
  };
}

/** Draws a single weighted reaction outcome from `rng()` in `[0, 1)`. */
export function rollWeightedWitnessReaction(
  weights: WitnessReactionWeights,
  rng: () => number = Math.random
): NpcWitnessReaction {
  const total = weights.fight + weights.flee + weights.watch + weights.ignore;
  if (total <= 0) return 'WATCH_REACT';
  let r = clamp(rng(), 0, 0.9999999) * total;
  if (r < weights.fight) return 'FIGHT';
  r -= weights.fight;
  if (r < weights.flee) return 'FLEE';
  r -= weights.flee;
  if (r < weights.watch) return 'WATCH_REACT';
  return 'IGNORE';
}

/**
 * Evaluates a weighted probabilistic reaction for a single witness NPC when a
 * WITNESS_ASSAULT (<=16m) or WITNESS_KILL (<=22m) event fires.
 * Enforces a per-event decision cooldown so NPCs never re-roll every frame.
 */
export function reactNpcToWitnessEvent(
  bystander: NpcState,
  event: NpcWitnessEvent,
  benchSlots?: BenchSlot[],
  rng: () => number = Math.random
): boolean {
  if (bystander.id === event.victimId || bystander.aiState === 'KNOCKED_OUT') return false;
  if (bystander.questProtected) {
    bystander.lookAtAlertTimer = 2.4;
    bystander.lookAtAlertX = event.position.x;
    bystander.lookAtAlertZ = event.position.z;
    return false;
  }

  const isKill = event.severity === 'KILL';
  const withinCooldown =
    bystander.witnessDecisionCooldownTimer > 0 ||
    Math.abs(event.timestamp - bystander.lastWitnessEventAt) <
      NPC_CONFIG.witnessDecisionCooldownSec;
  const isEscalationToKill = isKill && bystander.lastWitnessSeverity !== 'KILL';
  if (withinCooldown && !isEscalationToKill) return false;

  const wasChattingWithVictim = bystander.chatPartnerId === event.victimId;
  const maxRange = isKill ? NPC_CONFIG.witnessKillRangeM : NPC_CONFIG.witnessHitRangeM;
  const distToIncident = Math.hypot(
    event.position.x - bystander.x,
    event.position.z - bystander.z
  );
  if (!wasChattingWithVictim && distToIncident > maxRange) return false;

  // Record cooldown timestamp before evaluating so same event won't re-roll repeatedly
  bystander.witnessDecisionCooldownTimer = NPC_CONFIG.witnessDecisionCooldownSec;
  bystander.lastWitnessEventAt = event.timestamp;
  bystander.lastWitnessSeverity = event.severity;

  // Committed witness stance: NEVER re-roll or flip between FIGHT and FLEE during the same conflict
  if (bystander.combatLocked && bystander.combatStance !== 'NONE') {
    bystander.combatReleaseTimer = NPC_CONFIG.combatStanceReleaseSec;
    bystander.lookAtAlertTimer = isKill ? 4.2 : 2.8;
    bystander.lookAtAlertX = event.position.x;
    bystander.lookAtAlertZ = event.position.z;
    if (isKill) {
      bystander.emotions.trust = clamp100(bystander.emotions.trust - 30);
      bystander.memory.grudgeLevel = clamp100(bystander.memory.grudgeLevel + 28);
      if (bystander.combatStance === 'FIGHT') {
        bystander.emotions.anger = clamp100(bystander.emotions.anger + 45);
        bystander.aiState = 'FIGHT';
        if (bystander.combatPhase === 'NONE') {
          bystander.combatPhase = 'FIGHT_APPROACH';
        }
        bystander.stateTimer = Math.max(bystander.stateTimer, 11.5);
        bystander.lastLine = `¡No! ¡Vas a pagar por ${event.victimName}!`;
        bystander.lineTimer = NPC_CONFIG.lineToastSec;
      } else {
        bystander.emotions.fear = clamp100(bystander.emotions.fear + 45);
        bystander.aiState = 'FLEE';
        bystander.isBeingPursued = true;
        bystander.fleeCooldown = Math.max(bystander.fleeCooldown, 5.0);
        bystander.stateTimer = Math.max(bystander.stateTimer, 8.5);
        bystander.lastLine = `¡Mató a ${event.victimName}! ¡Corran!`;
        bystander.lineTimer = NPC_CONFIG.lineToastSec;
      }
    }
    return true;
  }

  let reaction: NpcWitnessReaction;
  if (bystander.behaviorMode === 'HUIDA') {
    reaction = 'FLEE';
  } else if (bystander.behaviorMode === 'PELEA') {
    reaction = 'FIGHT';
  } else {
    const weights = computeWitnessReactionWeights(bystander, event, distToIncident);
    reaction = rollWeightedWitnessReaction(weights, rng);
  }

  // IGNORE: keep routine, bench slot, and work station intact
  if (reaction === 'IGNORE' && !wasChattingWithVictim) {
    return false;
  }
  if (reaction === 'IGNORE' && wasChattingWithVictim) {
    reaction = 'WATCH_REACT';
  }

  // Break chat immediately when committing to any visible witness reaction
  if (bystander.aiState === 'NPC_CHAT' || wasChattingWithVictim) {
    bystander.chatPartnerId = null;
    bystander.chatLine = '';
    bystander.chatTurnTimer = 0;
    bystander.socialCooldown = Math.max(bystander.socialCooldown, NPC_CONFIG.socialCooldownSec);
  }

  // Immediately turn head/gaze alert toward the assault or kill position
  bystander.lookAtAlertTimer = isKill ? 4.2 : 2.8;
  bystander.lookAtAlertX = event.position.x;
  bystander.lookAtAlertZ = event.position.z;

  // Interrupt any bench, work, bag-training, breather, inspect, or chat routine cleanly
  if (
    bystander.benchSlotId ||
    bystander.aiState === 'SITTING' ||
    bystander.aiState === 'SIT_DOWN' ||
    bystander.aiState === 'STAND_UP' ||
    bystander.aiState === 'GO_TO_BENCH'
  ) {
    if (bystander.aiState === 'SITTING' || bystander.aiState === 'SIT_DOWN') {
      bystander.z = Math.max(bystander.z, GYM_PROPS.bench.maxZ + 0.36);
    }
    releaseNpcBenchSlot(bystander, benchSlots);
    bystander.sitProgress = 0;
  }

  bystander.dialogOpen = false;
  bystander.activeStationId = null;
  bystander.workBedIndex = null;
  bystander.atStation = false;
  bystander.trainBagStrikesLeft = 0;
  bystander.combatPhase = 'NONE';
  bystander.combatTimer = 0;
  bystander.attackDidHit = false;
  bystander.dwellTimer = 0;
  bystander.routineCooldown = 0;
  bystander.calmTimer = NPC_CONFIG.calmDelaySec;
  bystander.memory.lastWarnAt = event.timestamp;

  const trustDrop = isKill ? 36 : 14;
  bystander.emotions.trust = clamp100(bystander.emotions.trust - trustDrop);
  bystander.memory.grudgeLevel = clamp100(
    bystander.memory.grudgeLevel + (isKill ? 34 : 12)
  );

  if (reaction === 'FIGHT') {
    bystander.combatStance = 'FIGHT';
    bystander.combatLocked = true;
    bystander.combatReleaseTimer = NPC_CONFIG.combatStanceReleaseSec;
    bystander.emotions.anger = clamp100(bystander.emotions.anger + (isKill ? 68 : 34));
    bystander.emotions.fear = clamp100(bystander.emotions.fear + (isKill ? 14 : 8));
    bystander.aiState = 'FIGHT';
    bystander.combatPhase = 'FIGHT_APPROACH';
    bystander.stateTimer = isKill ? 11.5 : 8.0;
    bystander.fleeCooldown = 0;
    bystander.lastLine = isKill
      ? `¡No! ¡Vas a pagar por ${event.victimName}!`
      : `¡Oye, deja a ${event.victimName} en paz!`;
    bystander.lineTimer = NPC_CONFIG.lineToastSec;
    return true;
  }

  if (reaction === 'FLEE') {
    bystander.combatStance = 'FLEE';
    bystander.combatLocked = true;
    bystander.combatReleaseTimer = NPC_CONFIG.combatStanceReleaseSec;
    bystander.emotions.fear = clamp100(bystander.emotions.fear + (isKill ? 70 : 38));
    bystander.emotions.anger = clamp100(bystander.emotions.anger + (isKill ? 16 : 8));
    bystander.aiState = 'FLEE';
    bystander.stateTimer = isKill ? 8.5 : 5.5;
    bystander.fleeCooldown = isKill ? 5.0 : 3.5;
    bystander.isBeingPursued = isKill;
    bystander.lastLine = isKill
      ? `¡Mató a ${event.victimName}! ¡Corran!`
      : `¡Cuidado! ¡Me voy de aquí!`;
    bystander.lineTimer = NPC_CONFIG.lineToastSec;
    return true;
  }

  // WATCH_REACT: pause task, look/step cautiously toward/away from incident without committing
  bystander.emotions.fear = clamp100(bystander.emotions.fear + (isKill ? 28 : 14));
  bystander.emotions.anger = clamp100(bystander.emotions.anger + (isKill ? 22 : 10));
  bystander.aiState = 'WATCH_REACT';
  bystander.stateTimer = isKill
    ? NPC_CONFIG.witnessWatchDurationKillSec
    : NPC_CONFIG.witnessWatchDurationHitSec;
  bystander.lastLine = isKill
    ? `¿Qué hiciste? ¡${event.victimName}!`
    : `¡Ey! ¿Qué está pasando ahí?`;
  bystander.lineTimer = NPC_CONFIG.lineToastSec;
  return true;
}

/** Broadcasts a WITNESS_ASSAULT / WITNESS_KILL event to every living bystander NPC in range. */
export function broadcastNpcWitnessEvent(
  npcs: readonly NpcState[],
  event: NpcWitnessEvent,
  benchSlots?: BenchSlot[],
  rng: () => number = Math.random
): number {
  let reacted = 0;
  for (let i = 0; i < npcs.length; i++) {
    if (reactNpcToWitnessEvent(npcs[i], event, benchSlots, rng)) {
      reacted += 1;
    }
  }
  return reacted;
}

/**
 * Backward-compatible wrapper around reactNpcToWitnessEvent for witness alerts.
 */
export function interruptNpcSocialAndReact(
  bystander: NpcState,
  victimId: string,
  victimName: string,
  nowSec: number,
  benchSlots?: BenchSlot[],
  incidentX?: number,
  incidentZ?: number,
  severity: NpcWorldEventSeverity = 'HIT',
  rng: () => number = Math.random
): void {
  const posX = Number.isFinite(incidentX) ? Number(incidentX) : bystander.x;
  const posZ = Number.isFinite(incidentZ) ? Number(incidentZ) : bystander.z;
  reactNpcToWitnessEvent(
    bystander,
    {
      type: severity === 'KILL' ? 'WITNESS_KILL' : 'WITNESS_ASSAULT',
      perpetrator: 'PLAYER',
      victimId,
      victimName,
      position: { x: posX, z: posZ },
      severity,
      timestamp: nowSec,
    },
    benchSlots,
    rng
  );
}

/** Triggers player-initiated conversation (`Hablar`), returning the offline dialogue line. */
export function triggerNpcTalk(
  npc: NpcState,
  player: NpcPlayerSnapshot,
  nowSec: number,
  provider: NpcDialogueProvider = defaultNpcDialogueProvider
): string | null {
  if (npc.aiState === 'KNOCKED_OUT') return null;

  npc.memory.lastSpokenAt = nowSec;
  npc.memory.playerWasCrouching = player.crouching;

  if (
    npc.aiState !== 'FLEE' &&
    npc.aiState !== 'WARN' &&
    npc.aiState !== 'FIGHT' &&
    npc.aiState !== 'CORNERED' &&
    npc.aiState !== 'SITTING' &&
    npc.aiState !== 'SIT_DOWN' &&
    npc.aiState !== 'STAND_UP'
  ) {
    npc.chatPartnerId = null;
    npc.chatLine = '';
    npc.aiState = 'TALK';
    npc.stateTimer = 4.5;
    npc.emotions.trust = clamp100(npc.emotions.trust + 4);
  }

  npc.dialogOpen = true;
  const line = generateNpcDialogue(
    npc,
    {
      trigger: 'TALK',
      playerCrouching: player.crouching,
      hitsTaken: npc.memory.hitsTaken,
      hpRatio: npc.hp / Math.max(1, npc.maxHp),
    },
    provider
  );
  npc.lastLine = line;
  npc.lineTimer = 0;
  return line;
}

export function closeNpcDialog(npc: NpcState): void {
  npc.dialogOpen = false;
  if (npc.aiState === 'TALK') {
    npc.aiState = 'IDLE';
    npc.stateTimer = 0;
  }
}

function resolveCircleVsBox(
  x: number,
  z: number,
  radius: number,
  b: NpcObstacleBox
): { x: number; z: number; collided: boolean } {
  const closestX = clamp(x, b.minX, b.maxX);
  const closestZ = clamp(z, b.minZ, b.maxZ);
  const dx = x - closestX;
  const dz = z - closestZ;
  const distSq = dx * dx + dz * dz;
  if (distSq >= radius * radius) {
    return { x, z, collided: false };
  }
  const dist = Math.sqrt(distSq);
  if (dist > 0.0001) {
    const push = radius - dist;
    return {
      x: x + (dx / dist) * push,
      z: z + (dz / dist) * push,
      collided: true,
    };
  }
  // Center inside box: push out along nearest edge
  const dMinX = Math.abs(x - b.minX);
  const dMaxX = Math.abs(b.maxX - x);
  const dMinZ = Math.abs(z - b.minZ);
  const dMaxZ = Math.abs(b.maxZ - z);
  const minD = Math.min(dMinX, dMaxX, dMinZ, dMaxZ);
  if (minD === dMinX) return { x: b.minX - radius, z, collided: true };
  if (minD === dMaxX) return { x: b.maxX + radius, z, collided: true };
  if (minD === dMinZ) return { x, z: b.minZ - radius, collided: true };
  return { x, z: b.maxZ + radius, collided: true };
}

const FAN_PROBE_ANGLES_RAD = [
  0,
  (35 * Math.PI) / 180,
  (-35 * Math.PI) / 180,
  (75 * Math.PI) / 180,
  (-75 * Math.PI) / 180,
  (120 * Math.PI) / 180,
  (-120 * Math.PI) / 180,
  Math.PI,
] as const;

function boxBlocksAtY(b: NpcObstacleBox, y: number): boolean {
  const h = b.height ?? 2.0;
  return h > y + 0.14;
}

function pointBlocked(
  x: number,
  z: number,
  y: number,
  radius: number,
  obstacles: readonly NpcObstacleBox[]
): NpcObstacleBox | null {
  const maxPos = GYM_PROPS.arenaHalfSize - 1.25;
  if (Math.abs(x) > maxPos || Math.abs(z) > maxPos) {
    return { id: 'arena_wall', minX: -999, maxX: 999, minZ: -999, maxZ: 999, height: 10 };
  }
  for (let i = 0; i < obstacles.length; i++) {
    const b = obstacles[i];
    if (!boxBlocksAtY(b, y)) continue;
    const cx = clamp(x, b.minX, b.maxX);
    const cz = clamp(z, b.minZ, b.maxZ);
    const dx = x - cx;
    const dz = z - cz;
    if (dx * dx + dz * dz < (radius + 0.06) * (radius + 0.06)) {
      return b;
    }
  }
  return null;
}

export function detectObstacleAhead(
  x: number,
  z: number,
  y: number,
  dirX: number,
  dirZ: number,
  radius: number,
  obstacles: readonly NpcObstacleBox[],
  lookAhead = 1.25
): { blocker: NpcObstacleBox | null; hitDist: number } {
  const steps = 4;
  for (let s = 1; s <= steps; s++) {
    const d = (lookAhead * s) / steps;
    const hit = pointBlocked(x + dirX * d, z + dirZ * d, y, radius, obstacles);
    if (hit) return { blocker: hit, hitDist: d };
  }
  return { blocker: null, hitDist: lookAhead };
}

export function probeEscapeDirection(
  npc: NpcState,
  player: NpcPlayerSnapshot,
  obstacles: readonly NpcObstacleBox[],
  baseDirX: number,
  baseDirZ: number
): { dirX: number; dirZ: number; hasExit: boolean; blocker: NpcObstacleBox | null; score: number } {
  const baseAngle = Math.atan2(baseDirX, baseDirZ);
  let bestScore = -1e9;
  let bestDirX = baseDirX;
  let bestDirZ = baseDirZ;
  let anyFree = false;
  let forwardBlocker: NpcObstacleBox | null = null;

  for (let i = 0; i < FAN_PROBE_ANGLES_RAD.length; i++) {
    const offsetAngle = FAN_PROBE_ANGLES_RAD[i];
    const ang = baseAngle + offsetAngle;
    const dx = Math.sin(ang);
    const dz = Math.cos(ang);
    const probe = detectObstacleAhead(
      npc.x,
      npc.z,
      npc.y,
      dx,
      dz,
      npc.radius,
      obstacles,
      NPC_CONFIG.probeDistanceM
    );
    if (i === 0) forwardBlocker = probe.blocker;

    const endX = npc.x + dx * NPC_CONFIG.probeDistanceM;
    const endZ = npc.z + dz * NPC_CONFIG.probeDistanceM;
    const newDist = Math.hypot(endX - player.x, endZ - player.z);
    const curDist = Math.hypot(npc.x - player.x, npc.z - player.z);
    const distGain = newDist - curDist;

    const clearBonus = probe.blocker ? -2.8 + probe.hitDist * 0.8 : 2.6;
    const alignBonus = (dx * baseDirX + dz * baseDirZ) * 0.55;
    const continuityBonus =
      npc.escapeDirTimer > 0 ? (dx * npc.escapeDirX + dz * npc.escapeDirZ) * 0.75 : 0;
    // Hysteresis bonus keeps chosen left (+1) / right (-1) evasion side locked for ~1.25s
    const candidateSide: -1 | 0 | 1 =
      Math.abs(offsetAngle) < 0.05 ? 0 : offsetAngle > 0 ? 1 : -1;
    const sideLockBonus =
      npc.steerSideLockTimer > 0 && npc.steerSideLock !== 0 && candidateSide === npc.steerSideLock
        ? 1.65
        : npc.steerSideLockTimer > 0 && npc.steerSideLock !== 0 && candidateSide === -npc.steerSideLock
          ? -1.1
          : 0;

    // Slight preference for valid non-blocked corridor even if it angles sideways
    const score = clearBonus + distGain * 0.95 + alignBonus + continuityBonus + sideLockBonus;
    if (!probe.blocker) anyFree = true;
    if (score > bestScore) {
      bestScore = score;
      bestDirX = dx;
      bestDirZ = dz;
    }
  }

  return {
    dirX: bestDirX,
    dirZ: bestDirZ,
    hasExit: anyFree,
    blocker: forwardBlocker,
    score: bestScore,
  };
}

/**
 * Selects a locked lateral evasion vector with hysteresis (steerSideLock + steerSideLockTimer)
 * so NPCs never toggle left/right frame-by-frame and spin around obstacles.
 */
function pickHystereticSteerDir(
  npc: NpcState,
  player: NpcPlayerSnapshot,
  obstacles: readonly NpcObstacleBox[],
  baseDirX: number,
  baseDirZ: number
): { dirX: number; dirZ: number; hasExit: boolean } {
  const probed = probeEscapeDirection(npc, player, obstacles, baseDirX, baseDirZ);
  if (!probed.hasExit) {
    return { dirX: baseDirX, dirZ: baseDirZ, hasExit: false };
  }
  const crossY = baseDirZ * probed.dirX - baseDirX * probed.dirZ;
  if (npc.steerSideLockTimer <= 0 && Math.abs(crossY) > 0.08) {
    npc.steerSideLock = crossY > 0 ? 1 : -1;
    npc.steerSideLockTimer = NPC_ROUTINE_TIMING.steerSideLockSec;
  }
  npc.escapeDirX = probed.dirX;
  npc.escapeDirZ = probed.dirZ;
  npc.escapeDirTimer = Math.max(npc.escapeDirTimer, 0.5);
  return { dirX: probed.dirX, dirZ: probed.dirZ, hasExit: true };
}

function resetSpinTracking(npc: NpcState): void {
  npc.spinTimer = 0;
  npc.spinYawAccum = 0;
  npc.spinRefX = npc.x;
  npc.spinRefZ = npc.z;
}

/**
 * Detects spinning-in-place (high |deltaYaw| with < 0.15m movement over ~0.8s).
 * Returns true when an immediate unstuck action (pause turn, short backstep or NPC_JUMP, flip lock) fired.
 */
function checkAndRecoverFromSpin(
  npc: NpcState,
  yawDeltaAbs: number,
  blocker: NpcObstacleBox | null,
  obstacles: readonly NpcObstacleBox[],
  dt: number
): boolean {
  npc.spinTimer += dt;
  npc.spinYawAccum += yawDeltaAbs;
  const moved = Math.hypot(npc.x - npc.spinRefX, npc.z - npc.spinRefZ);
  if (moved >= NPC_ROUTINE_TIMING.spinMaxMoveM) {
    resetSpinTracking(npc);
    return false;
  }
  if (
    npc.spinTimer >= NPC_ROUTINE_TIMING.spinWindowSec &&
    npc.spinYawAccum >= NPC_ROUTINE_TIMING.spinMinYawAccumRad
  ) {
    npc.spinPauseTimer = NPC_ROUTINE_TIMING.spinPauseSec;
    npc.steerSideLock = npc.steerSideLock === 1 ? -1 : 1;
    npc.steerSideLockTimer = NPC_ROUTINE_TIMING.steerSideLockSec;
    npc.escapeDirTimer = 0;
    resetSpinTracking(npc);

    if (
      blocker &&
      blocker.id !== 'arena_wall' &&
      (blocker.height ?? 2.0) <= NPC_CONFIG.jumpableHeight &&
      npc.grounded &&
      npc.jumpCooldown <= 0
    ) {
      triggerNpcJump(npc);
    } else {
      // Short clean backward step away from current facing to unhook obstacle corner
      const backX = npc.x - Math.sin(npc.yaw) * 0.34;
      const backZ = npc.z - Math.cos(npc.yaw) * 0.34;
      if (!pointBlocked(backX, backZ, npc.y, npc.radius * 0.85, obstacles)) {
        npc.x = backX;
        npc.z = backZ;
      }
      npc.vx = 0;
      npc.vz = 0;
      npc.speed = 0;
    }
    return true;
  }
  return false;
}

function chooseDifferentRoamWaypoint(
  currentX: number | null,
  currentZ: number | null,
  npc: NpcState,
  obstacles: readonly NpcObstacleBox[],
  seed: number
): { x: number; z: number } {
  const count = ROAM_WAYPOINTS.length;
  const start = Math.abs(Math.floor(seed)) % count;
  for (let i = 0; i < count; i++) {
    const wp = ROAM_WAYPOINTS[(start + i) % count];
    if (
      currentX !== null &&
      currentZ !== null &&
      Math.hypot(wp.x - currentX, wp.z - currentZ) < 1.2
    ) {
      continue;
    }
    if (!pointBlocked(wp.x, wp.z, npc.y, npc.radius * 0.8, obstacles)) {
      return wp;
    }
  }
  return ROAM_WAYPOINTS[start];
}

function chooseFlankWaypoint(
  npc: NpcState,
  blocker: NpcObstacleBox,
  player: NpcPlayerSnapshot,
  obstacles: readonly NpcObstacleBox[]
): { x: number; z: number } | null {
  if (blocker.id === 'arena_wall') return null;
  const pad = npc.radius + 0.65;
  const candidates = [
    { x: blocker.minX - pad, z: blocker.minZ - pad },
    { x: blocker.maxX + pad, z: blocker.minZ - pad },
    { x: blocker.minX - pad, z: blocker.maxZ + pad },
    { x: blocker.maxX + pad, z: blocker.maxZ + pad },
  ];
  let best: { x: number; z: number } | null = null;
  let bestScore = -1e9;
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (pointBlocked(c.x, c.z, npc.y, npc.radius, obstacles)) continue;
    const awayFromPlayer = Math.hypot(c.x - player.x, c.z - player.z);
    const travel = Math.hypot(c.x - npc.x, c.z - npc.z);
    if (travel < 0.6 || travel > 6.5) continue;
    const score = awayFromPlayer * 1.15 - travel * 0.35;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

export function triggerNpcJump(npc: NpcState): boolean {
  if (!npc.grounded || npc.jumping || npc.jumpCooldown > 0 || npc.aiState === 'KNOCKED_OUT') {
    return false;
  }
  npc.jumping = true;
  npc.grounded = false;
  npc.vy = NPC_CONFIG.jumpVelocity;
  npc.jumpStartY = npc.y;
  npc.jumpCooldown = NPC_CONFIG.jumpCooldownSec;
  return true;
}

function resetNpcStuckTracking(npc: NpcState): void {
  npc.stuckTimer = 0;
  npc.progressCheckTimer = 0;
  npc.lastProgressX = npc.x;
  npc.lastProgressZ = npc.z;
  npc.stuckRetries = 0;
  npc.collisionStreak = 0;
}

/**
 * Evaluates local AI rules, natural emotion decay, proximity reactions, obstacle-avoiding flee,
 * and knockout collapse progression.
 */
export function stepNpcBrain(
  npc: NpcState,
  player: NpcPlayerSnapshot,
  obstacles: readonly NpcObstacleBox[],
  dt: number,
  nowSec: number,
  provider: NpcDialogueProvider = defaultNpcDialogueProvider,
  benchSlots?: BenchSlot[],
  allNpcs?: NpcState[],
  farmState?: FarmZoneState
): NpcStepResult {
  const safeDt = clamp(dt, 0, 0.05);
  npc.animTime += safeDt;
  npc.hitFlashTimer = Math.max(0, npc.hitFlashTimer - safeDt);
  npc.hitRecoilTimer = Math.max(0, npc.hitRecoilTimer - safeDt);
  stepNpcNeeds(npc.needs, npc.aiState, safeDt);
  if (npc.lineTimer > 0) {
    npc.lineTimer = Math.max(0, npc.lineTimer - safeDt);
  }

  const dxToPlayer = player.x - npc.x;
  const dzToPlayer = player.z - npc.z;
  const dist = Math.hypot(dxToPlayer, dzToPlayer);
  npc.distanceToPlayer = dist;
  npc.nearPlayer = !player.dead && npc.aiState !== 'KNOCKED_OUT' && dist <= NPC_CONFIG.talkRange;

  if (npc.aiState === 'KNOCKED_OUT') {
    npc.vx = 0;
    npc.vy = 0;
    npc.vz = 0;
    npc.speed = 0;
    npc.jumping = false;
    npc.dialogOpen = false;
    npc.combatPhase = 'NONE';
    npc.combatTimer = 0;
    npc.attackDidHit = false;
    // Monotonic smooth collapse to prone floor pose (no bounce/oscillation)
    npc.knockoutProgress = Math.min(1, npc.knockoutProgress + safeDt * 2.6);
    return {
      lineEmitted: null,
      trigger: null,
      stateChanged: false,
      attackHitEvent: null,
      bagHitEvent: null,
    };
  }

  const prevState = npc.aiState;
  let lineEmitted: string | null = null;
  let emittedTrigger: NpcDialogueTrigger | null = null;
  let attackHitEvent: NpcAttackHitEvent | null = null;
  let bagHitEvent: NpcBagHitEvent | null = null;

  const emitLine = (trigger: NpcDialogueTrigger, force = false): void => {
    if (!force && npc.dialogOpen) return;
    const line = generateNpcDialogue(
      npc,
      {
        trigger,
        playerCrouching: player.crouching,
        hitsTaken: npc.memory.hitsTaken,
        hpRatio: npc.hp / Math.max(1, npc.maxHp),
      },
      provider
    );
    npc.lastLine = line;
    npc.lineTimer = NPC_CONFIG.lineToastSec;
    npc.memory.lastSpokenAt = nowSec;
    lineEmitted = line;
    emittedTrigger = trigger;
  };

  // Cooldowns & timers
  if (npc.jumpCooldown > 0) npc.jumpCooldown = Math.max(0, npc.jumpCooldown - safeDt);
  if (npc.attackCooldownTimer > 0) {
    npc.attackCooldownTimer = Math.max(0, npc.attackCooldownTimer - safeDt);
  }
  if (npc.socialCooldown > 0) {
    npc.socialCooldown = Math.max(0, npc.socialCooldown - safeDt);
  }
  if (npc.routineTimer > 0) {
    npc.routineTimer = Math.max(0, npc.routineTimer - safeDt);
  }
  if (npc.dwellTimer > 0) {
    npc.dwellTimer = Math.max(0, npc.dwellTimer - safeDt);
  }
  if (npc.routineCooldown > 0) {
    npc.routineCooldown = Math.max(0, npc.routineCooldown - safeDt);
  }
  if (npc.flankTimer > 0) {
    npc.flankTimer = Math.max(0, npc.flankTimer - safeDt);
    if (npc.flankTimer <= 0) {
      npc.flankWaypointX = null;
      npc.flankWaypointZ = null;
    }
  }
  if (npc.escapeDirTimer > 0) {
    npc.escapeDirTimer = Math.max(0, npc.escapeDirTimer - safeDt);
  }
  if (npc.steerSideLockTimer > 0) {
    npc.steerSideLockTimer = Math.max(0, npc.steerSideLockTimer - safeDt);
    if (npc.steerSideLockTimer <= 0) {
      npc.steerSideLock = 0;
    }
  }
  if (npc.spinPauseTimer > 0) {
    npc.spinPauseTimer = Math.max(0, npc.spinPauseTimer - safeDt);
  }
  if (npc.trainBagCooldown > 0) {
    npc.trainBagCooldown = Math.max(0, npc.trainBagCooldown - safeDt);
  }
  if (npc.lookAtAlertTimer > 0) {
    npc.lookAtAlertTimer = Math.max(0, npc.lookAtAlertTimer - safeDt);
  }
  if (npc.witnessDecisionCooldownTimer > 0) {
    npc.witnessDecisionCooldownTimer = Math.max(0, npc.witnessDecisionCooldownTimer - safeDt);
  }
  if (npc.questHitCooldownTimer > 0) {
    npc.questHitCooldownTimer = Math.max(0, npc.questHitCooldownTimer - safeDt);
  }
  if (npc.corneredRetryTimer > 0) {
    npc.corneredRetryTimer = Math.max(0, npc.corneredRetryTimer - safeDt);
  }

  // Evaluate active pursuit: player within pursuitRange AND (recent hit, close while afraid,
  // velocity pointing toward NPC, or closing distance while facing NPC)
  const timeSinceHit = nowSec - npc.memory.lastHitAt;
  const distDelta = dist - npc.lastDistanceToPlayer;
  npc.lastDistanceToPlayer = dist;
  const activeThreatState = npc.aiState === 'FLEE' || npc.aiState === 'CORNERED';
  let pursuedNow = false;
  if (!player.dead && dist <= NPC_CONFIG.pursuitRange) {
    const recentHit = timeSinceHit <= NPC_CONFIG.pursuitRecentHitSec;
    const pvx = player.vx ?? 0;
    const pvz = player.vz ?? 0;
    const pSpeed = player.speed ?? Math.hypot(pvx, pvz);
    const toNpcX = dist > 0.001 ? -dxToPlayer / dist : 0;
    const toNpcZ = dist > 0.001 ? -dzToPlayer / dist : 0;
    const velToward =
      pSpeed >= 0.35 && ((pvx / (pSpeed || 1)) * toNpcX + (pvz / (pSpeed || 1)) * toNpcZ) > 0.35;
    const fx = Math.sin(player.yaw);
    const fz = Math.cos(player.yaw);
    const facingToward = fx * toNpcX + fz * toNpcZ > 0.55;
    const closingGap = distDelta < -0.005;

    if (
      recentHit ||
      (activeThreatState && (dist <= NPC_CONFIG.pursuitCloseRange || velToward || (facingToward && closingGap))) ||
      (npc.memory.hasBeenAttacked && npc.emotions.fear >= 35 && velToward)
    ) {
      pursuedNow = true;
    }
  }
  npc.isBeingPursued = pursuedNow;

  // Maintain calmTimer (7s) after pursuit ends and release locked combatStance after long calm (16s) or player death
  if (player.dead) {
    if (npc.combatLocked || npc.combatStance !== 'NONE') {
      clearNpcCombatStance(npc);
    }
  } else if (
    pursuedNow ||
    npc.aiState === 'FIGHT' ||
    npc.aiState === 'FLEE' ||
    npc.aiState === 'CORNERED'
  ) {
    if (npc.combatLocked) {
      npc.combatReleaseTimer = NPC_CONFIG.combatStanceReleaseSec;
    }
  } else if (npc.combatLocked && npc.calmTimer <= 0) {
    npc.combatReleaseTimer = Math.max(0, npc.combatReleaseTimer - safeDt);
    if (npc.combatReleaseTimer <= 0) {
      clearNpcCombatStance(npc);
    }
  }

  if (pursuedNow) {
    npc.calmTimer = NPC_CONFIG.calmDelaySec;
  } else if (npc.calmTimer > 0) {
    npc.calmTimer = Math.max(0, npc.calmTimer - safeDt);
  }

  // Natural emotion decay (fear locked while pursued OR while calmTimer > 0)
  if (!pursuedNow && npc.calmTimer <= 0 && timeSinceHit > 2.2) {
    const calmBonus = dist > NPC_CONFIG.greetRange ? 1.45 : 1.0;
    npc.emotions.fear = clamp100(npc.emotions.fear - NPC_CONFIG.fearDecayPerSec * calmBonus * safeDt);
    npc.emotions.anger = clamp100(npc.emotions.anger - NPC_CONFIG.angerDecayPerSec * calmBonus * safeDt);
    if (npc.emotions.fear < 18 && npc.emotions.anger < 18 && npc.emotions.trust < 50) {
      npc.emotions.trust = clamp100(npc.emotions.trust + NPC_CONFIG.trustRecoverPerSec * safeDt);
    }
  }
  // Grudge fades very slowly so NPC remembers prior aggression across calm cycles
  if (npc.memory.grudgeLevel > 0 && timeSinceHit > 12.0 && !pursuedNow) {
    npc.memory.grudgeLevel = Math.max(0, npc.memory.grudgeLevel - NPC_CONFIG.grudgeDecayPerSec * safeDt);
  }

  // Track player crouch state in short-term memory
  const enteredCrouchNear =
    player.crouching && !npc.memory.playerWasCrouching && dist <= NPC_CONFIG.greetRange;
  npc.memory.playerWasCrouching = player.crouching;

  if (npc.stateTimer > 0) {
    npc.stateTimer = Math.max(0, npc.stateTimer - safeDt);
  }
  if (npc.fleeCooldown > 0) {
    npc.fleeCooldown = Math.max(0, npc.fleeCooldown - safeDt);
  }

  // Vertical jump/gravity solver shared with walkableSurfaces
  if (npc.jumping || !npc.grounded) {
    npc.vy -= NPC_CONFIG.gravity * safeDt;
    npc.y += npc.vy * safeDt;
    const surf = getSurfaceHeightAt(npc.x, npc.z, npc.y, 0.04, 0.45, false);
    const groundY = surf.id === 'floor' ? 0 : surf.topY;
    if (npc.vy <= 0 && npc.y <= groundY + 0.03) {
      npc.y = groundY;
      npc.vy = 0;
      npc.jumping = false;
      npc.grounded = true;
    }
  } else {
    const surf = getSurfaceHeightAt(npc.x, npc.z, npc.y, 0.04, 0.45, false);
    const groundY = surf.id === 'floor' ? 0 : surf.topY;
    if (npc.y > groundY + 0.12) {
      npc.grounded = false;
      npc.vy = 0;
    } else {
      npc.y = groundY;
    }
  }

  // === STATE MACHINE ===
  if (
    (npc.role === 'QUEST_GIVER' || npc.role === 'MARINE_RECRUITER') &&
    npc.anchorX !== null &&
    npc.anchorZ !== null
  ) {
    // Anchored micro-routine within <= 1.5m radius; never leaves post to fight, flee, or roam far
    const maxR = Math.min(1.5, Math.max(0.4, npc.anchorRadiusM));
    if (npc.questHitCooldownTimer > 0) {
      npc.aiState = 'WATCH_REACT';
      npc.vx = damp(npc.vx, 0, 14, safeDt);
      npc.vz = damp(npc.vz, 0, 14, safeDt);
      npc.speed = Math.hypot(npc.vx, npc.vz);
      npc.walkPhase = 0;
    } else {
      if (npc.aiState !== 'IDLE' && npc.aiState !== 'ROAM' && npc.aiState !== 'TALK') {
        npc.aiState = 'IDLE';
        npc.routineTimer = 3.2;
      }
      if (npc.routineTimer <= 0 && !npc.dialogOpen) {
        if (npc.aiState === 'IDLE') {
          const angle = (npc.routineCycle * 2.15 + nowSec * 0.25) % (Math.PI * 2);
          const distR = maxR * (0.45 + ((npc.routineCycle * 37) % 10) * 0.045);
          npc.roamTargetX = npc.anchorX + Math.cos(angle) * distR;
          npc.roamTargetZ = npc.anchorZ + Math.sin(angle) * distR;
          npc.aiState = 'ROAM';
          npc.routineTimer = 3.4;
          npc.routineCycle += 1;
        } else {
          npc.aiState = 'IDLE';
          npc.roamTargetX = null;
          npc.roamTargetZ = null;
          npc.routineTimer = 4.2;
        }
      }
      if (npc.aiState === 'ROAM' && npc.roamTargetX !== null && npc.roamTargetZ !== null) {
        const tx = npc.roamTargetX - npc.x;
        const tz = npc.roamTargetZ - npc.z;
        const tdist = Math.hypot(tx, tz);
        if (tdist <= 0.2) {
          npc.aiState = 'IDLE';
          npc.vx = 0;
          npc.vz = 0;
          npc.speed = 0;
          npc.walkPhase = 0;
          npc.routineTimer = 4.5;
        } else {
          const spd = 0.65;
          const nx = tx / tdist;
          const nz = tz / tdist;
          npc.vx = nx * spd;
          npc.vz = nz * spd;
          npc.x += npc.vx * safeDt;
          npc.z += npc.vz * safeDt;
          npc.speed = spd;
          npc.walkPhase += 4.2 * safeDt;
          npc.yaw = dampYawWithDeadzone(npc.yaw, Math.atan2(nx, nz), 6.5, safeDt);
        }
      } else {
        npc.vx = damp(npc.vx, 0, 14, safeDt);
        npc.vz = damp(npc.vz, 0, 14, safeDt);
        npc.speed = Math.hypot(npc.vx, npc.vz);
        npc.walkPhase = 0;
        if (!player.dead && dist <= NPC_CONFIG.greetRange + 1.8 && dist > 0.1) {
          npc.yaw = dampYawWithDeadzone(
            npc.yaw,
            Math.atan2(dxToPlayer, dzToPlayer),
            6.5,
            safeDt
          );
        } else if (npc.role === 'MARINE_RECRUITER') {
          npc.yaw = dampYawWithDeadzone(
            npc.yaw,
            MARINE_RECRUITER_ANCHOR.yaw,
            3.5,
            safeDt
          );
        }
      }
    }
    // Hard clamp inside anchorRadiusM (<= 1.5m)
    const adx = npc.x - npc.anchorX;
    const adz = npc.z - npc.anchorZ;
    const adist = Math.hypot(adx, adz);
    if (adist > maxR) {
      npc.x = npc.anchorX + (adx / adist) * maxR;
      npc.z = npc.anchorZ + (adz / adist) * maxR;
    }
  } else if (npc.aiState === 'FIGHT') {
    if (player.dead) {
      npc.aiState = 'IDLE';
      clearNpcCombatStance(npc);
      npc.combatPhase = 'NONE';
      npc.combatTimer = 0;
      npc.attackDidHit = false;
      npc.vx = 0;
      npc.vz = 0;
      npc.speed = 0;
      emitLine('FIGHT_VICTORY', true);
    } else if (npc.behaviorMode === 'HUIDA') {
      npc.aiState = 'FLEE';
      npc.combatPhase = 'NONE';
      npc.combatTimer = 0;
      npc.attackDidHit = false;
      npc.stateTimer = 6.0;
      npc.fleeCooldown = 4.0;
    } else if (
      npc.behaviorMode === 'AUTO' &&
      !npc.isBeingPursued &&
      npc.calmTimer <= 0 &&
      npc.emotions.anger < 24 &&
      npc.emotions.fear < 24 &&
      dist > NPC_CONFIG.greetRange
    ) {
      npc.aiState = 'IDLE';
      npc.combatPhase = 'NONE';
      npc.combatTimer = 0;
      npc.attackDidHit = false;
      npc.vx = 0;
      npc.vz = 0;
      npc.speed = 0;
      npc.routineTimer = Math.min(npc.routineTimer, 2.2);
      npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
      npc.routineCooldown = NPC_ROUTINE_TIMING.stationCooldownSec;
      emitLine('CALM_DOWN');
    } else {
      const toPlayerX = dist > 0.001 ? dxToPlayer / dist : 0;
      const toPlayerZ = dist > 0.001 ? dzToPlayer / dist : 1;
      const targetYaw = Math.atan2(dxToPlayer, dzToPlayer);
      npc.yaw += shortestAngle(npc.yaw, targetYaw) * Math.min(1, safeDt * 13);

      const heightDiff = Math.abs(player.y - npc.y);

      if (npc.combatPhase === 'NONE') {
        npc.combatPhase = 'FIGHT_APPROACH';
        npc.combatTimer = 0;
        npc.attackDidHit = false;
      }

      if (npc.combatPhase === 'FIGHT_APPROACH') {
        const chosenType: 'PUNCH' | 'KICK' =
          npc.memory.hitsTaken % 3 === 1 ? 'KICK' : 'PUNCH';
        const strikeRange =
          chosenType === 'KICK' ? NPC_CONFIG.fightKickRange : NPC_CONFIG.fightPunchRange;

        if (
          dist <= strikeRange &&
          heightDiff <= NPC_CONFIG.fightMaxHitHeightDiff &&
          npc.attackCooldownTimer <= 0 &&
          npc.grounded
        ) {
          npc.attackType = chosenType;
          npc.combatPhase = 'TELEGRAPH';
          npc.combatTimer =
            chosenType === 'KICK'
              ? NPC_CONFIG.fightTelegraphKickSec
              : NPC_CONFIG.fightTelegraphPunchSec;
          npc.attackDidHit = false;
          npc.vx = damp(npc.vx, 0, 16, safeDt);
          npc.vz = damp(npc.vz, 0, 16, safeDt);
          npc.speed = Math.hypot(npc.vx, npc.vz);
        } else if (npc.behaviorMode === 'AUTO' && dist > NPC_CONFIG.pursuitRange) {
          // Hold ground in guard when an AUTO fighter's opponent retreats far away
          npc.vx = damp(npc.vx, 0, 14, safeDt);
          npc.vz = damp(npc.vz, 0, 14, safeDt);
          npc.speed = Math.hypot(npc.vx, npc.vz);
        } else {
          let steerX = toPlayerX;
          let steerZ = toPlayerZ;

          // Reuse obstacle lookahead, jumpable hurdle leap & radial fan steering
          const forwardProbe = detectObstacleAhead(
            npc.x,
            npc.z,
            npc.y,
            steerX,
            steerZ,
            npc.radius,
            obstacles,
            1.25
          );
          if (
            forwardProbe.blocker &&
            forwardProbe.blocker.id !== 'arena_wall' &&
            (forwardProbe.blocker.height ?? 2.0) <= NPC_CONFIG.jumpableHeight &&
            npc.grounded &&
            npc.jumpCooldown <= 0 &&
            forwardProbe.hitDist <= 1.2
          ) {
            triggerNpcJump(npc);
          } else if (forwardProbe.blocker && npc.grounded) {
            const probed = probeEscapeDirection(npc, player, obstacles, steerX, steerZ);
            if (probed.hasExit) {
              steerX = probed.dirX;
              steerZ = probed.dirZ;
            }
          }

          const desiredSpeed =
            dist > NPC_CONFIG.fightStopDist
              ? NPC_CONFIG.fightApproachSpeed * (npc.hitRecoilTimer > 0 ? 0.5 : 1.0)
              : 0;
          npc.vx = damp(npc.vx, steerX * desiredSpeed, 11, safeDt);
          npc.vz = damp(npc.vz, steerZ * desiredSpeed, 11, safeDt);
          npc.x += npc.vx * safeDt;
          npc.z += npc.vz * safeDt;

          for (let i = 0; i < obstacles.length; i++) {
            const b = obstacles[i];
            if (!boxBlocksAtY(b, npc.y)) continue;
            const res = resolveCircleVsBox(npc.x, npc.z, npc.radius, b);
            if (res.collided) {
              npc.x = res.x;
              npc.z = res.z;
            }
          }
          const maxPos = GYM_PROPS.arenaHalfSize - 1.2;
          npc.x = clamp(npc.x, -maxPos, maxPos);
          npc.z = clamp(npc.z, -maxPos, maxPos);

          npc.speed = Math.hypot(npc.vx, npc.vz);
          if (npc.speed > 0.12 && npc.grounded) {
            npc.walkPhase += safeDt * (5.6 + npc.speed * 1.15);
          }
        }
      } else if (npc.combatPhase === 'TELEGRAPH') {
        npc.vx = damp(npc.vx, 0, 18, safeDt);
        npc.vz = damp(npc.vz, 0, 18, safeDt);
        npc.speed = Math.hypot(npc.vx, npc.vz);
        npc.combatTimer = Math.max(0, npc.combatTimer - safeDt);
        if (npc.combatTimer <= 0) {
          npc.combatPhase = 'NPC_ATTACK';
          npc.combatTimer = NPC_CONFIG.fightAttackDurationSec;
          npc.attackDidHit = false;
        }
      } else if (npc.combatPhase === 'NPC_ATTACK') {
        // Subtle forward step-in lunge on punch/kick
        const lunge = npc.combatTimer > NPC_CONFIG.fightAttackDurationSec * 0.5 ? 1.1 : 0;
        npc.vx = damp(npc.vx, toPlayerX * lunge, 14, safeDt);
        npc.vz = damp(npc.vz, toPlayerZ * lunge, 14, safeDt);
        npc.x += npc.vx * safeDt;
        npc.z += npc.vz * safeDt;
        for (let i = 0; i < obstacles.length; i++) {
          const b = obstacles[i];
          if (!boxBlocksAtY(b, npc.y)) continue;
          const res = resolveCircleVsBox(npc.x, npc.z, npc.radius, b);
          if (res.collided) {
            npc.x = res.x;
            npc.z = res.z;
          }
        }
        const maxPos = GYM_PROPS.arenaHalfSize - 1.2;
        npc.x = clamp(npc.x, -maxPos, maxPos);
        npc.z = clamp(npc.z, -maxPos, maxPos);
        npc.speed = Math.hypot(npc.vx, npc.vz);

        const elapsed = NPC_CONFIG.fightAttackDurationSec - npc.combatTimer;
        if (!npc.attackDidHit && elapsed >= 0.06 && elapsed <= 0.22) {
          const reach =
            npc.attackType === 'KICK'
              ? NPC_CONFIG.fightKickRange + 0.28
              : NPC_CONFIG.fightPunchRange + 0.28;
          if (dist <= reach && heightDiff <= NPC_CONFIG.fightMaxHitHeightDiff) {
            npc.attackDidHit = true;
            attackHitEvent = {
              damage:
                npc.attackType === 'KICK'
                  ? NPC_CONFIG.fightKickDamage
                  : NPC_CONFIG.fightPunchDamage,
              type: npc.attackType,
            };
          }
        }

        npc.combatTimer = Math.max(0, npc.combatTimer - safeDt);
        if (npc.combatTimer <= 0) {
          const cd =
            npc.attackType === 'KICK'
              ? NPC_CONFIG.fightCooldownKickSec
              : NPC_CONFIG.fightCooldownPunchSec;
          npc.combatPhase = 'COOLDOWN';
          npc.combatTimer = cd;
          npc.attackCooldownTimer = cd;
        }
      } else if (npc.combatPhase === 'COOLDOWN') {
        // Hold tight defensive guard with slight spacing back off when very close
        const backSpeed = dist < 1.35 ? -NPC_CONFIG.fightBackoffSpeed : 0;
        npc.vx = damp(npc.vx, toPlayerX * backSpeed, 10, safeDt);
        npc.vz = damp(npc.vz, toPlayerZ * backSpeed, 10, safeDt);
        npc.x += npc.vx * safeDt;
        npc.z += npc.vz * safeDt;
        for (let i = 0; i < obstacles.length; i++) {
          const b = obstacles[i];
          if (!boxBlocksAtY(b, npc.y)) continue;
          const res = resolveCircleVsBox(npc.x, npc.z, npc.radius, b);
          if (res.collided) {
            npc.x = res.x;
            npc.z = res.z;
          }
        }
        const maxPos = GYM_PROPS.arenaHalfSize - 1.2;
        npc.x = clamp(npc.x, -maxPos, maxPos);
        npc.z = clamp(npc.z, -maxPos, maxPos);
        npc.speed = Math.hypot(npc.vx, npc.vz);

        npc.combatTimer = Math.max(0, npc.combatTimer - safeDt);
        if (npc.combatTimer <= 0) {
          npc.combatPhase = 'FIGHT_APPROACH';
          npc.attackDidHit = false;
        }
      }
    }
  } else if (npc.aiState === 'CORNERED') {
    // Stop pushing walls; face player defensively/scared and retry periodically when an exit opens
    npc.vx = damp(npc.vx, 0, 16, safeDt);
    npc.vz = damp(npc.vz, 0, 16, safeDt);
    npc.speed = Math.hypot(npc.vx, npc.vz);

    if (!player.dead && dist > 0.05) {
      const targetYaw = Math.atan2(dxToPlayer, dzToPlayer);
      npc.yaw += shortestAngle(npc.yaw, targetYaw) * Math.min(1, safeDt * 10);
    }

    const canCalm = !npc.isBeingPursued && npc.calmTimer <= 0;
    const calmedDown = canCalm && npc.emotions.fear < 22 && npc.emotions.anger < 35;
    if (calmedDown) {
      npc.aiState = 'IDLE';
      resetNpcStuckTracking(npc);
      emitLine('CALM_DOWN');
    } else if (npc.corneredRetryTimer <= 0 || dist >= NPC_CONFIG.fleeSafeRange * 0.65) {
      npc.corneredRetryTimer = NPC_CONFIG.corneredRetrySec;
      const baseDirX = dist > 0.001 ? -dxToPlayer / dist : 1;
      const baseDirZ = dist > 0.001 ? -dzToPlayer / dist : 0;
      const probe = probeEscapeDirection(npc, player, obstacles, baseDirX, baseDirZ);
      if (probe.hasExit) {
        npc.aiState = 'FLEE';
        npc.escapeDirX = probe.dirX;
        npc.escapeDirZ = probe.dirZ;
        npc.escapeDirTimer = 0.85;
        npc.stateTimer = Math.max(npc.stateTimer, 3.0);
        resetNpcStuckTracking(npc);
      }
    }
  } else if (npc.aiState === 'FLEE') {
    const canCalm = !npc.isBeingPursued && npc.calmTimer <= 0;
    const safeReached = canCalm && dist >= NPC_CONFIG.fleeSafeRange && npc.fleeCooldown <= 0;
    const calmedDown = canCalm && npc.emotions.fear < 24 && npc.stateTimer <= 0;

    if (safeReached || calmedDown) {
      npc.aiState = npc.emotions.anger >= 40 ? 'WARN' : 'IDLE';
      npc.stateTimer = npc.aiState === 'WARN' ? 2.5 : 0;
      npc.vx = 0;
      npc.vz = 0;
      npc.speed = 0;
      npc.flankWaypointX = null;
      npc.flankWaypointZ = null;
      npc.flankTimer = 0;
      resetNpcStuckTracking(npc);
      if (npc.aiState === 'IDLE') {
        npc.routineTimer = Math.min(npc.routineTimer, 2.2);
        npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
        npc.routineCooldown = NPC_ROUTINE_TIMING.stationCooldownSec;
        emitLine('CALM_DOWN');
      }
    } else {
      // Base escape direction directly away from player
      const awayX = dist > 0.001 ? -dxToPlayer / dist : 1;
      const awayZ = dist > 0.001 ? -dzToPlayer / dist : 0;
      let dirX = awayX;
      let dirZ = awayZ;

      // Active lateral flank waypoint takes temporary priority (~2.0s)
      if (npc.flankWaypointX !== null && npc.flankWaypointZ !== null && npc.flankTimer > 0) {
        const wdx = npc.flankWaypointX - npc.x;
        const wdz = npc.flankWaypointZ - npc.z;
        const wdist = Math.hypot(wdx, wdz);
        if (wdist < 0.55) {
          npc.flankWaypointX = null;
          npc.flankWaypointZ = null;
          npc.flankTimer = 0;
        } else {
          dirX = wdx / wdist;
          dirZ = wdz / wdist;
        }
      } else if (npc.escapeDirTimer > 0) {
        dirX = npc.escapeDirX;
        dirZ = npc.escapeDirZ;
      }

      // Probe straight ahead along current steering direction
      const forwardProbe = detectObstacleAhead(
        npc.x,
        npc.z,
        npc.y,
        dirX,
        dirZ,
        npc.radius,
        obstacles,
        1.35
      );

      // Jump over low jumpable obstacle (hurdle / knee block / mid block) if clear cooldown
      if (
        forwardProbe.blocker &&
        forwardProbe.blocker.id !== 'arena_wall' &&
        (forwardProbe.blocker.height ?? 2.0) <= NPC_CONFIG.jumpableHeight &&
        npc.grounded &&
        npc.jumpCooldown <= 0 &&
        forwardProbe.hitDist <= 1.25
      ) {
        triggerNpcJump(npc);
      } else if (forwardProbe.blocker && npc.grounded) {
        // Fan radial probe (±35°, ±75°, ±120°, 180°) for best clear exit away from player
        const probed = probeEscapeDirection(npc, player, obstacles, awayX, awayZ);
        if (probed.hasExit) {
          dirX = probed.dirX;
          dirZ = probed.dirZ;
          npc.escapeDirX = dirX;
          npc.escapeDirZ = dirZ;
          npc.escapeDirTimer = 0.55;
        } else if (npc.stuckRetries >= NPC_CONFIG.stuckMaxRetries) {
          // Boxed in: switch cleanly to CORNERED without pushing walls
          npc.aiState = 'CORNERED';
          npc.vx = 0;
          npc.vz = 0;
          npc.speed = 0;
          npc.corneredRetryTimer = NPC_CONFIG.corneredRetrySec;
          emitLine('CORNERED');
        }
      }

      if (npc.aiState === 'FLEE') {
        const dLen = Math.hypot(dirX, dirZ) || 1;
        dirX /= dLen;
        dirZ /= dLen;

        const moveSpeed = NPC_CONFIG.fleeSpeed * (npc.hitRecoilTimer > 0 ? 0.45 : 1.0);
        npc.vx = damp(npc.vx, dirX * moveSpeed, 10, safeDt);
        npc.vz = damp(npc.vz, dirZ * moveSpeed, 10, safeDt);
        npc.x += npc.vx * safeDt;
        npc.z += npc.vz * safeDt;

        // Hard capsule-vs-AABB resolution skipping obstacles cleanly beneath jumping feet
        let collidedThisStep = false;
        let lastBlocker: NpcObstacleBox | null = null;
        for (let i = 0; i < obstacles.length; i++) {
          const b = obstacles[i];
          if (!boxBlocksAtY(b, npc.y)) continue;
          const res = resolveCircleVsBox(npc.x, npc.z, npc.radius, b);
          if (res.collided) {
            collidedThisStep = true;
            lastBlocker = b;
            npc.x = res.x;
            npc.z = res.z;
          }
        }

        const maxPos = GYM_PROPS.arenaHalfSize - 1.2;
        if (Math.abs(npc.x) >= maxPos || Math.abs(npc.z) >= maxPos) {
          collidedThisStep = true;
          npc.x = clamp(npc.x, -maxPos, maxPos);
          npc.z = clamp(npc.z, -maxPos, maxPos);
        }

        npc.collisionStreak = collidedThisStep ? npc.collisionStreak + 1 : 0;

        // Stuck detector: measure real displacement every 0.4s window
        npc.progressCheckTimer += safeDt;
        if (npc.progressCheckTimer >= NPC_CONFIG.stuckCheckWindowSec) {
          const moved = Math.hypot(npc.x - npc.lastProgressX, npc.z - npc.lastProgressZ);
          npc.lastProgressX = npc.x;
          npc.lastProgressZ = npc.z;
          npc.progressCheckTimer = 0;

          if (moved < NPC_CONFIG.stuckMinProgressM || npc.collisionStreak >= 6) {
            npc.stuckTimer += NPC_CONFIG.stuckCheckWindowSec;
            npc.stuckRetries += 1;

            const probed = probeEscapeDirection(npc, player, obstacles, awayX, awayZ);
            if (!probed.hasExit && npc.stuckRetries >= NPC_CONFIG.stuckMaxRetries) {
              // No valid exit anywhere after repeated retries -> CORNERED
              npc.aiState = 'CORNERED';
              npc.vx = 0;
              npc.vz = 0;
              npc.speed = 0;
              npc.corneredRetryTimer = NPC_CONFIG.corneredRetrySec;
              emitLine('CORNERED');
            } else if (
              lastBlocker &&
              (lastBlocker.height ?? 2.0) <= NPC_CONFIG.jumpableHeight &&
              npc.grounded &&
              npc.jumpCooldown <= 0
            ) {
              triggerNpcJump(npc);
            } else if (lastBlocker && npc.flankTimer <= 0) {
              const wp = chooseFlankWaypoint(npc, lastBlocker, player, obstacles);
              if (wp) {
                npc.flankWaypointX = wp.x;
                npc.flankWaypointZ = wp.z;
                npc.flankTimer = NPC_CONFIG.flankDurationSec;
              } else if (probed.hasExit) {
                npc.escapeDirX = probed.dirX;
                npc.escapeDirZ = probed.dirZ;
                npc.escapeDirTimer = 0.85;
              }
            } else if (probed.hasExit) {
              npc.escapeDirX = probed.dirX;
              npc.escapeDirZ = probed.dirZ;
              npc.escapeDirTimer = 0.85;
            }
          } else if (moved >= 0.25) {
            npc.stuckTimer = 0;
            npc.stuckRetries = 0;
          }
        }

        npc.speed = Math.hypot(npc.vx, npc.vz);
        if (npc.speed > 0.15) {
          const targetYaw = Math.atan2(npc.vx, npc.vz);
          npc.yaw += shortestAngle(npc.yaw, targetYaw) * Math.min(1, safeDt * 12);
          if (npc.grounded) {
            npc.walkPhase += safeDt * (6.2 + npc.speed * 1.15);
          }
        }
      }
    }
  } else if (
    npc.aiState === 'SIT_DOWN' ||
    npc.aiState === 'SITTING' ||
    npc.aiState === 'STAND_UP'
  ) {
    npc.vx = 0;
    npc.vz = 0;
    npc.vy = 0;
    npc.y = 0;
    npc.jumping = false;
    npc.grounded = true;
    npc.speed = 0;
    npc.atStation = false;
    const slot = benchSlots?.find((s) => s.id === npc.benchSlotId);
    if (slot) {
      npc.x = damp(npc.x, slot.seatX, 10, safeDt);
      npc.z = damp(npc.z, slot.seatZ, 10, safeDt);
      npc.yaw = dampYawWithDeadzone(npc.yaw, slot.seatYaw, 10, safeDt);
    }

    if (npc.aiState === 'SIT_DOWN') {
      npc.sitProgress = Math.min(
        1,
        npc.sitProgress + safeDt / NPC_CONFIG.sitDownDurationSec
      );
      if (npc.sitProgress >= 1) {
        npc.aiState = 'SITTING';
        npc.stateTimer =
          NPC_CONFIG.sitMinSec +
          (npc.personality.patience * (NPC_CONFIG.sitMaxSec - NPC_CONFIG.sitMinSec));
        npc.dwellTimer = NPC_ROUTINE_TIMING.minSitDwellSec;
      }
    } else if (npc.aiState === 'SITTING') {
      npc.sitProgress = 1;
      if (!npc.dialogOpen && npc.stateTimer <= 0 && npc.dwellTimer <= 0) {
        npc.aiState = 'STAND_UP';
      }
    } else {
      // STAND_UP
      npc.sitProgress = Math.max(
        0,
        npc.sitProgress - safeDt / NPC_CONFIG.standUpDurationSec
      );
      if (npc.sitProgress <= 0) {
        const exitX = slot ? slot.approachX : npc.x;
        const exitZ = slot ? slot.approachZ : GYM_PROPS.bench.maxZ + 0.36;
        releaseNpcBenchSlot(npc, benchSlots);
        npc.x = exitX;
        npc.z = exitZ;
        npc.aiState = 'ROAM';
        npc.routineTimer = 6.0;
        npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
        npc.routineCooldown = NPC_ROUTINE_TIMING.stationCooldownSec;
        const wp = ROAM_WAYPOINTS[Math.abs(Math.floor(nowSec * 3)) % ROAM_WAYPOINTS.length];
        npc.roamTargetX = wp.x;
        npc.roamTargetZ = wp.z;
      }
    }

    if (npc.dialogOpen && dist > NPC_CONFIG.talkRange + 1.6) {
      npc.dialogOpen = false;
    }
  } else if (npc.aiState === 'NPC_CHAT') {
    if (Math.hypot(npc.vx, npc.vz) < 0.02) {
      npc.vx = 0;
      npc.vz = 0;
      npc.speed = 0;
    } else {
      npc.vx = damp(npc.vx, 0, 14, safeDt);
      npc.vz = damp(npc.vz, 0, 14, safeDt);
      npc.speed = Math.hypot(npc.vx, npc.vz);
    }
    const partner = allNpcs?.find((n) => n.id === npc.chatPartnerId);
    if (
      !partner ||
      partner.aiState !== 'NPC_CHAT' ||
      partner.chatPartnerId !== npc.id ||
      npc.dialogOpen
    ) {
      npc.chatPartnerId = null;
      npc.chatLine = '';
      npc.aiState = 'ROAM';
      npc.routineTimer = 4.0;
      npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
      npc.routineCooldown = NPC_ROUTINE_TIMING.stationCooldownSec;
    } else {
      const pdx = partner.x - npc.x;
      const pdz = partner.z - npc.z;
      if (Math.hypot(pdx, pdz) > 0.05) {
        const targetYaw = Math.atan2(pdx, pdz);
        npc.yaw = dampYawWithDeadzone(npc.yaw, targetYaw, 8, safeDt);
      }

      // Deterministic speaker alternation driven by lexicographically smaller ID
      const isInitiator = npc.id < partner.id;
      const lines =
        npc.role === 'FARMER' || partner.role === 'FARMER'
          ? FARMER_CHAT_LINES
          : NPC_CHAT_LINES;
      if (isInitiator) {
        npc.chatTurnTimer -= safeDt;
        if (npc.chatTurnTimer <= 0 && npc.dwellTimer <= 0) {
          npc.chatTurnIndex += 1;
          if (npc.chatTurnIndex >= lines.length) {
            npc.chatPartnerId = null;
            npc.chatLine = '';
            npc.socialCooldown = NPC_CONFIG.socialCooldownSec;
            npc.aiState = 'ROAM';
            npc.routinePhase = 'ROAM';
            npc.routineTimer = 5.0;
            npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
            npc.routineCooldown = NPC_ROUTINE_TIMING.stationCooldownSec;

            partner.chatPartnerId = null;
            partner.chatLine = '';
            partner.socialCooldown = NPC_CONFIG.socialCooldownSec;
            const partnerCanBench = Boolean(
              benchSlots && findFreeBenchSlot(benchSlots, partner.id)
            );
            partner.aiState = partnerCanBench ? 'GO_TO_BENCH' : 'IDLE';
            partner.routinePhase = partnerCanBench ? 'REST_BENCH' : 'ROAM';
            partner.routineTimer = 2.0;
            partner.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
            partner.routineCooldown = NPC_ROUTINE_TIMING.stationCooldownSec;
          } else {
            npc.chatTurnTimer = NPC_CONFIG.chatTurnSec;
            partner.chatTurnIndex = npc.chatTurnIndex;
            partner.chatTurnTimer = NPC_CONFIG.chatTurnSec;
            const speaker = npc.chatTurnIndex % 2 === 0 ? npc : partner;
            const listener = speaker === npc ? partner : npc;
            const msg = lines[npc.chatTurnIndex];
            speaker.chatLine = msg;
            listener.chatLine = '';
            speaker.lastLine = msg;
            speaker.lineTimer = NPC_CONFIG.chatTurnSec;
            lineEmitted = msg;
          }
        }
      }
    }
  } else if (
    npc.aiState === 'WORK_TEND' ||
    npc.aiState === 'WORK_HARVEST' ||
    npc.aiState === 'TAKE_BREATHER' ||
    npc.aiState === 'INSPECT_POI' ||
    npc.aiState === 'OBSERVE_AREA' ||
    npc.aiState === 'TRAIN_BAG'
  ) {
    // Role station, bag training & overlook execution (locks activeStationId & latches arrival with hysteresis)
    const stationPool =
      npc.aiState === 'TRAIN_BAG'
        ? [BAG_TRAIN_STATION]
        : npc.aiState === 'OBSERVE_AREA'
          ? OBSERVE_AREA_STATIONS
          : npc.aiState === 'WORK_TEND' || npc.aiState === 'WORK_HARVEST'
            ? npc.role === 'FARMER'
              ? FARM_WORK_STATIONS
              : GUARD_PATROL_STATIONS
            : npc.aiState === 'TAKE_BREATHER'
              ? FRESH_AIR_SPOTS
              : INSPECT_POIS;
    let station = npc.activeStationId
      ? stationPool.find((s) => s.id === npc.activeStationId)
      : undefined;
    if (!station) {
      station = stationPool[Math.abs(npc.routineCycle) % stationPool.length];
      npc.activeStationId = station.id;
      if (npc.role === 'FARMER' && typeof station.bedIndex === 'number') {
        npc.workBedIndex = station.bedIndex;
      }
    }
    const sdx = station.x - npc.x;
    const sdz = station.z - npc.z;
    const sdist = Math.hypot(sdx, sdz);

    // Arrival hysteresis using realistic arriveRadius (0.60–0.62m) so NPC locks cleanly outside colliders
    const arriveRadius =
      npc.aiState === 'WORK_TEND' || npc.aiState === 'WORK_HARVEST'
        ? NPC_ROUTINE_TIMING.workArriveRadiusM
        : NPC_ROUTINE_TIMING.stationArriveDistM;
    if (npc.atStation) {
      if (sdist > NPC_ROUTINE_TIMING.stationLeaveDistM) {
        npc.atStation = false;
      }
    } else if (sdist <= arriveRadius) {
      npc.atStation = true;
      npc.vx = 0;
      npc.vz = 0;
      npc.speed = 0;
      npc.walkPhase = 0;
      resetSpinTracking(npc);
      npc.steerSideLock = 0;
      npc.steerSideLockTimer = 0;
      if (npc.aiState === 'TRAIN_BAG') {
        if (npc.trainBagStrikesLeft <= 0) {
          npc.trainBagStrikesLeft = npc.role === 'GUARD' ? 3 : 2;
        }
        npc.combatPhase = 'TELEGRAPH';
        npc.combatTimer = 0;
        npc.attackDidHit = false;
        npc.attackType = npc.trainBagStrikesLeft % 2 === 0 ? 'KICK' : 'PUNCH';
      }
      // Only initialize minimum dwell if none was explicitly lowered for tests/spawn
      if (npc.routineTimer > 0.5 && npc.dwellTimer <= 0) {
        npc.dwellTimer =
          npc.aiState === 'TAKE_BREATHER'
            ? NPC_ROUTINE_TIMING.minBreatherDwellSec
            : npc.aiState === 'OBSERVE_AREA'
              ? NPC_ROUTINE_TIMING.minObserveDwellSec
              : npc.aiState === 'TRAIN_BAG'
                ? NPC_ROUTINE_TIMING.minTrainBagDwellSec
                : npc.aiState === 'INSPECT_POI'
                  ? NPC_ROUTINE_TIMING.minInspectDwellSec
                  : NPC_ROUTINE_TIMING.minWorkDwellSec;
      }
    }

    if (!npc.atStation) {
      // Smooth deceleration near station + hysteretic side lock + spin detection
      const prevYaw = npc.yaw;
      let steerX = sdx / (sdist || 1);
      let steerZ = sdz / (sdist || 1);
      const probe = detectObstacleAhead(
        npc.x,
        npc.z,
        npc.y,
        steerX,
        steerZ,
        npc.radius,
        obstacles,
        Math.min(1.05, Math.max(0.45, sdist))
      );
      // If station center sits right behind a collider edge and NPC is already close, accept arrival cleanly
      if (probe.blocker && sdist <= arriveRadius + 0.35 && npc.aiState !== 'TRAIN_BAG') {
        npc.atStation = true;
        npc.vx = 0;
        npc.vz = 0;
        npc.speed = 0;
        npc.walkPhase = 0;
        resetSpinTracking(npc);
      } else {
        if (probe.blocker && npc.grounded) {
          if (npc.escapeDirTimer > 0 && npc.steerSideLockTimer > 0) {
            steerX = npc.escapeDirX;
            steerZ = npc.escapeDirZ;
          } else {
            const steered = pickHystereticSteerDir(npc, player, obstacles, steerX, steerZ);
            if (steered.hasExit) {
              steerX = steered.dirX;
              steerZ = steered.dirZ;
            }
          }
        }
        const decel = clamp(sdist / 1.35, 0.38, 1.0);
        const moveSpeed = NPC_CONFIG.roamSpeed * decel;
        npc.vx = damp(npc.vx, steerX * moveSpeed, 9, safeDt);
        npc.vz = damp(npc.vz, steerZ * moveSpeed, 9, safeDt);
        npc.x += npc.vx * safeDt;
        npc.z += npc.vz * safeDt;
        let lastBlocker: NpcObstacleBox | null = probe.blocker;
        for (let i = 0; i < obstacles.length; i++) {
          const b = obstacles[i];
          if (!boxBlocksAtY(b, npc.y)) continue;
          const res = resolveCircleVsBox(npc.x, npc.z, npc.radius, b);
          if (res.collided) {
            npc.x = res.x;
            npc.z = res.z;
            lastBlocker = b;
          }
        }
        npc.speed = Math.hypot(npc.vx, npc.vz);
        if (npc.speed > 0.1 && npc.spinPauseTimer <= 0) {
          const targetYaw = Math.atan2(npc.vx, npc.vz);
          npc.yaw = dampYawWithDeadzone(npc.yaw, targetYaw, 9, safeDt);
          npc.walkPhase += safeDt * (4.6 + npc.speed * 1.15);
        }
        const yawDelta = Math.abs(shortestAngle(prevYaw, npc.yaw));
        if (checkAndRecoverFromSpin(npc, yawDelta, lastBlocker, obstacles, safeDt)) {
          npc.activeStationId = null;
          npc.workBedIndex = null;
          npc.atStation = false;
          npc.combatPhase = 'NONE';
          npc.trainBagStrikesLeft = 0;
          npc.aiState = 'ROAM';
          const wp = chooseDifferentRoamWaypoint(npc.x, npc.z, npc, obstacles, nowSec * 5 + npc.routineCycle);
          npc.roamTargetX = wp.x;
          npc.roamTargetZ = wp.z;
          npc.routineTimer = 3.2;
        }
      }
    } else if (npc.aiState === 'TRAIN_BAG') {
      // Planted combat drill facing punching bag center; throws 2–3 real light strikes shaking the bag
      npc.vx = 0;
      npc.vz = 0;
      npc.speed = 0;
      npc.walkPhase = 0;
      const toBagYaw = Math.atan2(GYM_PROPS.dummy.x - npc.x, GYM_PROPS.dummy.z - npc.z);
      npc.yaw = dampYawWithDeadzone(npc.yaw, toBagYaw, 8, safeDt, NPC_ROUTINE_TIMING.yawDeadzoneRad);

      npc.combatTimer += safeDt;
      const telegraphSec =
        npc.attackType === 'KICK'
          ? NPC_CONFIG.fightTelegraphKickSec
          : NPC_CONFIG.fightTelegraphPunchSec;

      if (npc.combatPhase === 'TELEGRAPH') {
        if (npc.combatTimer >= telegraphSec) {
          npc.combatPhase = 'NPC_ATTACK';
          npc.combatTimer = 0;
          npc.attackDidHit = false;
        }
      } else if (npc.combatPhase === 'NPC_ATTACK') {
        if (!npc.attackDidHit && npc.combatTimer >= 0.08) {
          npc.attackDidHit = true;
          const isKick = npc.attackType === 'KICK';
          bagHitEvent = {
            power: isKick ? 0.95 : 0.72,
            type: npc.attackType,
            x: npc.x,
            z: npc.z,
          };
          npc.trainBagStrikesLeft = Math.max(0, npc.trainBagStrikesLeft - 1);
        }
        if (npc.combatTimer >= NPC_CONFIG.fightAttackDurationSec) {
          npc.combatPhase = 'COOLDOWN';
          npc.combatTimer = 0;
        }
      } else if (npc.combatPhase === 'COOLDOWN') {
        if (npc.combatTimer >= 0.48) {
          if (npc.trainBagStrikesLeft > 0) {
            npc.attackType = npc.attackType === 'PUNCH' ? 'KICK' : 'PUNCH';
            npc.combatPhase = 'TELEGRAPH';
            npc.combatTimer = 0;
            npc.attackDidHit = false;
          } else {
            npc.combatPhase = 'NONE';
            npc.activeStationId = null;
            npc.atStation = false;
            npc.routineCycle += 1;
            npc.trainBagCooldown = 6.5;
            npc.aiState = 'IDLE';
            npc.routineTimer = 1.8;
            npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
            npc.routineCooldown = NPC_ROUTINE_TIMING.stationCooldownSec;
          }
        }
      } else {
        npc.combatPhase = 'TELEGRAPH';
        npc.combatTimer = 0;
      }
    } else {
      // Arrived at station: freeze horizontal translation, clear walk residual & damp yaw (>0.02 rad)
      npc.vx = 0;
      npc.vz = 0;
      npc.speed = 0;
      npc.walkPhase = 0;
      npc.yaw = dampYawWithDeadzone(
        npc.yaw,
        station.yaw,
        7,
        safeDt,
        NPC_ROUTINE_TIMING.yawDeadzoneRad
      );

      if (npc.routineTimer <= 0 && npc.dwellTimer <= 0) {
        if (
          npc.role === 'FARMER' &&
          farmState &&
          (npc.aiState === 'WORK_TEND' || npc.aiState === 'WORK_HARVEST')
        ) {
          const bedIdx = npc.workBedIndex ?? station.bedIndex ?? 0;
          applyFarmerWorkToBed(
            farmState,
            bedIdx,
            npc.aiState === 'WORK_HARVEST' ? 'HARVEST' : 'TEND'
          );
        }
        npc.activeStationId = null;
        npc.workBedIndex = null;
        npc.atStation = false;
        npc.routineCycle += 1;
        npc.aiState = 'IDLE';
        npc.routineTimer = 1.6;
        npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
        npc.routineCooldown = NPC_ROUTINE_TIMING.stationCooldownSec;
      }
    }
    if (npc.dialogOpen && dist > NPC_CONFIG.talkRange + 1.6) {
      npc.dialogOpen = false;
    }
  } else if (npc.aiState === 'GO_TO_BENCH' || npc.aiState === 'ROAM') {
    // Allow calm roaming/bench-seeking NPCs to start NPC_CHAT without stealing valid reservations or active dwell
    let startedChat = false;
    const npcHasLockedBench = Boolean(npc.aiState === 'GO_TO_BENCH' && npc.benchSlotId);
    const npcHasLockedStation = Boolean(
      isStationRoutineState(npc.aiState) && npc.activeStationId
    );
    if (
      allNpcs &&
      npc.socialCooldown <= 0 &&
      !npc.dialogOpen &&
      !npcHasLockedBench &&
      !npcHasLockedStation &&
      npc.dwellTimer <= 0
    ) {
      for (let i = 0; i < allNpcs.length; i++) {
        const other = allNpcs[i];
        if (other.id === npc.id) continue;
        if (other.socialCooldown > 0 || other.dialogOpen || other.dwellTimer > 0) continue;
        const otherHasLockedBench = Boolean(
          other.aiState === 'GO_TO_BENCH' && other.benchSlotId
        );
        const otherHasLockedStation = Boolean(
          isStationRoutineState(other.aiState) && other.activeStationId
        );
        if (otherHasLockedBench || otherHasLockedStation) continue;
        if (
          other.aiState !== 'IDLE' &&
          other.aiState !== 'ROAM' &&
          other.aiState !== 'SOCIALIZE' &&
          other.aiState !== 'GO_TO_BENCH'
        ) {
          continue;
        }
        const od = Math.hypot(other.x - npc.x, other.z - npc.z);
        if (od <= NPC_CONFIG.socialRange) {
          npc.atStation = false;
          other.atStation = false;
          npc.aiState = 'NPC_CHAT';
          other.aiState = 'NPC_CHAT';
          npc.routinePhase = 'SOCIALIZE';
          other.routinePhase = 'SOCIALIZE';
          npc.chatPartnerId = other.id;
          other.chatPartnerId = npc.id;
          npc.chatTurnIndex = 0;
          other.chatTurnIndex = 0;
          npc.chatTurnTimer = NPC_CONFIG.chatTurnSec;
          other.chatTurnTimer = NPC_CONFIG.chatTurnSec;
          npc.dwellTimer = NPC_ROUTINE_TIMING.minChatDwellSec;
          other.dwellTimer = NPC_ROUTINE_TIMING.minChatDwellSec;
          const lines =
            npc.role === 'FARMER' || other.role === 'FARMER'
              ? FARMER_CHAT_LINES
              : NPC_CHAT_LINES;
          const speaker = npc.id < other.id ? npc : other;
          const listener = speaker === npc ? other : npc;
          speaker.chatLine = lines[0];
          listener.chatLine = '';
          speaker.lastLine = lines[0];
          speaker.lineTimer = NPC_CONFIG.chatTurnSec;
          lineEmitted = lines[0];
          startedChat = true;
          break;
        }
      }
    }

    if (!startedChat) {
      let targetX: number | null = null;
      let targetZ: number | null = null;
      let targetSpeed: number = NPC_CONFIG.roamSpeed;
      let activeSlot: BenchSlot | null = null;

      if (npc.aiState === 'GO_TO_BENCH') {
        if (!benchSlots || benchSlots.length === 0) {
          npc.aiState = 'ROAM';
        } else {
          activeSlot =
            benchSlots.find((s) => s.id === npc.benchSlotId && s.occupiedByNpcId === npc.id) ??
            findFreeBenchSlot(benchSlots, npc.id);
          if (!activeSlot) {
            npc.aiState = 'ROAM';
            npc.routineTimer = 5.0;
          } else {
            activeSlot.occupiedByNpcId = npc.id;
            npc.benchSlotId = activeSlot.id;
            targetX = activeSlot.approachX;
            targetZ = activeSlot.approachZ;
            targetSpeed = NPC_CONFIG.benchApproachSpeed;
          }
        }
      }

      if (npc.aiState === 'ROAM') {
        if (npc.roamTargetX === null || npc.roamTargetZ === null) {
          const wp =
            ROAM_WAYPOINTS[
              Math.abs(Math.floor(nowSec + npc.id.length * 2 + npc.memory.hitsTaken)) %
                ROAM_WAYPOINTS.length
            ];
          npc.roamTargetX = wp.x;
          npc.roamTargetZ = wp.z;
        }
        targetX = npc.roamTargetX;
        targetZ = npc.roamTargetZ;
      }

      if (targetX !== null && targetZ !== null) {
        const tdx = targetX - npc.x;
        const tdz = targetZ - npc.z;
        const tdist = Math.hypot(tdx, tdz);

        if (npc.aiState === 'GO_TO_BENCH' && activeSlot && tdist <= NPC_ROUTINE_TIMING.benchArriveRadiusM) {
          npc.x = damp(npc.x, activeSlot.seatX, 10, safeDt);
          npc.z = damp(npc.z, activeSlot.approachZ, 10, safeDt);
          npc.y = 0;
          npc.vy = 0;
          npc.jumping = false;
          npc.grounded = true;
          npc.yaw = dampYawWithDeadzone(npc.yaw, activeSlot.seatYaw, 10, safeDt);
          npc.vx = 0;
          npc.vz = 0;
          npc.speed = 0;
          npc.sitProgress = 0;
          npc.atStation = false;
          resetSpinTracking(npc);
          npc.aiState = 'SIT_DOWN';
        } else if (npc.aiState === 'ROAM' && tdist <= NPC_ROUTINE_TIMING.roamArriveRadiusM) {
          npc.roamTargetX = null;
          npc.roamTargetZ = null;
          resetSpinTracking(npc);
          npc.steerSideLock = 0;
          npc.steerSideLockTimer = 0;
          npc.aiState =
            benchSlots &&
            findFreeBenchSlot(benchSlots, npc.id) &&
            npc.routineTimer <= 0 &&
            npc.routineCooldown <= 0
              ? 'GO_TO_BENCH'
              : 'IDLE';
          npc.routineTimer = 3.8;
          npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
        } else {
          const prevYaw = npc.yaw;
          let steerX = tdx / (tdist || 1);
          let steerZ = tdz / (tdist || 1);
          const isApproachingTargetBench =
            npc.aiState === 'GO_TO_BENCH' && activeSlot !== null;
          const probeDist = isApproachingTargetBench
            ? Math.min(0.75, Math.max(0.25, tdist - 0.14))
            : Math.min(1.15, Math.max(0.45, tdist));
          const forwardProbe = detectObstacleAhead(
            npc.x,
            npc.z,
            npc.y,
            steerX,
            steerZ,
            npc.radius,
            obstacles,
            probeDist
          );
          const blockerIsTargetBench =
            isApproachingTargetBench &&
            activeSlot !== null &&
            forwardProbe.blocker?.id === activeSlot.benchId;
          const inFrontOfBench = npc.z >= GYM_PROPS.bench.maxZ - 0.08;

          // If roam waypoint sits wedged against a collider and NPC is already close, finish it cleanly
          if (
            npc.aiState === 'ROAM' &&
            forwardProbe.blocker &&
            tdist <= NPC_ROUTINE_TIMING.roamArriveRadiusM + 0.45
          ) {
            npc.roamTargetX = null;
            npc.roamTargetZ = null;
            npc.vx = 0;
            npc.vz = 0;
            npc.speed = 0;
            resetSpinTracking(npc);
            npc.aiState = 'IDLE';
            npc.routineTimer = 2.4;
            npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
          } else {
            if (
              forwardProbe.blocker &&
              forwardProbe.blocker.id !== 'arena_wall' &&
              !blockerIsTargetBench &&
              (forwardProbe.blocker.height ?? 2.0) <= NPC_CONFIG.jumpableHeight &&
              npc.grounded &&
              npc.jumpCooldown <= 0 &&
              forwardProbe.hitDist <= 1.05
            ) {
              triggerNpcJump(npc);
            } else if (
              forwardProbe.blocker &&
              npc.grounded &&
              !(blockerIsTargetBench && inFrontOfBench)
            ) {
              if (npc.escapeDirTimer > 0 && npc.steerSideLockTimer > 0) {
                steerX = npc.escapeDirX;
                steerZ = npc.escapeDirZ;
              } else {
                const steered = pickHystereticSteerDir(npc, player, obstacles, steerX, steerZ);
                if (steered.hasExit) {
                  steerX = steered.dirX;
                  steerZ = steered.dirZ;
                } else if (npc.aiState === 'ROAM') {
                  const wp = chooseDifferentRoamWaypoint(
                    npc.roamTargetX,
                    npc.roamTargetZ,
                    npc,
                    obstacles,
                    nowSec * 3 + npc.routineCycle
                  );
                  npc.roamTargetX = wp.x;
                  npc.roamTargetZ = wp.z;
                }
              }
            }

            const decel = clamp(tdist / 1.45, 0.35, 1.0);
            npc.vx = damp(npc.vx, steerX * targetSpeed * decel, 9, safeDt);
            npc.vz = damp(npc.vz, steerZ * targetSpeed * decel, 9, safeDt);
            npc.x += npc.vx * safeDt;
            npc.z += npc.vz * safeDt;

            let lastBlocker: NpcObstacleBox | null = forwardProbe.blocker;
            for (let i = 0; i < obstacles.length; i++) {
              const b = obstacles[i];
              if (!boxBlocksAtY(b, npc.y)) continue;
              const res = resolveCircleVsBox(npc.x, npc.z, npc.radius, b);
              if (res.collided) {
                npc.x = res.x;
                npc.z = res.z;
                lastBlocker = b;
              }
            }
            const maxPos = GYM_PROPS.arenaHalfSize - 1.2;
            npc.x = clamp(npc.x, -maxPos, maxPos);
            npc.z = clamp(npc.z, -maxPos, maxPos);

            npc.speed = Math.hypot(npc.vx, npc.vz);
            if (npc.speed > 0.12 && npc.spinPauseTimer <= 0) {
              const targetYaw = Math.atan2(npc.vx, npc.vz);
              npc.yaw = dampYawWithDeadzone(npc.yaw, targetYaw, 10, safeDt);
              if (npc.grounded) {
                npc.walkPhase += safeDt * (4.6 + npc.speed * 1.15);
              }
            }

            const yawDelta = Math.abs(shortestAngle(prevYaw, npc.yaw));
            if (checkAndRecoverFromSpin(npc, yawDelta, lastBlocker, obstacles, safeDt)) {
              if (npc.aiState === 'ROAM') {
                const wp = chooseDifferentRoamWaypoint(
                  npc.roamTargetX,
                  npc.roamTargetZ,
                  npc,
                  obstacles,
                  nowSec * 7 + npc.routineCycle + 1
                );
                npc.roamTargetX = wp.x;
                npc.roamTargetZ = wp.z;
              }
            }
          }
        }
      }
    }
  } else if (npc.aiState === 'WATCH_REACT') {
    // Pause task, face incident with damped yaw, and optionally step back cautiously if very close
    const ix = npc.lookAtAlertX - npc.x;
    const iz = npc.lookAtAlertZ - npc.z;
    const idist = Math.hypot(ix, iz);
    if (idist > 0.25) {
      const targetYaw = Math.atan2(ix, iz);
      npc.yaw = dampYawWithDeadzone(
        npc.yaw,
        targetYaw,
        7.5,
        safeDt,
        NPC_ROUTINE_TIMING.yawDeadzoneRad
      );
    }
    if (idist < 4.2 && idist > 0.05) {
      const backX = -ix / idist;
      const backZ = -iz / idist;
      const stepDist = 0.85 * safeDt;
      const nextX = npc.x + backX * stepDist;
      const nextZ = npc.z + backZ * stepDist;
      const blocked = obstacles.some((b) => {
        const cx = clamp(nextX, b.minX, b.maxX);
        const cz = clamp(nextZ, b.minZ, b.maxZ);
        return Math.hypot(nextX - cx, nextZ - cz) < npc.radius + 0.05;
      });
      if (!blocked) {
        npc.vx = backX * 0.85;
        npc.vz = backZ * 0.85;
        npc.x = clamp(nextX, -GYM_PROPS.arenaHalfSize + 1.2, GYM_PROPS.arenaHalfSize - 1.2);
        npc.z = clamp(nextZ, -GYM_PROPS.arenaHalfSize + 1.2, GYM_PROPS.arenaHalfSize - 1.2);
        npc.speed = 0.85;
        npc.walkPhase += 4.2 * safeDt;
      } else {
        npc.vx = damp(npc.vx, 0, 14, safeDt);
        npc.vz = damp(npc.vz, 0, 14, safeDt);
        npc.speed = Math.hypot(npc.vx, npc.vz);
      }
    } else {
      npc.vx = damp(npc.vx, 0, 14, safeDt);
      npc.vz = damp(npc.vz, 0, 14, safeDt);
      npc.speed = Math.hypot(npc.vx, npc.vz);
      npc.walkPhase = 0;
    }
    if (npc.stateTimer <= 0) {
      npc.aiState = 'IDLE';
      npc.vx = 0;
      npc.vz = 0;
      npc.speed = 0;
      npc.walkPhase = 0;
      npc.routineTimer = 1.8;
      npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
      npc.routineCooldown = NPC_ROUTINE_TIMING.stationCooldownSec;
    }
  } else {
    // Non-fleeing states decelerate smoothly and face the player when nearby
    npc.vx = damp(npc.vx, 0, 14, safeDt);
    npc.vz = damp(npc.vz, 0, 14, safeDt);
    npc.speed = Math.hypot(npc.vx, npc.vz);
    npc.flankWaypointX = null;
    npc.flankWaypointZ = null;
    npc.flankTimer = 0;
    npc.progressCheckTimer = 0;
    npc.lastProgressX = npc.x;
    npc.lastProgressZ = npc.z;

    if (!player.dead && dist <= NPC_CONFIG.greetRange + 1.5 && dist > 0.05) {
      const targetYaw = Math.atan2(dxToPlayer, dzToPlayer);
      npc.yaw = dampYawWithDeadzone(npc.yaw, targetYaw, 7.5, safeDt);
    }

    // Close dialog automatically if player walks far away
    if (npc.dialogOpen && dist > NPC_CONFIG.talkRange + 1.6) {
      npc.dialogOpen = false;
      if (npc.aiState === 'TALK') {
        npc.aiState = 'IDLE';
      }
    }

    // Contextual proximity / contact / crouch triggers
    if (!player.dead) {
      if (
        dist <= NPC_CONFIG.contactRange &&
        nowSec - npc.memory.lastWarnAt >= NPC_CONFIG.contactCooldownSec * (0.65 + npc.personality.patience * 0.65)
      ) {
        npc.emotions.anger = clamp100(npc.emotions.anger + (8 + npc.personality.pride * 10));
        npc.memory.lastWarnAt = nowSec;
        npc.aiState = 'WARN';
        npc.stateTimer = 2.6;
        emitLine('CLOSE_CONTACT');
      } else if (
        enteredCrouchNear &&
        nowSec - npc.memory.lastCrouchCommentAt >= NPC_CONFIG.crouchCommentCooldownSec
      ) {
        npc.memory.lastCrouchCommentAt = nowSec;
        if (npc.aiState === 'IDLE') {
          npc.aiState = 'GREET';
          npc.stateTimer = 2.2;
        }
        emitLine('CROUCH_COMMENT');
      } else if (
        npc.aiState === 'IDLE' &&
        dist <= NPC_CONFIG.greetRange &&
        nowSec - npc.memory.lastGreetingAt >= NPC_CONFIG.greetCooldownSec &&
        (!npc.memory.greetedOnce || npc.emotions.fear < 20 || npc.memory.hasBeenAttacked)
      ) {
        npc.memory.lastGreetingAt = nowSec;
        npc.memory.greetedOnce = true;
        if (npc.memory.hasBeenAttacked || npc.memory.grudgeLevel >= 15) {
          npc.aiState = 'WARN';
          npc.stateTimer = 2.8;
          emitLine('GRUDGE_WARN');
        } else {
          npc.aiState = 'GREET';
          npc.stateTimer = 2.4;
          emitLine('GREET');
        }
      }
    }

    // Timed recovery back to IDLE / autonomous routine
    if (npc.aiState === 'GREET' && npc.stateTimer <= 0) {
      npc.aiState = 'IDLE';
      npc.routineTimer = Math.min(npc.routineTimer, 3.0);
    } else if (npc.aiState === 'TALK' && !npc.dialogOpen && npc.stateTimer <= 0) {
      npc.aiState = 'IDLE';
      npc.routineTimer = 4.0;
    } else if (npc.aiState === 'WARN' && npc.stateTimer <= 0 && npc.emotions.anger < 35) {
      npc.aiState = 'IDLE';
      npc.routineTimer = 4.0;
    } else if (
      allNpcs &&
      npc.aiState === 'IDLE' &&
      !npc.dialogOpen &&
      npc.routineTimer <= 0 &&
      npc.dwellTimer <= 0 &&
      npc.routineCooldown <= 0 &&
      npc.emotions.fear < 20 &&
      npc.emotions.anger < 35
    ) {
      const hasFreeBench = Boolean(benchSlots && findFreeBenchSlot(benchSlots, npc.id));
      const nextPhase = chooseNextRoutinePhase(
        npc.role,
        npc.needs,
        hasFreeBench,
        npc.routineCycle + Math.floor(nowSec * 0.25)
      );
      npc.routinePhase = nextPhase;
      npc.routineCycle += 1;
      npc.atStation = false;

      if (nextPhase === 'REST_BENCH' && hasFreeBench) {
        npc.aiState = 'GO_TO_BENCH';
        npc.routineTimer = 6.0;
        npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
      } else if (nextPhase === 'TRAIN_BAG' && npc.trainBagCooldown <= 0) {
        npc.activeStationId = BAG_TRAIN_STATION.id;
        npc.aiState = 'TRAIN_BAG';
        npc.trainBagStrikesLeft = npc.role === 'GUARD' ? 3 : 2;
        npc.combatPhase = 'NONE';
        npc.combatTimer = 0;
        npc.routineTimer = 8.0;
        npc.dwellTimer = NPC_ROUTINE_TIMING.minTrainBagDwellSec;
      } else if (nextPhase === 'OBSERVE_AREA') {
        const obs = OBSERVE_AREA_STATIONS[npc.routineCycle % OBSERVE_AREA_STATIONS.length];
        npc.activeStationId = obs.id;
        npc.aiState = 'OBSERVE_AREA';
        npc.routineTimer = 4.6;
        npc.dwellTimer = NPC_ROUTINE_TIMING.minObserveDwellSec;
      } else if (nextPhase === 'WORK') {
        if (npc.role === 'FARMER') {
          const bedIdx = npc.routineCycle % GYM_PROPS.farm.beds.length;
          const bed = farmState?.beds[bedIdx];
          const isRipe = Boolean(bed && bed.growth >= 0.85);
          const station = FARM_WORK_STATIONS[bedIdx];
          npc.activeStationId = station.id;
          npc.workBedIndex = bedIdx;
          npc.aiState = isRipe ? 'WORK_HARVEST' : 'WORK_TEND';
          npc.routineTimer = isRipe ? 3.8 : 4.4;
          npc.dwellTimer = NPC_ROUTINE_TIMING.minWorkDwellSec;
        } else {
          const st = GUARD_PATROL_STATIONS[npc.routineCycle % GUARD_PATROL_STATIONS.length];
          npc.activeStationId = st.id;
          npc.aiState = 'INSPECT_POI';
          npc.routineTimer = 4.2;
          npc.dwellTimer = NPC_ROUTINE_TIMING.minInspectDwellSec;
        }
      } else if (nextPhase === 'FRESH_AIR') {
        const spot = FRESH_AIR_SPOTS[npc.routineCycle % FRESH_AIR_SPOTS.length];
        npc.activeStationId = spot.id;
        npc.aiState = 'TAKE_BREATHER';
        npc.routineTimer = 4.5;
        npc.dwellTimer = NPC_ROUTINE_TIMING.minBreatherDwellSec;
      } else if (nextPhase === 'SOCIALIZE' && allNpcs.length > 1) {
        const buddy = allNpcs.find((o) => o.id !== npc.id && o.aiState !== 'KNOCKED_OUT');
        if (buddy) {
          npc.roamTargetX = buddy.x + (npc.x < buddy.x ? -1.1 : 1.1);
          npc.roamTargetZ = buddy.z + 0.5;
        }
        npc.aiState = 'ROAM';
        npc.routineTimer = 5.0;
        npc.dwellTimer = NPC_ROUTINE_TIMING.minIdleDwellSec;
      } else {
        const poi = INSPECT_POIS[npc.routineCycle % INSPECT_POIS.length];
        npc.activeStationId = poi.id;
        npc.aiState = npc.routineCycle % 2 === 0 ? 'INSPECT_POI' : 'ROAM';
        npc.routineTimer = 5.0;
        npc.dwellTimer =
          npc.aiState === 'INSPECT_POI'
            ? NPC_ROUTINE_TIMING.minInspectDwellSec
            : NPC_ROUTINE_TIMING.minIdleDwellSec;
      }
    }
  }

  // Keep player/NPC horizontal separation gentle (skip seated or locked-at-station NPCs so they never bounce off)
  if (
    !player.dead &&
    dist > 0.001 &&
    dist < npc.radius + GYM_PROPS.characterRadius &&
    npc.aiState !== 'FLEE' &&
    npc.aiState !== 'SITTING' &&
    npc.aiState !== 'SIT_DOWN' &&
    npc.aiState !== 'STAND_UP' &&
    !(npc.atStation && isStationRoutineState(npc.aiState))
  ) {
    const push = (npc.radius + GYM_PROPS.characterRadius - dist) * 0.5;
    npc.x -= (dxToPlayer / dist) * push;
    npc.z -= (dzToPlayer / dist) * push;
  }

  // Smooth clamped headLookAt awareness (turns only the head, never the whole torso)
  let targetLookYaw = 0;
  let targetLookPitch = 0;
  const canLookAround =
    npc.aiState !== 'FIGHT' &&
    npc.aiState !== 'FLEE' &&
    npc.aiState !== 'CORNERED' &&
    npc.aiState !== 'NPC_CHAT' &&
    npc.aiState !== 'TALK';
  if (canLookAround) {
    let lookX: number | null = null;
    let lookY = npc.y + 1.5;
    let lookZ: number | null = null;
    if (npc.lookAtAlertTimer > 0) {
      lookX = npc.lookAtAlertX;
      lookZ = npc.lookAtAlertZ;
    } else if (npc.aiState === 'TRAIN_BAG' && npc.atStation) {
      lookX = GYM_PROPS.dummy.x;
      lookY = 1.25;
      lookZ = GYM_PROPS.dummy.z;
    } else if (
      !player.dead &&
      (dist <= NPC_ROUTINE_TIMING.headLookRangeM ||
        (player.hitDummyRecent && dist <= NPC_ROUTINE_TIMING.headLookRangeM + 2.2) ||
        (player.jumping && dist <= NPC_ROUTINE_TIMING.headLookRangeM + 1.6))
    ) {
      lookX = player.x;
      lookY = player.y + (player.crouching ? 1.05 : 1.52);
      lookZ = player.z;
    }
    if (lookX !== null && lookZ !== null) {
      const ldx = lookX - npc.x;
      const ldz = lookZ - npc.z;
      const ldist = Math.hypot(ldx, ldz);
      if (ldist > 0.35) {
        const worldYaw = Math.atan2(ldx, ldz);
        const relYaw = shortestAngle(npc.yaw, worldYaw);
        if (Math.abs(relYaw) <= 1.95) {
          targetLookYaw = clamp(
            relYaw,
            -NPC_ROUTINE_TIMING.headLookMaxYawRad,
            NPC_ROUTINE_TIMING.headLookMaxYawRad
          );
          const relPitch = -Math.atan2(lookY - (npc.y + 1.52), ldist);
          targetLookPitch = clamp(
            relPitch,
            -NPC_ROUTINE_TIMING.headLookMaxPitchRad,
            NPC_ROUTINE_TIMING.headLookMaxPitchRad
          );
        }
      }
    }
  }
  npc.headLookYaw = damp(npc.headLookYaw, targetLookYaw, 8.5, safeDt);
  npc.headLookPitch = damp(npc.headLookPitch, targetLookPitch, 8.5, safeDt);

  return {
    lineEmitted,
    trigger: emittedTrigger,
    stateChanged: prevState !== npc.aiState,
    attackHitEvent,
    bagHitEvent,
  };
}

/** Zero-GC local pose evaluator for the NPC rig (reuses existing UeMannequinRig). */
export function evaluateNpcPose(npc: NpcState, out: GymPose): void {
  const t = npc.animTime;
  const breath = Math.sin(t * 2.1);
  const recoil = npc.hitRecoilTimer > 0 ? npc.hitRecoilTimer / NPC_CONFIG.hitRecoilSec : 0;

  // Reset all channels cleanly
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
  out.chestLift = breath * 0.006;
  out.headPitch = 0;
  out.headYaw = 0;
  out.headRoll = 0;
  out.leftClavicleZ = 0;
  out.leftShoulderX = 0.04;
  out.leftShoulderY = 0;
  out.leftShoulderZ = 0.16;
  out.leftShoulderPushZ = 0;
  out.leftElbowX = -0.22;
  out.leftHandX = 0;
  out.rightClavicleZ = 0;
  out.rightShoulderX = 0.04;
  out.rightShoulderY = 0;
  out.rightShoulderZ = -0.16;
  out.rightShoulderPushZ = 0;
  out.rightElbowX = -0.22;
  out.rightHandX = 0;
  out.leftHipX = 0;
  out.leftHipY = 0;
  out.leftHipZ = 0.025;
  out.leftKneeX = 0;
  out.leftFootX = 0;
  out.leftFootZ = 0;
  out.leftToeX = 0;
  out.rightHipX = 0;
  out.rightHipY = 0;
  out.rightHipZ = -0.025;
  out.rightKneeX = 0;
  out.rightFootX = 0;
  out.rightFootZ = 0;
  out.rightToeX = 0;

  if (npc.aiState === 'KNOCKED_OUT') {
    const k = npc.knockoutProgress;
    // Smooth eased collapse onto back/front (zero bounce)
    const e = k * k * (3 - 2 * k);
    out.hipsY = -0.82 * e;
    out.hipsPitch = -Math.PI * 0.5 * e;
    out.spinePitch = 0.06 * e;
    out.chestPitch = 0.04 * e;
    out.headPitch = 0.12 * e;
    out.headYaw = 0.25 * e;
    out.leftShoulderX = 0.12 * e;
    out.leftShoulderZ = 0.52 * e;
    out.leftElbowX = -0.28 * e;
    out.rightShoulderX = 0.08 * e;
    out.rightShoulderZ = -0.44 * e;
    out.rightElbowX = -0.34 * e;
    out.leftHipZ = 0.09 * e;
    out.rightHipZ = -0.11 * e;
    out.leftKneeX = 0.12 * e;
    out.rightKneeX = 0.18 * e;
    out.leftFootX = 0.3 * e;
    out.rightFootX = 0.26 * e;
    return;
  }

  if (npc.jumping) {
    // Athletic escape leap pose (NPC_JUMP)
    const rise = clamp(npc.vy / NPC_CONFIG.jumpVelocity, -1, 1);
    out.hipsY = 0.04;
    out.spinePitch = 0.22 - rise * 0.08;
    out.chestPitch = 0.14;
    out.headPitch = -0.14;
    out.leftHipX = -0.68 - Math.max(0, rise) * 0.22;
    out.leftKneeX = 0.85;
    out.leftFootX = -0.22;
    out.rightHipX = 0.42;
    out.rightKneeX = 0.52;
    out.rightFootX = 0.22;
    out.leftShoulderX = -1.15;
    out.leftShoulderZ = 0.28;
    out.leftElbowX = -0.95;
    out.rightShoulderX = -0.82;
    out.rightShoulderZ = -0.28;
    out.rightElbowX = -1.05;
  } else if (npc.aiState === 'FIGHT') {
    if (npc.combatPhase === 'TELEGRAPH') {
      if (npc.attackType === 'KICK') {
        // Chamber right leg & lean back so player reads incoming kick clearly (~0.34s)
        out.hipsY = -0.06;
        out.spinePitch = -0.14;
        out.chestPitch = -0.1;
        out.chestYaw = -0.34;
        out.headPitch = 0.14;
        out.leftHipX = -0.18;
        out.leftKneeX = 0.34;
        out.leftFootX = -0.16;
        out.rightHipX = -0.58;
        out.rightKneeX = 1.38;
        out.rightFootX = 0.25;
        out.leftShoulderX = -1.05;
        out.leftShoulderZ = 0.34;
        out.leftElbowX = -1.25;
        out.rightShoulderX = -0.82;
        out.rightShoulderZ = -0.46;
        out.rightElbowX = -1.28;
      } else {
        // Pull right fist way back in readable punch wind-up (~0.28s)
        out.hipsY = -0.075;
        out.hipsYaw = -0.26;
        out.spinePitch = 0.12;
        out.chestPitch = 0.08;
        out.chestYaw = -0.58;
        out.headYaw = 0.48;
        out.headPitch = -0.08;
        out.leftShoulderX = -1.22;
        out.leftShoulderZ = 0.18;
        out.leftElbowX = -0.68;
        out.rightShoulderX = 0.48;
        out.rightShoulderZ = -0.36;
        out.rightElbowX = -1.55;
        out.leftHipX = -0.28;
        out.leftKneeX = 0.46;
        out.leftFootX = -0.18;
        out.rightHipX = 0.22;
        out.rightKneeX = 0.38;
        out.rightFootX = -0.32;
      }
    } else if (npc.combatPhase === 'NPC_ATTACK') {
      if (npc.attackType === 'KICK') {
        // Crisp extended front/roundhouse kick
        out.hipsY = -0.03;
        out.spinePitch = -0.22;
        out.chestPitch = -0.14;
        out.chestYaw = 0.32;
        out.headPitch = 0.18;
        out.leftHipX = -0.08;
        out.leftKneeX = 0.18;
        out.leftFootX = -0.1;
        out.rightHipX = -1.58;
        out.rightKneeX = 0.12;
        out.rightFootX = 0.42;
        out.leftShoulderX = -0.65;
        out.leftShoulderZ = 0.42;
        out.leftElbowX = -1.25;
        out.rightShoulderX = 0.22;
        out.rightShoulderZ = -0.45;
        out.rightElbowX = -1.05;
      } else {
        // Full explosive right straight punch extension
        out.hipsY = -0.06;
        out.hipsYaw = 0.24;
        out.spinePitch = 0.2;
        out.chestPitch = 0.14;
        out.chestYaw = 0.56;
        out.headYaw = -0.42;
        out.headPitch = -0.14;
        out.rightShoulderX = -1.58;
        out.rightShoulderZ = -0.06;
        out.rightElbowX = -0.08;
        out.leftShoulderX = -0.78;
        out.leftShoulderZ = 0.28;
        out.leftElbowX = -1.52;
        out.leftHipX = -0.26;
        out.leftKneeX = 0.42;
        out.leftFootX = -0.16;
        out.rightHipX = 0.26;
        out.rightKneeX = 0.28;
        out.rightFootX = -0.34;
      }
    } else if (npc.combatPhase === 'COOLDOWN') {
      // Tight defensive boxing guard between strikes
      const bounce = Math.sin(t * 7.5) * 0.014;
      out.hipsY = -0.065 + bounce;
      out.spinePitch = 0.12;
      out.chestPitch = 0.08;
      out.chestYaw = -0.22;
      out.headPitch = -0.08;
      out.headYaw = 0.18;
      out.leftShoulderX = -1.12;
      out.leftShoulderZ = 0.22;
      out.leftElbowX = -1.48;
      out.rightShoulderX = -1.02;
      out.rightShoulderZ = -0.22;
      out.rightElbowX = -1.46;
      out.leftHipX = -0.2;
      out.leftHipZ = 0.09;
      out.leftKneeX = 0.36;
      out.leftFootX = -0.16;
      out.rightHipX = 0.14;
      out.rightHipZ = -0.09;
      out.rightKneeX = 0.32;
      out.rightFootX = -0.28;
    } else {
      // FIGHT_APPROACH: advancing guard stride
      const p = npc.walkPhase;
      const s = Math.sin(p) * (npc.speed > 0.2 ? 1 : 0.12);
      const c = Math.cos(p) * (npc.speed > 0.2 ? 1 : 0);
      out.hipsY = -0.06 + Math.abs(s) * 0.055;
      out.hipsYaw = -s * 0.09;
      out.spinePitch = 0.15;
      out.chestPitch = 0.1;
      out.chestYaw = s * 0.1 - 0.14;
      out.headPitch = -0.1;
      out.leftHipX = -s * 0.56 - 0.08;
      out.rightHipX = s * 0.56 - 0.04;
      out.leftKneeX = Math.max(0.12, c * 0.48 + 0.34);
      out.rightKneeX = Math.max(0.12, -c * 0.48 + 0.34);
      out.leftFootX = -out.leftHipX * 0.25 - out.leftKneeX * 0.22;
      out.rightFootX = -out.rightHipX * 0.25 - out.rightKneeX * 0.22;
      out.leftShoulderX = -1.05 + s * 0.14;
      out.leftShoulderZ = 0.22;
      out.leftElbowX = -1.38;
      out.rightShoulderX = -0.95 - s * 0.14;
      out.rightShoulderZ = -0.24;
      out.rightElbowX = -1.36;
    }
  } else if (npc.aiState === 'CORNERED') {
    // Defensive scared stance facing player without pushing walls
    const shiver = Math.sin(t * 22) * 0.008;
    out.hipsY = -0.18;
    out.hipsX = shiver;
    out.spinePitch = 0.22;
    out.chestPitch = 0.18;
    out.headPitch = -0.06;
    out.leftShoulderX = -1.12;
    out.leftShoulderZ = 0.22;
    out.leftElbowX = -1.42;
    out.rightShoulderX = -1.06;
    out.rightShoulderZ = -0.22;
    out.rightElbowX = -1.38;
    out.leftHipX = -0.34;
    out.leftHipZ = 0.1;
    out.leftKneeX = 0.62;
    out.leftFootX = -0.28;
    out.rightHipX = -0.26;
    out.rightHipZ = -0.1;
    out.rightKneeX = 0.54;
    out.rightFootX = -0.28;
  } else if (npc.aiState === 'FLEE') {
    const p = npc.walkPhase;
    const s = Math.sin(p);
    const c = Math.cos(p);
    const bob = Math.abs(s);

    out.hipsY = -0.06 + bob * 0.075;
    out.hipsRoll = s * 0.055;
    out.hipsYaw = -s * 0.11;
    out.spinePitch = 0.16;
    out.chestPitch = 0.12;
    out.chestYaw = s * 0.16;
    out.headPitch = -0.12;

    // Legs in clear running stride
    const legAmp = 0.72;
    out.leftHipX = -s * legAmp;
    out.rightHipX = s * legAmp;
    out.leftKneeX = Math.max(0.08, c * 0.65 + 0.42);
    out.rightKneeX = Math.max(0.08, -c * 0.65 + 0.42);
    out.leftFootX = -out.leftHipX * 0.3 - out.leftKneeX * 0.25;
    out.rightFootX = -out.rightHipX * 0.3 - out.rightKneeX * 0.25;

    // Arms pumping in contraphase
    out.leftShoulderX = s * 0.78 - 0.18;
    out.leftShoulderZ = 0.18;
    out.leftElbowX = -1.25;
    out.rightShoulderX = -s * 0.78 - 0.18;
    out.rightShoulderZ = -0.18;
    out.rightElbowX = -1.25;
  } else if (npc.aiState === 'WARN') {
    // Defensive guard / confrontational warning posture
    out.hipsY = -0.045;
    out.spinePitch = 0.1;
    out.chestPitch = 0.06;
    out.chestYaw = -0.18;
    out.headPitch = -0.06;
    out.headYaw = 0.15;

    out.leftShoulderX = -0.95 + Math.sin(t * 5) * 0.05;
    out.leftShoulderZ = 0.24;
    out.leftElbowX = -1.28;
    out.rightShoulderX = -0.82 - Math.sin(t * 5) * 0.04;
    out.rightShoulderZ = -0.28;
    out.rightElbowX = -1.18;

    out.leftHipX = -0.12;
    out.leftHipZ = 0.08;
    out.leftKneeX = 0.22;
    out.leftFootX = -0.1;
    out.rightHipX = 0.08;
    out.rightHipZ = -0.08;
    out.rightKneeX = 0.18;
    out.rightFootX = -0.26;
  } else if (npc.aiState === 'WATCH_REACT') {
    // Startled / cautious witness posture: leaned slightly back, hands raised near chest, stable stance
    const breathe = Math.sin(t * 2.8) * 0.025;
    out.hipsY = -0.028;
    out.spinePitch = -0.07 + breathe;
    out.chestPitch = -0.05;
    out.chestYaw = Math.sin(t * 1.6) * 0.08;
    out.headPitch = -0.04;
    out.headYaw = Math.sin(t * 2.1) * 0.12;

    out.leftShoulderX = -0.78 + breathe * 1.5;
    out.leftShoulderZ = 0.22;
    out.leftElbowX = -1.22;
    out.rightShoulderX = -0.72 - breathe * 1.5;
    out.rightShoulderZ = -0.24;
    out.rightElbowX = -1.16;

    const stepSway = npc.speed > 0.1 ? Math.sin(npc.walkPhase) * 0.22 : 0;
    out.leftHipX = -0.06 + stepSway;
    out.leftHipZ = 0.06;
    out.leftKneeX = 0.14 + Math.max(0, -stepSway * 0.35);
    out.leftFootX = -0.08;
    out.rightHipX = 0.06 - stepSway;
    out.rightHipZ = -0.06;
    out.rightKneeX = 0.14 + Math.max(0, stepSway * 0.35);
    out.rightFootX = -0.18;
  } else if (
    npc.aiState === 'SIT_DOWN' ||
    npc.aiState === 'SITTING' ||
    npc.aiState === 'STAND_UP'
  ) {
    // Seated bench pose: pelvis drops onto seatHeight (0.48m), thighs horizontal, feet flat on floor
    const s = npc.sitProgress * npc.sitProgress * (3 - 2 * npc.sitProgress);
    out.hipsY = -0.44 * s;
    out.spinePitch = -0.06 * s + breath * 0.012 * s;
    out.chestPitch = -0.04 * s + breath * 0.012 * s;
    out.headPitch = 0.06 * s - breath * 0.008 * s;
    out.leftHipX = -1.52 * s;
    out.leftHipZ = 0.05 * s;
    out.leftKneeX = 1.52 * s;
    out.leftFootX = 0;
    out.rightHipX = -1.52 * s;
    out.rightHipZ = -0.05 * s;
    out.rightKneeX = 1.52 * s;
    out.rightFootX = 0;
    out.leftShoulderX = -0.42 * s + 0.04 * (1 - s);
    out.leftShoulderZ = 0.16;
    out.leftElbowX = -0.92 * s - 0.2 * (1 - s);
    out.rightShoulderX = -0.42 * s + 0.04 * (1 - s);
    out.rightShoulderZ = -0.16;
    out.rightElbowX = -0.92 * s - 0.2 * (1 - s);
  } else if (npc.aiState === 'ROAM' || npc.aiState === 'GO_TO_BENCH') {
    const p = npc.walkPhase;
    const s = Math.sin(p);
    const c = Math.cos(p);
    out.hipsY = -0.025 + Math.abs(s) * 0.032;
    out.hipsYaw = -s * 0.055;
    out.spinePitch = 0.045;
    out.leftHipX = -s * 0.44;
    out.rightHipX = s * 0.44;
    out.leftKneeX = Math.max(0.05, c * 0.36 + 0.2);
    out.rightKneeX = Math.max(0.05, -c * 0.36 + 0.2);
    out.leftFootX = -out.leftHipX * 0.22 - out.leftKneeX * 0.18;
    out.rightFootX = -out.rightHipX * 0.22 - out.rightKneeX * 0.18;
    out.leftShoulderX = s * 0.38;
    out.leftShoulderZ = 0.15;
    out.leftElbowX = -0.42;
    out.rightShoulderX = -s * 0.38;
    out.rightShoulderZ = -0.15;
    out.rightElbowX = -0.42;
  } else if (isStationRoutineState(npc.aiState)) {
    if (!npc.atStation && npc.speed > 0.22) {
      // Walking toward station
      const p = npc.walkPhase;
      const s = Math.sin(p);
      const c = Math.cos(p);
      out.hipsY = -0.025 + Math.abs(s) * 0.032;
      out.hipsYaw = -s * 0.055;
      out.spinePitch = 0.045;
      out.leftHipX = -s * 0.44;
      out.rightHipX = s * 0.44;
      out.leftKneeX = Math.max(0.05, c * 0.36 + 0.2);
      out.rightKneeX = Math.max(0.05, -c * 0.36 + 0.2);
      out.leftFootX = -out.leftHipX * 0.22 - out.leftKneeX * 0.18;
      out.rightFootX = -out.rightHipX * 0.22 - out.rightKneeX * 0.18;
      out.leftShoulderX = s * 0.38;
      out.leftShoulderZ = 0.15;
      out.leftElbowX = -0.42;
      out.rightShoulderX = -s * 0.38;
      out.rightShoulderZ = -0.15;
      out.rightElbowX = -0.42;
    } else if (npc.aiState === 'WORK_TEND') {
      // Planted tending stance: strictly fixed hipsY and legs on support base; gentle motion only in torso/arms
      const w = Math.sin(t * 1.9);
      out.hipsY = -0.08;
      out.spinePitch = 0.28 + w * 0.028;
      out.chestPitch = 0.12 + breath * 0.012;
      out.headPitch = 0.22;
      out.leftHipX = -0.22;
      out.rightHipX = -0.22;
      out.leftKneeX = 0.38;
      out.rightKneeX = 0.38;
      out.leftFootX = -0.16;
      out.rightFootX = -0.16;
      out.leftShoulderX = -0.76 + w * 0.12;
      out.leftShoulderZ = 0.22;
      out.leftElbowX = -0.72;
      out.rightShoulderX = -0.88 - w * 0.14;
      out.rightShoulderZ = -0.18;
      out.rightElbowX = -0.84;
    } else if (npc.aiState === 'WORK_HARVEST') {
      // Planted harvest stance: strictly fixed hipsY and legs on support base; gentle motion only in torso/arms
      const h = Math.sin(t * 1.8);
      out.hipsY = -0.1;
      out.spinePitch = 0.34 - h * 0.1;
      out.chestPitch = 0.08 + breath * 0.012;
      out.headPitch = 0.16 - h * 0.06;
      out.leftHipX = -0.26;
      out.rightHipX = -0.26;
      out.leftKneeX = 0.44;
      out.rightKneeX = 0.44;
      out.leftFootX = -0.18;
      out.rightFootX = -0.18;
      out.leftShoulderX = -0.8 - h * 0.22;
      out.leftShoulderZ = 0.18;
      out.leftElbowX = -0.9;
      out.rightShoulderX = -0.8 - h * 0.22;
      out.rightShoulderZ = -0.18;
      out.rightElbowX = -0.9;
    } else if (npc.aiState === 'TAKE_BREATHER') {
      // Calm fresh-air breath with steady pelvis/root yaw; gentle head look-around
      const slow = Math.sin(t * 0.9);
      out.hipsY = 0;
      out.spinePitch = -0.03 + breath * 0.014;
      out.chestPitch = -0.02 + breath * 0.02;
      out.headYaw = slow * 0.32;
      out.headPitch = -0.06 + breath * 0.012;
      out.leftShoulderX = 0.06;
      out.leftShoulderZ = 0.22;
      out.leftElbowX = -0.5;
      out.rightShoulderX = 0.06;
      out.rightShoulderZ = -0.22;
      out.rightElbowX = -0.5;
    } else if (npc.aiState === 'TRAIN_BAG') {
      // Combat training drill reusing the same punch/kick telegraph & strike poses as FIGHT
      if (npc.combatPhase === 'TELEGRAPH') {
        if (npc.attackType === 'KICK') {
          out.hipsY = -0.05;
          out.spinePitch = -0.12;
          out.chestYaw = -0.3;
          out.leftHipX = -0.16;
          out.leftKneeX = 0.32;
          out.leftFootX = -0.16;
          out.rightHipX = -0.54;
          out.rightKneeX = 1.3;
          out.rightFootX = 0.22;
          out.leftShoulderX = -1.0;
          out.leftShoulderZ = 0.3;
          out.leftElbowX = -1.25;
          out.rightShoulderX = -0.78;
          out.rightShoulderZ = -0.4;
          out.rightElbowX = -1.25;
        } else {
          out.hipsY = -0.06;
          out.hipsYaw = -0.22;
          out.chestYaw = -0.5;
          out.leftShoulderX = -1.16;
          out.leftShoulderZ = 0.18;
          out.leftElbowX = -0.75;
          out.rightShoulderX = 0.42;
          out.rightShoulderZ = -0.32;
          out.rightElbowX = -1.5;
        }
      } else if (npc.combatPhase === 'NPC_ATTACK') {
        if (npc.attackType === 'KICK') {
          out.hipsY = -0.03;
          out.spinePitch = -0.18;
          out.chestYaw = 0.28;
          out.leftHipX = -0.08;
          out.leftKneeX = 0.18;
          out.leftFootX = -0.1;
          out.rightHipX = -1.48;
          out.rightKneeX = 0.12;
          out.rightFootX = 0.38;
          out.leftShoulderX = -0.62;
          out.leftShoulderZ = 0.38;
          out.leftElbowX = -1.2;
          out.rightShoulderX = 0.2;
          out.rightShoulderZ = -0.4;
          out.rightElbowX = -1.0;
        } else {
          out.hipsY = -0.055;
          out.hipsYaw = 0.22;
          out.spinePitch = 0.16;
          out.chestYaw = 0.5;
          out.rightShoulderX = -1.54;
          out.rightShoulderZ = -0.06;
          out.rightElbowX = -0.12;
          out.leftShoulderX = -0.78;
          out.leftShoulderZ = 0.26;
          out.leftElbowX = -1.48;
        }
      } else {
        // Boxing guard rhythm between bag strikes
        const bob = Math.sin(t * 6.5) * 0.012;
        out.hipsY = -0.05 + bob;
        out.spinePitch = 0.12;
        out.leftShoulderX = -1.08;
        out.leftShoulderZ = 0.22;
        out.leftElbowX = -1.44;
        out.rightShoulderX = -0.98;
        out.rightShoulderZ = -0.22;
        out.rightElbowX = -1.42;
        out.leftHipX = -0.18;
        out.leftKneeX = 0.34;
        out.leftFootX = -0.16;
        out.rightHipX = 0.12;
        out.rightKneeX = 0.3;
        out.rightFootX = -0.24;
      }
    } else if (npc.aiState === 'OBSERVE_AREA') {
      // Overlook stance with subtle stretch, breathing & calm weight-shift micro-gestures
      const slow = Math.sin(t * 0.85);
      const stretch = Math.max(0, Math.sin(t * 0.55));
      out.hipsY = 0;
      out.spineRoll = slow * 0.025;
      out.spinePitch = -0.04 * stretch + breath * 0.014;
      out.chestPitch = -0.05 * stretch + breath * 0.018;
      out.headYaw = slow * 0.38;
      out.headPitch = -0.06 + Math.sin(t * 0.5) * 0.04;
      out.leftShoulderX = -0.1 - stretch * 0.48;
      out.leftShoulderZ = 0.24 + stretch * 0.18;
      out.leftElbowX = -0.58;
      out.rightShoulderX = -0.08 - stretch * 0.42;
      out.rightShoulderZ = -0.24 - stretch * 0.18;
      out.rightElbowX = -0.54;
    } else {
      // INSPECT_POI: steady stance with curious leaning posture & gentle head scan
      out.hipsY = 0;
      out.spinePitch = 0.08 + breath * 0.01;
      out.headPitch = 0.08;
      out.headYaw = Math.sin(t * 1.1) * 0.2;
      out.leftShoulderX = -0.12;
      out.leftShoulderZ = 0.2;
      out.leftElbowX = -0.45;
      out.rightShoulderX = -1.08;
      out.rightShoulderZ = -0.12;
      out.rightElbowX = -1.35;
    }
  } else if (npc.aiState === 'NPC_CHAT' || npc.aiState === 'TALK') {
    // Expressive conversational gestures (stronger when actively speaking)
    const activeSpeak = npc.aiState === 'NPC_CHAT' && npc.chatLine ? 1.0 : 0.65;
    const g = Math.sin(t * 3.8);
    out.chestYaw = g * 0.05 * activeSpeak;
    out.headPitch = Math.sin(t * 2.6) * 0.045;
    out.leftShoulderX = (-0.42 + g * 0.14) * activeSpeak;
    out.leftShoulderZ = 0.24;
    out.leftElbowX = -0.95 + g * 0.18 * activeSpeak;
    out.rightShoulderX = (-0.4 - g * 0.15) * activeSpeak;
    out.rightShoulderZ = -0.24;
    out.rightElbowX = -0.88 - g * 0.2 * activeSpeak;
  } else if (npc.aiState === 'GREET') {
    // Friendly wave with right hand
    out.spineRoll = -0.025;
    out.headPitch = -0.04;
    out.headRoll = 0.04;
    out.rightShoulderX = -1.78;
    out.rightShoulderZ = -0.42;
    out.rightElbowX = -0.95 + Math.sin(t * 7.5) * 0.25;
    out.leftShoulderX = 0.06;
    out.leftShoulderZ = 0.16;
    out.leftElbowX = -0.28;
  } else if (npc.role === 'MARINE_RECRUITER') {
    if (npc.questHitCooldownTimer > 0) {
      // Brief defensive guard cover pose (never attacks/flees)
      out.hipsY = -0.04;
      out.spinePitch = 0.08;
      out.chestPitch = 0.06;
      out.headPitch = 0.1;
      out.leftShoulderX = -1.15;
      out.leftShoulderZ = 0.34;
      out.leftElbowX = -1.42;
      out.rightShoulderX = -1.15;
      out.rightShoulderZ = -0.34;
      out.rightElbowX = -1.42;
    } else {
      // Crisp naval officer stance with gentle breathing and subtle right-hand welcoming gesture
      const sway = Math.sin(t * 1.9);
      out.hipsY = 0;
      out.spinePitch = -0.025;
      out.chestPitch = -0.02 + breath * 0.014;
      out.headPitch = -0.03 + breath * 0.008;
      out.leftShoulderX = 0.05;
      out.leftShoulderZ = 0.16;
      out.leftElbowX = -0.45;
      out.rightShoulderX = -0.22 + sway * 0.06;
      out.rightShoulderZ = -0.2;
      out.rightElbowX = -0.82 + sway * 0.08;
    }
  } else if (npc.role === 'QUEST_GIVER') {
    // Calm welcoming posture with gentle inviting right-hand gesture and steady stance
    const wave = Math.sin(t * 2.2);
    out.hipsY = 0;
    out.chestPitch = breath * 0.018;
    out.spineRoll = wave * 0.018;
    out.headPitch = -0.02 + breath * 0.012;
    out.leftShoulderX = -0.14;
    out.leftShoulderZ = 0.2;
    out.leftElbowX = -0.58;
    out.rightShoulderX = -0.52 + wave * 0.12;
    out.rightShoulderZ = -0.26;
    out.rightElbowX = -1.05 + wave * 0.14;
  } else {
    // Calm IDLE breathing (steady pelvis, zero micro-sway fighting foot clamp)
    out.hipsY = 0;
    out.chestPitch = breath * 0.016;
    out.headPitch = -breath * 0.01;
    out.leftShoulderX = 0.04;
    out.leftShoulderZ = 0.15;
    out.leftElbowX = -0.2;
    out.rightShoulderX = 0.04;
    out.rightShoulderZ = -0.15;
    out.rightElbowX = -0.2;
  }

  // Smooth clamped headLookAt overlay (head only; never rotates the torso)
  if (
    recoil <= 0 &&
    (Math.abs(npc.headLookYaw) > 0.002 || Math.abs(npc.headLookPitch) > 0.002)
  ) {
    out.headYaw = clamp(
      out.headYaw + npc.headLookYaw,
      -NPC_ROUTINE_TIMING.headLookMaxYawRad,
      NPC_ROUTINE_TIMING.headLookMaxYawRad
    );
    out.headPitch = clamp(
      out.headPitch + npc.headLookPitch,
      -NPC_ROUTINE_TIMING.headLookMaxPitchRad,
      NPC_ROUTINE_TIMING.headLookMaxPitchRad
    );
  }

  // Hit recoil overlay
  if (recoil > 0) {
    out.spinePitch -= recoil * 0.34;
    out.chestPitch -= recoil * 0.28;
    out.headPitch -= recoil * 0.22;
    out.hipsZ -= recoil * 0.08;
  }
}

export function serializeNpcState(npc: NpcState): PersistedNpcRecord {
  return {
    id: npc.id,
    name: npc.name,
    role: npc.role,
    needs: {
      energy: Math.round(npc.needs.energy * 10) / 10,
      social: Math.round(npc.needs.social * 10) / 10,
      boredom: Math.round(npc.needs.boredom * 10) / 10,
    },
    routinePhase: npc.routinePhase,
    personality: { ...npc.personality },
    emotions: {
      fear: Math.round(npc.emotions.fear * 10) / 10,
      anger: Math.round(npc.emotions.anger * 10) / 10,
      trust: Math.round(npc.emotions.trust * 10) / 10,
    },
    hp: Math.round(npc.hp),
    maxHp: npc.maxHp,
    aiState: npc.aiState === 'TALK' ? 'IDLE' : npc.aiState,
    behaviorMode: npc.behaviorMode,
    memory: { ...npc.memory },
    x: Math.round(npc.x * 100) / 100,
    z: Math.round(npc.z * 100) / 100,
    yaw: Math.round(npc.yaw * 1000) / 1000,
  };
}

export function loadNpcState(storageKey = NPC_STORAGE_KEY): NpcState {
  const fresh = createInitialNpc();
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fresh;
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fresh;
    const p = JSON.parse(raw) as Partial<PersistedNpcRecord>;
    if (!p || typeof p !== 'object') return fresh;

    const validStates: NpcAiState[] = [
      'IDLE',
      'GREET',
      'TALK',
      'ROAM',
      'GO_TO_BENCH',
      'SIT_DOWN',
      'SITTING',
      'STAND_UP',
      'SOCIALIZE',
      'NPC_CHAT',
      'WORK_TEND',
      'WORK_HARVEST',
      'TAKE_BREATHER',
      'INSPECT_POI',
      'TRAIN_BAG',
      'OBSERVE_AREA',
      'WARN',
      'WATCH_REACT',
      'FIGHT',
      'FLEE',
      'CORNERED',
      'KNOCKED_OUT',
    ];
    const aiState = validStates.includes(p.aiState as NpcAiState)
      ? (p.aiState as NpcAiState)
      : 'IDLE';
    const validModes: NpcBehaviorMode[] = ['AUTO', 'HUIDA', 'PELEA'];
    const behaviorMode = validModes.includes(p.behaviorMode as NpcBehaviorMode)
      ? (p.behaviorMode as NpcBehaviorMode)
      : 'AUTO';
    const maxHp = Number.isFinite(p.maxHp) ? Math.max(10, Number(p.maxHp)) : fresh.maxHp;
    const hp = Number.isFinite(p.hp) ? clamp(Number(p.hp), 0, maxHp) : fresh.hp;

    return {
      ...fresh,
      id: typeof p.id === 'string' && p.id ? p.id : fresh.id,
      name: typeof p.name === 'string' && p.name ? p.name : fresh.name,
      maxHp,
      hp: aiState === 'KNOCKED_OUT' ? 0 : hp,
      aiState: hp <= 0 ? 'KNOCKED_OUT' : aiState === 'TALK' ? 'IDLE' : aiState,
      behaviorMode,
      combatStance:
        hp > 0 && (aiState === 'FIGHT' || aiState === 'FLEE') ? aiState : 'NONE',
      combatLocked: hp > 0 && (aiState === 'FIGHT' || aiState === 'FLEE'),
      combatReleaseTimer:
        hp > 0 && (aiState === 'FIGHT' || aiState === 'FLEE')
          ? NPC_CONFIG.combatStanceReleaseSec
          : 0,
      combatPhase: 'NONE',
      combatTimer: 0,
      attackDidHit: false,
      knockoutProgress: hp <= 0 || aiState === 'KNOCKED_OUT' ? 1 : 0,
      personality: {
        bravery: Number.isFinite(p.personality?.bravery)
          ? clamp(Number(p.personality?.bravery), 0, 1)
          : fresh.personality.bravery,
        patience: Number.isFinite(p.personality?.patience)
          ? clamp(Number(p.personality?.patience), 0, 1)
          : fresh.personality.patience,
        pride: Number.isFinite(p.personality?.pride)
          ? clamp(Number(p.personality?.pride), 0, 1)
          : fresh.personality.pride,
      },
      emotions: {
        fear: Number.isFinite(p.emotions?.fear) ? clamp100(Number(p.emotions?.fear)) : 0,
        anger: Number.isFinite(p.emotions?.anger) ? clamp100(Number(p.emotions?.anger)) : 0,
        trust: Number.isFinite(p.emotions?.trust) ? clamp100(Number(p.emotions?.trust)) : 50,
      },
      memory: {
        hitsTaken: Number.isFinite(p.memory?.hitsTaken)
          ? Math.max(0, Number(p.memory?.hitsTaken))
          : 0,
        hasBeenAttacked: Boolean(
          p.memory?.hasBeenAttacked || (Number.isFinite(p.memory?.hitsTaken) && Number(p.memory?.hitsTaken) > 0)
        ),
        lastAttackType:
          p.memory?.lastAttackType === 'PUNCH' || p.memory?.lastAttackType === 'KICK'
            ? p.memory.lastAttackType
            : null,
        grudgeLevel: Number.isFinite(p.memory?.grudgeLevel)
          ? clamp100(Number(p.memory?.grudgeLevel))
          : Number.isFinite(p.memory?.hitsTaken) && Number(p.memory?.hitsTaken) > 0
            ? Math.min(100, Number(p.memory?.hitsTaken) * 22)
            : 0,
        lastHitAt: Number.isFinite(p.memory?.lastHitAt) ? Number(p.memory?.lastHitAt) : -999,
        lastSpokenAt: Number.isFinite(p.memory?.lastSpokenAt)
          ? Number(p.memory?.lastSpokenAt)
          : -999,
        lastWarnAt: Number.isFinite(p.memory?.lastWarnAt) ? Number(p.memory?.lastWarnAt) : -999,
        lastCrouchCommentAt: Number.isFinite(p.memory?.lastCrouchCommentAt)
          ? Number(p.memory?.lastCrouchCommentAt)
          : -999,
        playerWasCrouching: Boolean(p.memory?.playerWasCrouching),
        lastGreetingAt: Number.isFinite(p.memory?.lastGreetingAt)
          ? Number(p.memory?.lastGreetingAt)
          : -999,
        greetedOnce: Boolean(p.memory?.greetedOnce),
      },
      x: Number.isFinite(p.x)
        ? clamp(Number(p.x), -GYM_PROPS.arenaHalfSize + 1.5, GYM_PROPS.arenaHalfSize - 1.5)
        : fresh.x,
      z: Number.isFinite(p.z)
        ? clamp(Number(p.z), -GYM_PROPS.arenaHalfSize + 1.5, GYM_PROPS.arenaHalfSize - 1.5)
        : fresh.z,
      yaw: Number.isFinite(p.yaw) ? Number(p.yaw) : fresh.yaw,
    };
  } catch {
    return fresh;
  }
}

export function saveNpcState(npc: NpcState, storageKey = NPC_STORAGE_KEY): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(storageKey, JSON.stringify(serializeNpcState(npc)));
  } catch {
    // Ignore storage quota/privacy restrictions cleanly (offline safe)
  }
}

export function clearNpcState(storageKey = NPC_STORAGE_KEY): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(storageKey);
  } catch {
    // Ignore
  }
}

export function saveNpcsState(npcs: readonly NpcState[], storageKey = NPCS_STORAGE_KEY): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const records = npcs.map((n) => serializeNpcState(n));
    window.localStorage.setItem(storageKey, JSON.stringify(records));
    if (npcs.length > 0) {
      window.localStorage.setItem(NPC_STORAGE_KEY, JSON.stringify(records[0]));
    }
  } catch {
    // Offline-safe
  }
}

export function loadNpcsState(storageKey = NPCS_STORAGE_KEY): NpcState[] {
  const defaults = createDefaultNpcs();
  try {
    if (typeof window === 'undefined' || !window.localStorage) return defaults;
    const raw =
      window.localStorage.getItem(storageKey) ??
      window.localStorage.getItem(NPCS_STORAGE_KEY_V2);
    if (!raw) {
      // Seamless migration from v1 single-NPC save (Mateo)
      const v1 = loadNpcState(NPC_STORAGE_KEY);
      if (v1.id === 'npc_mateo') {
        defaults[0] = {
          ...defaults[0],
          ...v1,
          role: defaults[0].role,
          aiState:
            v1.aiState === 'KNOCKED_OUT' || v1.aiState === 'FLEE' || v1.aiState === 'FIGHT'
              ? v1.aiState
              : defaults[0].aiState,
        };
      }
      return defaults;
    }
    const parsed = JSON.parse(raw) as Partial<PersistedNpcRecord>[];
    if (!Array.isArray(parsed) || parsed.length === 0) return defaults;
    const validModes: NpcBehaviorMode[] = ['AUTO', 'HUIDA', 'PELEA'];
    const validRoles: NpcRole[] = ['GUARD', 'CITIZEN', 'FARMER', 'QUEST_GIVER', 'MARINE_RECRUITER'];
    const validPhases: NpcRoutinePhase[] = [
      'WORK',
      'TRAIN_BAG',
      'OBSERVE_AREA',
      'ROAM',
      'REST_BENCH',
      'FRESH_AIR',
      'SOCIALIZE',
    ];

    return defaults.map((fresh) => {
      const p = parsed.find((rec) => rec && rec.id === fresh.id);
      if (!p) return fresh;
      const mode = validModes.includes(p.behaviorMode as NpcBehaviorMode)
        ? (p.behaviorMode as NpcBehaviorMode)
        : fresh.behaviorMode;
      const role = validRoles.includes(p.role as NpcRole)
        ? (p.role as NpcRole)
        : fresh.role;
      const routinePhase = validPhases.includes(p.routinePhase as NpcRoutinePhase)
        ? (p.routinePhase as NpcRoutinePhase)
        : fresh.routinePhase;
      const maxHp = Number.isFinite(p.maxHp) ? Math.max(10, Number(p.maxHp)) : fresh.maxHp;
      const hp = Number.isFinite(p.hp) ? clamp(Number(p.hp), 0, maxHp) : fresh.hp;
      const dead = hp <= 0 || p.aiState === 'KNOCKED_OUT';
      const rawX = Number.isFinite(p.x)
        ? clamp(Number(p.x), -GYM_PROPS.arenaHalfSize + 1.5, GYM_PROPS.arenaHalfSize - 1.5)
        : fresh.x;
      const rawZ = Number.isFinite(p.z)
        ? clamp(Number(p.z), -GYM_PROPS.arenaHalfSize + 1.5, GYM_PROPS.arenaHalfSize - 1.5)
        : fresh.z;
      const inLegacyFarmAlley =
        fresh.role === 'FARMER' &&
        rawX > GYM_PROPS.farm.beds[0].minX - 0.5 &&
        rawX < GYM_PROPS.farm.beds[1].maxX + 0.5 &&
        rawZ > GYM_PROPS.farm.fences[0].minZ - 0.5 &&
        rawZ < GYM_PROPS.farm.beds[0].maxZ + 0.3;
      return {
        ...fresh,
        role,
        routinePhase,
        needs: {
          energy: Number.isFinite(p.needs?.energy)
            ? clamp100(Number(p.needs?.energy))
            : fresh.needs.energy,
          social: Number.isFinite(p.needs?.social)
            ? clamp100(Number(p.needs?.social))
            : fresh.needs.social,
          boredom: Number.isFinite(p.needs?.boredom)
            ? clamp100(Number(p.needs?.boredom))
            : fresh.needs.boredom,
        },
        maxHp,
        hp: dead ? 0 : hp,
        aiState: dead
          ? 'KNOCKED_OUT'
          : p.aiState === 'FIGHT' || p.aiState === 'FLEE'
            ? p.aiState
            : fresh.aiState,
        behaviorMode: mode,
        combatStance:
          !dead && (p.aiState === 'FIGHT' || p.aiState === 'FLEE')
            ? p.aiState
            : 'NONE',
        combatLocked: !dead && (p.aiState === 'FIGHT' || p.aiState === 'FLEE'),
        combatReleaseTimer:
          !dead && (p.aiState === 'FIGHT' || p.aiState === 'FLEE')
            ? NPC_CONFIG.combatStanceReleaseSec
            : 0,
        knockoutProgress: dead ? 1 : 0,
        emotions: {
          fear: Number.isFinite(p.emotions?.fear) ? clamp100(Number(p.emotions?.fear)) : 0,
          anger: Number.isFinite(p.emotions?.anger) ? clamp100(Number(p.emotions?.anger)) : 0,
          trust: Number.isFinite(p.emotions?.trust) ? clamp100(Number(p.emotions?.trust)) : 50,
        },
        memory: {
          ...fresh.memory,
          hitsTaken: Number.isFinite(p.memory?.hitsTaken) ? Math.max(0, Number(p.memory?.hitsTaken)) : 0,
          hasBeenAttacked: Boolean(p.memory?.hasBeenAttacked),
          lastAttackType:
            p.memory?.lastAttackType === 'PUNCH' || p.memory?.lastAttackType === 'KICK'
              ? p.memory.lastAttackType
              : null,
          grudgeLevel: Number.isFinite(p.memory?.grudgeLevel)
            ? clamp100(Number(p.memory?.grudgeLevel))
            : 0,
        },
        x: inLegacyFarmAlley ? fresh.x : rawX,
        z: inLegacyFarmAlley ? fresh.z : rawZ,
        yaw: inLegacyFarmAlley
          ? fresh.yaw
          : Number.isFinite(p.yaw)
            ? Number(p.yaw)
            : fresh.yaw,
      };
    });
  } catch {
    return defaults;
  }
}

export function clearNpcsState(): void {
  clearNpcState(NPCS_STORAGE_KEY);
  clearNpcState(NPCS_STORAGE_KEY_V2);
  clearNpcState(NPC_STORAGE_KEY);
}

