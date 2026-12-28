import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  DAWN_CELL_SIZE_X,
  DAWN_CELL_SIZE_Z,
  DAWN_CHUNK_COLS,
  DAWN_CHUNK_ROWS,
  DAWN_CHUNK_SEGS,
  DAWN_COLORS,
  DAWN_DEPTH,
  DAWN_HEIGHTFIELD_MAX_X,
  DAWN_HEIGHTFIELD_MAX_Z,
  DAWN_HEIGHTFIELD_MIN_X,
  DAWN_HEIGHTFIELD_MIN_Z,
  DAWN_PATH_SEGMENTS_WORLD,
  DAWN_WIDTH,
  DAWN_RIVER_SAMPLES,
  DAWN_RIVER_WATER_Y,
  DAWN_ROAD_EDGE_FEATHER,
  DAWN_ROAD_HALF_WIDTH,
  DAWN_SCALE_X,
  DAWN_SCALE_Z,
  DAWN_SEA_LEVEL,
  DAWN_TERRAIN_SPAN_X,
  DAWN_TERRAIN_SPAN_Z,
  DAWN_ZONE_ANCHORS,
  getDawnGridVertexHeight,
  getDawnPathWorldDistance,
  getDawnTerrainHeight,
  getDawnTerrainMask,
  getDawnTerrainSmoothNormal,
  getExactRenderSurfaceHeight,
  getExactRenderSurfaceNormal,
  getRiverInfo,
  isInsideDawnIsland,
} from './dawnTerrain';
import {
  bakeHemiOctahedralImpostor,
  createHemiOctImpostorMaterial,
} from './octahedralImpostor';
import { GymHud } from '../hud/GymHud';
import {
  DAY_PHASES,
  DEFAULT_DAY_HOUR,
  DEFAULT_DAY_HOURS_PER_SEC,
  createDayNightState,
  evaluateDayNightCycle,
  normalizeHour24,
} from './dayNightCycle';
import type { GymHudSnapshot } from '../../game/engine/AnimationGymScene';
import {
  applyUeMannequinPose,
  buildUeMannequin,
} from '../../game/engine/ueMannequin';
import { PrototypeAudio } from '../../game/systems/audio';
import {
  GYM_PHYSICS,
  createInitialGymCharacter,
  createZeroGymPose,
  damp,
  dampGymPose,
  evaluateGymPose,
  requestGymAttack,
  requestSpinKick,
  smoothStep01,
  stepGymCharacter,
  type ExternalTerrainAdapter,
  type GymCharacterState,
  type GymInput,
} from '../../game/systems/gymKinematics';
import {
  computeProfileMaxHp,
  computeProfileMaxStamina,
  loadPlayerProfile,
  type PlayerProfile,
} from '../../game/systems/playerProfile';

export interface DawnIslandSceneProps {
  isPaused: boolean;
  onExitToGlobe?: () => void;
}

export const PLAYER_HEIGHT = GYM_PHYSICS.standingHeight;
export const CAM_DIST_INITIAL = 5.4;
export const CAM_DIST_MIN = 2.8;
export const CAM_DIST_MAX = 11.0;

const CAM_PITCH_MIN = -1.39; // ~-80° looking up freely to the zenith & Sun
const CAM_PITCH_MAX = 1.05;
const CAM_PITCH_INITIAL = 0.18;
const EXIT_SCROLL_THRESHOLD = 460;
const EXIT_PINCH_DELTA = 85;
const LOOK_SENS_TOUCH = 0.0046;
const LOOK_SENS_MOUSE = 0.0034;

// Height encoding in uAuxMap.r (-23..+112 u => range 135 u)
const AUX_HF_MIN = -23.0;
const AUX_HF_RANGE = 135.0;

// Optimization & LOD radii
const CAMERA_NEAR = 0.25;
const CAMERA_FAR = 2600.0;
const AERIAL_NEAR = 280.0;
const AERIAL_FAR = 1850.0;
const SHADOW_FRUSTUM_HALF = 55.0;
const SHADOW_NEAR = 1.0;
const SHADOW_FAR = 280.0;

const SECTOR_SIZE = 120.0;
const TREE_LOD0_DIST = 70.0;
const TREE_LOD1_DIST = 155.0;
const TREE_LOD2_DIST = 1400.0;
const TREE_COLLISION_DIST = 18.0;
const LOD_CROSSFADE_BAND = 12.0;

// Admin flight mode tuning & safe world bounds (zero stamina drain)
export type FlightStyle = 'geppo';
const FLIGHT_HORIZ_SPEED = 32.0;
const FLIGHT_TURBO_SPEED = 70.0;
const FLIGHT_VERT_SPEED = 22.0;
const FLIGHT_MIN_CLEARANCE = 0.55;
const FLIGHT_BODY_RADIUS = 0.55;
const FLIGHT_SUBSTEP_MAX = 0.75;
const FLIGHT_MAX_SUBSTEPS = 6;
const FLIGHT_GENTLE_SLOPE_NY = 0.92;
const FLIGHT_GENTLE_STEP_TOL = 0.08;
const FLIGHT_MAX_Y = 360.0;
const FLIGHT_BOUND_X = DAWN_WIDTH * 0.65;
const FLIGHT_BOUND_Z = DAWN_DEPTH * 0.65;
const FLIGHT_COLLISION_SKIP_AGL = 2.2;
const FLIGHT_SHADOW_FADE_AGL = 18.0;

// Geppo (Sky Walk) procedural cycle & reusable supersonic Mach cone VFX pool
const GEPPO_RING_POOL_SIZE = 8;
const GEPPO_MACH_DURATION = 0.30;
const GEPPO_SPIKE_DURATION = 0.19;
const GEPPO_TRAIL_DURATION = 0.42;
const GEPPO_KICKS_HOVER = 2.4;
const GEPPO_KICKS_UP = 3.8;
const GEPPO_KICKS_DOWN = 1.5;
const GEPPO_KICKS_FWD_MIN = 3.4;
const GEPPO_KICKS_FWD_MAX = 4.6;

// Pre-allocated zero-GC scratch structs for 4-phase asymmetric leg curve
interface GeppoLegSample {
  worldHipX: number;
  kneeX: number;
  footX: number;
  toeX: number;
  impactWeight: number;
}
const _geppoLegL: GeppoLegSample = { worldHipX: 0, kneeX: 0.08, footX: 0, toeX: 0, impactWeight: 0 };
const _geppoLegR: GeppoLegSample = { worldHipX: 0, kneeX: 0.08, footX: 0, toeX: 0, impactWeight: 0 };

function easeOutExpo01(t: number): number {
  return t >= 1 ? 1 : 1 - Math.pow(2, -9.5 * t);
}

/**
 * Evaluates a sharp 4-phase asymmetric Geppo leg curve on `legPhase ∈ [0, 1)`:
 *  1) 0.00–0.36: High-knee chamber reload (thigh toward chest, heel tucked back)
 *  2) 0.36–0.50: Explosive downward/backward snap stomp (easeOutExpo -> straight leg)
 *  3) 0.50–0.68: Crisp straight-leg impact hold (~0.05–0.11 rad knee lock)
 *  4) 0.68–1.00: Fast knee tuck recovery seamlessly feeding back into 0.00
 *
 * Verified rig signs (+Z forward): hipX < 0 lifts thigh forward/up; kneeX > 0 bends shin back;
 * footX < 0 lifts toes, footX > 0 points instep downward on air stomp.
 */
function sampleGeppoLegPhase(
  legPhase: number,
  chamberHip: number,
  kickHip: number,
  chamberKnee: number,
  straightKnee: number,
  out: GeppoLegSample,
): void {
  const p = legPhase - Math.floor(legPhase);
  // C0 continuous seam values at p = 0.00 / 1.00 (mid-reload moving upward)
  const seamHip = kickHip + (chamberHip - kickHip) * 0.44;
  const seamKnee = straightKnee + (chamberKnee - straightKnee) * 0.68;

  if (p < 0.36) {
    // Phase 1: High-knee chamber reload
    const t = p / 0.36;
    const e = 1 - (1 - t) * (1 - t);
    out.worldHipX = seamHip + (chamberHip - seamHip) * e;
    out.kneeX = seamKnee + (chamberKnee - seamKnee) * e;
    out.footX = -0.10 - 0.22 * e;
    out.toeX = -0.06 - 0.14 * e;
    out.impactWeight = 0;
  } else if (p < 0.50) {
    // Phase 2: Explosive snap stomp (easeOutExpo straightens knee violently)
    const t = (p - 0.36) / 0.14;
    const e = easeOutExpo01(t);
    out.worldHipX = chamberHip + (kickHip - chamberHip) * e;
    out.kneeX = chamberKnee + (straightKnee - chamberKnee) * e;
    out.footX = -0.32 + (0.54 - -0.32) * e;
    out.toeX = -0.20 + (0.24 - -0.20) * e;
    out.impactWeight = e;
  } else if (p < 0.68) {
    // Phase 3: Straight-leg impact hold (signature anime freeze frame)
    const t = (p - 0.50) / 0.18;
    const microRecoil = t * t * 0.03;
    out.worldHipX = kickHip - microRecoil * 0.8;
    out.kneeX = straightKnee + microRecoil;
    out.footX = 0.54 - t * 0.06;
    out.toeX = 0.24 - t * 0.04;
    out.impactWeight = 1;
  } else {
    // Phase 4: Fast recovery back into chamber seam
    const t = (p - 0.68) / 0.32;
    const e = t * t * (3 - 2 * t);
    out.worldHipX = kickHip + (seamHip - kickHip) * e;
    out.kneeX = straightKnee + (seamKnee - straightKnee) * e;
    out.footX = 0.48 + (-0.10 - 0.48) * e;
    out.toeX = 0.20 + (-0.06 - 0.20) * e;
    out.impactWeight = 1 - e;
  }
}

/**
 * Evaluates a zero-GC procedural anime Geppo (Sky Walk) pose into `out`.
 * Uses 4-phase explosive kicks (180° out of phase), aerodynamic torso pitch in forward/turbo flight,
 * compensating head pitch to keep gaze on horizon, and swept-back arms with zero jogging swing.
 */
function evaluateGeppoPose(
  out: ReturnType<typeof createZeroGymPose>,
  cycle: number,
  horizBlend: number,
  turboBlend: number,
  vertDir: number,
): void {
  const hb = Math.max(0, Math.min(1, horizBlend));
  const tb = Math.max(0, Math.min(1, turboBlend)) * hb;
  const ascending = vertDir > 0;
  const descending = vertDir < 0;

  // Torso forward lean:
  //  - Hover / up / down: ~8–11° (0.14–0.19 rad)
  //  - Normal forward flight: ~38° (0.66 rad, within 32–44°)
  //  - Turbo (CORRER / Shift): ~60° (1.05 rad, within 55–66°)
  const hoverLean = ascending ? 0.14 : descending ? 0.18 : 0.17;
  const fwdLean = 0.66 + (1.05 - 0.66) * tb;
  const totalLean = hoverLean + (fwdLean - hoverLean) * hb;

  // Asymmetric 4-phase leg curves (Left peaks at cycle=0.50, Right peaks at cycle=0.00/1.00)
  const legPhaseL = cycle - Math.floor(cycle);
  const legPhaseR = legPhaseL + 0.5 - Math.floor(legPhaseL + 0.5);

  // Target world-space leg angles before subtracting hipsPitch
  const hoverChamberHip = ascending ? -1.66 : descending ? -1.24 : -1.56;
  const hoverKickHip = ascending ? 0.06 : descending ? 0.12 : 0.14;
  const fwdChamberHip = -1.42 - 0.10 * tb;
  const fwdKickHip = 0.72 + 0.28 * tb;

  const chamberHip = hoverChamberHip + (fwdChamberHip - hoverChamberHip) * hb;
  const kickHip = hoverKickHip + (fwdKickHip - hoverKickHip) * hb;
  const chamberKnee = (descending ? 1.56 : 2.08) + 0.08 * hb;
  const straightKnee = descending ? 0.10 : 0.06;

  sampleGeppoLegPhase(legPhaseL, chamberHip, kickHip, chamberKnee, straightKnee, _geppoLegL);
  sampleGeppoLegPhase(legPhaseR, chamberHip, kickHip, chamberKnee, straightKnee, _geppoLegR);

  // Sharp impulse twist synchronized with whichever leg just snapped straight
  const kickTwist = _geppoLegL.impactWeight - _geppoLegR.impactWeight;
  const twistAmp = (0.12 + 0.04 * hb) * (descending ? 0.65 : 1.0);
  const impactSum = Math.min(1, _geppoLegL.impactWeight + _geppoLegR.impactWeight);

  out.hipsX = 0;
  out.hipsY = 0;
  out.hipsZ = 0;
  out.hipsPitch = totalLean * 0.24;
  out.hipsYaw = -kickTwist * twistAmp;
  out.hipsRoll = kickTwist * (0.045 + 0.025 * hb);

  out.spinePitch = totalLean * 0.40;
  out.spineYaw = -out.hipsYaw * 0.72;
  out.spineRoll = -out.hipsRoll * 0.55;

  out.chestPitch = totalLean * 0.36;
  out.chestYaw = -out.hipsYaw * 0.60;
  out.chestRoll = -out.hipsRoll * 0.45;
  out.chestLift = 0.015 + impactSum * 0.022;

  // Head counter-pitches strongly UP (negative X) to always gaze straight ahead
  out.headPitch = -totalLean * 0.94 + (ascending ? -0.14 : descending ? 0.10 : 0) * (1 - hb * 0.7);
  out.headYaw = 0;
  out.headRoll = 0;

  // Arms: athletic open balance in hover -> swept cleanly backward in forward/turbo flight (zero jogging!)
  // Verified signs: shoulderX > 0 sweeps arm BACK (-Z); elbowX < 0 bends forearm slightly forward/up.
  const hoverShoulderX = descending ? 0.18 : 0.26;
  const fwdShoulderX = 0.40 + 0.16 * tb;
  const armBackX = hoverShoulderX + (fwdShoulderX - hoverShoulderX) * hb;
  const armOutZ = (descending ? 0.52 : 0.42) + (0.24 - (descending ? 0.52 : 0.42)) * hb - 0.05 * tb;
  const elbowBend = -0.34 + (-0.22 - -0.34) * hb + 0.04 * tb; // -0.34 hover, -0.22..-0.18 fwd/turbo
  const armCounter = kickTwist * 0.08 * (1 - hb * 0.55);

  out.leftClavicleZ = 0.0;
  out.leftShoulderX = armBackX + armCounter;
  out.leftShoulderY = 0.12 + 0.10 * hb;
  out.leftShoulderZ = armOutZ;
  out.leftShoulderPushZ = -0.01;
  out.leftElbowX = elbowBend;
  out.leftHandX = 0.08;

  out.rightClavicleZ = 0.0;
  out.rightShoulderX = armBackX - armCounter;
  out.rightShoulderY = -(0.12 + 0.10 * hb);
  out.rightShoulderZ = -armOutZ;
  out.rightShoulderPushZ = -0.01;
  out.rightElbowX = elbowBend;
  out.rightHandX = 0.08;

  // Compensate local hipX for parent hipsPitch so world-space high-knee chamber & straight kick stay true
  const hipComp = out.hipsPitch;
  out.leftHipX = Math.max(-2.05, Math.min(1.38, _geppoLegL.worldHipX - hipComp));
  out.leftHipY = 0;
  out.leftHipZ = 0.05;
  out.leftKneeX = _geppoLegL.kneeX;
  out.leftFootX = _geppoLegL.footX;
  out.leftFootZ = 0;
  out.leftToeX = _geppoLegL.toeX;

  out.rightHipX = Math.max(-2.05, Math.min(1.38, _geppoLegR.worldHipX - hipComp));
  out.rightHipY = 0;
  out.rightHipZ = -0.05;
  out.rightKneeX = _geppoLegR.kneeX;
  out.rightFootX = _geppoLegR.footX;
  out.rightFootZ = 0;
  out.rightToeX = _geppoLegR.toeX;
}

const ROCK_LOD0_DIST = 110.0;
const ROCK_LOD1_DIST = 380.0;
const SHRUB_LOD_DIST = 140.0;

// Ring-buffered vegetation layers around player
const GRASS_CELL_SIZE = 8.0;
const LOW_GRASS_RADIUS_DEFAULT = 48.0;
const LOW_GRASS_RADIUS_LOW_FPS = 30.0;
const TALL_GRASS_RADIUS_DEFAULT = 68.0;
const TALL_GRASS_RADIUS_LOW_FPS = 42.0;
const LOW_GRASS_PER_CELL = 105;
const TALL_GRASS_PER_CELL = 38;
const FLOWERS_PER_CELL = 10;
const MAX_LOW_GRASS_CELLS = 169; // 13x13 grid covering +/-48 u
const MAX_TALL_GRASS_CELLS = 361; // 19x19 grid covering +/-68 u

// Centralized sun state (prepared for future day/night cycle; fixed radiant daytime for now)
const SUN_ELEV_RAD = (36 * Math.PI) / 180;
const SUN_AZIM_RAD = (-128 * Math.PI) / 180;
const SUN_DIR = new THREE.Vector3(
  Math.cos(SUN_ELEV_RAD) * Math.sin(SUN_AZIM_RAD),
  Math.sin(SUN_ELEV_RAD),
  Math.cos(SUN_ELEV_RAD) * Math.cos(SUN_AZIM_RAD),
).normalize();
const SUN_COLOR = new THREE.Color(0xfff4da);
const SUN_INTENSITY = 1.15;
const SUN_OCC_DISTS = [24, 65, 120, 190, 275, 365, 450] as const;
const OCCLUDER_LAYER = 1;

// Spawn along Foosha Village dirt road facing inland toward Mt. Corvo, Goa & cliffs
export const DAWN_SPAWN_X = Number((62.5 * DAWN_SCALE_X).toFixed(2));
export const DAWN_SPAWN_Z = Number((29.0 * DAWN_SCALE_Z).toFixed(2));
export const DAWN_SPAWN_GROUND_Y = getExactRenderSurfaceHeight(DAWN_SPAWN_X, DAWN_SPAWN_Z);
const SPAWN_DIR_X = DAWN_ZONE_ANCHORS.mtCorvoPeak.x - DAWN_SPAWN_X;
const SPAWN_DIR_Z = DAWN_ZONE_ANCHORS.mtCorvoPeak.z - DAWN_SPAWN_Z;
const INITIAL_YAW = Math.atan2(SPAWN_DIR_X, SPAWN_DIR_Z);
const INITIAL_CAM_YAW = Math.atan2(-SPAWN_DIR_X, -SPAWN_DIR_Z);

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function hash2d(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise2d(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2d(ix, iz);
  const b = hash2d(ix + 1, iz);
  const c = hash2d(ix, iz + 1);
  const d = hash2d(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2d(x: number, z: number): number {
  return (
    valueNoise2d(x, z) * 0.62 +
    valueNoise2d(x * 2.08 + 11.3, z * 2.08 - 7.1) * 0.38
  );
}

function smoothstepJs(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Foot support height matching the exact discrete terrain triangles on steep slopes. */
const _normalTmpFoot = { x: 0, y: 1, z: 0 };
function getFootSupportHeight(x: number, z: number): number {
  const hC = getExactRenderSurfaceHeight(x, z);
  getExactRenderSurfaceNormal(x, z, _normalTmpFoot);
  if (_normalTmpFoot.y < 0.85) {
    const r = 0.2;
    const hMax = Math.max(
      hC,
      getExactRenderSurfaceHeight(x + r, z),
      getExactRenderSurfaceHeight(x - r, z),
      getExactRenderSurfaceHeight(x, z + r),
      getExactRenderSurfaceHeight(x, z - r),
    );
    return Math.min(hC + 0.22, hMax);
  }
  return hC;
}

const DAWN_EXTERNAL_TERRAIN: ExternalTerrainAdapter = {
  getHeight: getFootSupportHeight,
  isWalkable: isInsideDawnIsland,
  minHeight: -0.35,
};

function buildHudSnapshot(
  sim: GymCharacterState,
  profile: PlayerProfile,
  sprintActive: boolean,
  deaths: number,
): GymHudSnapshot {
  return {
    state: sim.state,
    jumpVariant: sim.jumpVariant,
    punchMove: sim.punchMove,
    kickMove: sim.kickMove,
    nearLadder: false,
    onLadder: false,
    ladderExiting: false,
    onLedge: false,
    sprinting: sprintActive,
    crouching: sim.crouching,
    crouchDirLabel: sim.crouchDirLabel,
    sliding: sim.slideTimer > 0,
    stanceFoot: sim.crouchStepSide,
    footSlip: 0,
    anchorBlend: 0,
    clampHits: 0,
    leftDriftX: 0,
    rightDriftX: 0,
    leftStepIndex: 0,
    rightStepIndex: 0,
    hp: Math.round(sim.hp),
    maxHp: Math.round(sim.maxHp),
    stamina: Math.round(sim.stamina),
    maxStamina: Math.round(sim.maxStamina),
    staminaExhausted: sim.staminaExhausted,
    dead: sim.dead,
    staggered: sim.staggerTimer > 0 && sim.landActionLocked,
    lastFallDistance: sim.lastFallDistance,
    lastFallDamage: sim.lastFallDamage,
    lastFallSeverity: sim.landSeverityValue,
    lastFallDamageRatio: sim.lastFallDamage / Math.max(1, sim.maxHp),
    deaths,
    npcName: '',
    npcRole: 'CITIZEN',
    npcRoutinePhase: 'ROAM',
    npcEnergy: 100,
    npcSocial: 100,
    npcBoredom: 0,
    npcAiState: 'IDLE',
    npcBehaviorMode: 'AUTO',
    npcCombatPhase: 'NONE',
    npcAttackType: 'PUNCH',
    npcFear: 0,
    npcAnger: 0,
    npcTrust: 50,
    npcHp: 100,
    npcMaxHp: 100,
    npcNear: false,
    npcJumping: false,
    npcKnockedOut: false,
    npcDialogOpen: false,
    npcDialogText: '',
    npcLineToast: '',
    lockedNpcId: null,
    lockedNpcName: '',
    lockedNpcDistance: 0,
    npcCount: 0,
    npcChatSpeaker: '',
    npcChatText: '',
    farmHarvestCount: 0,
    nearQuestGiver: false,
    questPanelOpen: false,
    questHasReady: false,
    questHasAvailable: false,
    quests: [],
    nearRecruiter: false,
    recruiterModalOpen: false,
    recruiterName: '',
    isPaused: false,
    profile,
  };
}

function detectMobileTouch(): boolean {
  try {
    return (
      window.matchMedia('(pointer: coarse)').matches ||
      Math.min(window.innerWidth, window.innerHeight) < 760
    );
  } catch {
    return false;
  }
}

// ============================================================================
// SHARED GLSL: AgX-TUNED ANIME GRADING, SKY COLOR & AERIAL PERSPECTIVE
// ============================================================================

const SHARED_ANIME_GLSL = /* glsl */ `
  vec3 applyAnimeColorGrade(vec3 c) {
    // 1) Gentle micro-contrast S-curve (preserves highlight headroom for AgX)
    vec3 clamped = clamp(c, 0.0, 2.8);
    vec3 t = clamp(clamped, 0.0, 1.0);
    vec3 sCurve = t * t * (3.0 - 2.0 * t);
    c = mix(clamped, mix(sCurve, clamped, step(1.0, clamped)), 0.22);

    // 2) Subtle split-toning: cool sky-blue shadows (#4A6CA8) / warm sun highlights (#FFF3D6)
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 coolTint = vec3(0.068, 0.148, 0.390);
    vec3 warmTint = vec3(1.000, 0.915, 0.710);
    float hiMask = smoothstep(0.35, 0.92, luma);
    float loMask = 1.0 - smoothstep(0.05, 0.40, luma);
    c = mix(c, c * mix(vec3(1.0), warmTint * 1.06, hiMask), 0.28);
    c = mix(c, mix(c, coolTint, 0.14), loMask * 0.40);

    // 3) Saturation boost (~1.20x) tuned for AgX so greens, blues & golds stay vibrant
    luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = max(vec3(0.0), mix(vec3(luma), c, 1.20));
    return c;
  }

  /** Shared atmospheric sky gradient + Mie sun halo (used identically by sky dome & water Fresnel). */
  vec3 evalSkyGradient(vec3 dir, vec3 sunDir) {
    vec3 d = normalize(dir);
    vec3 sun = normalize(sunDir);
    float h = clamp(d.y, 0.0, 1.0);

    // Linear approximations of zenith #1E66D4 -> mid #59AEF9 -> horizon #C8EBFF
    vec3 horizonCol = vec3(0.578, 0.830, 1.000);
    vec3 midCol = vec3(0.100, 0.425, 0.947);
    vec3 zenithCol = vec3(0.014, 0.132, 0.658);

    vec3 col = mix(horizonCol, midCol, smoothstep(0.0, 0.36, h));
    col = mix(col, zenithCol, smoothstep(0.28, 0.94, h));

    float sunAmt = max(dot(d, sun), 0.0);
    // Warm horizon Mie scatter & wide solar aureola
    col = mix(col, vec3(1.00, 0.84, 0.58), pow(sunAmt, 4.0) * (1.0 - smoothstep(0.0, 0.58, h)) * 0.42);
    col += vec3(1.00, 0.91, 0.70) * pow(sunAmt, 16.0) * 0.24;
    col += vec3(1.00, 0.95, 0.82) * pow(sunAmt, 72.0) * 0.55;
    return col;
  }

  /** Unified aerial perspective fading toward exact horizon #C8EBFF + warm solar inscatter #FFE6B8. */
  vec3 applyAerialPerspective(vec3 col, vec3 worldPos, vec3 viewDirFromCam, vec3 sunDir) {
    float dist = length(worldPos - cameraPosition);
    float distFactor = smoothstep(${AERIAL_NEAR.toFixed(1)}, ${AERIAL_FAR.toFixed(1)}, dist);
    float heightClear = mix(1.0, 0.52, smoothstep(12.0, 108.0, worldPos.y));
    float hazeAmt = clamp(pow(distFactor, 1.12) * heightClear, 0.0, 0.92);

    vec3 hazeHorizon = vec3(0.578, 0.830, 1.000); // exact linear #C8EBFF
    vec3 inscatterGold = vec3(1.00, 0.79, 0.48); // exact linear #FFE6B8
    float sunAlign = pow(max(dot(normalize(viewDirFromCam), normalize(sunDir)), 0.0), 5.0);
    vec3 atmoCol = mix(hazeHorizon, inscatterGold, sunAlign * 0.52);
    return mix(col, atmoCol, hazeAmt);
  }

  /** Dynamic sky gradient driven by the 24-hour day/night cycle palette. */
  vec3 evalSkyGradientDynamic(
    vec3 dir,
    vec3 sunDir,
    vec3 horizonCol,
    vec3 midCol,
    vec3 zenithCol,
    vec3 inscatterCol,
    float sunAmtScale
  ) {
    vec3 d = normalize(dir);
    vec3 sun = normalize(sunDir);
    float h = clamp(d.y, 0.0, 1.0);
    vec3 col = mix(horizonCol, midCol, smoothstep(0.0, 0.36, h));
    col = mix(col, zenithCol, smoothstep(0.28, 0.94, h));

    float sunAmt = max(dot(d, sun), 0.0);
    col = mix(col, inscatterCol, pow(sunAmt, 4.0) * (1.0 - smoothstep(0.0, 0.58, h)) * 0.46 * sunAmtScale);
    col += inscatterCol * pow(sunAmt, 16.0) * 0.24 * sunAmtScale;
    col += mix(inscatterCol, vec3(1.0, 0.96, 0.86), 0.55) * pow(sunAmt, 72.0) * 0.52 * sunAmtScale;
    return col;
  }

  /** Dynamic aerial perspective fog matching the active day/night cycle horizon & inscatter. */
  vec3 applyAerialPerspectiveDynamic(
    vec3 col,
    vec3 worldPos,
    vec3 viewDirFromCam,
    vec3 sunDir,
    vec3 hazeHorizon,
    vec3 inscatterCol,
    float sunAmtScale
  ) {
    float dist = length(worldPos - cameraPosition);
    float distFactor = smoothstep(${AERIAL_NEAR.toFixed(1)}, ${AERIAL_FAR.toFixed(1)}, dist);
    float heightClear = mix(1.0, 0.52, smoothstep(12.0, 108.0, worldPos.y));
    float hazeAmt = clamp(pow(distFactor, 1.12) * heightClear, 0.0, 0.92);
    float sunAlign = pow(max(dot(normalize(viewDirFromCam), normalize(sunDir)), 0.0), 5.0);
    vec3 atmoCol = mix(hazeHorizon, inscatterCol, sunAlign * 0.52 * sunAmtScale);
    return mix(col, atmoCol, hazeAmt);
  }

  float bayer4x4Shared(vec2 fragCoord) {
    int x = int(mod(fragCoord.x, 4.0));
    int y = int(mod(fragCoord.y, 4.0));
    int idx = y * 4 + x;
    if (idx == 0) return 0.0/16.0;  if (idx == 1) return 8.0/16.0;
    if (idx == 2) return 2.0/16.0;  if (idx == 3) return 10.0/16.0;
    if (idx == 4) return 12.0/16.0; if (idx == 5) return 4.0/16.0;
    if (idx == 6) return 14.0/16.0; if (idx == 7) return 6.0/16.0;
    if (idx == 8) return 3.0/16.0;  if (idx == 9) return 11.0/16.0;
    if (idx == 10) return 1.0/16.0; if (idx == 11) return 9.0/16.0;
    if (idx == 12) return 15.0/16.0;if (idx == 13) return 7.0/16.0;
    if (idx == 14) return 13.0/16.0;return 5.0/16.0;
  }
`;

// ============================================================================
// DATA MAPS & SEAMLESS TERRAIN CHUNKS
// ============================================================================

function buildMaskTexture(width: number, height: number): THREE.DataTexture {
  const data = new Uint8Array(width * height * 4);
  const spanX = DAWN_TERRAIN_SPAN_X;
  const spanZ = DAWN_TERRAIN_SPAN_Z;
  const minX = DAWN_HEIGHTFIELD_MIN_X;
  const minZ = DAWN_HEIGHTFIELD_MIN_Z;

  for (let iy = 0; iy < height; iy++) {
    const z = minZ + (iy / (height - 1)) * spanZ;
    for (let ix = 0; ix < width; ix++) {
      const x = minX + (ix / (width - 1)) * spanX;
      const m = getDawnTerrainMask(x, z);
      const idx = (iy * width + ix) * 4;
      data[idx] = Math.round(clamp(m.goa, 0, 1) * 255);
      data[idx + 1] = Math.round(clamp(m.gray, 0, 1) * 255);
      data[idx + 2] = Math.round(clamp(m.foosha, 0, 1) * 255);
      data[idx + 3] = Math.round(clamp(m.dadan, 0, 1) * 255);
    }
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildAuxTexture(width: number, height: number): THREE.DataTexture {
  const data = new Uint8Array(width * height * 4);
  const spanX = DAWN_HEIGHTFIELD_MAX_X - DAWN_HEIGHTFIELD_MIN_X;
  const spanZ = DAWN_HEIGHTFIELD_MAX_Z - DAWN_HEIGHTFIELD_MIN_Z;

  for (let iy = 0; iy < height; iy++) {
    const z = DAWN_HEIGHTFIELD_MIN_Z + (iy / (height - 1)) * spanZ;
    for (let ix = 0; ix < width; ix++) {
      const x = DAWN_HEIGHTFIELD_MIN_X + (ix / (width - 1)) * spanX;
      const h = getDawnTerrainHeight(x, z);
      const m = getDawnTerrainMask(x, z);
      const hNorm = clamp((h - AUX_HF_MIN) / AUX_HF_RANGE, 0, 1);
      const bankSpan = m.riverHalfWidth + 24.0;
      const riverProx = clamp(1 - Math.max(0, m.riverDist - (m.riverHalfWidth - 3.0)) / bankSpan, 0, 1);
      const idx = (iy * width + ix) * 4;
      data[idx] = Math.round(hNorm * 255);
      data[idx + 1] = Math.round(riverProx * 255);
      data[idx + 2] = Math.round(clamp(m.goaRing, 0, 1) * 255);
      data[idx + 3] = Math.round(clamp(m.coastSdf < 0 ? 1 : 0, 0, 1) * 255);
    }
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Exact crack-free chunk matching unified global heightfield vertices & +Y winding:
 *   step = 1 -> 64x64 (8,192 tris, near chunks)
 *   step = 2 -> 32x32 (2,048 tris + subtle downward skirt, far chunks — zero cracks!)
 */
function buildTerrainChunkGeometry(
  chunkCol: number,
  chunkRow: number,
  step: 1 | 2 = 1,
): THREE.BufferGeometry {
  const segs = DAWN_CHUNK_SEGS / step;
  const vertsX = segs + 1;
  const vertsZ = segs + 1;
  const baseCount = vertsX * vertsZ;
  const skirtVerts = step === 2 ? segs * 4 * 2 : 0; // 4 edges, top+bottom pairs
  const totalVerts = baseCount + skirtVerts;
  const skirtIndices = step === 2 ? segs * 4 * 6 : 0;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(segs * segs * 6 + skirtIndices);
  const nTmp = { x: 0, y: 1, z: 0 };

  const baseIx = chunkCol * DAWN_CHUNK_SEGS;
  const baseIz = chunkRow * DAWN_CHUNK_SEGS;

  let vi = 0;
  for (let lz = 0; lz < vertsZ; lz++) {
    const giz = baseIz + lz * step;
    const z = DAWN_HEIGHTFIELD_MIN_Z + giz * DAWN_CELL_SIZE_Z;
    for (let lx = 0; lx < vertsX; lx++) {
      const gix = baseIx + lx * step;
      const x = DAWN_HEIGHTFIELD_MIN_X + gix * DAWN_CELL_SIZE_X;
      const y = getDawnGridVertexHeight(gix, giz);
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;

      getDawnTerrainSmoothNormal(x, z, nTmp);
      normals[vi * 3] = nTmp.x;
      normals[vi * 3 + 1] = nTmp.y;
      normals[vi * 3 + 2] = nTmp.z;
      vi++;
    }
  }

  let ii = 0;
  for (let lz = 0; lz < segs; lz++) {
    for (let lx = 0; lx < segs; lx++) {
      const v00 = lz * vertsX + lx;
      const v10 = v00 + 1;
      const v01 = (lz + 1) * vertsX + lx;
      const v11 = v01 + 1;
      indices[ii++] = v00;
      indices[ii++] = v01;
      indices[ii++] = v10;
      indices[ii++] = v10;
      indices[ii++] = v01;
      indices[ii++] = v11;
    }
  }

  if (step === 2) {
    const skirtDrop = 4.5;
    const addSkirtEdge = (getSrcIdx: (k: number) => number, flip: boolean) => {
      for (let k = 0; k < segs; k++) {
        const s0 = getSrcIdx(k);
        const s1 = getSrcIdx(k + 1);
        const b0 = vi++;
        const b1 = vi++;
        positions[b0 * 3] = positions[s0 * 3];
        positions[b0 * 3 + 1] = positions[s0 * 3 + 1] - skirtDrop;
        positions[b0 * 3 + 2] = positions[s0 * 3 + 2];
        normals[b0 * 3] = normals[s0 * 3];
        normals[b0 * 3 + 1] = normals[s0 * 3 + 1];
        normals[b0 * 3 + 2] = normals[s0 * 3 + 2];

        positions[b1 * 3] = positions[s1 * 3];
        positions[b1 * 3 + 1] = positions[s1 * 3 + 1] - skirtDrop;
        positions[b1 * 3 + 2] = positions[s1 * 3 + 2];
        normals[b1 * 3] = normals[s1 * 3];
        normals[b1 * 3 + 1] = normals[s1 * 3 + 1];
        normals[b1 * 3 + 2] = normals[s1 * 3 + 2];

        if (!flip) {
          indices[ii++] = s0; indices[ii++] = b0; indices[ii++] = s1;
          indices[ii++] = s1; indices[ii++] = b0; indices[ii++] = b1;
        } else {
          indices[ii++] = s0; indices[ii++] = s1; indices[ii++] = b0;
          indices[ii++] = s1; indices[ii++] = b1; indices[ii++] = b0;
        }
      }
    };
    addSkirtEdge((k) => k, false);                           // North
    addSkirtEdge((k) => segs * vertsX + k, true);            // South
    addSkirtEdge((k) => k * vertsX, true);                   // West
    addSkirtEdge((k) => k * vertsX + segs, false);           // East
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 6, size / 2, size / 2, size / 2);
  grad.addColorStop(0.0, 'rgba(18, 28, 52, 0.56)');
  grad.addColorStop(0.45, 'rgba(18, 28, 52, 0.28)');
  grad.addColorStop(0.8, 'rgba(18, 28, 52, 0.08)');
  grad.addColorStop(1.0, 'rgba(18, 28, 52, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Minimal glowing solar disc rendered into the 1/4-res occlusion buffer before solid occluders. */
function createSunOcclDiscMaterial(sunColor: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunColor: { value: sunColor.clone() },
      uSunVisualAlpha: { value: 1.0 },
    },
    transparent: false,
    depthWrite: false,
    depthTest: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunColor;
      uniform float uSunVisualAlpha;
      varying vec2 vUv;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        float disc = 1.0 - smoothstep(0.10, 0.19, r);
        float halo = exp(-r * r * 14.0) * 0.45;
        float edge = 1.0 - smoothstep(0.58, 0.92, r);
        float mask = (disc + halo) * edge;
        vec3 col = mix(uSunColor, vec3(1.0, 0.98, 0.92), clamp(disc * 0.85, 0.0, 1.0)) * mask * uSunVisualAlpha;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/** GPU Gems 3 Screen-Space Volumetric Light Scattering composite shader (1/5-res capped occlusion target). */
function createGodRayCompositeMaterial(
  occlTex: THREE.Texture,
  sunColor: THREE.Color,
  isMobile: boolean,
): THREE.ShaderMaterial {
  const sampleCount = isMobile ? 8 : 12;
  const weightNorm = (0.35 * 16.0) / sampleCount;
  return new THREE.ShaderMaterial({
    uniforms: {
      uOcclTex: { value: occlTex },
      uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
      uSunColor: { value: sunColor.clone() },
      uDensity: { value: 0.92 },
      uWeight: { value: weightNorm },
      uDecay: { value: isMobile ? 0.905 : 0.92 },
      uExposure: { value: 0.095 },
      uRayStrength: { value: 1.0 },
      uOvercastFactor: { value: 0.0 },
    },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthTest: false,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uOcclTex;
      uniform vec2 uSunUv;
      uniform vec3 uSunColor;
      uniform float uDensity;
      uniform float uWeight;
      uniform float uDecay;
      uniform float uExposure;
      uniform float uRayStrength;
      uniform float uOvercastFactor;
      varying vec2 vUv;

      void main() {
        float weatherKeep = 1.0 - smoothstep(0.0, 0.85, uOvercastFactor);
        const int SAMPLES = ${sampleCount};
        vec2 deltaUv = (vUv - uSunUv) * (uDensity / float(SAMPLES));
        // Interleaved gradient noise (smooth, zero static grain) hides banding at 8/12 taps
        float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        vec2 sampleUv = vUv - deltaUv * dither;

        float illumDecay = 1.0;
        vec3 accum = vec3(0.0);
        for (int i = 0; i < SAMPLES; i++) {
          sampleUv -= deltaUv;
          float inside =
            step(0.0, sampleUv.x) * step(sampleUv.x, 1.0) *
            step(0.0, sampleUv.y) * step(sampleUv.y, 1.0);
          vec3 s = texture2D(uOcclTex, clamp(sampleUv, 0.002, 0.998)).rgb;
          accum += s * illumDecay * uWeight * inside;
          illumDecay *= uDecay;
        }

        // Smooth falloff so crisp shafts radiate cleanly without washing out silhouettes or sky
        float distFromSun = length(vUv - uSunUv);
        float radialFalloff = 1.0 - smoothstep(0.10, 0.86, distFromSun);
        // Subtle occlusion check at current pixel so dark foreground silhouettes stay rich & crisp
        float selfOccl = texture2D(uOcclTex, clamp(vUv, 0.002, 0.998)).r;
        float veilMask = mix(0.68, 1.0, smoothstep(0.05, 0.55, selfOccl));
        vec3 rays = accum * mix(vec3(1.0), uSunColor, 0.62) * uExposure * uRayStrength * weatherKeep * radialFalloff * veilMask;
        rays = min(rays, vec3(0.46));
        gl_FragColor = vec4(rays, 1.0);
      }
    `,
  });
}

/** Analytical ray-sphere intersection (zero allocations) for fast DOM lens flare body occlusion. */
function doesRayHitSphere(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
): boolean {
  const ocx = cx - ox;
  const ocy = cy - oy;
  const ocz = cz - oz;
  const t = ocx * dx + ocy * dy + ocz * dz;
  if (t <= 0.05) return false;
  const px = ocx - dx * t;
  const py = ocy - dy * t;
  const pz = ocz - dz * t;
  return px * px + py * py + pz * pz <= r * r;
}

// ============================================================================
// TERRAIN SHADER (FIXES: NO VERTICAL ROAD STREAK, NO GOA GRID, GENSHIN CEL)
// ============================================================================

function srgbByteToLinear01(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/**
 * Generates seamless tileable 512x512 rock albedo (pre-converted linear RGB) & tangent-space normal
 * DataTextures once on load so cliffs render at full speed with zero per-pixel Voronoi/FBM math.
 */
function buildSeamlessRockTextures(maxAnisotropy: number): {
  rockAlbedoTex: THREE.DataTexture;
  rockNormalTex: THREE.DataTexture;
} {
  const size = 512;
  const mask = size - 1;
  const height = new Float32Array(size * size);
  const patch = new Float32Array(size * size);

  const hashTile = (ix: number, iy: number, period: number, seed: number): number => {
    const px = ((ix % period) + period) % period;
    const py = ((iy % period) + period) % period;
    let h = (px * 374761393 + py * 668265263 + seed * 1442695041) | 0;
    h = (h ^ (h >>> 13)) | 0;
    h = Math.imul(h, 1274126177) | 0;
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 4294967295;
  };

  const sampleTileNoise = (u: number, v: number, period: number, seed: number): number => {
    const x = u * period;
    const y = v * period;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const n00 = hashTile(ix, iy, period, seed);
    const n10 = hashTile(ix + 1, iy, period, seed);
    const n01 = hashTile(ix, iy + 1, period, seed);
    const n11 = hashTile(ix + 1, iy + 1, period, seed);
    const nx0 = n00 + (n10 - n00) * sx;
    const nx1 = n01 + (n11 - n01) * sx;
    return nx0 + (nx1 - nx0) * sy;
  };

  // Multi-octave seamless height + organic mineral/earth patch field (no horizontal grid stripes)
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Seamless low-frequency diagonal warp using wrapped periods
      const wu = u + (sampleTileNoise(u, v, 4, 17) - 0.5) * 0.14;
      const wv = v + (sampleTileNoise(u + 0.37, v + 0.19, 4, 41) - 0.5) * 0.14;

      const h1 = sampleTileNoise(wu, wv, 4, 3);
      const h2 = sampleTileNoise(wu, wv, 8, 11);
      const h3 = sampleTileNoise(wu, wv, 16, 23);
      const h4 = sampleTileNoise(u, v, 32, 37);
      const h5 = sampleTileNoise(u, v, 64, 59);
      const rid = 1 - Math.abs(h2 * 2 - 1);
      const h = h1 * 0.30 + rid * 0.24 + h2 * 0.16 + h3 * 0.16 + h4 * 0.09 + h5 * 0.05;

      const idx = y * size + x;
      height[idx] = h;
      patch[idx] = sampleTileNoise(wu + 0.13, wv - 0.21, 4, 83) * 0.65 + sampleTileNoise(u, v, 8, 97) * 0.35;
    }
  }

  // Palette in linear space (calibrated for AgX without requiring SRGB DataTexture quirks)
  const slateR = srgbByteToLinear01(0x4f), slateG = srgbByteToLinear01(0x52), slateB = srgbByteToLinear01(0x5f);
  const midR = srgbByteToLinear01(0x6f), midG = srgbByteToLinear01(0x6d), midB = srgbByteToLinear01(0x75);
  const lightR = srgbByteToLinear01(0x8e), lightG = srgbByteToLinear01(0x86), lightB = srgbByteToLinear01(0x7e);
  const earthR = srgbByteToLinear01(0x86), earthG = srgbByteToLinear01(0x64), earthB = srgbByteToLinear01(0x46);

  const albedoData = new Uint8Array(size * size * 4);
  const normalData = new Uint8Array(size * size * 4);
  const normalStrength = 4.6;

  for (let y = 0; y < size; y++) {
    const yUp = (y - 1) & mask;
    const yDn = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xLt = (x - 1) & mask;
      const xRt = (x + 1) & mask;
      const idx = y * size + x;
      const h = height[idx];
      const p = patch[idx];

      // Subtle crevice darkening + warm granite / cool slate / sparse ochre earth blend
      const tMid = Math.max(0, Math.min(1, (h - 0.24) / 0.36));
      const tLight = Math.max(0, Math.min(1, (h - 0.56) / 0.30));
      let r = slateR + (midR - slateR) * tMid;
      let g = slateG + (midG - slateG) * tMid;
      let b = slateB + (midB - slateB) * tMid;
      r += (lightR - r) * tLight * 0.72;
      g += (lightG - g) * tLight * 0.72;
      b += (lightB - b) * tLight * 0.72;

      const earthMix = Math.max(0, Math.min(1, (p - 0.58) / 0.24)) * 0.42;
      r += (earthR - r) * earthMix;
      g += (earthG - g) * earthMix;
      b += (earthB - b) * earthMix;

      const ao = 0.76 + 0.24 * Math.max(0, Math.min(1, (h - 0.16) / 0.52));
      const o = idx * 4;
      albedoData[o] = Math.round(Math.max(0, Math.min(1, r * ao)) * 255);
      albedoData[o + 1] = Math.round(Math.max(0, Math.min(1, g * ao)) * 255);
      albedoData[o + 2] = Math.round(Math.max(0, Math.min(1, b * ao)) * 255);
      albedoData[o + 3] = 255;

      // Tangent-space normal via wrapped central differences
      const dx = (height[y * size + xRt] - height[y * size + xLt]) * normalStrength;
      const dy = (height[yDn * size + x] - height[yUp * size + x]) * normalStrength;
      const invLen = 1 / Math.hypot(-dx, -dy, 1);
      normalData[o] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      normalData[o + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      normalData[o + 2] = Math.round((invLen * 0.5 + 0.5) * 255);
      normalData[o + 3] = 255;
    }
  }

  const aniso = Math.max(1, Math.min(4, maxAnisotropy || 1));
  const configure = (tex: THREE.DataTexture) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = aniso;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    rockAlbedoTex: configure(new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)),
    rockNormalTex: configure(new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)),
  };
}

function createTerrainMaterial(
  sunDir: THREE.Vector3,
  maskTex: THREE.DataTexture,
  auxTex: THREE.DataTexture,
  rockAlbedoTex: THREE.DataTexture,
  rockNormalTex: THREE.DataTexture,
  isMobile: boolean,
): THREE.ShaderMaterial {
  const pathSegUniforms = DAWN_PATH_SEGMENTS_WORLD.map(
    (s) => new THREE.Vector4(s.ax, s.az, s.bx, s.bz),
  );

  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.lights,
    {
      uSunDir: { value: sunDir.clone().normalize() },
      uSunColor: { value: SUN_COLOR.clone() },
      uSunIntensity: { value: SUN_INTENSITY },
      uSkyZenith: { value: new THREE.Color(DAWN_COLORS.skyZenith) },
      uSkyMid: { value: new THREE.Color(DAWN_COLORS.skyMid) },
      uSkyHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uHazeHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uInscatterCol: { value: new THREE.Color(0xffe6b8) },
      uTime: { value: 0 },
      uMaskMap: { value: maskTex },
      uAuxMap: { value: auxTex },
      uRockAlbedoMap: { value: rockAlbedoTex },
      uRockNormalMap: { value: rockNormalTex },
      uRockUvScale: { value: 0.055 },
      uSpan: { value: new THREE.Vector2(DAWN_TERRAIN_SPAN_X, DAWN_TERRAIN_SPAN_Z) },
      uRoadHalfWidth: { value: DAWN_ROAD_HALF_WIDTH },
      uRoadFeather: { value: DAWN_ROAD_EDGE_FEATHER },
      uPathSegs: { value: pathSegUniforms },
      uGoaCenter: { value: new THREE.Vector2(DAWN_ZONE_ANCHORS.goaCenter.x, DAWN_ZONE_ANCHORS.goaCenter.z) },
      uMicroRange: { value: new THREE.Vector2(isMobile ? 42.0 : 65.0, isMobile ? 68.0 : 98.0) },
      uRoadNoiseRange: { value: new THREE.Vector2(isMobile ? 70.0 : 120.0, isMobile ? 110.0 : 180.0) },
      uShadowTint: { value: new THREE.Color(DAWN_COLORS.shadowTint) },
      uOuterShadow: { value: new THREE.Color(DAWN_COLORS.outerShadow) },
      uGrassWarm: { value: new THREE.Color(DAWN_COLORS.grassWarm) },
      uGrassBase: { value: new THREE.Color(DAWN_COLORS.grassBase) },
      uGrassShade: { value: new THREE.Color(DAWN_COLORS.grassShade) },
      uFooshaLight: { value: new THREE.Color(DAWN_COLORS.fooshaLight) },
      uFooshaDark: { value: new THREE.Color(DAWN_COLORS.fooshaDark) },
      uRockLight: { value: new THREE.Color(DAWN_COLORS.rockLight) },
      uRockMid: { value: new THREE.Color(DAWN_COLORS.rockMid) },
      uRockDark: { value: new THREE.Color(DAWN_COLORS.rockDark) },
      uRockCrevice: { value: new THREE.Color(DAWN_COLORS.rockCrevice) },
      uGoaStone: { value: new THREE.Color(DAWN_COLORS.goaStone) },
      uGoaEdge: { value: new THREE.Color(DAWN_COLORS.goaStoneEdge) },
      uGrayBase: { value: new THREE.Color(DAWN_COLORS.grayTerminal) },
      uGrayDark: { value: new THREE.Color(DAWN_COLORS.grayTerminalDark) },
      uSandDry: { value: new THREE.Color(DAWN_COLORS.sandDry) },
      uSandWet: { value: new THREE.Color(DAWN_COLORS.sandWet) },
      uPathCenter: { value: new THREE.Color(DAWN_COLORS.pathCenter) },
      uPathEdge: { value: new THREE.Color(DAWN_COLORS.pathEdge) },
    },
  ]);

  return new THREE.ShaderMaterial({
    lights: true,
    uniforms,
    transparent: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      #include <common>
      #include <shadowmap_pars_vertex>

      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vCamDist;

      void main() {
        vec3 transformed = position;
        vec3 objectNormal = normal;
        vec3 transformedNormal = normalize(normalMatrix * objectNormal);
        vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = worldPosition.xyz;
        vNormalW = normalize(mat3(modelMatrix) * objectNormal);
        vec4 mvPos = viewMatrix * worldPosition;
        vCamDist = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;

        #include <shadowmap_vertex>
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <packing>
      #include <lights_pars_begin>
      #include <shadowmap_pars_fragment>

      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeHorizon;
      uniform vec3 uInscatterCol;
      uniform float uTime;
      uniform sampler2D uMaskMap;
      uniform sampler2D uAuxMap;
      uniform sampler2D uRockAlbedoMap;
      uniform sampler2D uRockNormalMap;
      uniform float uRockUvScale;
      uniform vec2 uSpan;
      uniform float uRoadHalfWidth;
      uniform float uRoadFeather;
      uniform vec4 uPathSegs[12];
      uniform vec2 uGoaCenter;
      uniform vec2 uMicroRange;
      uniform vec2 uRoadNoiseRange;

      uniform vec3 uShadowTint;
      uniform vec3 uOuterShadow;
      uniform vec3 uGrassWarm;
      uniform vec3 uGrassBase;
      uniform vec3 uGrassShade;
      uniform vec3 uFooshaLight;
      uniform vec3 uFooshaDark;
      uniform vec3 uRockLight;
      uniform vec3 uRockMid;
      uniform vec3 uRockDark;
      uniform vec3 uRockCrevice;
      uniform vec3 uGoaStone;
      uniform vec3 uGoaEdge;
      uniform vec3 uGrayBase;
      uniform vec3 uGrayDark;
      uniform vec3 uSandDry;
      uniform vec3 uSandWet;
      uniform vec3 uPathCenter;
      uniform vec3 uPathEdge;

      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vCamDist;

      ${SHARED_ANIME_GLSL}

      float hash2(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash2(i);
        float b = hash2(i + vec2(1.0, 0.0));
        float c = hash2(i + vec2(0.0, 1.0));
        float d = hash2(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm2(vec2 p) {
        float v = 0.0;
        float a = 0.52;
        mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 3; i++) {
          v += a * vnoise(p);
          p = rot * p * 2.03 + vec2(13.7, 7.1);
          a *= 0.48;
        }
        return v;
      }

      float distToSegSq(vec2 p, vec4 seg) {
        vec2 a = seg.xy;
        vec2 b = seg.zw;
        vec2 ab = b - a;
        float l2 = max(dot(ab, ab), 1e-4);
        float t = clamp(dot(p - a, ab) / l2, 0.0, 1.0);
        vec2 d = p - (a + ab * t);
        return dot(d, d);
      }

      float getExactRoadDist(vec2 wp) {
        float bestSq = 1e9;
        for (int i = 0; i < 12; i++) {
          bestSq = min(bestSq, distToSegSq(wp, uPathSegs[i]));
        }
        return sqrt(bestSq);
      }

      void main() {
        vec2 wp = vWorldPos.xz;
        float wy = vWorldPos.y;
        // Continuous world-space smooth normal (zero dFdx/dFdy triangle facets!)
        vec3 n = normalize(vNormalW);

        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        vec3 toCam = -viewDir;

        float microFade = 1.0 - smoothstep(uMicroRange.x, uMicroRange.y, vCamDist);
        float roadNoiseFade = 1.0 - smoothstep(uRoadNoiseRange.x, uRoadNoiseRange.y, vCamDist);

        // Fast 2D slope warp breaks triangle-diagonal edges at 1/6th the cost of fbm3D
        float slopeWarp = (vnoise(wp * 0.055 + vec2(wy * 0.035, -wy * 0.025)) - 0.5) * 0.20;
        float slopePerturbed = n.y + slopeWarp;

        vec2 mapUv = clamp((wp + uSpan * 0.5) / uSpan, 0.0, 1.0);
        vec4 masks = texture2D(uMaskMap, mapUv);
        vec4 aux = texture2D(uAuxMap, mapUv);

        float goaMask = smoothstep(0.30, 0.58, masks.r + (fbm2(wp * 0.035) - 0.5) * 0.12);
        float grayMask = smoothstep(0.32, 0.60, masks.g + (fbm2(wp * 0.04 + 4.1) - 0.5) * 0.15);
        float fooshaMask = smoothstep(0.16, 0.72, masks.b);
        float dadanMask = smoothstep(0.28, 0.60, masks.a + (vnoise(wp * 0.15) - 0.5) * 0.14);
        float riverProx = aux.g;
        float goaRing = aux.b;

        // 1) Multi-scale meadow grass painted look + sweeping wind sheen
        float macroGrass = fbm2(wp * 0.022);
        float midGrass = fbm2(wp * 0.11 + vec2(5.2, -3.1));
        vec3 deepMeadow = mix(uGrassShade, vec3(0.10, 0.32, 0.14), 0.36);
        vec3 richMeadow = mix(uGrassBase, vec3(0.18, 0.49, 0.14), 0.25);
        vec3 sunMeadow = mix(uGrassWarm, vec3(0.45, 0.68, 0.18), 0.28);
        vec3 grassCol = mix(deepMeadow, richMeadow, smoothstep(0.24, 0.68, macroGrass));
        grassCol = mix(grassCol, sunMeadow, smoothstep(0.46, 0.84, macroGrass * 0.55 + midGrass * 0.45));

        vec3 fooshaLush = mix(
          mix(uFooshaDark, vec3(0.16, 0.43, 0.13), 0.26),
          mix(uFooshaLight, vec3(0.44, 0.69, 0.19), 0.22),
          smoothstep(0.26, 0.76, macroGrass * 0.52 + midGrass * 0.48)
        );
        grassCol = mix(grassCol, fooshaLush, fooshaMask * 0.88);

        float windWave = sin(wp.x * 0.042 + wp.y * 0.028 - uTime * 1.15) * 0.5 + 0.5;
        grassCol *= mix(0.95, 1.07, smoothstep(0.35, 0.85, windWave));

        if (microFade > 0.01) {
          float bladeA = vnoise(vec2(wp.x * 0.85 + wp.y * 0.18, wp.y * 1.25 - wp.x * 0.18));
          float bladeB = vnoise(wp * 2.2 + vec2(7.3, 4.1));
          float stroke = smoothstep(0.55, 0.78, bladeA * 0.62 + bladeB * 0.38);
          grassCol = mix(grassCol, grassCol * 1.13, stroke * 0.34 * microFade);
          grassCol *= 1.0 - (1.0 - smoothstep(0.18, 0.38, bladeA)) * 0.12 * microFade;
        }

        // Procedural normal bump for sunlit rolling hills (skipped on pure rock cliffs & damped at low sun)
        vec3 nShade = n;
        if (microFade > 0.01 && slopePerturbed > 0.68) {
          float eps = 0.5;
          float h0 = fbm2(wp * 0.42);
          float hx = fbm2((wp + vec2(eps, 0.0)) * 0.42);
          float hz = fbm2((wp + vec2(0.0, eps)) * 0.42);
          float lowSunBumpDamp = mix(1.0, 0.32, 1.0 - smoothstep(0.18, 0.52, normalize(uSunDir).y));
          nShade = normalize(n + vec3((h0 - hx), 0.0, (h0 - hz)) * 0.44 * microFade * lowSunBumpDamp);
        }

        vec3 col = grassCol;

        // 2) Gray Terminal compacted ash-grey valley with rubble dust patches
        if (grayMask > 0.01) {
          float ashMacro = fbm2(wp * 0.075 + vec2(-8.0, 2.0));
          float ashMid = fbm2(wp * 0.28 + vec2(3.1, -6.4));
          vec3 grayCol = mix(uGrayDark, uGrayBase, smoothstep(0.24, 0.74, ashMacro * 0.65 + ashMid * 0.35));
          // Sparse soot smudges
          grayCol = mix(grayCol, grayCol * 0.74, smoothstep(0.64, 0.85, fbm2(wp * 0.18 + 12.2)) * 0.45);
          if (microFade > 0.01) {
            grayCol *= 0.93 + vnoise(wp * 1.8) * 0.14 * microFade;
          }
          col = mix(col, grayCol, grayMask);
        }

        // 3) FIX #2: Goa Kingdom organic compacted stone/earth (ZERO artificial grid lines!)
        if (goaMask > 0.01 && wy > 2.0) {
          float gMacro = fbm2(wp * 0.045 + vec2(2.3, -4.1));
          float gMid = fbm2(wp * 0.19 + vec2(-7.8, 3.6));
          float gFine = microFade > 0.01 ? vnoise(wp * 1.35 + vec2(4.2, 1.7)) : 0.5;

          // Subtle organic radial concentric tone variation around Royal Palace axis
          float radDist = length(wp - uGoaCenter);
          float radWave = sin(radDist * 0.055 + gMacro * 2.1) * 0.5 + 0.5;
          vec3 goaLight = uGoaStone * (0.94 + gMacro * 0.12);
          vec3 goaDust = mix(uGoaEdge, uGoaStone * 0.86, 0.45);

          float wearMask = smoothstep(0.40, 0.76, gMid * 0.68 + radWave * 0.32);
          vec3 goaCol = mix(goaLight, goaDust, wearMask * 0.55);
          // Soft concentric ring accent only on flat terraces (never vertical walls!)
          goaCol = mix(goaCol, uGoaEdge * 0.90, clamp(goaRing * 0.48, 0.0, 0.55) * smoothstep(0.74, 0.90, n.y));
          goaCol *= 0.95 + (gFine - 0.5) * 0.09 * microFade;

          col = mix(col, goaCol, goaMask * smoothstep(2.0, 4.5, wy));
        }

        // 4) Strict slope-masked dirt roads using smooth interpolated normal
        float roadDist = getExactRoadDist(wp);
        float roadWarp = roadNoiseFade > 0.01 ? (fbm2(wp * 0.40 + vec2(3.1, 8.7)) - 0.5) * 1.1 * roadNoiseFade : 0.0;
        float effRoadDist = roadDist + roadWarp;
        float roadOuter = 1.0 - smoothstep(uRoadHalfWidth - uRoadFeather, uRoadHalfWidth + uRoadFeather, effRoadDist);
        float roadInner = 1.0 - smoothstep(uRoadHalfWidth * 0.25, uRoadHalfWidth * 0.78, effRoadDist);

        float roadSlopeMask = smoothstep(0.76, 0.90, n.y);
        float roadMask = clamp(max(roadOuter, dadanMask) * smoothstep(1.2, 2.5, wy) * roadSlopeMask, 0.0, 1.0);

        float roadAoRim =
          (1.0 - smoothstep(uRoadHalfWidth + 0.1, uRoadHalfWidth + 1.15, effRoadDist)) *
          (1.0 - roadMask) *
          smoothstep(1.2, 2.5, wy) *
          roadSlopeMask;
        col *= 1.0 - roadAoRim * 0.14;

        if (roadMask > 0.01) {
          vec3 warmCenter = mix(uPathCenter, vec3(0.62, 0.44, 0.22), 0.24);
          vec3 warmEdge = mix(uPathEdge, vec3(0.42, 0.28, 0.13), 0.30);
          float soilPatch = fbm2(wp * 0.36 + vec2(-3.4, 5.1));
          vec3 roadCol = mix(warmEdge, warmCenter, clamp(max(roadInner, dadanMask * 0.8), 0.0, 1.0));
          roadCol = mix(roadCol * 0.91, roadCol * 1.07, smoothstep(0.28, 0.76, soilPatch));

          // Twin worn cart/foot tracks
          float rutA = exp(-pow(roadDist - 1.05, 2.0) * 3.4);
          float rutB = exp(-pow(roadDist - 1.95, 2.0) * 2.6);
          roadCol = mix(roadCol, warmCenter * 1.06, rutA * 0.28);
          roadCol *= 1.0 - rutB * 0.09;

          if (microFade > 0.01) {
            float grit = (vnoise(wp * 3.8 + vec2(2.1, -7.4)) - 0.5) * 0.09 * microFade;
            float fineDust = (vnoise(wp * 7.6 + vec2(-5.0, 3.2)) - 0.5) * 0.05 * microFade;
            roadCol *= 1.0 + grit + fineDust;
          }
          col = mix(col, roadCol, roadMask);
        }

        // 5) Riverbank warm sand
        float riverSand = smoothstep(0.32, 0.56, riverProx + (fbm2(wp * 0.09) - 0.5) * 0.16) * (1.0 - smoothstep(2.6, 5.8, wy));
        if (riverSand > 0.01) {
          vec3 rSand = mix(uSandWet, uSandDry, smoothstep(0.0, 1.1, wy));
          col = mix(col, rSand, riverSand * smoothstep(0.66, 0.84, slopePerturbed));
        }

        // 6) Ultra-fast baked seamless triplanar rock (1-2 taps on flat walls, max 3 on corners)
        float rockMask = 1.0 - smoothstep(0.68, 0.86, slopePerturbed);
        float lipAo = 0.0;
        if (rockMask > 0.01) {
          vec3 triW = pow(abs(n), vec3(4.0));
          triW /= max(triW.x + triW.y + triW.z, 1e-4);
          // Prune negligible planes so steep cliffs pay only 1-2 texture reads instead of 3
          triW = max(triW - 0.06, vec3(0.0));
          triW /= max(triW.x + triW.y + triW.z, 1e-4);

          float uvS = uRockUvScale;
          vec3 rockCol = vec3(0.0);
          vec3 nPerturb = vec3(0.0);
          if (triW.x > 0.001) {
            vec2 uvX = vWorldPos.zy * uvS;
            rockCol += texture2D(uRockAlbedoMap, uvX).rgb * triW.x;
            vec3 tX = texture2D(uRockNormalMap, uvX).rgb * 2.0 - 1.0;
            nPerturb += vec3(0.0, tX.y, tX.x) * triW.x;
          }
          if (triW.z > 0.001) {
            vec2 uvZ = vWorldPos.xy * uvS;
            rockCol += texture2D(uRockAlbedoMap, uvZ).rgb * triW.z;
            vec3 tZ = texture2D(uRockNormalMap, uvZ).rgb * 2.0 - 1.0;
            nPerturb += vec3(tZ.x, tZ.y, 0.0) * triW.z;
          }
          if (triW.y > 0.001) {
            vec2 uvY = vWorldPos.xz * uvS;
            rockCol += texture2D(uRockAlbedoMap, uvY).rgb * triW.y;
            vec3 tY = texture2D(uRockNormalMap, uvY).rgb * 2.0 - 1.0;
            nPerturb += vec3(tY.x, 0.0, tY.y) * triW.y;
          }

          vec3 rockNormal = normalize(n + nPerturb * 0.58);
          float isGoaCliff = goaMask * smoothstep(8.0, 52.0, wy) * (1.0 - smoothstep(52.0, 62.0, wy));
          if (isGoaCliff > 0.01) {
            vec3 goaWallCol = mix(uGoaEdge * 0.72, uGoaStone * 0.88, smoothstep(0.25, 0.75, vnoise(wp * 0.18 + wy * 0.25)));
            rockCol = mix(rockCol, goaWallCol, isGoaCliff * 0.68);
          }

          float edgeLipProx = smoothstep(0.56, 0.74, slopePerturbed) * (1.0 - smoothstep(0.74, 0.88, slopePerturbed));
          lipAo = edgeLipProx * 0.20;
          col = mix(col, rockCol, rockMask) * (1.0 - lipAo);
          nShade = normalize(mix(nShade, rockNormal, rockMask));
        }

        // 7) Coastal beaches: wet specular band y = 0..1.1 u reflecting soft sky & sun
        float beachNoise = (fbm2(wp * 0.08) - 0.5) * 0.75;
        float beachMask = (1.0 - smoothstep(2.8, 4.3, wy + beachNoise)) * smoothstep(0.62, 0.84, slopePerturbed);
        float wetMask = 0.0;
        if (beachMask > 0.01) {
          float lap = sin(wy * 7.5 - uTime * 1.9 + vnoise(wp * 0.25) * 3.0) * 0.5 + 0.5;
          wetMask = (1.0 - smoothstep(0.20, 1.12, wy + (lap - 0.5) * 0.22)) * beachMask;
          vec3 bCol = mix(uSandDry, uSandWet * 0.82, wetMask);
          if (microFade > 0.01) {
            bCol *= 0.96 + vnoise(wp * 3.4) * 0.08 * microFade;
          }
          col = mix(col, bCol, beachMask);
        }

        // Underwater shelf darkening
        if (wy < -0.05) {
          col *= 1.0 - smoothstep(-0.05, -16.0, wy) * 0.44;
        }

        // 8) Genshin-style smooth dual-band cel shading + real PCFShadowMap
        float shadowFactor = 1.0;
        #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          DirectionalLightShadow dirShadow = directionalLightShadows[0];
          shadowFactor = getShadow(
            directionalShadowMap[0],
            dirShadow.shadowMapSize,
            dirShadow.shadowIntensity,
            dirShadow.shadowBias,
            dirShadow.shadowRadius,
            vDirectionalShadowCoord[0]
          );
          vec2 sc = vDirectionalShadowCoord[0].xy / max(vDirectionalShadowCoord[0].w, 1e-4);
          float scEdge = max(abs(sc.x - 0.5), abs(sc.y - 0.5));
          shadowFactor = mix(1.0, shadowFactor, 1.0 - smoothstep(0.41, 0.495, scEdge));
        #endif

        vec3 sun = normalize(uSunDir);
        float ndl = dot(nShade, sun);
        float lowSunGround = 1.0 - smoothstep(0.18, 0.52, sun.y);
        float groundBlend = smoothstep(0.68, 0.86, slopePerturbed);

        // Keep crisp dual-band cel cut on rock cliffs; widen to silky half-Lambert / soft smoothstep on ground & roads
        // so adjacent terrain triangles never snap diagonally between orange and blue-grey at low sun angles.
        float cliffMain = smoothstep(0.02, 0.14, ndl);
        float cliffHigh = smoothstep(0.46, 0.58, ndl);
        float groundMain = smoothstep(-0.08, 0.36, ndl);
        float groundHigh = smoothstep(0.28, 0.78, ndl);
        float halfLambert = ndl * 0.5 + 0.5;
        float softGroundBand = mix(
          groundMain * 0.62 + groundHigh * 0.38,
          smoothstep(0.18, 0.82, halfLambert),
          lowSunGround * 0.65
        );
        float mainBand = mix(cliffMain, groundMain, groundBlend);
        float highBand = mix(cliffHigh, groundHigh, groundBlend);
        float baseLit = mix(mainBand * 0.60 + highBand * 0.40, softGroundBand, groundBlend);
        float litAmount = baseLit * mix(0.25, 1.0, shadowFactor);

        // Subtle second outer shadow tint (#3C5088) in deep opposite-sun slopes
        float outerMask = smoothstep(-0.42, -0.14, ndl);
        vec3 deepShadow = mix(uOuterShadow * 1.18, uShadowTint * 1.32, outerMask);
        float sunScale = clamp(uSunIntensity / 1.15, 0.28, 1.25);
        vec3 litLight = vec3(1.12, 1.05, 0.94) * mix(vec3(1.0), uSunColor, 0.45) * sunScale;
        vec3 lightCol = mix(deepShadow, litLight, litAmount);

        // Subtle broad matte sun sheen across meadows & outcrops + Fresnel rim
        // Damp grazing specular/rim on dirt roads at low sun to prevent diagonal banding
        float roadLowSunAtten = 1.0 - roadMask * lowSunGround * 0.88;
        vec3 halfVec = normalize(sun + toCam);
        float broadSheen = pow(max(dot(nShade, halfVec), 0.0), 14.0) * litAmount * (1.0 - roadMask * 0.6) * roadLowSunAtten * 0.075;
        float rim = pow(1.0 - max(dot(n, toCam), 0.0), 3.0);
        float backSun = smoothstep(-0.1, 0.78, dot(viewDir, sun));
        float rimAmt = rim * backSun * smoothstep(8.0, 92.0, wy + 18.0) * 0.24 * sunScale * roadLowSunAtten;

        // Wet sand sky+sun Fresnel sheen (y = 0..1.1 u)
        vec3 wetRefl = vec3(0.0);
        if (wetMask > 0.01) {
          float fWet = 0.04 + 0.96 * pow(1.0 - max(dot(n, toCam), 0.0), 5.0);
          vec3 skyEnv = evalSkyGradientDynamic(reflect(viewDir, n), sun, uSkyHorizon, uSkyMid, uSkyZenith, uInscatterCol, clamp(uSunIntensity / 1.15, 0.15, 1.0));
          float wSpec = pow(max(dot(n, halfVec), 0.0), 48.0) * shadowFactor * 0.45 * clamp(uSunIntensity / 1.15, 0.0, 1.0);
          wetRefl = (skyEnv * fWet * 0.42 + uSunColor * wSpec) * wetMask;
        }

        vec3 shaded = col * lightCol + col * broadSheen + mix(vec3(1.0, 0.94, 0.80), uSunColor, 0.45) * rimAmt + wetRefl;

        shaded = applyAerialPerspectiveDynamic(shaded, vWorldPos, viewDir, sun, uHazeHorizon, uInscatterCol, clamp(uSunIntensity / 1.15, 0.15, 1.0));
        shaded = applyAnimeColorGrade(shaded);

        gl_FragColor = vec4(shaded, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

// ============================================================================
// GENSHIN GERSTNER WATER (OCEAN RING & RIVER RIBBON)
// 4 trochoidal waves + analytical tangent×binormal normals + Voronoi caustics
// + Schlick Fresnel sky reflection + anime sun glints + subsurface foam
// ============================================================================

const GERSTNER_GLSL = /* glsl */ `
  struct WaveState {
    vec3 disp;
    vec3 normal;
    float crest;
  };

  /** Evaluates 4 directional Gerstner waves with exact dispersion c = sqrt(g / k) and analytical normals. */
  WaveState evalGerstner(vec2 xz, float time, float ampScale) {
    const float g = 9.81;
    vec3 d = vec3(0.0);
    vec3 tang = vec3(1.0, 0.0, 0.0);
    vec3 binorm = vec3(0.0, 0.0, 1.0);
    float crestAccum = 0.0;

    // 4 waves: (dirX, dirZ, wavelength, steepness) — shorter waves have milder steepness!
    vec4 waves[4];
    waves[0] = vec4( 0.82,  0.57, 46.0, 0.14);
    waves[1] = vec4(-0.45,  0.89, 27.0, 0.11);
    waves[2] = vec4( 0.94, -0.34, 15.5, 0.08);
    waves[3] = vec4(-0.76, -0.65,  8.8, 0.055);

    for (int i = 0; i < 4; i++) {
      vec2 dir = normalize(waves[i].xy);
      float L = waves[i].z;
      float k = 6.2831853 / L;
      float c = sqrt(g / k);
      float q = waves[i].w * ampScale;
      float a = q / k;
      float f = k * (dot(dir, xz) - c * time * 0.58);
      float sf = sin(f);
      float cf = cos(f);

      d.x += dir.x * (a * cf);
      d.y += a * sf;
      d.z += dir.y * (a * cf);
      crestAccum += max(0.0, sf) * (q / 0.14);

      tang += vec3(
        -dir.x * dir.x * (q * sf),
        dir.x * (q * cf),
        -dir.x * dir.y * (q * sf)
      );
      binorm += vec3(
        -dir.x * dir.y * (q * sf),
        dir.y * (q * cf),
        -dir.y * dir.y * (q * sf)
      );
    }

    WaveState outW;
    outW.disp = d;
    outW.normal = normalize(cross(binorm, tang));
    outW.crest = clamp(crestAccum * 0.42, 0.0, 1.0);
    return outW;
  }

  vec2 vHash22(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p) * 43758.5453);
  }

  float voronoiCaustic(vec2 uv) {
    vec2 n = floor(uv);
    vec2 f = fract(uv);
    float md = 8.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = vHash22(n + g);
        vec2 r = g + o - f;
        md = min(md, dot(r, r));
      }
    }
    return sqrt(md);
  }
`;

/** Non-uniform polar ocean mesh: dense Gerstner verts around coast, expanding smoothly to 3600 u. */
function buildOceanRingGeometry(): THREE.BufferGeometry {
  const rings = 56;
  const segs = 88;
  const maxR = 3600;
  const positions = new Float32Array((rings + 1) * segs * 3);
  const indices: number[] = [];

  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    // Quadratic radial stretch puts lush triangle density across the visible island shelf!
    const rad = t * t * maxR;
    for (let s = 0; s < segs; s++) {
      const ang = (s / segs) * Math.PI * 2;
      const vi = (r * segs + s) * 3;
      positions[vi] = Math.cos(ang) * rad;
      positions[vi + 1] = 0;
      positions[vi + 2] = Math.sin(ang) * rad;
    }
  }

  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const nextS = (s + 1) % segs;
      const a = r * segs + s;
      const b = r * segs + nextS;
      const c = (r + 1) * segs + s;
      const d = (r + 1) * segs + nextS;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function createOceanMaterial(
  sunDir: THREE.Vector3,
  auxTex: THREE.DataTexture,
  isMobile: boolean,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uSunColor: { value: SUN_COLOR.clone() },
      uSunIntensity: { value: SUN_INTENSITY },
      uSkyZenith: { value: new THREE.Color(DAWN_COLORS.skyZenith) },
      uSkyMid: { value: new THREE.Color(DAWN_COLORS.skyMid) },
      uSkyHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uHazeHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uInscatterCol: { value: new THREE.Color(0xffe6b8) },
      uAuxMap: { value: auxTex },
      uBounds: {
        value: new THREE.Vector4(
          DAWN_HEIGHTFIELD_MIN_X,
          DAWN_HEIGHTFIELD_MIN_Z,
          DAWN_TERRAIN_SPAN_X,
          DAWN_TERRAIN_SPAN_Z,
        ),
      },
      uHfRange: { value: new THREE.Vector2(AUX_HF_MIN, AUX_HF_RANGE) },
      uRippleRange: { value: new THREE.Vector2(isMobile ? 85.0 : 180.0, isMobile ? 340.0 : 950.0) },
      uCausticMaxDist: { value: isMobile ? 75.0 : 190.0 },
      uTurquoise: { value: new THREE.Color(DAWN_COLORS.riverTurquoise) },
      uMidBlue: { value: new THREE.Color(DAWN_COLORS.oceanMid) },
      uDeepBlue: { value: new THREE.Color(DAWN_COLORS.oceanDeep) },
    },
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform sampler2D uAuxMap;
      uniform vec4 uBounds;
      uniform vec2 uHfRange;

      varying vec3 vWorldPos;
      varying vec3 vWaveN;
      varying float vCrest;
      varying float vRawH;
      varying float vInside;

      ${GERSTNER_GLSL}

      void main() {
        vec3 baseW = (modelMatrix * vec4(position, 1.0)).xyz;
        vec2 hfUv = (baseW.xz - uBounds.xy) / uBounds.zw;
        float inside = step(0.0, hfUv.x) * step(hfUv.x, 1.0) * step(0.0, hfUv.y) * step(hfUv.y, 1.0);
        float rawH = mix(uHfRange.x, uHfRange.x + texture2D(uAuxMap, clamp(hfUv, 0.0, 1.0)).r * uHfRange.y, inside);

        // Dampen Gerstner height gently near shallow beach so waves never slice dry sand harshly
        float shoreDamp = smoothstep(-0.2, 4.2, -rawH);
        float distFade = 1.0 - smoothstep(1400.0, 3200.0, length(baseW.xz));
        WaveState ws = evalGerstner(baseW.xz, uTime, mix(0.22, 1.0, shoreDamp) * distFade);

        vec3 displaced = baseW + ws.disp;
        vWorldPos = displaced;
        vWaveN = ws.normal;
        vCrest = ws.crest * shoreDamp;
        vRawH = rawH;
        vInside = inside;
        gl_Position = projectionMatrix * viewMatrix * vec4(displaced, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeHorizon;
      uniform vec3 uInscatterCol;
      uniform sampler2D uAuxMap;
      uniform vec4 uBounds;
      uniform vec2 uHfRange;
      uniform vec2 uRippleRange;
      uniform float uCausticMaxDist;
      uniform vec3 uTurquoise;
      uniform vec3 uMidBlue;
      uniform vec3 uDeepBlue;

      varying vec3 vWorldPos;
      varying vec3 vWaveN;
      varying float vCrest;
      varying float vRawH;
      varying float vInside;

      ${SHARED_ANIME_GLSL}
      ${GERSTNER_GLSL}

      void main() {
        vec2 hfUv = (vWorldPos.xz - uBounds.xy) / uBounds.zw;
        float inside = step(0.0, hfUv.x) * step(hfUv.x, 1.0) * step(0.0, hfUv.y) * step(hfUv.y, 1.0);
        float terrainY = mix(uHfRange.x, uHfRange.x + texture2D(uAuxMap, clamp(hfUv, 0.0, 1.0)).r * uHfRange.y, inside);
        float depth = max(0.0, ${DAWN_SEA_LEVEL.toFixed(2)} - terrainY);

        vec3 sun = normalize(uSunDir);
        float camDist = length(vWorldPos - cameraPosition);
        vec3 viewDir = (vWorldPos - cameraPosition) / max(camDist, 1e-4);
        vec3 toCam = -viewDir;

        // 2 cross-scrolling procedural micro-ripple normal layers (skipped past shader LOD distance!)
        float rippleFade = 1.0 - smoothstep(uRippleRange.x, uRippleRange.y, camDist);
        vec3 n = vWaveN;
        if (rippleFade > 0.01) {
          vec2 rUv1 = vWorldPos.xz * 0.22 + vec2(uTime * 0.34, uTime * 0.19);
          vec2 rUv2 = vWorldPos.xz * 0.37 + vec2(-uTime * 0.27, uTime * 0.31);
          vec3 micro1 = vec3(sin(rUv1.x * 2.1 + cos(rUv1.y * 1.7)), 0.0, cos(rUv1.y * 2.3 - sin(rUv1.x * 1.6)));
          vec3 micro2 = vec3(cos(rUv2.x * 2.8 - sin(rUv2.y * 2.2)), 0.0, sin(rUv2.y * 2.5 + cos(rUv2.x * 2.0)));
          n = normalize(vWaveN + (micro1 * 0.05 + micro2 * 0.035) * rippleFade);
        }

        // Depth absorption: crystal turquoise -> sapphire -> deep ocean
        vec3 waterCol = mix(uTurquoise, uMidBlue, smoothstep(0.0, 5.2, depth));
        waterCol = mix(waterCol, uDeepBlue, smoothstep(5.2, 20.0, depth));

        // Dual scrolling Voronoi caustics in shallow water (< 6.0 u & within shader LOD range)
        if (depth < 6.0 && inside > 0.5 && camDist < uCausticMaxDist) {
          vec2 cUv = vWorldPos.xz * 0.18 + sun.xz * 0.12;
          float cA = voronoiCaustic(cUv + vec2(uTime * 0.26, uTime * 0.14));
          float cB = voronoiCaustic(cUv * 1.38 - vec2(uTime * 0.20, -uTime * 0.22));
          float caustic = smoothstep(0.42, 0.78, cA * cB * 1.65) * (1.0 - depth / 6.0) * (1.0 - smoothstep(uCausticMaxDist * 0.65, uCausticMaxDist, camDist));
          waterCol += vec3(0.55, 0.96, 1.0) * caustic * 0.65;
        }

        // Turquoise subsurface scattering glow on sunlit wave crests
        float sss = pow(max(dot(viewDir, sun), 0.0), 3.0) * (0.35 + vCrest * 0.95);
        waterCol += vec3(0.06, 0.88, 0.76) * sss * 0.34;

        // Real Schlick Fresnel reflecting EXACT sky dome gradient + solar aureola!
        float cosTheta = max(dot(n, toCam), 0.0);
        float fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);
        float sunScaleO = clamp(uSunIntensity / 1.15, 0.15, 1.0);
        vec3 skyRefl = evalSkyGradientDynamic(reflect(viewDir, n), sun, uSkyHorizon, uSkyMid, uSkyZenith, uInscatterCol, sunScaleO);
        vec3 col = mix(waterCol, skyRefl, clamp(fresnel * 0.90, 0.0, 0.88));

        // Silky golden-cream solar reflection column + crisp anime sparkles
        vec3 halfVec = normalize(sun + toCam);
        float ndh = max(dot(n, halfVec), 0.0);
        float broadSpec = pow(ndh, 42.0);
        float sharpSpec = pow(ndh, 220.0);
        float glintNoise = sin(vWorldPos.x * 2.1 + uTime * 3.1) * cos(vWorldPos.z * 2.3 - uTime * 2.7);
        float sparkle = smoothstep(0.14, 0.62, sharpSpec * (2.2 + glintNoise * 1.6));
        float sunEnergy = uSunIntensity / 1.15;
        vec3 sunTint = mix(vec3(1.0, 0.93, 0.74), uSunColor, 0.55);
        col += sunTint * (broadSpec * 0.85 + sharpSpec * 3.1 + sparkle * 1.35) * sunEnergy;

        // Broken white crest foam on high Gerstner waves
        float crestNoise = sin(vWorldPos.x * 0.25 + vWorldPos.z * 0.19 - uTime * 1.4) * 0.5 + 0.5;
        float crestFoam = smoothstep(0.60, 0.88, vCrest * (0.65 + crestNoise * 0.65)) * 0.78;

        // Animated undulating coastal surf foam collar
        float shoreNoise =
          sin(vWorldPos.x * 0.032 + vWorldPos.z * 0.018 + uTime * 1.15) * 0.42 +
          cos(vWorldPos.x * 0.058 - vWorldPos.z * 0.044 - uTime * 0.95) * 0.26;
        float fDepth = -terrainY + shoreNoise;
        float innerSurf = (1.0 - smoothstep(-0.22, 1.55, fDepth)) * inside;
        float pulse = fract(fDepth * 0.20 - uTime * 0.18);
        float breakMask = smoothstep(-0.15, 0.55, sin(vWorldPos.x * 0.024 - vWorldPos.z * 0.02 + uTime * 0.5));
        float outerRipple =
          (1.0 - smoothstep(0.0, 0.19, abs(pulse - 0.38))) *
          smoothstep(0.75, 1.8, depth) *
          (1.0 - smoothstep(4.5, 9.0, depth)) *
          breakMask *
          inside;
        float foam = smoothstep(0.30, 0.62, clamp(max(max(innerSurf * 0.96, outerRipple * 0.68), crestFoam), 0.0, 1.0));
        col = mix(col, vec3(0.96, 0.99, 1.0), foam);

        col = applyAerialPerspectiveDynamic(col, vWorldPos, viewDir, sun, uHazeHorizon, uInscatterCol, sunScaleO);
        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function buildRiverRibbonGeometry(): THREE.BufferGeometry {
  const samples = DAWN_RIVER_SAMPLES;
  const count = samples.length;
  const positions = new Float32Array(count * 4 * 3);
  const uvs = new Float32Array(count * 4 * 2);
  const indices: number[] = [];

  // Subdivided 4-vertex cross-section so gentle river ripples catch highlights evenly
  for (let i = 0; i < count; i++) {
    const cur = samples[i];
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(count - 1, i + 1)];
    let tx = next.x - prev.x;
    let tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const rx = -tz;
    const rz = tx;
    const halfW = cur.halfWidth * 1.24;

    for (let s = 0; s < 4; s++) {
      const f = s / 3;
      const offset = (f * 2 - 1) * halfW;
      const vi = (i * 4 + s) * 3;
      positions[vi] = cur.x + rx * offset;
      positions[vi + 1] = DAWN_RIVER_WATER_Y;
      positions[vi + 2] = cur.z + rz * offset;
      const ui = (i * 4 + s) * 2;
      uvs[ui] = f;
      uvs[ui + 1] = cur.t;
    }

    if (i < count - 1) {
      for (let s = 0; s < 3; s++) {
        const a = i * 4 + s;
        const b = a + 1;
        const c = a + 4;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function createRiverMaterial(
  sunDir: THREE.Vector3,
  auxTex: THREE.DataTexture,
  isMobile: boolean,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uSunColor: { value: SUN_COLOR.clone() },
      uSunIntensity: { value: SUN_INTENSITY },
      uSkyZenith: { value: new THREE.Color(DAWN_COLORS.skyZenith) },
      uSkyMid: { value: new THREE.Color(DAWN_COLORS.skyMid) },
      uSkyHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uHazeHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uInscatterCol: { value: new THREE.Color(0xffe6b8) },
      uAuxMap: { value: auxTex },
      uBounds: {
        value: new THREE.Vector4(
          DAWN_HEIGHTFIELD_MIN_X,
          DAWN_HEIGHTFIELD_MIN_Z,
          DAWN_TERRAIN_SPAN_X,
          DAWN_TERRAIN_SPAN_Z,
        ),
      },
      uHfRange: { value: new THREE.Vector2(AUX_HF_MIN, AUX_HF_RANGE) },
      uCausticMaxDist: { value: isMobile ? 70.0 : 180.0 },
      uTurquoise: { value: new THREE.Color(DAWN_COLORS.riverTurquoise) },
      uMidBlue: { value: new THREE.Color(DAWN_COLORS.oceanMid) },
      uDeepBlue: { value: new THREE.Color(DAWN_COLORS.oceanDeep) },
    },
    transparent: true,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeHorizon;
      uniform vec3 uInscatterCol;
      uniform sampler2D uAuxMap;
      uniform vec4 uBounds;
      uniform vec2 uHfRange;
      uniform float uCausticMaxDist;
      uniform vec3 uTurquoise;
      uniform vec3 uMidBlue;
      uniform vec3 uDeepBlue;

      varying vec2 vUv;
      varying vec3 vWorldPos;

      ${SHARED_ANIME_GLSL}
      ${GERSTNER_GLSL}

      void main() {
        vec2 hfUv = clamp((vWorldPos.xz - uBounds.xy) / uBounds.zw, 0.0, 1.0);
        float terrainY = uHfRange.x + texture2D(uAuxMap, hfUv).r * uHfRange.y;
        float depth = max(0.0, ${DAWN_RIVER_WATER_Y.toFixed(2)} - terrainY);

        vec3 sun = normalize(uSunDir);
        float camDist = length(vWorldPos - cameraPosition);
        vec3 viewDir = (vWorldPos - cameraPosition) / max(camDist, 1e-4);
        vec3 toCam = -viewDir;

        // Scrolling river ripple normal
        vec2 r1 = vWorldPos.xz * 0.42 + vec2(0.0, -uTime * 1.1);
        vec2 r2 = vWorldPos.xz * 0.72 + vec2(uTime * 0.4, -uTime * 1.6);
        vec3 n = normalize(vec3(
          sin(r1.x + cos(r1.y)) * 0.055 + cos(r2.x) * 0.035,
          1.0,
          cos(r1.y + sin(r1.x)) * 0.055 + sin(r2.y) * 0.035
        ));

        vec3 waterCol = mix(uTurquoise, uMidBlue, smoothstep(0.0, 2.2, depth));
        waterCol = mix(waterCol, uDeepBlue, smoothstep(2.2, 5.5, depth));

        // Dual Voronoi caustics flowing downstream (skipped beyond shader LOD range)
        if (camDist < uCausticMaxDist && depth < 5.2) {
          vec2 cUv = vWorldPos.xz * 0.28;
          float cA = voronoiCaustic(cUv + vec2(0.0, -uTime * 0.65));
          float cB = voronoiCaustic(cUv * 1.35 + vec2(uTime * 0.22, -uTime * 0.52));
          float caustic = smoothstep(0.40, 0.76, cA * cB * 1.65) * (1.0 - smoothstep(1.5, 5.2, depth)) * (1.0 - smoothstep(uCausticMaxDist * 0.65, uCausticMaxDist, camDist));
          waterCol += vec3(0.55, 0.96, 1.0) * caustic * 0.55;
        }

        // Schlick Fresnel sky reflection
        float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(n, toCam), 0.0), 5.0);
        float sunScaleR = clamp(uSunIntensity / 1.15, 0.15, 1.0);
        vec3 col = mix(waterCol, evalSkyGradientDynamic(reflect(viewDir, n), sun, uSkyHorizon, uSkyMid, uSkyZenith, uInscatterCol, sunScaleR), clamp(fresnel * 0.85, 0.0, 0.82));

        // Flow streaks & rhythmic bank foam
        float f1 = sin(vUv.y * 145.0 - uTime * 2.8 + sin(vUv.x * 8.0) * 1.5);
        float centerMask = 1.0 - smoothstep(0.06, 0.44, abs(vUv.x - 0.5));
        float streak = smoothstep(0.76, 0.93, f1) * centerMask * 0.42;
        float edgeDist = min(vUv.x, 1.0 - vUv.x);
        float bankFoam = (1.0 - smoothstep(0.015, 0.14, edgeDist)) * (0.65 + 0.35 * sin(vUv.y * 95.0 - uTime * 2.1));
        col = mix(col, vec3(0.95, 0.99, 1.0), clamp(streak + bankFoam * 0.68, 0.0, 0.92));

        // Silky golden solar reflection path + crisp river sparkles
        vec3 halfVec = normalize(sun + toCam);
        float ndh = max(dot(n, halfVec), 0.0);
        float broadSpec = pow(ndh, 42.0);
        float sharpSpec = pow(ndh, 220.0);
        float rGlint = sin(vWorldPos.x * 3.1 + uTime * 3.8) * cos(vWorldPos.z * 2.9 - uTime * 3.4);
        float sparkle = smoothstep(0.16, 0.66, sharpSpec * (2.0 + rGlint * 1.4));
        float sunEnergy = uSunIntensity / 1.15;
        vec3 sunTint = mix(vec3(1.0, 0.93, 0.74), uSunColor, 0.55);
        col += sunTint * (broadSpec * 0.72 + sharpSpec * 2.5 + sparkle * 1.05) * sunEnergy;

        col = applyAerialPerspectiveDynamic(col, vWorldPos, viewDir, sun, uHazeHorizon, uInscatterCol, sunScaleR);
        col = applyAnimeColorGrade(col);
        float alpha = smoothstep(0.0, 0.09, edgeDist) * 0.94;
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

// ============================================================================
// ATMOSPHERIC SKY DOME + 2-LOD CLOUDS (SEAMLESS 256x256 NOISE TEXTURE)
// Prepared uniforms for future rain/storm: uCloudCoverage, uOvercastFactor, uStormDarkness
// ============================================================================

function createSkyDomeMaterial(sunDir: THREE.Vector3): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uSunColor: { value: SUN_COLOR.clone() },
      uSunIntensity: { value: SUN_INTENSITY },
      uSkyZenith: { value: new THREE.Color(DAWN_COLORS.skyZenith) },
      uSkyMid: { value: new THREE.Color(DAWN_COLORS.skyMid) },
      uSkyHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uInscatterCol: { value: new THREE.Color(0xffe6b8) },
      uMoonDir: { value: new THREE.Vector3(0.5, 0.6, 0.6).normalize() },
      uMoonFactor: { value: 0.0 },
      uStarAlpha: { value: 0.0 },
      uCloudCoverage: { value: 0.0 },
      uOvercastFactor: { value: 0.0 },
      uStormDarkness: { value: 0.0 },
      uTime: { value: 0 },
    },
    side: THREE.BackSide,
    depthTest: true,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uInscatterCol;
      uniform vec3 uMoonDir;
      uniform float uMoonFactor;
      uniform float uStarAlpha;
      uniform float uCloudCoverage;
      uniform float uOvercastFactor;
      uniform float uStormDarkness;
      uniform float uTime;
      varying vec3 vDir;

      ${SHARED_ANIME_GLSL}

      void main() {
        vec3 d = normalize(vDir);
        vec3 sun = normalize(uSunDir);
        float sunEnergy = clamp(uSunIntensity / 1.15, 0.0, 1.15) * (1.0 - uOvercastFactor * 0.85);
        vec3 col = evalSkyGradientDynamic(d, sun, uSkyHorizon, uSkyMid, uSkyZenith, uInscatterCol, sunEnergy);

        // Weather palette blend (inert when overcast/storm == 0.0)
        float overcastBlend = clamp(max(uOvercastFactor, uCloudCoverage * 0.35), 0.0, 1.0);
        if (overcastBlend > 0.005 || uStormDarkness > 0.005) {
          float h = clamp(d.y, 0.0, 1.0);
          vec3 overcastSky = mix(vec3(0.46, 0.50, 0.56), vec3(0.28, 0.33, 0.40), smoothstep(0.0, 0.85, h));
          vec3 stormSky = mix(vec3(0.18, 0.21, 0.27), vec3(0.09, 0.11, 0.16), smoothstep(0.0, 0.85, h));
          col = mix(col, overcastSky, overcastBlend * 0.78);
          col = mix(col, stormSky, uStormDarkness * 0.82);
        }

        // Multi-layer radiant Sun: crisp #FFFFFF core + #FFF3C4 corona + Mie aureola (no FBM loops)
        float sunVis = smoothstep(-0.04, 0.14, sun.y) * sunEnergy;
        if (sunVis > 0.004) {
          float sunAmt = max(dot(d, sun), 0.0);
          vec3 core = vec3(1.0, 0.995, 0.97) * smoothstep(0.9985, 0.99945, sunAmt) * 3.2;
          vec3 corona = mix(vec3(1.0, 0.953, 0.769), uSunColor, 0.35) * exp(-(1.0 - sunAmt) * 280.0) * 1.35;
          vec3 mieGold = mix(vec3(1.0, 0.839, 0.541), uInscatterCol, 0.45) * pow(sunAmt, 14.0) * 0.34;
          vec3 mieCyan = vec3(0.561, 0.816, 1.0) * pow(sunAmt, 4.5) * 0.16;
          col += (core + corona + mieGold + mieCyan) * sunVis;
        }

        // Luminous silver-blue moon disc & gentle halo during night / predawn (zero extra draw calls)
        if (uMoonFactor > 0.01) {
          vec3 moon = normalize(uMoonDir);
          float moonAmt = max(dot(d, moon), 0.0);
          float moonDisc = smoothstep(0.9982, 0.9991, moonAmt);
          float moonHalo = exp(-(1.0 - moonAmt) * 110.0) * 0.36;
          float moonKeep = 1.0 - uOvercastFactor * 0.82;
          col += (vec3(0.92, 0.96, 1.0) * moonDisc * 2.1 + vec3(0.42, 0.62, 0.98) * moonHalo) * uMoonFactor * moonKeep;
        }

        // Procedural stars strictly guarded so day/sunset execute zero star math
        if (uStarAlpha > 0.01) {
          float skyMask = smoothstep(0.08, 0.34, d.y);
          if (skyMask > 0.01) {
            vec2 starUv = (d.xz / max(d.y + 0.18, 0.20)) * 58.0;
            vec2 cell = floor(starUv);
            vec2 local = fract(starUv) - 0.5;
            float h1 = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
            float h2 = fract(sin(dot(cell, vec2(269.5, 183.3))) * 43758.5453);
            float isStar = step(0.982, h1);
            float twinkle = 0.72 + 0.28 * sin(uTime * (1.5 + h2 * 2.4) + h1 * 37.0);
            float starDisc = smoothstep(0.28, 0.04, length(local));
            col += vec3(0.86, 0.92, 1.0) * isStar * starDisc * twinkle * skyMask * uStarAlpha * 0.95;
          }
        }

        // Subtle high-altitude wispy cirrus veil (cheap analytic trig, zero FBM loops)
        if (d.y > 0.08) {
          vec2 cuv = d.xz / max(d.y, 0.14) * 0.72 + vec2(uTime * 0.0025, uTime * 0.0012);
          float wisp = sin(cuv.x * 3.1 + sin(cuv.y * 2.4)) * cos(cuv.y * 2.8 - sin(cuv.x * 1.9));
          vec3 wispCol = mix(vec3(0.96, 0.98, 1.0), vec3(0.45, 0.49, 0.56), uStormDarkness);
          float wispAmt = smoothstep(0.55, 0.95, wisp) * smoothstep(0.08, 0.35, d.y) * (0.10 + uCloudCoverage * 0.12);
          col = mix(col, wispCol, wispAmt * (1.0 - uOvercastFactor * 0.6));
        }

        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * Builds one seamless tileable 256x256 RGBA cloud noise texture generated ONCE at load:
 *   R = low/mid billow noise (periodic)
 *   G = higher-frequency soft wisp detail (periodic)
 *   B = broad cumulus card density mask (periodic)
 */
function buildCloudNoiseTexture(): THREE.DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);

  const hashPeriodic = (ix: number, iy: number, period: number, seed: number): number => {
    const px = ((ix % period) + period) % period;
    const py = ((iy % period) + period) % period;
    const n = Math.sin(px * 127.1 + py * 311.7 + seed * 74.7) * 43758.5453123;
    return n - Math.floor(n);
  };

  const smoothNoisePeriodic = (u: number, v: number, period: number, seed: number): number => {
    const fx = u * period;
    const fy = v * period;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const tx = fx - ix;
    const ty = fy - iy;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = hashPeriodic(ix, iy, period, seed);
    const b = hashPeriodic(ix + 1, iy, period, seed);
    const c = hashPeriodic(ix, iy + 1, period, seed);
    const d = hashPeriodic(ix + 1, iy + 1, period, seed);
    return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const billow =
        smoothNoisePeriodic(u, v, 4, 1.3) * 0.56 +
        smoothNoisePeriodic(u, v, 8, 5.7) * 0.30 +
        smoothNoisePeriodic(u, v, 16, 11.1) * 0.14;
      const wisp =
        smoothNoisePeriodic(u, v, 8, 21.4) * 0.55 +
        smoothNoisePeriodic(u, v, 16, 33.9) * 0.30 +
        smoothNoisePeriodic(u, v, 32, 47.2) * 0.15;
      const card =
        smoothNoisePeriodic(u, v, 3, 61.5) * 0.62 +
        smoothNoisePeriodic(u, v, 6, 73.1) * 0.28 +
        smoothNoisePeriodic(u, v, 12, 88.3) * 0.10;

      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(billow * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(wisp * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(card * 255)));
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds 2-LOD cloud system backed by ONE seamless 256x256 DataTexture:
 *   - Near/mid layer (280–460 u alt): 1 draw call, low-subdivision instanced cumulus puffs
 *     (SphereGeometry 7x5 mobile = 56 tris/puff, 8x6 desktop = 80 tris/puff), max 2 texture2D reads.
 *   - Far layer (650–1050 u horizon ring): 1 draw call, 2 staggered flat soft cards per bank
 *     (40 quads = 80 tris total!), 1 texture2D read, smoothly widened/darkened by future storm uniforms.
 */
function buildVolumetricCloudField(
  sunDir: THREE.Vector3,
  isMobile: boolean,
): {
  nearMesh: THREE.Mesh;
  nearMaterial: THREE.ShaderMaterial;
  nearGeometry: THREE.InstancedBufferGeometry;
  farMesh: THREE.Mesh;
  farMaterial: THREE.ShaderMaterial;
  farGeometry: THREE.InstancedBufferGeometry;
  noiseTex: THREE.DataTexture;
  nearTriCount: number;
  farTriCount: number;
} {
  const noiseTex = buildCloudNoiseTexture();

  // ---- LAYER 1: NEAR/MID VOLUMETRIC CUMULUS (1 draw call) ----
  const segW = isMobile ? 7 : 8;
  const segH = isMobile ? 5 : 6;
  const baseSphere = new THREE.SphereGeometry(1.0, segW, segH);
  const nearGeo = new THREE.InstancedBufferGeometry();
  nearGeo.index = baseSphere.index;
  nearGeo.attributes.position = baseSphere.attributes.position;
  nearGeo.attributes.normal = baseSphere.attributes.normal;
  const trisPerPuff = baseSphere.index ? baseSphere.index.count / 3 : 0;

  const offsets: number[] = [];
  const scales: number[] = [];
  const cloudCenters: number[] = [];
  const cloudSeeds: number[] = [];
  const cloudSpeeds: number[] = [];

  const spawnCloudCluster = (
    cx: number,
    cy: number,
    cz: number,
    cloudRadius: number,
    seed: number,
    speed: number,
  ) => {
    const bellyCount = 5 + Math.floor(hash2d(seed, 1.3) * 5); // 5..9 belly puffs
    const crownCount = 4 + Math.floor(hash2d(seed, 4.7) * 4); // 4..7 crown puffs

    for (let i = 0; i < bellyCount; i++) {
      const f = bellyCount > 1 ? i / (bellyCount - 1) - 0.5 : 0;
      const ox = f * cloudRadius * 2.1 + (hash2d(seed + i, 2.1) - 0.5) * cloudRadius * 0.4;
      const oz = (hash2d(seed + i, 7.9) - 0.5) * cloudRadius * 0.9;
      const oy = (hash2d(seed + i, 3.3) - 0.5) * cloudRadius * 0.14;
      const sx = cloudRadius * (0.48 + hash2d(seed + i, 5.1) * 0.34);
      const sy = sx * (0.58 + hash2d(seed + i, 6.2) * 0.18);
      const sz = sx * (0.78 + hash2d(seed + i, 8.4) * 0.30);

      offsets.push(cx + ox, cy + oy, cz + oz);
      scales.push(sx, sy, sz);
      cloudCenters.push(cx, cy + cloudRadius * 0.35, cz);
      cloudSeeds.push(seed);
      cloudSpeeds.push(speed);
    }

    for (let i = 0; i < crownCount; i++) {
      const f = crownCount > 1 ? i / (crownCount - 1) - 0.5 : 0;
      const arch = 1.0 - f * f * 2.2;
      const ox = f * cloudRadius * 1.45 + (hash2d(seed + 20 + i, 1.7) - 0.5) * cloudRadius * 0.45;
      const oz = (hash2d(seed + 20 + i, 6.3) - 0.5) * cloudRadius * 0.65;
      const oy = cloudRadius * (0.34 + Math.max(0, arch) * 0.42 + hash2d(seed + 20 + i, 9.1) * 0.2);
      const sx = cloudRadius * (0.42 + Math.max(0, arch) * 0.34);
      const sy = sx * (0.74 + hash2d(seed + 20 + i, 4.4) * 0.28);
      const sz = sx * (0.78 + hash2d(seed + 20 + i, 2.9) * 0.26);

      offsets.push(cx + ox, cy + oy, cz + oz);
      scales.push(sx, sy, sz);
      cloudCenters.push(cx, cy + cloudRadius * 0.35, cz);
      cloudSeeds.push(seed);
      cloudSpeeds.push(speed);
    }
  };

  const nearCount = 24;
  for (let i = 0; i < nearCount; i++) {
    const ang = (i / nearCount) * Math.PI * 2 + hash2d(i, 9.1) * 0.28;
    const dist = 560 + hash2d(i, 3.7) * 580;
    const cy = 280 + hash2d(i, 6.2) * 180;
    const rad = 52 + hash2d(i, 1.4) * 44;
    spawnCloudCluster(Math.cos(ang) * dist, cy, Math.sin(ang) * dist, rad, i * 13.7 + 1.1, 4.2);
  }

  nearGeo.instanceCount = offsets.length / 3;
  nearGeo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(new Float32Array(offsets), 3));
  nearGeo.setAttribute('aScale', new THREE.InstancedBufferAttribute(new Float32Array(scales), 3));
  nearGeo.setAttribute('aCloudCenter', new THREE.InstancedBufferAttribute(new Float32Array(cloudCenters), 3));
  nearGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(cloudSeeds), 1));
  nearGeo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(new Float32Array(cloudSpeeds), 1));
  nearGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 360, 0), 2550);
  const nearTriCount = Math.round(nearGeo.instanceCount * trisPerPuff);

  const nearMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uSunColor: { value: SUN_COLOR.clone() },
      uSunIntensity: { value: SUN_INTENSITY },
      uSkyZenith: { value: new THREE.Color(DAWN_COLORS.skyZenith) },
      uSkyMid: { value: new THREE.Color(DAWN_COLORS.skyMid) },
      uSkyHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uInscatterCol: { value: new THREE.Color(0xffe6b8) },
      uLitCol: { value: new THREE.Color(0xfffdf5).multiplyScalar(1.24) },
      uMidCol: { value: new THREE.Color(0xddf1ff).multiplyScalar(1.08) },
      uShadeCol: { value: new THREE.Color(0xa2c1e8) },
      uCloudNoiseTex: { value: noiseTex },
      uCloudCoverage: { value: 0.0 },
      uOvercastFactor: { value: 0.0 },
      uStormDarkness: { value: 0.0 },
    },
    side: THREE.FrontSide,
    transparent: false,
    depthTest: true,
    depthWrite: true,
    fog: false,
    vertexShader: /* glsl */ `
      attribute vec3 aOffset;
      attribute vec3 aScale;
      attribute vec3 aCloudCenter;
      attribute float aSeed;
      attribute float aSpeed;

      uniform float uTime;
      uniform float uCloudCoverage;

      varying vec3 vNormalPuffW;
      varying vec3 vNormalCloudW;
      varying vec3 vWorldPos;
      varying float vHeightInCloud;
      varying float vCoreAo;
      varying float vSeed;

      void main() {
        float driftX = mod(aOffset.x + uTime * aSpeed + 2200.0, 4400.0) - 2200.0;
        float deltaX = driftX - aOffset.x;

        vec3 coverScale = vec3(1.0 + uCloudCoverage * 0.24, 1.0 + uCloudCoverage * 0.12, 1.0 + uCloudCoverage * 0.24);
        vec3 localP = position * aScale * coverScale;
        if (localP.y < 0.0) localP.y *= 0.58;

        vec3 worldP = vec3(driftX + localP.x, aOffset.y + localP.y, aOffset.z + localP.z);
        vec3 cloudCenterW = vec3(aCloudCenter.x + deltaX, aCloudCenter.y, aCloudCenter.z);

        vWorldPos = worldP;
        vNormalPuffW = normalize(normal / max(aScale * coverScale, vec3(0.01)));
        vec3 radial = worldP - cloudCenterW;
        vNormalCloudW = normalize(vec3(radial.x, radial.y * 1.35 + 14.0, radial.z));
        vHeightInCloud = clamp((worldP.y - (cloudCenterW.y - 36.0)) / 92.0, 0.0, 1.0);
        vCoreAo = clamp(length(radial) / 96.0, 0.0, 1.0);
        vSeed = aSeed;

        gl_Position = projectionMatrix * viewMatrix * vec4(worldP, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uInscatterCol;
      uniform vec3 uLitCol;
      uniform vec3 uMidCol;
      uniform vec3 uShadeCol;
      uniform sampler2D uCloudNoiseTex;
      uniform float uCloudCoverage;
      uniform float uOvercastFactor;
      uniform float uStormDarkness;

      varying vec3 vNormalPuffW;
      varying vec3 vNormalCloudW;
      varying vec3 vWorldPos;
      varying float vHeightInCloud;
      varying float vCoreAo;
      varying float vSeed;

      ${SHARED_ANIME_GLSL}

      float hgPhase(float cosTheta, float g) {
        float g2 = g * g;
        return (1.0 - g2) / max(4.0 * 3.14159265 * pow(1.0 + g2 - 2.0 * g * cosTheta, 1.5), 1e-4);
      }

      void main() {
        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        vec3 toCam = -viewDir;

        // Blend puff normal heavily toward unified global cloud volume normal (zero balloon seams)
        vec3 n = normalize(mix(vNormalPuffW, vNormalCloudW, 0.80));

        // 2 seamless texture reads replacing per-pixel analytical FBM loops
        vec2 nUv1 = vWorldPos.xz * 0.0042 + vec2(uTime * 0.005 + vSeed * 0.13, vSeed * 0.07);
        vec2 nUv2 = vec2(vWorldPos.x * 0.0078 - uTime * 0.003, vWorldPos.y * 0.009 + vWorldPos.z * 0.004);
        float texBillow = texture2D(uCloudNoiseTex, nUv1).r;
        float texWisp = texture2D(uCloudNoiseTex, nUv2).g;
        float erosion = (texBillow * 0.65 + texWisp * 0.35) - 0.5;

        // Weather slate-grey shift (zero effect when overcast/storm == 0.0)
        float overcastMute = clamp(max(uOvercastFactor, uCloudCoverage * 0.35), 0.0, 1.0);
        vec3 litCol = mix(uLitCol, vec3(0.58, 0.62, 0.68), overcastMute * 0.65);
        vec3 midCol = mix(uMidCol, vec3(0.42, 0.46, 0.52), overcastMute * 0.72);
        vec3 shadeCol = mix(uShadeCol, vec3(0.28, 0.32, 0.38), overcastMute * 0.76);
        litCol = mix(litCol, vec3(0.32, 0.36, 0.43), uStormDarkness * 0.82);
        midCol = mix(midCol, vec3(0.20, 0.24, 0.30), uStormDarkness * 0.84);
        shadeCol = mix(shadeCol, vec3(0.11, 0.14, 0.19), uStormDarkness * 0.86);

        float ndl = dot(n, sun) * 0.5 + 0.5 + erosion * 0.14;
        float coreLift = mix(0.88, 1.08, clamp(vHeightInCloud * 0.78 + vCoreAo * 0.22, 0.0, 1.0));
        float litVal = ndl * coreLift;
        vec3 col = mix(shadeCol, midCol, smoothstep(0.16, 0.44, litVal));
        col = mix(col, litCol, smoothstep(0.38, 0.70, litVal));

        // Soft powder rim + Henyey-Greenstein forward scattering silver lining (attenuated by overcast)
        float edgeMask = pow(1.0 - max(dot(n, toCam), 0.0), 2.1);
        float cosTheta = dot(viewDir, sun);
        float silverKeep = 1.0 - uOvercastFactor * 0.90;
        float silverLining = clamp(hgPhase(cosTheta, 0.62) * 0.86, 0.0, 1.85) * (0.38 + edgeMask * 0.95) * silverKeep;
        col = mix(col, litCol, edgeMask * 0.28 * smoothstep(0.28, 0.72, vHeightInCloud));
        vec3 sunSilver = mix(vec3(1.00, 0.96, 0.84), uSunColor, 0.45);
        col += sunSilver * silverLining * 0.78 * (uSunIntensity / 1.15);

        float dist = length(vWorldPos.xz - cameraPosition.xz);
        float haze = smoothstep(1250.0, 2350.0, dist) * 0.42;
        vec3 hazeCol = evalSkyGradientDynamic(
          normalize(vec3(viewDir.x, max(0.03, viewDir.y), viewDir.z)),
          sun,
          uSkyHorizon,
          uSkyMid,
          uSkyZenith,
          uInscatterCol,
          clamp(uSunIntensity / 1.15, 0.08, 1.0) * (1.0 - uOvercastFactor * 0.8)
        );
        hazeCol = mix(hazeCol, vec3(0.28, 0.32, 0.39), max(uOvercastFactor * 0.6, uStormDarkness * 0.85));
        col = mix(col, hazeCol, haze);

        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const nearMesh = new THREE.Mesh(nearGeo, nearMaterial);
  nearMesh.frustumCulled = true;
  nearMesh.castShadow = false;
  nearMesh.receiveShadow = false;
  // Render opaque near clouds BEFORE skyMesh (renderOrder 10) so Early-Z discards sky behind them
  nearMesh.renderOrder = 8;

  // ---- LAYER 2: FAR HORIZON SOFT BILLBOARD CARDS (1 draw call, 80 tris total!) ----
  const cardPlane = new THREE.PlaneGeometry(1, 1);
  const farGeo = new THREE.InstancedBufferGeometry();
  farGeo.index = cardPlane.index;
  farGeo.attributes.position = cardPlane.attributes.position;
  farGeo.attributes.uv = cardPlane.attributes.uv;

  const farOffsets: number[] = [];
  const farScales: number[] = [];
  const farRotY: number[] = [];
  const farSeeds: number[] = [];
  const farSpeeds: number[] = [];

  const farBankCount = 20;
  for (let i = 0; i < farBankCount; i++) {
    const ang = (i / farBankCount) * Math.PI * 2 + hash2d(i + 40, 2.8) * 0.3;
    const dist = 1480 + hash2d(i + 40, 5.1) * 560;
    const cy = 240 + hash2d(i + 40, 8.9) * 290;
    const bankW = 360 + hash2d(i + 40, 4.3) * 260;
    const bankH = 145 + hash2d(i + 40, 7.1) * 105;
    const cx = Math.cos(ang) * dist;
    const cz = Math.sin(ang) * dist;
    const faceYaw = Math.atan2(-cx, -cz);
    const seed = i * 19.3 + 57.2;

    // 2 softly overlapping staggered cards per distant cloud bank (4 tris per bank = 80 tris total)
    for (let c = 0; c < 2; c++) {
      const sideOff = (c === 0 ? -0.14 : 0.14) * bankW;
      const depthOff = c === 0 ? 0 : 42;
      const rx = Math.cos(faceYaw);
      const rz = -Math.sin(faceYaw);
      farOffsets.push(
        cx + rx * sideOff + Math.sin(faceYaw) * depthOff,
        cy + (c === 0 ? -8 : 26),
        cz + rz * sideOff + Math.cos(faceYaw) * depthOff,
      );
      farScales.push(bankW * (c === 0 ? 1.0 : 0.78), bankH * (c === 0 ? 0.92 : 1.05));
      farRotY.push(faceYaw);
      farSeeds.push(seed + c * 7.3);
      farSpeeds.push(2.1 + c * 0.35);
    }
  }

  farGeo.instanceCount = farOffsets.length / 3;
  farGeo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(new Float32Array(farOffsets), 3));
  farGeo.setAttribute('aScale', new THREE.InstancedBufferAttribute(new Float32Array(farScales), 2));
  farGeo.setAttribute('aRotY', new THREE.InstancedBufferAttribute(new Float32Array(farRotY), 1));
  farGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(farSeeds), 1));
  farGeo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(new Float32Array(farSpeeds), 1));
  farGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 380, 0), 2750);
  const farTriCount = farGeo.instanceCount * 2;

  const farMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uSunColor: { value: SUN_COLOR.clone() },
      uSunIntensity: { value: SUN_INTENSITY },
      uSkyZenith: { value: new THREE.Color(DAWN_COLORS.skyZenith) },
      uSkyMid: { value: new THREE.Color(DAWN_COLORS.skyMid) },
      uSkyHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uInscatterCol: { value: new THREE.Color(0xffe6b8) },
      uLitCol: { value: new THREE.Color(0xfffdf5).multiplyScalar(1.18) },
      uShadeCol: { value: new THREE.Color(0xa2c1e8) },
      uCloudNoiseTex: { value: noiseTex },
      uCloudCoverage: { value: 0.0 },
      uOvercastFactor: { value: 0.0 },
      uStormDarkness: { value: 0.0 },
    },
    side: THREE.DoubleSide,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      attribute vec3 aOffset;
      attribute vec2 aScale;
      attribute float aRotY;
      attribute float aSeed;
      attribute float aSpeed;

      uniform float uTime;
      uniform float uCloudCoverage;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying float vSeed;

      void main() {
        float driftX = mod(aOffset.x + uTime * aSpeed + 2400.0, 4800.0) - 2400.0;
        float w = aScale.x * (1.0 + uCloudCoverage * 0.55);
        float h = aScale.y * (1.0 + uCloudCoverage * 0.25);
        vec2 p = position.xy * vec2(w, h);
        float c = cos(aRotY);
        float s = sin(aRotY);
        vec3 worldP = vec3(driftX + p.x * c, aOffset.y + p.y, aOffset.z - p.x * s);

        vUv = uv;
        vWorldPos = worldP;
        vSeed = aSeed;
        gl_Position = projectionMatrix * viewMatrix * vec4(worldP, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform float uSunIntensity;
      uniform vec3 uSkyZenith;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyHorizon;
      uniform vec3 uInscatterCol;
      uniform vec3 uLitCol;
      uniform vec3 uShadeCol;
      uniform sampler2D uCloudNoiseTex;
      uniform float uCloudCoverage;
      uniform float uOvercastFactor;
      uniform float uStormDarkness;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying float vSeed;

      ${SHARED_ANIME_GLSL}

      void main() {
        // Single texture2D sample for ultra-cheap distant horizon cloud banks
        vec2 nUv = vUv * vec2(1.35, 0.92) + vec2(vSeed * 0.17 + uTime * 0.003, vSeed * 0.09);
        vec3 noise = texture2D(uCloudNoiseTex, nUv).rgb;

        // Soft Ghibli flat-bottom cumulus card silhouette
        vec2 e = (vUv - vec2(0.5, 0.44)) * vec2(2.05, 2.25);
        float arch = 1.0 - dot(e, e);
        float flatBase = smoothstep(0.05, 0.22, vUv.y);
        float coverageLift = uCloudCoverage * 0.38;
        float alpha = smoothstep(0.20 - coverageLift * 0.5, 0.68, arch * 0.72 + noise.b * 0.48 + noise.r * 0.16) * flatBase;
        if (alpha < 0.01) discard;

        // Top-lit warm vs cool belly gradient + weather storm darkening
        float topGrad = smoothstep(0.16, 0.86, vUv.y + (noise.r - 0.5) * 0.22);
        vec3 col = mix(uShadeCol, uLitCol, topGrad);
        float overcastMute = clamp(max(uOvercastFactor, uCloudCoverage * 0.42), 0.0, 1.0);
        col = mix(col, mix(vec3(0.32, 0.36, 0.42), vec3(0.56, 0.60, 0.67), topGrad), overcastMute * 0.78);
        col = mix(col, mix(vec3(0.13, 0.16, 0.22), vec3(0.30, 0.34, 0.41), topGrad), uStormDarkness * 0.86);

        // Soft blend into horizon haze
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        vec3 hazeCol = evalSkyGradientDynamic(
          normalize(vec3(viewDir.x, max(0.04, viewDir.y), viewDir.z)),
          normalize(uSunDir),
          uSkyHorizon,
          uSkyMid,
          uSkyZenith,
          uInscatterCol,
          clamp(uSunIntensity / 1.15, 0.08, 1.0) * (1.0 - uOvercastFactor * 0.8)
        );
        hazeCol = mix(hazeCol, vec3(0.26, 0.30, 0.37), max(uOvercastFactor * 0.62, uStormDarkness * 0.86));
        col = mix(col, hazeCol, 0.34);

        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, alpha * mix(0.86, 0.96, uCloudCoverage));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const farMesh = new THREE.Mesh(farGeo, farMaterial);
  farMesh.frustumCulled = true;
  farMesh.castShadow = false;
  farMesh.receiveShadow = false;
  // Transparent far cards render AFTER skyMesh (10) while depthTest clips them cleanly behind mountains & near clouds
  farMesh.renderOrder = 11;

  return {
    nearMesh,
    nearMaterial,
    nearGeometry: nearGeo,
    farMesh,
    farMaterial,
    farGeometry: farGeo,
    noiseTex,
    nearTriCount,
    farTriCount,
  };
}

// ============================================================================
// 4-LAYER VARIED VEGETATION (LOW GRASS, TALL REEDS, SHRUBS, FLOWERS)
// ============================================================================

function buildLowGrassGeometry(): THREE.BufferGeometry {
  // 3 curved crossed blades, strictly ankle-height (0.14–0.28 u scaled)
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vi = 0;

  for (let b = 0; b < 3; b++) {
    const ang = (b * Math.PI * 2) / 3 + 0.18;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const rx = -sin;
    const rz = cos;
    const lean = 0.072 + (b % 2) * 0.026;
    const baseW = 0.056;
    const midW = 0.036;
    const hMid = 0.13;
    const hTip = 0.25 + (b === 1 ? 0.04 : 0.0);
    const ox = cos * 0.038;
    const oz = sin * 0.038;

    positions.push(ox - rx * baseW, 0, oz - rz * baseW);
    uvs.push(0, 0);
    positions.push(ox + rx * baseW, 0, oz + rz * baseW);
    uvs.push(1, 0);
    positions.push(ox + cos * lean * 0.42 - rx * midW, hMid, oz + sin * lean * 0.42 - rz * midW);
    uvs.push(0, 0.54);
    positions.push(ox + cos * lean * 0.42 + rx * midW, hMid, oz + sin * lean * 0.42 + rz * midW);
    uvs.push(1, 0.54);
    positions.push(ox + cos * lean, hTip, oz + sin * lean);
    uvs.push(0.5, 1);

    indices.push(vi, vi + 1, vi + 2, vi + 1, vi + 3, vi + 2, vi + 2, vi + 3, vi + 4);
    vi += 5;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildTallGrassGeometry(): THREE.BufferGeometry {
  // 5 tall slender arching reeds/blades (0.48–0.92 u scaled) with high wind bend
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vi = 0;

  for (let b = 0; b < 5; b++) {
    const ang = (b * Math.PI * 2) / 5 + (b % 2) * 0.35;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const rx = -sin;
    const rz = cos;
    const lean = 0.22 + (b % 3) * 0.08;
    const baseW = 0.044;
    const midW = 0.028;
    const hMid = 0.36 + (b % 2) * 0.06;
    const hTip = 0.68 + (b % 3) * 0.11;
    const ox = cos * 0.08;
    const oz = sin * 0.08;

    positions.push(ox - rx * baseW, 0, oz - rz * baseW);
    uvs.push(0, 0);
    positions.push(ox + rx * baseW, 0, oz + rz * baseW);
    uvs.push(1, 0);
    positions.push(ox + cos * lean * 0.38 - rx * midW, hMid, oz + sin * lean * 0.38 - rz * midW);
    uvs.push(0, 0.56);
    positions.push(ox + cos * lean * 0.38 + rx * midW, hMid, oz + sin * lean * 0.38 + rz * midW);
    uvs.push(1, 0.56);
    positions.push(ox + cos * lean, hTip, oz + sin * lean);
    uvs.push(0.5, 1);

    indices.push(vi, vi + 1, vi + 2, vi + 1, vi + 3, vi + 2, vi + 2, vi + 3, vi + 4);
    vi += 5;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function createGrassMaterial(
  sunDir: THREE.Vector3,
  rootHex: number,
  tipHex: number,
  fadeInner: number,
  fadeOuter: number,
  windAmp: number,
  backlightBoost: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uPlayerPos: { value: new THREE.Vector3(0, -100, 0) },
      uFadeInner: { value: fadeInner },
      uFadeOuter: { value: fadeOuter },
      uWindAmp: { value: windAmp },
      uBacklight: { value: backlightBoost },
      uRootColor: { value: new THREE.Color(rootHex) },
      uTipColor: { value: new THREE.Color(tipHex) },
    },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uPlayerPos;
      uniform float uFadeInner;
      uniform float uFadeOuter;
      uniform float uWindAmp;

      varying float vHeight;
      varying vec3 vWorldPos;

      void main() {
        vec4 baseWorld = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float dCam = length(baseWorld.xz - cameraPosition.xz);
        float distScale = 1.0 - smoothstep(uFadeInner, uFadeOuter, dCam);

        vec3 localPos = position * distScale;
        float h = uv.y;
        vHeight = h;

        vec4 worldPos = instanceMatrix * vec4(localPos, 1.0);
        float wave = sin(baseWorld.x * 0.17 + baseWorld.z * 0.11 + uTime * 2.05) * uWindAmp
                   + cos(baseWorld.x * 0.36 - baseWorld.z * 0.27 + uTime * 2.8) * (uWindAmp * 0.42);
        worldPos.x += wave * h * h * distScale;
        worldPos.z += wave * 0.55 * h * h * distScale;

        // Player radial push when mannequin boots pass within 0.65 u
        vec2 toGrass = worldPos.xz - uPlayerPos.xz;
        float pDist = length(toGrass);
        if (pDist < 0.65 && abs(worldPos.y - uPlayerPos.y) < 1.35) {
          float push = (1.0 - pDist / 0.65) * h * 0.42;
          vec2 pDir = toGrass / max(pDist, 0.001);
          worldPos.xz += pDir * push;
          worldPos.y -= push * 0.32;
        }

        vWorldPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uRootColor;
      uniform vec3 uTipColor;
      uniform float uBacklight;

      varying float vHeight;
      varying vec3 vWorldPos;

      ${SHARED_ANIME_GLSL}

      void main() {
        vec3 col = mix(uRootColor, uTipColor, smoothstep(0.06, 0.92, vHeight));
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        // Strong golden translucency when backlit by sun
        float backLight = pow(max(dot(viewDir, normalize(uSunDir)), 0.0), 2.6);
        col += vec3(0.75, 0.88, 0.26) * backLight * vHeight * uBacklight;
        col *= mix(0.74, 1.12, smoothstep(0.0, 0.9, vHeight));

        col = applyAerialPerspective(col, vWorldPos, viewDir, uSunDir);
        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function buildFlowerGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  const cy = 0.24;
  positions.push(0, cy + 0.015, 0);
  const petals = 5;
  for (let i = 0; i < petals; i++) {
    const a0 = (i * Math.PI * 2) / petals;
    const aMid = a0 + Math.PI / petals;
    const a1 = ((i + 1) * Math.PI * 2) / petals;
    const rTip = 0.125;
    const rSide = 0.072;
    const baseIdx = positions.length / 3;
    positions.push(
      Math.cos(a0) * rSide, cy - 0.01, Math.sin(a0) * rSide,
      Math.cos(aMid) * rTip, cy + 0.025, Math.sin(aMid) * rTip,
      Math.cos(a1) * rSide, cy - 0.01, Math.sin(a1) * rSide,
    );
    indices.push(0, baseIdx, baseIdx + 1, 0, baseIdx + 1, baseIdx + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// ============================================================================
// 2 TREE PROTOTYPES + SHRUBS + 3 LARGE BOULDER VARIANTS
// ============================================================================

function mergeGeos(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIdx = 0;
  for (const g of list) {
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIdx);
  let vOff = 0;
  let iOff = 0;

  for (const g of list) {
    const pos = g.attributes.position;
    const norm = g.attributes.normal;
    for (let i = 0; i < pos.count; i++) {
      positions[(vOff + i) * 3] = pos.getX(i);
      positions[(vOff + i) * 3 + 1] = pos.getY(i);
      positions[(vOff + i) * 3 + 2] = pos.getZ(i);
      normals[(vOff + i) * 3] = norm.getX(i);
      normals[(vOff + i) * 3 + 1] = norm.getY(i);
      normals[(vOff + i) * 3 + 2] = norm.getZ(i);
    }
    if (g.index) {
      for (let i = 0; i < g.index.count; i++) {
        indices[iOff + i] = g.index.getX(i) + vOff;
      }
      iOff += g.index.count;
    } else {
      for (let i = 0; i < pos.count; i++) {
        indices[iOff + i] = vOff + i;
      }
      iOff += pos.count;
    }
    vOff += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}

/** Prototype A trunk: lush curved broadleaf tree trunk anchored -0.45 u below ground. */
function buildBroadleafTrunkGeo(segments: number): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.45, 0),
    new THREE.Vector3(0.08, 1.35, 0.05),
    new THREE.Vector3(-0.14, 3.1, -0.06),
    new THREE.Vector3(0.02, 4.65, 0.03),
  ]);
  const geo = new THREE.TubeGeometry(curve, segments, 0.36, segments >= 6 ? 8 : 5, false);
  const pos = geo.attributes.position;
  const center = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const t = clamp((pos.getY(i) + 0.45) / 5.1, 0, 1);
    curve.getPoint(t, center);
    const taper = t < 0.14 ? 1.58 - t * 3.8 : 1.0 - t * 0.56;
    pos.setX(i, center.x + (pos.getX(i) - center.x) * taper);
    pos.setZ(i, center.z + (pos.getZ(i) - center.z) * taper);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Prototype A canopy: 9 puffy anime lobes with spherical bent normals. */
function buildBroadleafCanopyGeo(detail: 1 | 2): THREE.BufferGeometry {
  // Keep identical puff silhouette between LOD0 and LOD1 so complementary Bayer crossfade is invisible!
  const puffs = [
    { x: 0.0, y: 6.15, z: 0.0, rx: 2.38, ry: 1.75, rz: 2.28 },
    { x: -1.68, y: 5.18, z: 0.72, rx: 1.58, ry: 1.18, rz: 1.52 },
    { x: 1.68, y: 5.32, z: -0.52, rx: 1.64, ry: 1.25, rz: 1.58 },
    { x: 0.36, y: 5.05, z: 1.60, rx: 1.48, ry: 1.12, rz: 1.44 },
    { x: -0.45, y: 5.18, z: -1.56, rx: 1.56, ry: 1.18, rz: 1.48 },
    { x: 0.25, y: 7.38, z: 0.15, rx: 1.48, ry: 1.08, rz: 1.40 },
    { x: -0.95, y: 6.55, z: -0.82, rx: 1.28, ry: 1.02, rz: 1.25 },
    { x: 1.05, y: 6.62, z: 0.78, rx: 1.24, ry: 0.98, rz: 1.22 },
    { x: 0.05, y: 4.58, z: 0.10, rx: 1.88, ry: 0.95, rz: 1.78 },
  ];

  const geos = puffs.map((p) => {
    const g = new THREE.IcosahedronGeometry(1.0, detail === 2 ? 2 : 1);
    g.scale(p.rx, p.ry, p.rz);
    g.translate(p.x, p.y, p.z);
    return g;
  });

  const merged = mergeGeos(geos);
  const pos = merged.attributes.position;
  const norm = merged.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    // Subtle deterministic foliage-cluster displacement so silhouettes look leafy, never like smooth balloons
    const leafBump =
      Math.sin(x * 2.7 + y * 1.9) * 0.16 +
      Math.cos(z * 2.9 - y * 2.2) * 0.14 +
      Math.sin((x + z) * 4.1) * 0.08;
    x *= 1.06 + leafBump * 0.11;
    y += leafBump * 0.18;
    z *= 1.06 + leafBump * 0.11;
    pos.setXYZ(i, x, y, z);

    const vx = x;
    const vy = (y - 5.05) * 1.15 + 0.85;
    const vz = z;
    const len = Math.hypot(vx, vy, vz) || 1;
    norm.setXYZ(i, vx / len, vy / len, vz / len);
  }
  pos.needsUpdate = true;
  norm.needsUpdate = true;
  return merged;
}

/** Prototype B trunk: taller gnarled coastal/mountain pine-cedar. */
function buildPineTrunkGeo(segments: number): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.5, 0),
    new THREE.Vector3(0.28, 2.2, 0.08),
    new THREE.Vector3(-0.22, 4.9, -0.14),
    new THREE.Vector3(0.12, 8.2, 0.06),
  ]);
  const geo = new THREE.TubeGeometry(curve, segments, 0.32, segments >= 6 ? 7 : 5, false);
  const pos = geo.attributes.position;
  const center = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const t = clamp((pos.getY(i) + 0.5) / 8.7, 0, 1);
    curve.getPoint(t, center);
    const taper = t < 0.12 ? 1.55 - t * 3.8 : 1.0 - t * 0.68;
    pos.setX(i, center.x + (pos.getX(i) - center.x) * taper);
    pos.setZ(i, center.z + (pos.getZ(i) - center.z) * taper);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Prototype B canopy: 4 tiered sweeping anime conifer bough discs with bent normals. */
function buildPineCanopyGeo(detail: 1 | 2): THREE.BufferGeometry {
  const tiers = [
    { x: -0.12, y: 4.35, z: 0.0, r: 2.85, h: 1.95 },
    { x: 0.12, y: 5.95, z: -0.08, r: 2.35, h: 1.85 },
    { x: -0.06, y: 7.45, z: 0.08, r: 1.78, h: 1.72 },
    { x: 0.10, y: 8.85, z: 0.02, r: 1.15, h: 1.65 },
  ];
  const radSegs = detail === 2 ? 9 : 6;
  const geos = tiers.map((t) => {
    const g = new THREE.ConeGeometry(t.r, t.h, radSegs, 1);
    g.translate(t.x, t.y, t.z);
    return g;
  });
  const merged = mergeGeos(geos);
  const pos = merged.attributes.position;
  const norm = merged.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = (pos.getY(i) - 5.2) * 0.72 + 1.45;
    const vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    norm.setXYZ(i, vx / len, vy / len, vz / len);
  }
  norm.needsUpdate = true;
  return merged;
}

/** Volumetric stylized shrub (cluster of 4 overlapping spheres with bent normals). */
function buildShrubGeo(): THREE.BufferGeometry {
  const puffs = [
    { x: 0.0, y: 0.52, z: 0.0, rx: 0.85, ry: 0.62, rz: 0.82 },
    { x: -0.52, y: 0.36, z: 0.25, rx: 0.58, ry: 0.44, rz: 0.54 },
    { x: 0.54, y: 0.38, z: -0.22, rx: 0.56, ry: 0.46, rz: 0.55 },
    { x: 0.08, y: 0.35, z: -0.48, rx: 0.52, ry: 0.42, rz: 0.50 },
  ];
  const geos = puffs.map((p) => {
    const g = new THREE.IcosahedronGeometry(1.0, 1);
    g.scale(p.rx, p.ry, p.rz);
    g.translate(p.x, p.y, p.z);
    return g;
  });
  const merged = mergeGeos(geos);
  const pos = merged.attributes.position;
  const norm = merged.attributes.normal;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i) * 1.15 + 0.35;
    const vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    norm.setXYZ(i, vx / len, vy / len, vz / len);
  }
  norm.needsUpdate = true;
  return merged;
}

/** Sculpted stylized large rock boulder (variant 0, 1, or 2 — 3.5..11 u when scaled). */
function buildLargeRockGeo(variant: 0 | 1 | 2, detail: 0 | 1): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1.0, detail);
  const pos = g.attributes.position;
  const seed = variant * 17.3 + 3.1;
  const stretchX = variant === 0 ? 1.25 : variant === 1 ? 1.55 : 0.95;
  const stretchY = variant === 0 ? 0.85 : variant === 1 ? 0.65 : 1.18;
  const stretchZ = variant === 0 ? 1.05 : variant === 1 ? 1.20 : 1.0;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = hash2d(x * 2.8 + seed + z * 1.7, y * 3.9 + x * 2.1 - seed);
    const jitter = 0.78 + n * 0.36;
    const flatY = y < -0.15 ? y * 0.58 : y * 0.92;
    pos.setXYZ(i, x * jitter * stretchX, flatY * jitter * stretchY, z * jitter * stretchZ);
  }
  g.computeVertexNormals();
  return g;
}

/** Cel-shaded tree canopy shader with smooth dual bands + Bayer 4x4 LOD crossfade! */
function createTreeCanopyMaterial(
  sunDir: THREE.Vector3,
  darkHex: number,
  midHex: number,
  lightHex: number,
  fadeMaxDist: number,
  fadeMinDist: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uColDark: { value: new THREE.Color(darkHex) },
      uColMid: { value: new THREE.Color(midHex) },
      uColLight: { value: new THREE.Color(lightHex) },
      uFadeMin: { value: fadeMinDist },
      uFadeMax: { value: fadeMaxDist },
    },
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vLocalY;
      varying float vCamDist;
      varying float vTreeSeed;

      void main() {
        vLocalY = position.y;
        vec4 baseW = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vTreeSeed = fract(sin(dot(baseW.xz, vec2(12.9898, 78.233))) * 43758.5453);
        float sway = sin(baseW.x * 0.08 + baseW.z * 0.06 + uTime * 1.45) * 0.16;
        vec3 p = position;
        float topMask = clamp((p.y - 3.2) / 4.2, 0.0, 1.0);
        p.x += sway * topMask;
        p.z += sway * 0.5 * topMask;

        vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vWorldPos = worldPos.xyz;
        vCamDist = length(worldPos.xyz - cameraPosition);
        vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uColDark;
      uniform vec3 uColMid;
      uniform vec3 uColLight;
      uniform float uFadeMin;
      uniform float uFadeMax;

      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vLocalY;
      varying float vCamDist;
      varying float vTreeSeed;

      ${SHARED_ANIME_GLSL}

      float leafNoise(vec3 p) {
        return sin(p.x * 2.5 + p.y * 1.8) * 0.5 + cos(p.z * 2.3 - p.y * 1.9) * 0.5;
      }

      void main() {
        // Complementary Bayer 4x4 crossfade (zero sky holes at LOD0<->LOD1<->LOD2 seams!)
        float dIn = uFadeMin <= 0.0 ? 1.0 : smoothstep(uFadeMin - ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, uFadeMin + ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, vCamDist);
        float dOut = 1.0 - smoothstep(uFadeMax - ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, uFadeMax + ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, vCamDist);
        if (dIn < 0.01 || dOut < 0.01) discard;
        float bayer = bayer4x4Shared(gl_FragCoord.xy);
        if (dIn < 0.99 && bayer >= dIn) discard;
        if (dOut < 0.99 && bayer < 1.0 - dOut) discard;

        vec3 n = normalize(vNormalW);
        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        float dapple = leafNoise(vWorldPos * 0.85) * 0.11;
        float ndl = dot(n, sun) * 0.5 + 0.5 + dapple;

        float band1 = smoothstep(0.32, 0.46, ndl);
        float band2 = smoothstep(0.60, 0.74, ndl);
        float underAo = smoothstep(3.8, 6.2, vLocalY);

        vec3 col = mix(uColDark, uColMid, band1 * mix(0.60, 1.0, underAo));
        col = mix(col, uColLight, band2 * clamp((vLocalY - 3.8) / 3.2, 0.25, 0.92));

        // Subtle organic per-tree color variety (cool emerald to sunlit spring green)
        vec3 tintVar = mix(vec3(0.88, 0.98, 0.94), vec3(1.08, 1.04, 0.86), vTreeSeed);
        col *= tintVar;

        float backSun = pow(max(dot(viewDir, sun), 0.0), 3.0);
        float rim = pow(1.0 - max(dot(n, -viewDir), 0.0), 2.5);
        col += vec3(0.45, 0.72, 0.18) * backSun * 0.30;
        col += vec3(1.0, 0.94, 0.72) * rim * 0.15;

        col = applyAerialPerspective(col, vWorldPos, viewDir, sun);
        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createTreeTrunkMaterial(
  sunDir: THREE.Vector3,
  fadeMaxDist: number,
  fadeMinDist: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uBark: { value: new THREE.Color(0x7a5136) },
      uBarkShade: { value: new THREE.Color(0x3e2820) },
      uFadeMin: { value: fadeMinDist },
      uFadeMax: { value: fadeMaxDist },
    },
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vLocalY;
      varying float vCamDist;
      void main() {
        vLocalY = position.y;
        vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vCamDist = length(worldPos.xyz - cameraPosition);
        vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uBark;
      uniform vec3 uBarkShade;
      uniform float uFadeMin;
      uniform float uFadeMax;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vLocalY;
      varying float vCamDist;

      ${SHARED_ANIME_GLSL}

      void main() {
        float dIn = uFadeMin <= 0.0 ? 1.0 : smoothstep(uFadeMin - ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, uFadeMin + ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, vCamDist);
        float dOut = 1.0 - smoothstep(uFadeMax - ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, uFadeMax + ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, vCamDist);
        if (dIn < 0.01 || dOut < 0.01) discard;
        float bayer = bayer4x4Shared(gl_FragCoord.xy);
        if (dIn < 0.99 && bayer >= dIn) discard;
        if (dOut < 0.99 && bayer < 1.0 - dOut) discard;

        vec3 n = normalize(vNormalW);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        float grain = sin(atan(n.z, n.x) * 10.0 + sin(vLocalY * 1.4) * 1.5) * 0.08;
        float ndl = smoothstep(0.04, 0.22, dot(n, normalize(uSunDir)) + grain);
        float rootAo = smoothstep(-0.2, 0.9, vLocalY);
        float crownAo = 1.0 - smoothstep(3.2, 5.2, vLocalY) * 0.35;
        vec3 col = mix(uBarkShade, uBark * (1.0 + grain * 0.9), ndl) * mix(0.66, 1.0, rootAo) * crownAo;
        col = applyAerialPerspective(col, vWorldPos, viewDir, uSunDir);
        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createShrubMaterial(sunDir: THREE.Vector3): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uFadeMax: { value: SHRUB_LOD_DIST },
    },
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vLocalY;
      varying float vCamDist;
      varying vec3 vTint;

      void main() {
        vLocalY = position.y;
        vTint = instanceColor;
        vec4 baseW = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float sway = sin(baseW.x * 0.2 + baseW.z * 0.14 + uTime * 1.8) * 0.045;
        vec3 p = position;
        p.x += sway * max(0.0, p.y);
        vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vWorldPos = worldPos.xyz;
        vCamDist = length(worldPos.xyz - cameraPosition);
        vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uFadeMax;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vLocalY;
      varying float vCamDist;
      varying vec3 vTint;

      ${SHARED_ANIME_GLSL}

      void main() {
        float vis = 1.0 - smoothstep(uFadeMax - 14.0, uFadeMax, vCamDist);
        if (vis < 0.01) discard;
        if (vis < 0.99 && vis < bayer4x4Shared(gl_FragCoord.xy)) discard;

        vec3 n = normalize(vNormalW);
        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        float ndl = smoothstep(0.02, 0.18, dot(n, sun));
        float rootAo = smoothstep(0.0, 0.45, vLocalY);
        vec3 base = vTint * mix(0.68, 1.12, ndl) * mix(0.62, 1.0, rootAo);
        vec3 shade = vec3(0.10, 0.22, 0.34) * 0.35;
        vec3 col = mix(shade + base * 0.45, base, ndl);
        col = applyAerialPerspective(col, vWorldPos, viewDir, sun);
        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createLargeRockMaterial(sunDir: THREE.Vector3): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uRockLight: { value: new THREE.Color(0x9a9084) },
      uRockMid: { value: new THREE.Color(0x6e665e) },
      uRockShade: { value: new THREE.Color(0x3f4965) },
      uOuterShade: { value: new THREE.Color(DAWN_COLORS.outerShadow) },
      uMoss: { value: new THREE.Color(0x52a63b) },
    },
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vLocalY;
      void main() {
        vLocalY = position.y;
        vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uRockLight;
      uniform vec3 uRockMid;
      uniform vec3 uRockShade;
      uniform vec3 uOuterShade;
      uniform vec3 uMoss;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vLocalY;

      ${SHARED_ANIME_GLSL}

      void main() {
        vec3 n = normalize(vNormalW);
        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);

        // Strata & rock cracks + green moss on top faces (normal.y > 0.62)
        float strata = fract((vWorldPos.y + sin(vWorldPos.x * 0.4 + vWorldPos.z * 0.35) * 0.8) * 0.35);
        float crack = smoothstep(0.08, 0.22, abs(fract(vWorldPos.x * 0.28 + vWorldPos.z * 0.22) - 0.5));
        vec3 rock = mix(uRockMid, uRockLight, smoothstep(0.45, 0.72, strata)) * mix(0.68, 1.0, crack);
        float mossMask = smoothstep(0.62, 0.76, n.y);
        rock = mix(rock, uMoss, mossMask * 0.88);

        // Dark occlusion near rock base
        float baseAo = smoothstep(-0.65, 0.25, vLocalY);
        float ndl = dot(n, sun);
        float mainBand = smoothstep(0.02, 0.16, ndl);
        float outerMask = smoothstep(-0.42, -0.15, ndl);
        vec3 shadeCol = mix(uOuterShade * 0.65, uRockShade * 0.95, outerMask);
        vec3 col = mix(mix(rock * 0.42, shadeCol, 0.48), rock * vec3(1.10, 1.04, 0.94), mainBand) * mix(0.62, 1.0, baseAo);

        // Matte specular glint + Fresnel rim
        vec3 halfVec = normalize(sun - viewDir);
        col += vec3(1.0, 0.96, 0.86) * pow(max(dot(n, halfVec), 0.0), 18.0) * mainBand * 0.12;
        float rim = pow(1.0 - max(dot(n, -viewDir), 0.0), 3.0);
        col += vec3(0.95, 0.92, 0.78) * rim * smoothstep(0.0, 0.8, dot(viewDir, sun)) * 0.18;

        col = applyAerialPerspective(col, vWorldPos, viewDir, sun);
        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

// ============================================================================
// DETERMINISTIC SCATTER CATALOG (DENSE FORESTS ~1800-2400 TREES, SHRUBS, LARGE ROCKS)
// ============================================================================

interface TreeEntry {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
  radius: number;
  kind: 0 | 1; // 0 = broadleaf lush, 1 = gnarled mountain/coastal pine
}

interface RockEntry {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
  radius: number;
  variant: 0 | 1 | 2;
}

interface ShrubEntry {
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
  dry: boolean;
}

interface SpatialSector {
  cx: number;
  cz: number;
  sphere: THREE.Sphere;
  trees: TreeEntry[];
  rocks: RockEntry[];
  shrubs: ShrubEntry[];
}

function buildSpatialPropCatalog(): {
  sectors: SpatialSector[];
  sectorMap: Map<string, SpatialSector>;
  totalTrees: number;
  totalRocks: number;
  totalShrubs: number;
} {
  const sectorMap = new Map<string, SpatialSector>();
  const getOrAdd = (x: number, z: number): SpatialSector => {
    const sx = Math.floor(x / SECTOR_SIZE);
    const sz = Math.floor(z / SECTOR_SIZE);
    const key = `${sx},${sz}`;
    let s = sectorMap.get(key);
    if (!s) {
      const cx = (sx + 0.5) * SECTOR_SIZE;
      const cz = (sz + 0.5) * SECTOR_SIZE;
      s = {
        cx,
        cz,
        sphere: new THREE.Sphere(new THREE.Vector3(cx, 32, cz), SECTOR_SIZE * 0.95),
        trees: [],
        rocks: [],
        shrubs: [],
      };
      sectorMap.set(key, s);
    }
    return s;
  };

  const nTmp = { x: 0, y: 1, z: 0 };
  let totalTrees = 0;
  let totalRocks = 0;
  let totalShrubs = 0;

  // 1) Dense forests across ALL hills, Mt. Corvo, northern woods, riverbanks & Foosha outskirts (~2400–2700 trees!)
  const treeStep = 19;
  for (let z = DAWN_HEIGHTFIELD_MIN_Z + 110; z <= DAWN_HEIGHTFIELD_MAX_Z - 110; z += treeStep) {
    for (let x = DAWN_HEIGHTFIELD_MIN_X + 110; x <= DAWN_HEIGHTFIELD_MAX_X - 110; x += treeStep) {
      const jx = x + (hash2d(x * 0.13, z * 0.17) - 0.5) * 16;
      const jz = z + (hash2d(z * 0.19, x * 0.11) - 0.5) * 16;
      if (!isInsideDawnIsland(jx, jz)) continue;
      if (Math.hypot(jx - DAWN_SPAWN_X, jz - DAWN_SPAWN_Z) < 16) continue;

      const roadDist = getDawnPathWorldDistance(jx, jz);
      if (roadDist < 8.0) continue;

      const mask = getDawnTerrainMask(jx, jz);
      if (mask.goa > 0.18 || mask.dadan > 0.35) continue;
      if (mask.riverDist < mask.riverHalfWidth + 8.5) continue;

      const y = getExactRenderSurfaceHeight(jx, jz);
      if (y < 3.8 || y > 99) continue;

      getExactRenderSurfaceNormal(jx, jz, nTmp);
      if (nTmp.y < 0.72) continue;

      // In Gray Terminal: ONLY rare gnarled edge trees along its rim!
      if (mask.gray > 0.25) {
        if (mask.gray > 0.56 || hash2d(jx * 0.41, jz * 0.23) > 0.16) continue;
        const scale = 0.88 + hash2d(jx * 0.71, jz * 0.43) * 0.52;
        getOrAdd(jx, jz).trees.push({
          x: jx,
          y,
          z: jz,
          scale,
          rotY: hash2d(jx, jz * 1.3) * Math.PI * 2,
          radius: 0.40 * scale,
          kind: 1,
        });
        totalTrees++;
        continue;
      }

      // Rich organic forest coverage so NO hill looks bare!
      const forestDensity = fbm2d(jx * 0.0085, jz * 0.0085);
      const isFoosha = mask.foosha > 0.22;
      const keepProb = isFoosha ? 0.54 : forestDensity > 0.28 ? 0.86 : 0.44;
      if (hash2d(jx * 0.31, jz * 0.29) > keepProb) continue;

      const isHighOrCoastal = y > 44 || nTmp.y < 0.84 || mask.coastSdf > -46;
      const kind: 0 | 1 = isHighOrCoastal && hash2d(jz * 0.41, jx * 0.37) < 0.62 ? 1 : 0;
      const scale = 0.94 + hash2d(jx * 0.71, jz * 0.43) * 0.74;

      getOrAdd(jx, jz).trees.push({
        x: jx,
        y,
        z: jz,
        scale,
        rotY: hash2d(jx, jz * 1.3) * Math.PI * 2,
        radius: 0.44 * scale,
        kind,
      });
      totalTrees++;
    }
  }

  // 2) Large mossy boulders & outcrops (3.5 – 11.0 u wide/tall, sunk 22–28% into slope!)
  const rockStep = 32;
  for (let z = DAWN_HEIGHTFIELD_MIN_Z + 110; z <= DAWN_HEIGHTFIELD_MAX_Z - 110; z += rockStep) {
    for (let x = DAWN_HEIGHTFIELD_MIN_X + 110; x <= DAWN_HEIGHTFIELD_MAX_X - 110; x += rockStep) {
      const jx = x + (hash2d(x * 0.27, z * 0.23) - 0.5) * 24;
      const jz = z + (hash2d(z * 0.31, x * 0.17) - 0.5) * 24;
      if (!isInsideDawnIsland(jx, jz)) continue;
      if (Math.hypot(jx - DAWN_SPAWN_X, jz - DAWN_SPAWN_Z) < 15) continue;
      const roadDist = getDawnPathWorldDistance(jx, jz);
      if (roadDist < 6.4) continue;

      const mask = getDawnTerrainMask(jx, jz);
      if (mask.goa > 0.38) continue;
      const y = getExactRenderSurfaceHeight(jx, jz);
      if (y < 0.5) continue;

      getExactRenderSurfaceNormal(jx, jz, nTmp);
      const nearGrayRim = mask.gray > 0.14 && mask.gray < 0.72;
      const nearRiver = mask.riverDist < mask.riverHalfWidth + 16;
      const nearCoast = mask.coastSdf > -38 && y < 14;
      const onSlope = nTmp.y < 0.88 && nTmp.y > 0.48;
      if (!nearGrayRim && !nearRiver && !nearCoast && !onSlope && hash2d(jx * 0.5, jz * 0.5) > 0.26) {
        continue;
      }

      // Scale 2.1..4.6 -> real 3.5..11.0 u outcrops/boulders!
      const scale = 2.0 + hash2d(jx * 0.81, jz * 0.67) * 2.55;
      const variant = (Math.floor(hash2d(jx * 1.9, jz * 2.3) * 3) % 3) as 0 | 1 | 2;
      getOrAdd(jx, jz).rocks.push({
        x: jx,
        y: y - scale * 0.26, // sunk 22-30% into terrain so zero floating!
        z: jz,
        scale,
        rotY: hash2d(jz, jx * 1.9) * Math.PI * 2,
        radius: scale * 0.86,
        variant,
      });
      totalRocks++;
    }
  }

  // 3) Volumetric shrubs (0.9–2.2 u; lush meadow/woods green + dry sage in Gray Terminal)
  const shrubStep = 28;
  for (let z = DAWN_HEIGHTFIELD_MIN_Z + 110; z <= DAWN_HEIGHTFIELD_MAX_Z - 110; z += shrubStep) {
    for (let x = DAWN_HEIGHTFIELD_MIN_X + 110; x <= DAWN_HEIGHTFIELD_MAX_X - 110; x += shrubStep) {
      const jx = x + (hash2d(x * 0.37, z * 0.29) - 0.5) * 22;
      const jz = z + (hash2d(z * 0.43, x * 0.21) - 0.5) * 22;
      if (!isInsideDawnIsland(jx, jz)) continue;
      if (Math.hypot(jx - DAWN_SPAWN_X, jz - DAWN_SPAWN_Z) < 11) continue;
      if (getDawnPathWorldDistance(jx, jz) < 5.6) continue;
      const mask = getDawnTerrainMask(jx, jz);
      if (mask.goa > 0.26 || mask.riverDist < mask.riverHalfWidth + 4.5) continue;
      const y = getExactRenderSurfaceHeight(jx, jz);
      if (y < 2.8 || y > 96) continue;
      getExactRenderSurfaceNormal(jx, jz, nTmp);
      if (nTmp.y < 0.72) continue;

      const dry = mask.gray > 0.24;
      if (hash2d(jx * 0.61, jz * 0.53) > (dry ? 0.52 : 0.42)) continue;
      const scale = 0.88 + hash2d(jx * 0.91, jz * 0.83) * 1.15;
      getOrAdd(jx, jz).shrubs.push({
        x: jx,
        y: y - 0.08 * scale,
        z: jz,
        scale,
        rotY: hash2d(jx * 2.1, jz * 1.7) * Math.PI * 2,
        dry,
      });
      totalShrubs++;
    }
  }

  return { sectors: Array.from(sectorMap.values()), sectorMap, totalTrees, totalRocks, totalShrubs };
}

const noop = () => {};

interface DawnControlsBridge {
  setMove: (x: number, y: number) => void;
  setSprintToggle: (active: boolean) => void;
  triggerCrouch: () => void;
  setJumpHeld: (pressed: boolean) => void;
  triggerPunch: () => void;
  triggerKick: () => void;
  triggerSpinKick: () => void;
  setFlightMode: (enabled: boolean) => void;
  clearFlightInputs: () => void;
  resetCharacter: () => void;
}

export const DawnIslandScene: React.FC<DawnIslandSceneProps> = ({
  isPaused,
  onExitToGlobe,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const perfRef = useRef<HTMLDivElement | null>(null);
  const flare0Ref = useRef<HTMLDivElement | null>(null);
  const flare1Ref = useRef<HTMLDivElement | null>(null);
  const flare2Ref = useRef<HTMLDivElement | null>(null);
  const phaseLabelRef = useRef<HTMLSpanElement | null>(null);
  const pausedRef = useRef(isPaused);
  const onExitRef = useRef(onExitToGlobe);
  const exitLockedRef = useRef(false);
  const [flightMode, setFlightMode] = useState(false);
  const [dayMenuOpen, setDayMenuOpen] = useState(false);
  const [dayAuto, setDayAuto] = useState(true);
  const [activeDayPhase, setActiveDayPhase] = useState(2);
  const dayAutoRef = useRef(true);
  // Shared weather parameters ready for future rain/storm without changing cloud shaders later
  const weatherRef = useRef({
    cloudCoverage: 0.0,
    overcastFactor: 0.0,
    stormDarkness: 0.0,
  });
  const dayBridgeRef = useRef<{
    setPhase: (phaseIndex: number) => void;
    stepPhase: (delta: number) => void;
    setAuto: (auto: boolean) => void;
  }>({
    setPhase: () => {},
    stepPhase: () => {},
    setAuto: () => {},
  });
  const flightModeRef = useRef(false);
  const flightStyleRef = useRef<FlightStyle>('geppo');
  const flyUpPtrsRef = useRef<Set<number>>(new Set());
  const flyDownPtrsRef = useRef<Set<number>>(new Set());

  const bridgeRef = useRef<DawnControlsBridge>({
    setMove: noop,
    setSprintToggle: noop,
    triggerCrouch: noop,
    setJumpHeld: noop,
    triggerPunch: noop,
    triggerKick: noop,
    triggerSpinKick: noop,
    setFlightMode: noop,
    clearFlightInputs: noop,
    resetCharacter: noop,
  });

  const [hud, setHud] = useState<GymHudSnapshot>(() => {
    const profile = loadPlayerProfile();
    const init = createInitialGymCharacter();
    init.maxHp = computeProfileMaxHp(profile);
    init.hp = init.maxHp;
    init.maxStamina = computeProfileMaxStamina(profile);
    init.stamina = init.maxStamina;
    return buildHudSnapshot(init, profile, false, 0);
  });

  useEffect(() => {
    pausedRef.current = isPaused;
    if (isPaused) {
      flyUpPtrsRef.current.clear();
      flyDownPtrsRef.current.clear();
      bridgeRef.current.clearFlightInputs();
    }
  }, [isPaused]);

  useEffect(() => {
    onExitRef.current = onExitToGlobe;
  }, [onExitToGlobe]);

  const toggleFlightMode = () => {
    const next = !flightModeRef.current;
    flightModeRef.current = next;
    flyUpPtrsRef.current.clear();
    flyDownPtrsRef.current.clear();
    setFlightMode(next);
    bridgeRef.current.setFlightMode(next);
  };

  const handleFlyVerticalDown = (
    dir: 'up' | 'down',
    e: React.PointerEvent<HTMLButtonElement>,
  ) => {
    e.stopPropagation();
    const targetSet = dir === 'up' ? flyUpPtrsRef.current : flyDownPtrsRef.current;
    targetSet.add(e.pointerId);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
  };

  const handleFlyVerticalUp = (
    dir: 'up' | 'down',
    e: React.PointerEvent<HTMLButtonElement>,
  ) => {
    e.stopPropagation();
    const targetSet = dir === 'up' ? flyUpPtrsRef.current : flyDownPtrsRef.current;
    targetSet.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic events
    }
  };

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isMobile = detectMobileTouch();
    const isSoftwareGl = (() => {
      const probe = document.createElement('canvas');
      const gl = probe.getContext('webgl2') || probe.getContext('webgl');
      if (!gl) return true;
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererName = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
      return /SwiftShader|llvmpipe|Software/i.test(rendererName);
    })();

    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    // 1) WebGL2 renderer with modern AgX Tone Mapping (zero post-processing composer overhead!)
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.08;
    // Adaptive DPR caps (1.25–1.35 on mobile, up to 1.85 on desktop)
    const maxDpr = isMobile
      ? Math.min(window.devicePixelRatio || 1, 1.35)
      : Math.min(window.devicePixelRatio || 1, 1.85);
    const minDpr = 1.0;
    let currentDpr = maxDpr;
    renderer.setPixelRatio(currentDpr);
    renderer.setSize(width, height, false);
    renderer.shadowMap.enabled = true;
    // Three.js r188 uses PCFShadowMap (soft PCF hardware filter, zero deprecated warnings)
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.touchAction = 'none';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(DAWN_COLORS.skyHorizon);

    const camera = new THREE.PerspectiveCamera(52, width / height, CAMERA_NEAR, CAMERA_FAR);
    camera.up.set(0, 1, 0);

    const disposables: Array<{ dispose: () => void }> = [];

    // 2) Sunlit anime lighting rig + texel-snapped directional shadow map (±34 u mobile / ±55 u desktop)
    const shadowFrustumHalf = isMobile ? 34.0 : SHADOW_FRUSTUM_HALF;
    const hemiLight = new THREE.HemisphereLight(DAWN_COLORS.hemiSky, DAWN_COLORS.hemiGround, 1.02);
    const sunLight = new THREE.DirectionalLight(DAWN_COLORS.sunLight, 2.55);
    sunLight.castShadow = true;
    const shadowSize = isMobile ? 1024 : 2048;
    sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    sunLight.shadow.camera.left = -shadowFrustumHalf;
    sunLight.shadow.camera.right = shadowFrustumHalf;
    sunLight.shadow.camera.top = shadowFrustumHalf;
    sunLight.shadow.camera.bottom = -shadowFrustumHalf;
    sunLight.shadow.camera.near = SHADOW_NEAR;
    sunLight.shadow.camera.far = SHADOW_FAR;
    sunLight.shadow.bias = -0.0008;
    sunLight.shadow.normalBias = 0.065;
    const rimLight = new THREE.DirectionalLight(0xc2e2ff, 0.85);
    rimLight.position.set(-SUN_DIR.x * 200, 130, -SUN_DIR.z * 200);
    scene.add(hemiLight, sunLight, sunLight.target, rimLight);

    const shadowTexelSize = (shadowFrustumHalf * 2) / shadowSize;
    // Centralized runtime day/night & sun state shared across sky, rays, clouds, water, terrain, lights & mannequin
    const dayNight = createDayNightState(DEFAULT_DAY_HOUR);
    let currentDayHour = DEFAULT_DAY_HOUR;
    let lastReportedPhase = dayNight.phaseIndex;
    const sunState = {
      dir: SUN_DIR.clone(),
      color: SUN_COLOR.clone(),
      intensity: SUN_INTENSITY,
      visibility: 1.0,
      targetVisibility: 1.0,
      occFrameCounter: 0,
    };

    const snapShadowCamera = (px: number, py: number, pz: number) => {
      const sx = Math.round(px / shadowTexelSize) * shadowTexelSize;
      const sy = Math.round(py / shadowTexelSize) * shadowTexelSize;
      const sz = Math.round(pz / shadowTexelSize) * shadowTexelSize;
      sunLight.target.position.set(sx, sy, sz);
      sunLight.position.set(
        sx + dayNight.keyLightDir.x * 140,
        sy + dayNight.keyLightDir.y * 140,
        sz + dayNight.keyLightDir.z * 140,
      );
    };

    // 3) Atmospheric sky dome + volumetric 3D cumulus clouds (1 draw call)
    // Drawn AFTER opaque terrain/props so hardware Early-Z skips hidden sky/cloud pixels!
    const skyGeo = new THREE.SphereGeometry(2400, 28, 16);
    const skyMat = createSkyDomeMaterial(sunState.dir);
    skyMat.depthTest = true;
    const skyMesh = new THREE.Mesh(skyGeo, skyMat);
    skyMesh.frustumCulled = false;
    skyMesh.castShadow = false;
    skyMesh.receiveShadow = false;
    skyMesh.renderOrder = 10;
    scene.add(skyMesh);
    disposables.push(skyGeo, skyMat);

    const clouds = buildVolumetricCloudField(sunState.dir, isMobile);
    scene.add(clouds.nearMesh, clouds.farMesh);
    disposables.push(
      clouds.nearGeometry,
      clouds.nearMaterial,
      clouds.farGeometry,
      clouds.farMaterial,
      clouds.noiseTex,
    );

    // 3b) Capped 0.20x Screen-Space Volumetric Light Scattering (God Rays) using THREE.Layers
    const _bufSize = new THREE.Vector2();
    const _prevClearColor = new THREE.Color();
    const OCCL_MAX_W = isMobile ? 256 : 360;
    const calcOcclSize = (bufW: number, bufH: number): [number, number] => {
      const aspect = bufW > 0 && bufH > 0 ? bufH / bufW : 0.5625;
      const ow = Math.max(128, Math.min(OCCL_MAX_W, Math.floor(bufW * 0.20)));
      const oh = Math.max(72, Math.floor(ow * aspect));
      return [ow, oh];
    };
    renderer.getDrawingBufferSize(_bufSize);
    const [initOw, initOh] = calcOcclSize(_bufSize.x, _bufSize.y);
    const occlTarget = new THREE.WebGLRenderTarget(initOw, initOh, {
      type: THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
    const resizeGodRayTarget = () => {
      renderer.getDrawingBufferSize(_bufSize);
      const [ow, oh] = calcOcclSize(_bufSize.x, _bufSize.y);
      if (occlTarget.width !== ow || occlTarget.height !== oh) {
        occlTarget.setSize(ow, oh);
        occlDirty = true;
      }
    };
    let occlDirty = true;
    let occlHasValid = false;
    let occlThrottleTick = 0;
    let prevOcclPhase = -1;
    let prevOcclOvercast = 0;
    const _prevOcclCamDir = new THREE.Vector3();
    const _prevOcclCamPos = new THREE.Vector3();

    const blackOccluderMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      side: THREE.FrontSide,
      depthWrite: true,
      depthTest: true,
    });

    const sunOcclScene = new THREE.Scene();
    const sunOcclGeo = new THREE.PlaneGeometry(1, 1);
    const sunOcclMat = createSunOcclDiscMaterial(sunState.color);
    const sunOcclMesh = new THREE.Mesh(sunOcclGeo, sunOcclMat);
    sunOcclMesh.scale.set(340, 340, 1);
    sunOcclMesh.frustumCulled = false;
    sunOcclScene.add(sunOcclMesh);

    const godRayScene = new THREE.Scene();
    const godRayCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const godRayGeo = new THREE.PlaneGeometry(2, 2);
    const godRayMat = createGodRayCompositeMaterial(
      occlTarget.texture,
      sunState.color,
      isMobile,
    );
    const godRayQuad = new THREE.Mesh(godRayGeo, godRayMat);
    godRayQuad.frustumCulled = false;
    godRayScene.add(godRayQuad);
    disposables.push(
      occlTarget,
      blackOccluderMat,
      sunOcclGeo,
      sunOcclMat,
      godRayGeo,
      godRayMat,
    );

    // 4) Biome & auxiliary maps
    const maskTex = buildMaskTexture(512, 344);
    const auxTex = buildAuxTexture(512, 344);
    disposables.push(maskTex, auxTex);

    // 5) Genshin Gerstner Ocean ring mesh (opaque, FrontSide, renderOrder 4)
    const oceanGeo = buildOceanRingGeometry();
    const oceanMat = createOceanMaterial(SUN_DIR, auxTex, isMobile);
    const oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
    oceanMesh.position.y = DAWN_SEA_LEVEL;
    oceanMesh.castShadow = false;
    oceanMesh.receiveShadow = false;
    oceanMesh.renderOrder = 4;
    scene.add(oceanMesh);
    disposables.push(oceanGeo, oceanMat);

    // 6) Seamless 8 x 5 = 40 terrain chunks with 2-LOD crack-free skirt meshes (64 near / 32 far)
    const { rockAlbedoTex, rockNormalTex } = buildSeamlessRockTextures(
      renderer.capabilities.getMaxAnisotropy(),
    );
    const terrainMat = createTerrainMaterial(
      SUN_DIR,
      maskTex,
      auxTex,
      rockAlbedoTex,
      rockNormalTex,
      isMobile,
    );
    disposables.push(rockAlbedoTex, rockNormalTex, terrainMat);
    const terrainGroup = new THREE.Group();
    interface TerrainChunkEntry {
      mesh: THREE.Mesh;
      geoNear: THREE.BufferGeometry;
      geoFar: THREE.BufferGeometry;
      cx: number;
      cz: number;
      maxY: number;
      isNear: boolean;
      inOccl: boolean;
    }
    const terrainChunks: TerrainChunkEntry[] = [];
    const chunkW = DAWN_TERRAIN_SPAN_X / DAWN_CHUNK_COLS;
    const chunkD = DAWN_TERRAIN_SPAN_Z / DAWN_CHUNK_ROWS;
    for (let row = 0; row < DAWN_CHUNK_ROWS; row++) {
      for (let col = 0; col < DAWN_CHUNK_COLS; col++) {
        const geoNear = buildTerrainChunkGeometry(col, row, 1);
        const geoFar = buildTerrainChunkGeometry(col, row, 2);
        const cx = DAWN_HEIGHTFIELD_MIN_X + (col + 0.5) * chunkW;
        const cz = DAWN_HEIGHTFIELD_MIN_Z + (row + 0.5) * chunkD;
        const maxY = geoFar.boundingBox ? geoFar.boundingBox.max.y : 0;
        const chunkMesh = new THREE.Mesh(geoNear, terrainMat);
        chunkMesh.frustumCulled = true;
        chunkMesh.castShadow = false;
        chunkMesh.receiveShadow = true;
        chunkMesh.renderOrder = 0;
        // OCCLUDER_LAYER membership is gated dynamically in refreshTerrainChunkLods
        terrainGroup.add(chunkMesh);
        terrainChunks.push({ mesh: chunkMesh, geoNear, geoFar, cx, cz, maxY, isNear: true, inOccl: false });
        disposables.push(geoNear, geoFar);
      }
    }
    scene.add(terrainGroup);

    let lastChunkLodX = 1e9;
    let lastChunkLodZ = 1e9;
    const CHUNK_NEAR_DIST_SQ = (isMobile ? 580 : 720) ** 2;
    const CHUNK_OCCL_DIST_SQ = (isMobile ? 460 : 580) ** 2;
    const CHUNK_MOUNTAIN_OCCL_DIST_SQ = 1150 ** 2;
    const refreshTerrainChunkLods = (px: number, pz: number, force: boolean) => {
      if (!force && (px - lastChunkLodX) ** 2 + (pz - lastChunkLodZ) ** 2 < 2304) return;
      lastChunkLodX = px;
      lastChunkLodZ = pz;
      for (let i = 0; i < terrainChunks.length; i++) {
        const ch = terrainChunks[i];
        const dSq = (ch.cx - px) * (ch.cx - px) + (ch.cz - pz) * (ch.cz - pz);
        const near = dSq <= CHUNK_NEAR_DIST_SQ;
        if (near !== ch.isNear) {
          ch.isNear = near;
          ch.mesh.geometry = near ? ch.geoNear : ch.geoFar;
        }
        // Only near/medium chunks or tall mountain silhouettes (>42 u) enter OCCLUDER_LAYER
        const wantOccl =
          dSq <= CHUNK_OCCL_DIST_SQ || (ch.maxY > 42 && dSq <= CHUNK_MOUNTAIN_OCCL_DIST_SQ);
        if (wantOccl !== ch.inOccl) {
          ch.inOccl = wantOccl;
          if (wantOccl) ch.mesh.layers.enable(OCCLUDER_LAYER);
          else ch.mesh.layers.disable(OCCLUDER_LAYER);
        }
      }
    };

    // 7) Subdivided Gerstner-styled river ribbon (renderOrder 5, no castShadow)
    const riverGeo = buildRiverRibbonGeometry();
    const riverMat = createRiverMaterial(SUN_DIR, auxTex, isMobile);
    const riverMesh = new THREE.Mesh(riverGeo, riverMat);
    riverMesh.frustumCulled = true;
    riverMesh.castShadow = false;
    riverMesh.receiveShadow = false;
    riverMesh.renderOrder = 5;
    scene.add(riverMesh);
    disposables.push(riverGeo, riverMat);

    // 8) Build 2 hero tree prototypes & bake Hemi-Octahedral Impostor atlases ONCE at load!
    const broadTrunk0 = buildBroadleafTrunkGeo(7);
    const broadCanopy0 = buildBroadleafCanopyGeo(2);
    const broadTrunk1 = buildBroadleafTrunkGeo(4);
    const broadCanopy1 = buildBroadleafCanopyGeo(1);

    const pineTrunk0 = buildPineTrunkGeo(7);
    const pineCanopy0 = buildPineCanopyGeo(2);
    const pineTrunk1 = buildPineTrunkGeo(4);
    const pineCanopy1 = buildPineCanopyGeo(1);

    const impostorRes = isMobile ? 1024 : 1536;
    const broadAtlas = bakeHemiOctahedralImpostor(
      renderer,
      [
        { geometry: broadTrunk0, albedoHex: 0x724a30, shadeBottom: 0.60 },
        { geometry: broadCanopy0, albedoHex: 0x4ea93b, shadeBottom: 0.68 },
      ],
      { gridSize: 6, atlasRes: impostorRes },
    );
    const pineAtlas = bakeHemiOctahedralImpostor(
      renderer,
      [
        { geometry: pineTrunk0, albedoHex: 0x62402b, shadeBottom: 0.58 },
        { geometry: pineCanopy0, albedoHex: 0x2f7d41, shadeBottom: 0.66 },
      ],
      { gridSize: 6, atlasRes: impostorRes },
    );
    disposables.push(broadAtlas, pineAtlas);

    const impostorQuadGeo = new THREE.PlaneGeometry(2, 2);
    const broadImpostorMat = createHemiOctImpostorMaterial({
      atlas: broadAtlas,
      sunDir: SUN_DIR,
      sharedAnimeGlsl: SHARED_ANIME_GLSL,
      fadeStart: TREE_LOD1_DIST,
      fadeBand: LOD_CROSSFADE_BAND,
      maxDist: TREE_LOD2_DIST,
      shadowTintHex: DAWN_COLORS.shadowTint,
      outerShadowHex: DAWN_COLORS.outerShadow,
    });
    const pineImpostorMat = createHemiOctImpostorMaterial({
      atlas: pineAtlas,
      sunDir: SUN_DIR,
      sharedAnimeGlsl: SHARED_ANIME_GLSL,
      fadeStart: TREE_LOD1_DIST,
      fadeBand: LOD_CROSSFADE_BAND,
      maxDist: TREE_LOD2_DIST,
      shadowTintHex: DAWN_COLORS.shadowTint,
      outerShadowHex: DAWN_COLORS.outerShadow,
    });

    const trunkMat0 = createTreeTrunkMaterial(SUN_DIR, TREE_LOD0_DIST, 0);
    const trunkMat1 = createTreeTrunkMaterial(SUN_DIR, TREE_LOD1_DIST, TREE_LOD0_DIST);
    const broadCanopyMat0 = createTreeCanopyMaterial(SUN_DIR, 0x1e6639, 0x3fa437, 0x9ce34a, TREE_LOD0_DIST, 0);
    const broadCanopyMat1 = createTreeCanopyMaterial(SUN_DIR, 0x1e6639, 0x3fa437, 0x9ce34a, TREE_LOD1_DIST, TREE_LOD0_DIST);
    const pineCanopyMat0 = createTreeCanopyMaterial(SUN_DIR, 0x164a35, 0x2c7a40, 0x67b849, TREE_LOD0_DIST, 0);
    const pineCanopyMat1 = createTreeCanopyMaterial(SUN_DIR, 0x164a35, 0x2c7a40, 0x67b849, TREE_LOD1_DIST, TREE_LOD0_DIST);

    disposables.push(
      broadTrunk0, broadCanopy0, broadTrunk1, broadCanopy1,
      pineTrunk0, pineCanopy0, pineTrunk1, pineCanopy1,
      impostorQuadGeo, broadImpostorMat, pineImpostorMat,
      trunkMat0, trunkMat1, broadCanopyMat0, broadCanopyMat1, pineCanopyMat0, pineCanopyMat1,
    );

    const { sectors, sectorMap } = buildSpatialPropCatalog();

    const MAX_T0 = 320;
    const MAX_T1 = 820;
    const MAX_T2 = 3400;

    const broadT0Trunk = new THREE.InstancedMesh(broadTrunk0, trunkMat0, MAX_T0);
    const broadT0Canopy = new THREE.InstancedMesh(broadCanopy0, broadCanopyMat0, MAX_T0);
    broadT0Trunk.castShadow = true;
    broadT0Canopy.castShadow = true;
    broadT0Trunk.renderOrder = 1;
    broadT0Canopy.renderOrder = 2;
    broadT0Trunk.frustumCulled = false;
    broadT0Canopy.frustumCulled = false;
    broadT0Trunk.layers.enable(OCCLUDER_LAYER);
    broadT0Canopy.layers.enable(OCCLUDER_LAYER);

    const broadT1Trunk = new THREE.InstancedMesh(broadTrunk1, trunkMat1, MAX_T1);
    const broadT1Canopy = new THREE.InstancedMesh(broadCanopy1, broadCanopyMat1, MAX_T1);
    broadT1Trunk.castShadow = false;
    broadT1Canopy.castShadow = false;
    broadT1Trunk.renderOrder = 1;
    broadT1Canopy.renderOrder = 2;
    broadT1Trunk.frustumCulled = false;
    broadT1Canopy.frustumCulled = false;

    const broadT2Imp = new THREE.InstancedMesh(impostorQuadGeo, broadImpostorMat, MAX_T2);
    broadT2Imp.castShadow = false;
    broadT2Imp.renderOrder = 2;
    broadT2Imp.frustumCulled = false;

    const pineT0Trunk = new THREE.InstancedMesh(pineTrunk0, trunkMat0, MAX_T0);
    const pineT0Canopy = new THREE.InstancedMesh(pineCanopy0, pineCanopyMat0, MAX_T0);
    pineT0Trunk.castShadow = true;
    pineT0Canopy.castShadow = true;
    pineT0Trunk.renderOrder = 1;
    pineT0Canopy.renderOrder = 2;
    pineT0Trunk.frustumCulled = false;
    pineT0Canopy.frustumCulled = false;
    pineT0Trunk.layers.enable(OCCLUDER_LAYER);
    pineT0Canopy.layers.enable(OCCLUDER_LAYER);

    const pineT1Trunk = new THREE.InstancedMesh(pineTrunk1, trunkMat1, MAX_T1);
    const pineT1Canopy = new THREE.InstancedMesh(pineCanopy1, pineCanopyMat1, MAX_T1);
    pineT1Trunk.castShadow = false;
    pineT1Canopy.castShadow = false;
    pineT1Trunk.renderOrder = 1;
    pineT1Canopy.renderOrder = 2;
    pineT1Trunk.frustumCulled = false;
    pineT1Canopy.frustumCulled = false;

    const pineT2Imp = new THREE.InstancedMesh(impostorQuadGeo, pineImpostorMat, MAX_T2);
    pineT2Imp.castShadow = false;
    pineT2Imp.renderOrder = 2;
    pineT2Imp.frustumCulled = false;

    scene.add(
      broadT0Trunk, broadT0Canopy, broadT1Trunk, broadT1Canopy, broadT2Imp,
      pineT0Trunk, pineT0Canopy, pineT1Trunk, pineT1Canopy, pineT2Imp,
    );

    // 3 Large Rock Boulder variants (3.5–11.0 u, LOD0 castShadow, LOD1 simplified)
    const rockGeos0 = [buildLargeRockGeo(0, 1), buildLargeRockGeo(1, 1), buildLargeRockGeo(2, 1)];
    const rockGeos1 = [buildLargeRockGeo(0, 0), buildLargeRockGeo(1, 0), buildLargeRockGeo(2, 0)];
    const rockMat = createLargeRockMaterial(SUN_DIR);
    disposables.push(...rockGeos0, ...rockGeos1, rockMat);

    const MAX_R0 = 240;
    const MAX_R1 = 560;
    const rockMeshes0 = rockGeos0.map((g) => {
      const m = new THREE.InstancedMesh(g, rockMat, MAX_R0);
      m.castShadow = true;
      m.receiveShadow = true;
      m.renderOrder = 1;
      m.frustumCulled = false;
      m.layers.enable(OCCLUDER_LAYER);
      scene.add(m);
      return m;
    });
    const rockMeshes1 = rockGeos1.map((g) => {
      const m = new THREE.InstancedMesh(g, rockMat, MAX_R1);
      m.castShadow = false;
      m.renderOrder = 1;
      m.frustumCulled = false;
      scene.add(m);
      return m;
    });

    // Volumetric shrubs (0.9–2.2 u, lush green & dry Gray Terminal sage)
    const shrubGeo = buildShrubGeo();
    const shrubMat = createShrubMaterial(SUN_DIR);
    const MAX_SHRUBS = 420;
    const shrubMesh = new THREE.InstancedMesh(shrubGeo, shrubMat, MAX_SHRUBS);
    shrubMesh.castShadow = false;
    shrubMesh.renderOrder = 1;
    shrubMesh.frustumCulled = false;
    scene.add(shrubMesh);
    disposables.push(shrubGeo, shrubMat);

    // 9) Ring-buffered grass layers (low 0.18–0.34 u, tall reeds 0.48–0.92 u, wildflowers 0.26–0.40 u)
    const lowGrassGeo = buildLowGrassGeometry();
    const lowGrassMat = createGrassMaterial(SUN_DIR, 0x235e2a, 0x8be04d, 34.0, LOW_GRASS_RADIUS_DEFAULT, 0.085, 0.34);
    const lowGrassMesh = new THREE.InstancedMesh(lowGrassGeo, lowGrassMat, MAX_LOW_GRASS_CELLS * LOW_GRASS_PER_CELL);
    lowGrassMesh.castShadow = false;
    lowGrassMesh.renderOrder = 2;
    lowGrassMesh.frustumCulled = false;

    const tallGrassGeo = buildTallGrassGeometry();
    const tallGrassMat = createGrassMaterial(SUN_DIR, 0x1d5428, 0xa2df4c, 48.0, TALL_GRASS_RADIUS_DEFAULT, 0.21, 0.56);
    const tallGrassMesh = new THREE.InstancedMesh(tallGrassGeo, tallGrassMat, MAX_TALL_GRASS_CELLS * TALL_GRASS_PER_CELL);
    tallGrassMesh.castShadow = false;
    tallGrassMesh.renderOrder = 2;
    tallGrassMesh.frustumCulled = false;

    const flowerGeo = buildFlowerGeometry();
    const flowerMat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    const flowerMesh = new THREE.InstancedMesh(flowerGeo, flowerMat, MAX_LOW_GRASS_CELLS * FLOWERS_PER_CELL);
    flowerMesh.castShadow = false;
    flowerMesh.renderOrder = 2;
    flowerMesh.frustumCulled = false;

    scene.add(lowGrassMesh, tallGrassMesh, flowerMesh);
    disposables.push(lowGrassGeo, lowGrassMat, tallGrassGeo, tallGrassMat, flowerGeo, flowerMat);

    // Zero-GC slot pool + FIFO queue (budget: max 2 cells/frame while walking!)
    let lowGrassRadius = LOW_GRASS_RADIUS_DEFAULT;
    let tallGrassRadius = TALL_GRASS_RADIUS_DEFAULT;
    let lastLowCellX = 1e9;
    let lastLowCellZ = 1e9;
    let lastLowRadius = -1;

    const _dummyMat = new THREE.Matrix4();
    const _zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    const _dummyPos = new THREE.Vector3();
    const _dummyScale = new THREE.Vector3();
    const _upVec = new THREE.Vector3(0, 1, 0);
    const _triNormal = new THREE.Vector3(0, 1, 0);
    const _yawQuat = new THREE.Quaternion();
    const _projScreenMat = new THREE.Matrix4();
    const _frustum = new THREE.Frustum();
    const _flowerPalette = [
      new THREE.Color(0xfff9e6),
      new THREE.Color(0xffd654),
      new THREE.Color(0x88ccff),
    ];
    const _shrubLushColors = [
      new THREE.Color(0x3a9a36),
      new THREE.Color(0x4cb03e),
      new THREE.Color(0x2f7d34),
    ];
    const _shrubDryColors = [
      new THREE.Color(0x7c7652),
      new THREE.Color(0x6b6749),
    ];

    // Slot pools for incremental FIFO grass ring updates (eliminates full-buffer spikes on cell crossings!)
    const lowSlotByKey = new Map<string, number>();
    const lowFreeSlots: number[] = [];
    for (let s = MAX_LOW_GRASS_CELLS - 1; s >= 0; s--) lowFreeSlots.push(s);
    const tallSlotByKey = new Map<string, number>();
    const tallFreeSlots: number[] = [];
    for (let s = MAX_TALL_GRASS_CELLS - 1; s >= 0; s--) tallFreeSlots.push(s);

    const lowDirtyQueue: Array<{ cellX: number; cellZ: number; slot: number; key: string }> = [];
    const tallDirtyQueue: Array<{ cellX: number; cellZ: number; slot: number; key: string }> = [];
    const maxL = MAX_LOW_GRASS_CELLS * LOW_GRASS_PER_CELL;
    const maxT = MAX_TALL_GRASS_CELLS * TALL_GRASS_PER_CELL;
    const maxF = MAX_LOW_GRASS_CELLS * FLOWERS_PER_CELL;
    lowGrassMesh.count = maxL;
    tallGrassMesh.count = maxT;
    flowerMesh.count = maxF;
    for (let i = 0; i < maxL; i++) lowGrassMesh.setMatrixAt(i, _zeroMat);
    for (let i = 0; i < maxT; i++) tallGrassMesh.setMatrixAt(i, _zeroMat);
    for (let i = 0; i < maxF; i++) flowerMesh.setMatrixAt(i, _zeroMat);
    lowGrassMesh.instanceMatrix.needsUpdate = true;
    tallGrassMesh.instanceMatrix.needsUpdate = true;
    flowerMesh.instanceMatrix.needsUpdate = true;

    const markAttrRange = (attr: THREE.BufferAttribute, startElem: number, elemCount: number) => {
      if (elemCount <= 0) return;
      attr.addUpdateRange(startElem, elemCount);
      attr.needsUpdate = true;
    };

    const populateLowAndFlowerSlot = (cellX: number, cellZ: number, slot: number) => {
      const wx0 = cellX * GRASS_CELL_SIZE;
      const wz0 = cellZ * GRASS_CELL_SIZE;
      const lBase = slot * LOW_GRASS_PER_CELL;
      const fBase = slot * FLOWERS_PER_CELL;
      let lW = 0;
      let fW = 0;

      for (let i = 0; i < LOW_GRASS_PER_CELL; i++) {
        const gx = wx0 + hash2d(cellX * 19.3 + i * 3.1, cellZ * 7.9 + i * 5.7) * GRASS_CELL_SIZE;
        const gz = wz0 + hash2d(cellZ * 13.7 + i * 4.3, cellX * 23.1 + i * 2.9) * GRASS_CELL_SIZE;
        if (!isInsideDawnIsland(gx, gz)) continue;
        const rDist = getDawnPathWorldDistance(gx, gz);
        if (rDist < DAWN_ROAD_HALF_WIDTH + 0.40) continue;

        const mask = getDawnTerrainMask(gx, gz);
        if (mask.goa > 0.30 || mask.gray > 0.32 || mask.riverDist < mask.riverHalfWidth + 3.8) continue;

        const gy = getExactRenderSurfaceHeight(gx, gz);
        if (gy < 3.4) continue;
        getExactRenderSurfaceNormal(gx, gz, _triNormal);
        if (_triNormal.y < 0.76) continue;

        const patchNoise = fbm2d(gx * 0.13, gz * 0.13);
        const clumpNoise = valueNoise2d(gx * 0.40 + 4.3, gz * 0.40 - 2.7);
        const edgeBoost = rDist < DAWN_ROAD_HALF_WIDTH + 3.2 ? 0.28 : 0.0;
        const density = smoothstepJs(0.26, 0.60, patchNoise * 0.72 + clumpNoise * 0.28 + edgeBoost);
        if (hash2d(gx * 1.7, gz * 1.3) > density * 0.98) continue;

        const hScale = 0.72 + hash2d(gx * 2.9, gz * 3.7) * 0.50;
        const wScale = 1.05 + hash2d(gz * 3.1, gx * 1.9) * 0.55;
        _dummyPos.set(gx, gy - 0.025, gz);
        _yawQuat.setFromAxisAngle(_upVec, hash2d(gx, gz) * Math.PI * 2);
        _dummyScale.set(wScale, hScale, wScale);
        _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);
        lowGrassMesh.setMatrixAt(lBase + lW++, _dummyMat);
      }
      for (let i = lW; i < LOW_GRASS_PER_CELL; i++) {
        lowGrassMesh.setMatrixAt(lBase + i, _zeroMat);
      }
      markAttrRange(lowGrassMesh.instanceMatrix, lBase * 16, LOW_GRASS_PER_CELL * 16);

      for (let i = 0; i < FLOWERS_PER_CELL; i++) {
        if (hash2d(cellX * 5.7 + i, cellZ * 11.3 - i) > 0.64) continue;
        const gx = wx0 + hash2d(cellX + i * 9.1, cellZ + i * 2.3) * GRASS_CELL_SIZE;
        const gz = wz0 + hash2d(cellZ + i * 7.7, cellX + i * 6.1) * GRASS_CELL_SIZE;
        if (!isInsideDawnIsland(gx, gz)) continue;
        if (getDawnPathWorldDistance(gx, gz) < DAWN_ROAD_HALF_WIDTH + 0.85) continue;
        const mask = getDawnTerrainMask(gx, gz);
        if (mask.goa > 0.30 || mask.gray > 0.32 || mask.riverDist < mask.riverHalfWidth + 4.5) continue;
        const gy = getExactRenderSurfaceHeight(gx, gz);
        if (gy < 3.8) continue;
        getExactRenderSurfaceNormal(gx, gz, _triNormal);
        if (_triNormal.y < 0.80) continue;

        const fs = 1.05 + hash2d(gx * 4.1, gz * 3.3) * 0.50;
        _dummyPos.set(gx, gy - 0.015, gz);
        _yawQuat.setFromAxisAngle(_upVec, hash2d(gx * 2, gz * 2) * Math.PI * 2);
        _dummyScale.set(fs, fs, fs);
        _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);
        flowerMesh.setMatrixAt(fBase + fW, _dummyMat);
        const colIdx = Math.floor(hash2d(gx * 7, gz * 13) * _flowerPalette.length);
        flowerMesh.setColorAt(fBase + fW, _flowerPalette[colIdx]);
        fW++;
      }
      for (let i = fW; i < FLOWERS_PER_CELL; i++) {
        flowerMesh.setMatrixAt(fBase + i, _zeroMat);
      }
      markAttrRange(flowerMesh.instanceMatrix, fBase * 16, FLOWERS_PER_CELL * 16);
      if (flowerMesh.instanceColor) {
        markAttrRange(flowerMesh.instanceColor, fBase * 3, FLOWERS_PER_CELL * 3);
      }
    };

    const populateTallSlot = (cellX: number, cellZ: number, slot: number) => {
      const wx0 = cellX * GRASS_CELL_SIZE;
      const wz0 = cellZ * GRASS_CELL_SIZE;
      const tBase = slot * TALL_GRASS_PER_CELL;
      let tW = 0;

      for (let i = 0; i < TALL_GRASS_PER_CELL; i++) {
        const gx = wx0 + hash2d(cellX * 11.7 + i * 2.9, cellZ * 5.3 + i * 6.1) * GRASS_CELL_SIZE;
        const gz = wz0 + hash2d(cellZ * 17.1 + i * 4.7, cellX * 9.3 + i * 3.1) * GRASS_CELL_SIZE;
        if (!isInsideDawnIsland(gx, gz)) continue;
        if (Math.hypot(gx - DAWN_SPAWN_X, gz - DAWN_SPAWN_Z) < 6.0) continue;

        const rDist = getDawnPathWorldDistance(gx, gz);
        if (rDist < DAWN_ROAD_HALF_WIDTH + 0.55) continue;
        const mask = getDawnTerrainMask(gx, gz);
        if (mask.goa > 0.25 || mask.gray > 0.30) continue;

        const gy = getExactRenderSurfaceHeight(gx, gz);
        if (gy < 1.2) continue;
        getExactRenderSurfaceNormal(gx, gz, _triNormal);
        if (_triNormal.y < 0.78) continue;

        const nearRoadRim = rDist < DAWN_ROAD_HALF_WIDTH + 4.0;
        const nearRiver = mask.riverDist < mask.riverHalfWidth + 12.0;
        const patch = fbm2d(gx * 0.14 + 3.7, gz * 0.14 - 2.1);
        if (!nearRoadRim && !nearRiver && patch < 0.42) continue;
        if (hash2d(gx * 2.3, gz * 1.9) > (nearRoadRim || nearRiver ? 0.90 : 0.60)) continue;

        const hScale = 0.72 + hash2d(gx * 3.1, gz * 2.3) * 0.58;
        const wScale = 0.9 + hash2d(gz * 2.7, gx * 3.3) * 0.45;
        _dummyPos.set(gx, gy - 0.03, gz);
        _yawQuat.setFromAxisAngle(_upVec, hash2d(gx, gz) * Math.PI * 2);
        _dummyScale.set(wScale, hScale, wScale);
        _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);
        tallGrassMesh.setMatrixAt(tBase + tW++, _dummyMat);
      }
      for (let i = tW; i < TALL_GRASS_PER_CELL; i++) {
        tallGrassMesh.setMatrixAt(tBase + i, _zeroMat);
      }
      markAttrRange(tallGrassMesh.instanceMatrix, tBase * 16, TALL_GRASS_PER_CELL * 16);
    };

    const clearSlot = (mesh: THREE.InstancedMesh, base: number, perCell: number) => {
      for (let i = 0; i < perCell; i++) mesh.setMatrixAt(base + i, _zeroMat);
      markAttrRange(mesh.instanceMatrix, base * 16, perCell * 16);
    };

    const rebuildGrassRings = (px: number, pz: number, force: boolean) => {
      const cx = Math.floor(px / GRASS_CELL_SIZE);
      const cz = Math.floor(pz / GRASS_CELL_SIZE);
      const cellChanged = force || cx !== lastLowCellX || cz !== lastLowCellZ || lowGrassRadius !== lastLowRadius;

      if (cellChanged) {
        lastLowCellX = cx;
        lastLowCellZ = cz;
        lastLowRadius = lowGrassRadius;
        lowGrassMat.uniforms.uFadeOuter.value = lowGrassRadius;
        lowGrassMat.uniforms.uFadeInner.value = Math.max(16, lowGrassRadius - 14);
        tallGrassMat.uniforms.uFadeOuter.value = tallGrassRadius;
        tallGrassMat.uniforms.uFadeInner.value = Math.max(22, tallGrassRadius - 20);

        const cellRad = Math.ceil(tallGrassRadius / GRASS_CELL_SIZE);
        const lowRadSq = (lowGrassRadius + GRASS_CELL_SIZE * 0.7) ** 2;
        const tallRadSq = (tallGrassRadius + GRASS_CELL_SIZE * 0.7) ** 2;

        // Evict out-of-range low+flower slots
        lowSlotByKey.forEach((slot, key) => {
          const comma = key.indexOf(',');
          const kx = Number(key.slice(0, comma));
          const kz = Number(key.slice(comma + 1));
          const dSq = ((kx + 0.5) * GRASS_CELL_SIZE - px) ** 2 + ((kz + 0.5) * GRASS_CELL_SIZE - pz) ** 2;
          if (force || dSq > lowRadSq) {
            clearSlot(lowGrassMesh, slot * LOW_GRASS_PER_CELL, LOW_GRASS_PER_CELL);
            clearSlot(flowerMesh, slot * FLOWERS_PER_CELL, FLOWERS_PER_CELL);
            lowSlotByKey.delete(key);
            lowFreeSlots.push(slot);
          }
        });
        // Evict out-of-range tall slots
        tallSlotByKey.forEach((slot, key) => {
          const comma = key.indexOf(',');
          const kx = Number(key.slice(0, comma));
          const kz = Number(key.slice(comma + 1));
          const dSq = ((kx + 0.5) * GRASS_CELL_SIZE - px) ** 2 + ((kz + 0.5) * GRASS_CELL_SIZE - pz) ** 2;
          if (force || dSq > tallRadSq) {
            clearSlot(tallGrassMesh, slot * TALL_GRASS_PER_CELL, TALL_GRASS_PER_CELL);
            tallSlotByKey.delete(key);
            tallFreeSlots.push(slot);
          }
        });

        if (force) {
          lowDirtyQueue.length = 0;
          tallDirtyQueue.length = 0;
        }

        // Enqueue missing cells in current ring
        for (let dz = -cellRad; dz <= cellRad; dz++) {
          for (let dx = -cellRad; dx <= cellRad; dx++) {
            const cellX = cx + dx;
            const cellZ = cz + dz;
            const wxC = (cellX + 0.5) * GRASS_CELL_SIZE;
            const wzC = (cellZ + 0.5) * GRASS_CELL_SIZE;
            const dSq = (wxC - px) ** 2 + (wzC - pz) ** 2;
            if (dSq > tallRadSq) continue;
            const key = `${cellX},${cellZ}`;
            if (!tallSlotByKey.has(key) && tallFreeSlots.length > 0) {
              const slot = tallFreeSlots.pop()!;
              tallSlotByKey.set(key, slot);
              tallDirtyQueue.push({ cellX, cellZ, slot, key });
            }
            if (dSq <= lowRadSq && !lowSlotByKey.has(key) && lowFreeSlots.length > 0) {
              const slot = lowFreeSlots.pop()!;
              lowSlotByKey.set(key, slot);
              lowDirtyQueue.push({ cellX, cellZ, slot, key });
            }
          }
        }
      }

      // Budget: drain FULL queue only on spawn/reset; max 2 cells/frame while walking!
      const lowBudget = force ? lowDirtyQueue.length : 2;
      for (let b = 0; b < lowBudget && lowDirtyQueue.length > 0; b++) {
        const job = lowDirtyQueue.shift()!;
        if (lowSlotByKey.get(job.key) === job.slot) {
          populateLowAndFlowerSlot(job.cellX, job.cellZ, job.slot);
        }
      }
      const tallBudget = force ? tallDirtyQueue.length : 2;
      for (let b = 0; b < tallBudget && tallDirtyQueue.length > 0; b++) {
        const job = tallDirtyQueue.shift()!;
        if (tallSlotByKey.get(job.key) === job.slot) {
          populateTallSlot(job.cellX, job.cellZ, job.slot);
        }
      }
    };

    // Spatial sector LOD updater with real Frustum Culling per sector (trees/rocks/shrubs)
    let lastLodX = 1e9;
    let lastLodZ = 1e9;
    let lastLodYaw = 1e9;
    const refreshPropLods = (px: number, pz: number, camYawNow: number, force: boolean) => {
      const movedSq = (px - lastLodX) ** 2 + (pz - lastLodZ) ** 2;
      const turned = Math.abs(camYawNow - lastLodYaw) > 0.35;
      if (!force && movedSq < 100 && !turned) return;
      lastLodX = px;
      lastLodZ = pz;
      lastLodYaw = camYawNow;

      camera.updateMatrixWorld();
      _projScreenMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projScreenMat);

      let bt0 = 0, bt1 = 0, bt2 = 0;
      let pt0 = 0, pt1 = 0, pt2 = 0;
      const r0c = [0, 0, 0];
      const r1c = [0, 0, 0];
      let sc = 0;

      const t0Sq = (TREE_LOD0_DIST + LOD_CROSSFADE_BAND) ** 2;
      const t0MinSq = Math.max(0, TREE_LOD0_DIST - LOD_CROSSFADE_BAND) ** 2;
      const t1Sq = (TREE_LOD1_DIST + LOD_CROSSFADE_BAND) ** 2;
      const t1MinSq = Math.max(0, TREE_LOD1_DIST - LOD_CROSSFADE_BAND) ** 2;
      const t2Sq = TREE_LOD2_DIST * TREE_LOD2_DIST;
      const r0Sq = ROCK_LOD0_DIST * ROCK_LOD0_DIST;
      const r1Sq = ROCK_LOD1_DIST * ROCK_LOD1_DIST;
      const shSq = SHRUB_LOD_DIST * SHRUB_LOD_DIST;
      const maxSecSq = (TREE_LOD2_DIST + SECTOR_SIZE) ** 2;

      for (let si = 0; si < sectors.length; si++) {
        const s = sectors[si];
        const secDistSq = (s.cx - px) ** 2 + (s.cz - pz) ** 2;
        if (secDistSq > maxSecSq) continue;
        // Skip sectors completely behind camera frustum (keeps nearby shadow-casting sectors!)
        if (secDistSq > 16000 && !_frustum.intersectsSphere(s.sphere)) continue;

        for (let i = 0; i < s.trees.length; i++) {
          const tr = s.trees[i];
          const dSq = (tr.x - px) ** 2 + (tr.z - pz) ** 2;
          if (dSq > t2Sq) continue;

          _dummyPos.set(tr.x, tr.y, tr.z);
          _yawQuat.setFromAxisAngle(_upVec, tr.rotY);
          _dummyScale.set(tr.scale, tr.scale, tr.scale);
          _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);

          if (tr.kind === 0) {
            if (dSq <= t0Sq && bt0 < MAX_T0) {
              broadT0Trunk.setMatrixAt(bt0, _dummyMat);
              broadT0Canopy.setMatrixAt(bt0, _dummyMat);
              bt0++;
            }
            if (dSq >= t0MinSq && dSq <= t1Sq && bt1 < MAX_T1) {
              broadT1Trunk.setMatrixAt(bt1, _dummyMat);
              broadT1Canopy.setMatrixAt(bt1, _dummyMat);
              bt1++;
            }
            if (dSq >= t1MinSq && bt2 < MAX_T2) {
              broadT2Imp.setMatrixAt(bt2++, _dummyMat);
            }
          } else {
            if (dSq <= t0Sq && pt0 < MAX_T0) {
              pineT0Trunk.setMatrixAt(pt0, _dummyMat);
              pineT0Canopy.setMatrixAt(pt0, _dummyMat);
              pt0++;
            }
            if (dSq >= t0MinSq && dSq <= t1Sq && pt1 < MAX_T1) {
              pineT1Trunk.setMatrixAt(pt1, _dummyMat);
              pineT1Canopy.setMatrixAt(pt1, _dummyMat);
              pt1++;
            }
            if (dSq >= t1MinSq && pt2 < MAX_T2) {
              pineT2Imp.setMatrixAt(pt2++, _dummyMat);
            }
          }
        }

        for (let i = 0; i < s.rocks.length; i++) {
          const rk = s.rocks[i];
          const dSq = (rk.x - px) ** 2 + (rk.z - pz) ** 2;
          if (dSq > r1Sq) continue;
          _dummyPos.set(rk.x, rk.y, rk.z);
          _yawQuat.setFromAxisAngle(_upVec, rk.rotY);
          _dummyScale.set(rk.scale, rk.scale, rk.scale);
          _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);
          const v = rk.variant;
          if (dSq <= r0Sq && r0c[v] < MAX_R0) {
            rockMeshes0[v].setMatrixAt(r0c[v]++, _dummyMat);
          } else if (r1c[v] < MAX_R1) {
            rockMeshes1[v].setMatrixAt(r1c[v]++, _dummyMat);
          }
        }

        for (let i = 0; i < s.shrubs.length && sc < MAX_SHRUBS; i++) {
          const sh = s.shrubs[i];
          if ((sh.x - px) ** 2 + (sh.z - pz) ** 2 > shSq) continue;
          _dummyPos.set(sh.x, sh.y, sh.z);
          _yawQuat.setFromAxisAngle(_upVec, sh.rotY);
          _dummyScale.set(sh.scale, sh.scale, sh.scale);
          _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);
          shrubMesh.setMatrixAt(sc, _dummyMat);
          const palette = sh.dry ? _shrubDryColors : _shrubLushColors;
          shrubMesh.setColorAt(sc, palette[Math.floor(hash2d(sh.x, sh.z) * palette.length)]);
          sc++;
        }
      }

      broadT0Trunk.count = bt0;
      broadT0Canopy.count = bt0;
      broadT0Trunk.instanceMatrix.needsUpdate = true;
      broadT0Canopy.instanceMatrix.needsUpdate = true;
      broadT1Trunk.count = bt1;
      broadT1Canopy.count = bt1;
      broadT1Trunk.instanceMatrix.needsUpdate = true;
      broadT1Canopy.instanceMatrix.needsUpdate = true;
      broadT2Imp.count = bt2;
      broadT2Imp.instanceMatrix.needsUpdate = true;

      pineT0Trunk.count = pt0;
      pineT0Canopy.count = pt0;
      pineT0Trunk.instanceMatrix.needsUpdate = true;
      pineT0Canopy.instanceMatrix.needsUpdate = true;
      pineT1Trunk.count = pt1;
      pineT1Canopy.count = pt1;
      pineT1Trunk.instanceMatrix.needsUpdate = true;
      pineT1Canopy.instanceMatrix.needsUpdate = true;
      pineT2Imp.count = pt2;
      pineT2Imp.instanceMatrix.needsUpdate = true;

      for (let v = 0; v < 3; v++) {
        rockMeshes0[v].count = r0c[v];
        rockMeshes0[v].instanceMatrix.needsUpdate = true;
        rockMeshes1[v].count = r1c[v];
        rockMeshes1[v].instanceMatrix.needsUpdate = true;
      }

      shrubMesh.count = sc;
      shrubMesh.instanceMatrix.needsUpdate = true;
      if (shrubMesh.instanceColor) shrubMesh.instanceColor.needsUpdate = true;
    };

    // 10) ORIGINAL studio mannequin rig brightened to clean anime ivory-white (dark joints intact!)
    const rig = buildUeMannequin({
      bodyColor: 0xf8faff,
      bodyShadeColor: 0xe6edf7,
      jointColor: 0x3a414c,
    });
    const mannequinBodyMats: THREE.MeshStandardMaterial[] = [];
    const seenMannequinMats = new Set<THREE.Material>();
    rig.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const mat = mesh.material;
        const isOpaque = Array.isArray(mat)
          ? mat.every((m) => !m.transparent)
          : !mat.transparent;
        if (isOpaque) {
          const matList = Array.isArray(mat) ? mat : [mat];
          for (let mi = 0; mi < matList.length; mi++) {
            const m = matList[mi];
            m.depthWrite = true;
            if (
              m instanceof THREE.MeshStandardMaterial &&
              !seenMannequinMats.has(m)
            ) {
              seenMannequinMats.add(m);
              // Identify light body/plate materials (exclude dark metallic joints #3a414c)
              const lum = m.color.r * 0.2126 + m.color.g * 0.7152 + m.color.b * 0.0722;
              if (lum > 0.35) {
                m.metalness = 0.0;
                m.roughness = 0.62;
                m.emissive.setHex(0xeaf2ff);
                m.emissiveIntensity = dayNight.mannequinEmissive;
                m.side = THREE.FrontSide;
                mannequinBodyMats.push(m);
              }
            }
          }
          mesh.layers.enable(OCCLUDER_LAYER);
        }
      }
    });
    scene.add(rig.root);

    rig.root.position.set(0, 0, 0);
    rig.root.rotation.set(0, 0, 0);
    rig.root.updateMatrixWorld(true);
    const restBounds = new THREE.Box3().setFromObject(rig.root);
    const soleOffsetY = Number.isFinite(restBounds.min.y) ? -restBounds.min.y : 0;

    const shadowTex = createContactShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(1.12, 1.12);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    scene.add(shadowMesh);
    disposables.push(shadowTex, shadowGeo, shadowMat);

    // Zero-GC reusable pool of 8 supersonic anime Mach cone sonic wave sets (world-anchored)
    // Shared open curved bell LatheGeometry (no caps): y=0 (boot tip) -> y=-1.85 (flared trailing bell)
    const machProfilePts: THREE.Vector2[] = [
      new THREE.Vector2(0.12, 0.0),
      new THREE.Vector2(0.24, -0.09),
      new THREE.Vector2(0.42, -0.26),
      new THREE.Vector2(0.62, -0.49),
      new THREE.Vector2(0.82, -0.78),
      new THREE.Vector2(1.00, -1.12),
      new THREE.Vector2(1.16, -1.48),
      new THREE.Vector2(1.28, -1.85),
    ];
    const machConeGeo = new THREE.LatheGeometry(machProfilePts, 28);
    disposables.push(machConeGeo);

    // Narrower secondary trailing vapor bell
    const trailProfilePts: THREE.Vector2[] = [
      new THREE.Vector2(0.18, 0.0),
      new THREE.Vector2(0.36, -0.18),
      new THREE.Vector2(0.56, -0.46),
      new THREE.Vector2(0.74, -0.82),
      new THREE.Vector2(0.88, -1.18),
    ];
    const trailConeGeo = new THREE.LatheGeometry(trailProfilePts, 24);
    disposables.push(trailConeGeo);

    // Sharp anime shock ring disc perpendicular to thrust axis (0, -1, 0)
    const shockRingGeo = new THREE.RingGeometry(0.08, 1.0, 32);
    shockRingGeo.rotateX(Math.PI / 2);
    disposables.push(shockRingGeo);

    const MACH_CONE_VERT = `
      varying float vHeight;
      varying float vAngle;
      void main() {
        vHeight = clamp(-position.y / 1.85, 0.0, 1.0);
        vAngle = atan(position.z, position.x);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `;
    const TRAIL_CONE_VERT = `
      varying float vHeight;
      varying float vAngle;
      void main() {
        vHeight = clamp(-position.y / 1.18, 0.0, 1.0);
        vAngle = atan(position.z, position.x);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `;
    const MACH_CONE_FRAG = `
      uniform float uProgress;
      uniform float uSeed;
      uniform float uOpacity;
      varying float vHeight;
      varying float vAngle;

      float hash11(float p) {
        p = fract(p * 0.1031);
        p *= p + 33.33;
        p *= p + p;
        return fract(p);
      }
      float streakNoise(float a, float y, float seed) {
        float w1 = sin(a * 11.0 + seed * 6.2831 + y * 2.4) * 0.5 + 0.5;
        float w2 = sin(a * 23.0 - seed * 11.7 + y * 5.0) * 0.5 + 0.5;
        float w3 = sin(a * 7.0 + seed * 3.1 - y * 1.8) * 0.5 + 0.5;
        return w1 * 0.45 + w2 * 0.30 + w3 * 0.25;
      }

      void main() {
        float sFlow = vHeight - uProgress * 0.65;
        float streaks = streakNoise(vAngle, sFlow, uSeed);

        // Irregular tattered trailing edge (evokes compressed vapor, never flat plastic)
        float jaggedEnd = 0.72 + streaks * 0.28;
        float tailFade = 1.0 - smoothstep(jaggedEnd - 0.30, jaggedEnd, vHeight);

        // Crisp pure-white leading collar right at boot sole
        float leadCollar = smoothstep(0.0, 0.05, vHeight) * (1.0 - smoothstep(0.10, 0.30, vHeight));

        // Color gradient: pure white (#FFFFFF) -> ice cyan (#B5ECFF)
        vec3 colWhite = vec3(1.0, 1.0, 1.0);
        vec3 colIce = vec3(0.71, 0.925, 1.0);
        vec3 col = mix(colWhite, colIce, smoothstep(0.08, 0.62, vHeight));
        col += vec3(0.22, 0.25, 0.28) * leadCollar * (1.0 - uProgress * 0.7);

        // Radial speed streaks & noise erosion over progress 0 -> 1
        float density = (0.34 + 0.66 * streaks) * tailFade * (0.45 + 0.55 * (1.0 - vHeight * 0.75));
        float frontClear = smoothstep(0.0, 0.035, vHeight);
        float erodeThresh = uProgress * 1.08 - 0.14;
        float alpha = smoothstep(erodeThresh, erodeThresh + 0.24, density) * frontClear;
        alpha = max(alpha, leadCollar * (1.0 - uProgress) * 0.92);
        alpha *= (1.0 - smoothstep(0.72, 1.0, uProgress)) * uOpacity;

        if (alpha < 0.02) discard;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.96));
      }
    `;
    const SPIKE_RING_VERT = `
      varying vec2 vLocalXZ;
      void main() {
        vLocalXZ = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `;
    const SPIKE_RING_FRAG = `
      uniform float uProgress;
      uniform float uSeed;
      varying vec2 vLocalXZ;

      void main() {
        float r = length(vLocalXZ);
        float ang = atan(vLocalXZ.y, vLocalXZ.x);

        // Sharp One Piece-style radial shock spikes + bright crisp inner collar
        float sA = pow(abs(sin(ang * 9.0 + uSeed * 6.2831)), 6.0);
        float sB = pow(abs(sin(ang * 15.0 - uSeed * 4.31)), 8.0) * 0.72;
        float spikeReach = 0.44 + (sA + sB) * 0.48;

        float innerRadius = mix(0.20, 0.46, uProgress);
        float ringBand = smoothstep(innerRadius - 0.05, innerRadius, r) * (1.0 - smoothstep(innerRadius + 0.04, innerRadius + 0.15, r));
        float spikeRays = smoothstep(innerRadius - 0.02, innerRadius + 0.06, r)
          * (1.0 - smoothstep(spikeReach - 0.06, spikeReach + 0.04, r))
          * smoothstep(0.32, 0.85, sA + sB);

        float mask = max(ringBand, spikeRays * (1.0 - uProgress * 0.55));
        float alpha = mask * (1.0 - smoothstep(0.35, 1.0, uProgress)) * 0.96;
        if (alpha < 0.02) discard;

        vec3 col = mix(vec3(0.71, 0.925, 1.0), vec3(1.0, 1.0, 1.0), clamp(ringBand * 1.1 + spikeRays * 0.55, 0.0, 1.0));
        gl_FragColor = vec4(col, alpha);
      }
    `;

    interface GeppoSonicSlot {
      group: THREE.Group;
      machMesh: THREE.Mesh;
      machMat: THREE.ShaderMaterial;
      spikeMesh: THREE.Mesh;
      spikeMat: THREE.ShaderMaterial;
      trailMesh: THREE.Mesh;
      trailMat: THREE.ShaderMaterial;
      active: boolean;
      age: number;
    }
    const geppoRings: GeppoSonicSlot[] = [];
    for (let i = 0; i < GEPPO_RING_POOL_SIZE; i++) {
      const machMat = new THREE.ShaderMaterial({
        vertexShader: MACH_CONE_VERT,
        fragmentShader: MACH_CONE_FRAG,
        uniforms: {
          uProgress: { value: 0 },
          uSeed: { value: i * 0.173 },
          uOpacity: { value: 0.94 },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
      });
      const trailMat = new THREE.ShaderMaterial({
        vertexShader: TRAIL_CONE_VERT,
        fragmentShader: MACH_CONE_FRAG,
        uniforms: {
          uProgress: { value: 0 },
          uSeed: { value: i * 0.317 + 0.41 },
          uOpacity: { value: 0.72 },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.NormalBlending,
      });
      const spikeMat = new THREE.ShaderMaterial({
        vertexShader: SPIKE_RING_VERT,
        fragmentShader: SPIKE_RING_FRAG,
        uniforms: {
          uProgress: { value: 0 },
          uSeed: { value: i * 0.271 },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });

      const machMesh = new THREE.Mesh(machConeGeo, machMat);
      machMesh.castShadow = false;
      machMesh.receiveShadow = false;
      machMesh.renderOrder = 3;

      const trailMesh = new THREE.Mesh(trailConeGeo, trailMat);
      trailMesh.castShadow = false;
      trailMesh.receiveShadow = false;
      trailMesh.renderOrder = 3;

      const spikeMesh = new THREE.Mesh(shockRingGeo, spikeMat);
      spikeMesh.castShadow = false;
      spikeMesh.receiveShadow = false;
      spikeMesh.renderOrder = 4;
      spikeMesh.position.set(0, -0.012, 0);

      const group = new THREE.Group();
      group.add(machMesh, trailMesh, spikeMesh);
      group.visible = false;
      scene.add(group);

      geppoRings.push({ group, machMesh, machMat, spikeMesh, spikeMat, trailMesh, trailMat, active: false, age: 0 });
      disposables.push(machMat, trailMat, spikeMat);
    }

    let geppoRingCursor = 0;
    let geppoSpawnCount = 0;
    const _ringFootPos = new THREE.Vector3();
    const _coneAxis = new THREE.Vector3(0, -1, 0);
    const _thrustDir = new THREE.Vector3(0, -1, 0);

    const spawnGeppoRing = (
      footObj: THREE.Object3D,
      moveDirX: number,
      moveDirZ: number,
      movingHoriz: boolean,
      speedRatio: number,
    ) => {
      const slot = geppoRings[geppoRingCursor];
      geppoRingCursor = (geppoRingCursor + 1) % GEPPO_RING_POOL_SIZE;
      geppoSpawnCount++;
      const seedBase = (geppoSpawnCount * 0.371) % 1;

      footObj.getWorldPosition(_ringFootPos);
      if (movingHoriz) {
        // Tilt thrust axis backward behind boot opposite velocity like a supersonic jet cone
        const backWeight = 0.56 + 0.34 * speedRatio;
        const downWeight = 1.0 - 0.54 * speedRatio;
        _thrustDir.set(-moveDirX * backWeight, -downWeight, -moveDirZ * backWeight).normalize();
      } else {
        _thrustDir.set(0, -1, 0);
      }
      // Anchor strictly in world space right underneath the boot sole (0.60x offset)
      slot.group.position.set(
        _ringFootPos.x + _thrustDir.x * 0.036,
        _ringFootPos.y + _thrustDir.y * 0.036,
        _ringFootPos.z + _thrustDir.z * 0.036,
      );
      slot.group.quaternion.setFromUnitVectors(_coneAxis, _thrustDir);

      slot.machMat.uniforms.uProgress.value = 0;
      slot.machMat.uniforms.uSeed.value = seedBase;
      slot.machMesh.scale.set(0.27, 0.21, 0.27);
      slot.machMesh.visible = true;

      slot.spikeMat.uniforms.uProgress.value = 0;
      slot.spikeMat.uniforms.uSeed.value = (seedBase + 0.29) % 1;
      slot.spikeMesh.scale.set(0.12, 1, 0.12);
      slot.spikeMesh.visible = true;

      slot.trailMat.uniforms.uProgress.value = 0;
      slot.trailMat.uniforms.uSeed.value = (seedBase + 0.63) % 1;
      slot.trailMesh.position.set(0, -0.20, 0);
      slot.trailMesh.scale.set(0.19, 0.23, 0.19);
      slot.trailMesh.visible = true;

      slot.group.visible = true;
      slot.active = true;
      slot.age = 0;
    };

    const updateGeppoRings = (dtStep: number) => {
      for (let i = 0; i < GEPPO_RING_POOL_SIZE; i++) {
        const slot = geppoRings[i];
        if (!slot.active) continue;
        slot.age += dtStep;

        if (slot.age >= GEPPO_TRAIL_DURATION) {
          slot.active = false;
          slot.group.visible = false;
          slot.machMesh.visible = false;
          slot.spikeMesh.visible = false;
          slot.trailMesh.visible = false;
          continue;
        }

        // 1) Primary Mach vapor cone (0 -> 0.30 s, uniform 0.60x scale)
        const tm = Math.min(1, slot.age / GEPPO_MACH_DURATION);
        if (tm < 1) {
          const em = 1 - Math.pow(1 - tm, 2.6);
          const mw = 0.27 + 0.54 * em;
          const ml = 0.21 + 0.84 * em;
          slot.machMesh.scale.set(mw, ml, mw);
          slot.machMat.uniforms.uProgress.value = tm;
        } else {
          slot.machMesh.visible = false;
        }

        // 2) Sharp anime spike shock ring (0 -> 0.19 s, scale 0.12 -> 1.44)
        const ts = Math.min(1, slot.age / GEPPO_SPIKE_DURATION);
        if (ts < 1) {
          const es = 1 - Math.pow(1 - ts, 3.0);
          const ss = 0.12 + 1.32 * es;
          slot.spikeMesh.scale.set(ss, 1, ss);
          slot.spikeMat.uniforms.uProgress.value = ts;
        } else {
          slot.spikeMesh.visible = false;
        }

        // 3) Secondary trailing pressure cone (0 -> 0.42 s, uniform 0.60x scale & offset)
        const tt = Math.min(1, slot.age / GEPPO_TRAIL_DURATION);
        const et = 1 - Math.pow(1 - tt, 2.0);
        const tw = 0.19 + 0.71 * et;
        const tl = 0.23 + 0.63 * et;
        slot.trailMesh.position.y = -0.20 - 0.51 * et;
        slot.trailMesh.scale.set(tw, tl, tw);
        slot.trailMat.uniforms.uProgress.value = tt;
      }
    };

    // Soft cylindrical collisions ONLY for nearby tree trunks (< 18 u) & large boulders
    const resolveNearbyPropCollisions = (state: GymCharacterState) => {
      if (flightModeRef.current) {
        const gBelow = getExactRenderSurfaceHeight(state.x, state.z);
        if (state.y - gBelow > FLIGHT_COLLISION_SKIP_AGL) return;
      }
      const sx = Math.floor(state.x / SECTOR_SIZE);
      const sz = Math.floor(state.z / SECTOR_SIZE);
      const charR = 0.38;
      const treeCheckSq = TREE_COLLISION_DIST * TREE_COLLISION_DIST;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const sec = sectorMap.get(`${sx + dx},${sz + dz}`);
          if (!sec) continue;
          for (let i = 0; i < sec.trees.length; i++) {
            const tr = sec.trees[i];
            const ddx = state.x - tr.x;
            const ddz = state.z - tr.z;
            const dSq = ddx * ddx + ddz * ddz;
            if (dSq > treeCheckSq || Math.abs(state.y - tr.y) > 4.5) continue;
            const minR = tr.radius + charR;
            if (dSq < minR * minR && dSq > 1e-6) {
              const d = Math.sqrt(dSq);
              const nx = ddx / d;
              const nz = ddz / d;
              state.x = tr.x + nx * minR;
              state.z = tr.z + nz * minR;
              const vn = state.vx * nx + state.vz * nz;
              if (vn < 0) {
                state.vx -= vn * nx;
                state.vz -= vn * nz;
              }
            }
          }
          for (let i = 0; i < sec.rocks.length; i++) {
            const rk = sec.rocks[i];
            const ddx = state.x - rk.x;
            const ddz = state.z - rk.z;
            const minR = rk.radius + charR;
            const dSq = ddx * ddx + ddz * ddz;
            if (dSq < minR * minR && dSq > 1e-6 && state.y < rk.y + rk.scale * 1.15) {
              const d = Math.sqrt(dSq);
              const nx = ddx / d;
              const nz = ddz / d;
              state.x = rk.x + nx * minR;
              state.z = rk.z + nz * minR;
              const vn = state.vx * nx + state.vz * nz;
              if (vn < 0) {
                state.vx -= vn * nx;
                state.vz -= vn * nz;
              }
            }
          }
        }
      }
    };

    // 11) ORIGINAL kinematics state machine, pose buffers & audio
    const profile = loadPlayerProfile();
    const audio = new PrototypeAudio();
    let sim = createInitialGymCharacter();
    const targetPose = createZeroGymPose();
    const pose = createZeroGymPose();
    let deaths = 0;

    const placeAtSpawn = (target: GymCharacterState) => {
      target.maxHp = computeProfileMaxHp(profile);
      target.hp = target.maxHp;
      target.maxStamina = computeProfileMaxStamina(profile);
      target.stamina = target.maxStamina;
      target.x = DAWN_SPAWN_X;
      target.z = DAWN_SPAWN_Z;
      const gY = getFootSupportHeight(DAWN_SPAWN_X, DAWN_SPAWN_Z);
      target.y = gY;
      target.groundY = gY;
      target.stairVisualY = gY;
      target.yaw = INITIAL_YAW;
      target.fallStartY = gY;
    };
    placeAtSpawn(sim);

    let targetCamYaw = INITIAL_CAM_YAW;
    let camYaw = INITIAL_CAM_YAW;
    let targetCamPitch = CAM_PITCH_INITIAL;
    let camPitch = CAM_PITCH_INITIAL;
    let targetCamDist = CAM_DIST_INITIAL;
    let camDist = CAM_DIST_INITIAL;
    let camFov = 52;
    let sprintCamT = 0;
    const camTarget = new THREE.Vector3();
    const camDesired = new THREE.Vector3();
    const camCurrentPos = new THREE.Vector3();
    const camCurrentLook = new THREE.Vector3();
    let camSnapNext = true;

    const computeDesiredCamera = (renderRootY: number) => {
      const cosP = Math.cos(camPitch);
      const sinP = Math.sin(camPitch);
      const sinY = Math.sin(camYaw);
      const cosY = Math.cos(camYaw);
      const lookOffsetY = sim.dead ? 0.35 : 1.15;
      const pivotY = renderRootY + lookOffsetY;

      // Skyward pitch unlock: pull camera gently inward above terrain clearance when looking UP
      // (camPitch < 0) so the ground never freezes the vertical look angle toward the zenith/Sun.
      const skyLookT = smoothStep01((-camPitch - 0.32) / 0.85);
      const idealX = sim.x + sinY * cosP * camDist;
      const idealY = pivotY + sinP * camDist;
      const idealZ = sim.z + cosY * cosP * camDist;
      const idealFloor = getExactRenderSurfaceHeight(idealX, idealZ) + 0.45;

      let effectiveDist = camDist;
      if (idealY < idealFloor && sinP < -0.001) {
        const distToFloor = (idealFloor - pivotY) / sinP;
        effectiveDist = clamp(distToFloor, Math.min(1.25, camDist), camDist);
      }

      // Slight forward step when near-zenith & ground-clamped so the mannequin torso doesn't block the sky
      const forwardBypass = idealY < idealFloor ? skyLookT * 1.15 : 0;
      const cx = sim.x + sinY * cosP * effectiveDist - sinY * forwardBypass;
      const cz = sim.z + cosY * cosP * effectiveDist - cosY * forwardBypass;
      const terrainFloor = getExactRenderSurfaceHeight(cx, cz) + 0.45;
      const cy = Math.max(terrainFloor, pivotY + sinP * effectiveDist);
      camDesired.set(cx, cy, cz);

      // Project look target along the true (camYaw, camPitch) forward ray from camDesired so
      // clamping cy on ground never flattens the skyward tilt angle.
      camTarget.set(
        cx - sinY * cosP * 12.0,
        cy - sinP * 12.0,
        cz - cosY * cosP * 12.0,
      );
    };

    let flightHoverBob = 0;
    let geppoCycle = 0;
    let geppoHorizBlend = 0;
    let geppoTurboBlend = 0;
    let geppoLastMoveDirX = 0;
    let geppoLastMoveDirZ = 0;
    let geppoLastMovingHoriz = false;
    let geppoLastSpeedRatio = 0;
    let geppoLastVertDir = 0;
    let geppoTriggerLeft = false;
    let geppoTriggerRight = false;
    let safeLandingFromFlight = false;
    let safeLandingHpFloor = 0;

    const updateContactShadow = (px: number, py: number, pz: number) => {
      const exactY = getExactRenderSurfaceHeight(px, pz);
      getExactRenderSurfaceNormal(px, pz, _triNormal);
      shadowMesh.position.set(
        px + _triNormal.x * 0.035,
        exactY + _triNormal.y * 0.035,
        pz + _triNormal.z * 0.035,
      );
      shadowMesh.quaternion.setFromUnitVectors(_upVec, _triNormal);
      const heightAbove = Math.max(0, py - exactY);
      if (flightModeRef.current || safeLandingFromFlight) {
        const fadeT = clamp(heightAbove / FLIGHT_SHADOW_FADE_AGL, 0, 1);
        const sScale = 1.0 - fadeT * 0.58;
        const opacity = 0.72 * (1.0 - fadeT);
        shadowMesh.scale.set(sScale, 1, sScale);
        shadowMat.opacity = opacity;
        shadowMesh.visible = opacity > 0.015;
      } else {
        const sScale = clamp(1.0 - heightAbove * 0.14, 0.42, 1.0);
        shadowMesh.scale.set(sScale, 1, sScale);
        shadowMat.opacity = clamp(0.72 * (1.0 - heightAbove * 0.18), 0.14, 0.72);
        shadowMesh.visible = true;
      }
    };

    const _sunCamForward = new THREE.Vector3();
    const _sunProj = new THREE.Vector3();
    const FLARE_OFFSETS = [-0.35, -0.85, -1.35] as const;
    const FLARE_MAX_OPACITY = [0.16, 0.12, 0.09] as const;
    const flareEls = [flare0Ref, flare1Ref, flare2Ref];
    let flareBodyVis = 1.0;

    const syncSunUniforms = () => {
      sunState.dir.set(dayNight.sunDir.x, dayNight.sunDir.y, dayNight.sunDir.z);
      sunState.color.setRGB(dayNight.sunColor.r, dayNight.sunColor.g, dayNight.sunColor.b);
      sunState.intensity = dayNight.sunIntensity;

      sunLight.color.setRGB(dayNight.keyLightColor.r, dayNight.keyLightColor.g, dayNight.keyLightColor.b);
      sunLight.intensity = dayNight.keyLightIntensity;
      hemiLight.color.setRGB(dayNight.hemiSky.r, dayNight.hemiSky.g, dayNight.hemiSky.b);
      hemiLight.groundColor.setRGB(dayNight.hemiGround.r, dayNight.hemiGround.g, dayNight.hemiGround.b);
      hemiLight.intensity = dayNight.hemiIntensity;
      rimLight.color.setRGB(dayNight.rimColor.r, dayNight.rimColor.g, dayNight.rimColor.b);
      rimLight.intensity = dayNight.rimIntensity;
      rimLight.position.set(
        -dayNight.keyLightDir.x * 200,
        130,
        -dayNight.keyLightDir.z * 200,
      );
      // Dynamic shadow bias/normalBias for oblique low-sun angles (MAÑANA / ATARDECER)
      const lowSunShadowT = 1.0 - smoothStep01((dayNight.keyLightDir.y - 0.14) / 0.31);
      sunLight.shadow.bias = -0.00055 - lowSunShadowT * 0.00060;
      sunLight.shadow.normalBias = 0.06 + lowSunShadowT * 0.11;

      renderer.toneMappingExposure = dayNight.exposure;
      if (scene.background instanceof THREE.Color) {
        scene.background.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      }

      const w = weatherRef.current;
      const starAlpha = dayNight.moonFactor * (1.0 - smoothStep01(w.overcastFactor / 0.65));

      // Dynamic sky/water/cloud/terrain uniforms (zero allocations)
      skyMat.uniforms.uSunDir.value.copy(sunState.dir);
      skyMat.uniforms.uSunColor.value.copy(sunState.color);
      skyMat.uniforms.uSunIntensity.value = sunState.intensity;
      skyMat.uniforms.uSkyZenith.value.setRGB(dayNight.skyZenith.r, dayNight.skyZenith.g, dayNight.skyZenith.b);
      skyMat.uniforms.uSkyMid.value.setRGB(dayNight.skyMid.r, dayNight.skyMid.g, dayNight.skyMid.b);
      skyMat.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      skyMat.uniforms.uInscatterCol.value.setRGB(dayNight.inscatterColor.r, dayNight.inscatterColor.g, dayNight.inscatterColor.b);
      skyMat.uniforms.uMoonDir.value.set(dayNight.moonDir.x, dayNight.moonDir.y, dayNight.moonDir.z);
      skyMat.uniforms.uMoonFactor.value = dayNight.moonFactor;
      skyMat.uniforms.uStarAlpha.value = starAlpha;
      skyMat.uniforms.uCloudCoverage.value = w.cloudCoverage;
      skyMat.uniforms.uOvercastFactor.value = w.overcastFactor;
      skyMat.uniforms.uStormDarkness.value = w.stormDarkness;

      clouds.nearMaterial.uniforms.uSunDir.value.copy(sunState.dir);
      clouds.nearMaterial.uniforms.uSunColor.value.copy(sunState.color);
      clouds.nearMaterial.uniforms.uSunIntensity.value = sunState.intensity;
      clouds.nearMaterial.uniforms.uSkyZenith.value.setRGB(dayNight.skyZenith.r, dayNight.skyZenith.g, dayNight.skyZenith.b);
      clouds.nearMaterial.uniforms.uSkyMid.value.setRGB(dayNight.skyMid.r, dayNight.skyMid.g, dayNight.skyMid.b);
      clouds.nearMaterial.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      clouds.nearMaterial.uniforms.uInscatterCol.value.setRGB(dayNight.inscatterColor.r, dayNight.inscatterColor.g, dayNight.inscatterColor.b);
      clouds.nearMaterial.uniforms.uLitCol.value.setRGB(dayNight.cloudLit.r * 1.18, dayNight.cloudLit.g * 1.18, dayNight.cloudLit.b * 1.18);
      clouds.nearMaterial.uniforms.uMidCol.value.setRGB(dayNight.cloudMid.r * 1.06, dayNight.cloudMid.g * 1.06, dayNight.cloudMid.b * 1.06);
      clouds.nearMaterial.uniforms.uShadeCol.value.setRGB(dayNight.cloudShade.r, dayNight.cloudShade.g, dayNight.cloudShade.b);
      clouds.nearMaterial.uniforms.uCloudCoverage.value = w.cloudCoverage;
      clouds.nearMaterial.uniforms.uOvercastFactor.value = w.overcastFactor;
      clouds.nearMaterial.uniforms.uStormDarkness.value = w.stormDarkness;

      clouds.farMaterial.uniforms.uSunDir.value.copy(sunState.dir);
      clouds.farMaterial.uniforms.uSunColor.value.copy(sunState.color);
      clouds.farMaterial.uniforms.uSunIntensity.value = sunState.intensity;
      clouds.farMaterial.uniforms.uSkyZenith.value.setRGB(dayNight.skyZenith.r, dayNight.skyZenith.g, dayNight.skyZenith.b);
      clouds.farMaterial.uniforms.uSkyMid.value.setRGB(dayNight.skyMid.r, dayNight.skyMid.g, dayNight.skyMid.b);
      clouds.farMaterial.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      clouds.farMaterial.uniforms.uInscatterCol.value.setRGB(dayNight.inscatterColor.r, dayNight.inscatterColor.g, dayNight.inscatterColor.b);
      clouds.farMaterial.uniforms.uLitCol.value.setRGB(dayNight.cloudLit.r * 1.18, dayNight.cloudLit.g * 1.18, dayNight.cloudLit.b * 1.18);
      clouds.farMaterial.uniforms.uShadeCol.value.setRGB(dayNight.cloudShade.r, dayNight.cloudShade.g, dayNight.cloudShade.b);
      clouds.farMaterial.uniforms.uCloudCoverage.value = w.cloudCoverage;
      clouds.farMaterial.uniforms.uOvercastFactor.value = w.overcastFactor;
      clouds.farMaterial.uniforms.uStormDarkness.value = w.stormDarkness;

      oceanMat.uniforms.uSunDir.value.copy(sunState.dir);
      oceanMat.uniforms.uSunColor.value.copy(sunState.color);
      oceanMat.uniforms.uSunIntensity.value = sunState.intensity;
      oceanMat.uniforms.uSkyZenith.value.setRGB(dayNight.skyZenith.r, dayNight.skyZenith.g, dayNight.skyZenith.b);
      oceanMat.uniforms.uSkyMid.value.setRGB(dayNight.skyMid.r, dayNight.skyMid.g, dayNight.skyMid.b);
      oceanMat.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      oceanMat.uniforms.uHazeHorizon.value.setRGB(dayNight.hazeHorizon.r, dayNight.hazeHorizon.g, dayNight.hazeHorizon.b);
      oceanMat.uniforms.uInscatterCol.value.setRGB(dayNight.inscatterColor.r, dayNight.inscatterColor.g, dayNight.inscatterColor.b);
      oceanMat.uniforms.uTurquoise.value.setRGB(dayNight.waterTurquoise.r, dayNight.waterTurquoise.g, dayNight.waterTurquoise.b);
      oceanMat.uniforms.uMidBlue.value.setRGB(dayNight.waterMid.r, dayNight.waterMid.g, dayNight.waterMid.b);
      oceanMat.uniforms.uDeepBlue.value.setRGB(dayNight.waterDeep.r, dayNight.waterDeep.g, dayNight.waterDeep.b);

      riverMat.uniforms.uSunDir.value.copy(sunState.dir);
      riverMat.uniforms.uSunColor.value.copy(sunState.color);
      riverMat.uniforms.uSunIntensity.value = sunState.intensity;
      riverMat.uniforms.uSkyZenith.value.setRGB(dayNight.skyZenith.r, dayNight.skyZenith.g, dayNight.skyZenith.b);
      riverMat.uniforms.uSkyMid.value.setRGB(dayNight.skyMid.r, dayNight.skyMid.g, dayNight.skyMid.b);
      riverMat.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      riverMat.uniforms.uHazeHorizon.value.setRGB(dayNight.hazeHorizon.r, dayNight.hazeHorizon.g, dayNight.hazeHorizon.b);
      riverMat.uniforms.uInscatterCol.value.setRGB(dayNight.inscatterColor.r, dayNight.inscatterColor.g, dayNight.inscatterColor.b);
      riverMat.uniforms.uTurquoise.value.setRGB(dayNight.waterTurquoise.r, dayNight.waterTurquoise.g, dayNight.waterTurquoise.b);
      riverMat.uniforms.uMidBlue.value.setRGB(dayNight.waterMid.r, dayNight.waterMid.g, dayNight.waterMid.b);
      riverMat.uniforms.uDeepBlue.value.setRGB(dayNight.waterDeep.r, dayNight.waterDeep.g, dayNight.waterDeep.b);

      terrainMat.uniforms.uSunDir.value.copy(dayNight.keyLightDir);
      terrainMat.uniforms.uSunColor.value.copy(sunState.color);
      terrainMat.uniforms.uSunIntensity.value = Math.max(0.45, sunState.intensity);
      terrainMat.uniforms.uSkyZenith.value.setRGB(dayNight.skyZenith.r, dayNight.skyZenith.g, dayNight.skyZenith.b);
      terrainMat.uniforms.uSkyMid.value.setRGB(dayNight.skyMid.r, dayNight.skyMid.g, dayNight.skyMid.b);
      terrainMat.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      terrainMat.uniforms.uHazeHorizon.value.setRGB(dayNight.hazeHorizon.r, dayNight.hazeHorizon.g, dayNight.hazeHorizon.b);
      terrainMat.uniforms.uInscatterCol.value.setRGB(dayNight.inscatterColor.r, dayNight.inscatterColor.g, dayNight.inscatterColor.b);

      sunOcclMat.uniforms.uSunColor.value.copy(sunState.color);
      godRayMat.uniforms.uSunColor.value.copy(sunState.color);
      godRayMat.uniforms.uOvercastFactor.value = w.overcastFactor;

      // Update mannequin white fill compensation scaled smoothly by cycle luminosity
      for (let i = 0; i < mannequinBodyMats.length; i++) {
        mannequinBodyMats[i].emissiveIntensity = dayNight.mannequinEmissive;
      }

      if (phaseLabelRef.current) {
        phaseLabelRef.current.textContent = dayNight.phaseLabel;
      }
      if (dayNight.phaseIndex !== lastReportedPhase) {
        lastReportedPhase = dayNight.phaseIndex;
        setActiveDayPhase(dayNight.phaseIndex);
      }
    };

    const applyHourImmediate = (hour24: number) => {
      currentDayHour = normalizeHour24(hour24);
      evaluateDayNightCycle(currentDayHour, dayNight);
      syncSunUniforms();
      snapShadowCamera(sim.x, sim.groundY, sim.z);
      syncSkyAndSun(sim.x, sim.z, 0.016, true);
      occlDirty = true;
    };

    dayBridgeRef.current = {
      setPhase: (phaseIdx: number) => {
        const clamped = ((phaseIdx % DAY_PHASES.length) + DAY_PHASES.length) % DAY_PHASES.length;
        dayAutoRef.current = false;
        setDayAuto(false);
        applyHourImmediate(DAY_PHASES[clamped].presetHour);
      },
      stepPhase: (delta: number) => {
        const nextIdx =
          ((dayNight.phaseIndex + delta) % DAY_PHASES.length + DAY_PHASES.length) %
          DAY_PHASES.length;
        dayAutoRef.current = false;
        setDayAuto(false);
        applyHourImmediate(DAY_PHASES[nextIdx].presetHour);
      },
      setAuto: (auto: boolean) => {
        dayAutoRef.current = auto;
        setDayAuto(auto);
      },
    };

    const syncSkyAndSun = (px: number, pz: number, dt: number, forceOcc: boolean) => {
      skyMesh.position.set(px, 0, pz);

      // Lightweight terrain occlusion along sunState.dir (7 samples up to 450 u, every 3 frames, zero raycast)
      sunState.occFrameCounter++;
      if (forceOcc || sunState.occFrameCounter % 3 === 0) {
        let vis = 1.0;
        const cpx = camera.position.x;
        const cpy = camera.position.y;
        const cpz = camera.position.z;
        for (let i = 0; i < SUN_OCC_DISTS.length; i++) {
          const d = SUN_OCC_DISTS[i];
          const sx = cpx + sunState.dir.x * d;
          const sy = cpy + sunState.dir.y * d;
          const sz = cpz + sunState.dir.z * d;
          const h = getExactRenderSurfaceHeight(sx, sz);
          if (h > sy + 0.35) {
            const penumbra = clamp(1.0 - (h - (sy + 0.35)) / 3.0, 0.0, 1.0);
            if (penumbra < vis) vis = penumbra;
            if (vis <= 0.01) {
              vis = 0.0;
              break;
            }
          }
        }
        sunState.targetVisibility = vis;
      }
      sunState.visibility = forceOcc
        ? sunState.targetVisibility
        : damp(sunState.visibility, sunState.targetVisibility, 12, dt);

      // Ultralight 3-sphere ray check on the mannequin (pelvis, torso, head) so lens flares vanish behind body
      const hScale = sim.crouching ? 0.68 : 1.0;
      const bodyBaseY = rig.root.position.y;
      const ox = camera.position.x;
      const oy = camera.position.y;
      const oz = camera.position.z;
      const sdx = sunState.dir.x;
      const sdy = sunState.dir.y;
      const sdz = sunState.dir.z;
      const hitMannequin =
        doesRayHitSphere(ox, oy, oz, sdx, sdy, sdz, sim.x, bodyBaseY + 0.88 * hScale, sim.z, 0.28) ||
        doesRayHitSphere(ox, oy, oz, sdx, sdy, sdz, sim.x, bodyBaseY + 1.24 * hScale, sim.z, 0.32) ||
        doesRayHitSphere(ox, oy, oz, sdx, sdy, sdz, sim.x, bodyBaseY + 1.62 * hScale, sim.z, 0.24);
      const targetBodyVis = hitMannequin ? 0.0 : 1.0;
      flareBodyVis = forceOcc ? targetBodyVis : damp(flareBodyVis, targetBodyVis, 16, dt);

      camera.getWorldDirection(_sunCamForward);
      const lookDot = _sunCamForward.dot(sunState.dir);

      // Project Sun for 3 subtle ref-driven DOM lens flare halos (zero setState)
      let flareAlpha = 0;
      let sunX = 0;
      let sunY = 0;
      const flareVis = sunState.visibility * flareBodyVis;
      if (lookDot > 0.12 && flareVis > 0.04) {
        _sunProj.copy(camera.position).addScaledVector(sunState.dir, 1800).project(camera);
        if (
          _sunProj.z < 1.0 &&
          Math.abs(_sunProj.x) < 1.25 &&
          Math.abs(_sunProj.y) < 1.25
        ) {
          const maxEdge = Math.max(Math.abs(_sunProj.x), Math.abs(_sunProj.y));
          const edgeFade = 1.0 - smoothStep01((maxEdge - 0.55) / 0.65);
          const fwdFade = smoothStep01((lookDot - 0.12) / 0.35);
          flareAlpha = flareVis * edgeFade * fwdFade;
          sunX = (_sunProj.x * 0.5 + 0.5) * container.clientWidth;
          sunY = (-_sunProj.y * 0.5 + 0.5) * container.clientHeight;
        }
      }

      const cx = container.clientWidth * 0.5;
      const cy = container.clientHeight * 0.5;
      const dx = sunX - cx;
      const dy = sunY - cy;
      for (let i = 0; i < 3; i++) {
        const el = flareEls[i].current;
        if (!el) continue;
        const a = flareAlpha * FLARE_MAX_OPACITY[i];
        if (a < 0.004) {
          el.style.opacity = '0';
        } else {
          const fx = cx + dx * FLARE_OFFSETS[i];
          const fy = cy + dy * FLARE_OFFSETS[i];
          el.style.transform = `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0) translate(-50%, -50%)`;
          el.style.opacity = a.toFixed(3);
        }
      }
    };

    let lastFrameCalls = 0;
    let lastFrameTris = 0;
    const renderGodRaysPass = () => {
      camera.updateMatrixWorld();
      camera.getWorldDirection(_sunCamForward);
      const sunFacing = _sunCamForward.dot(sunState.dir);
      const sunElevAlpha = smoothStep01((sunState.dir.y + 0.02) / 0.16);
      const sunVisualAlpha = sunElevAlpha * (sunState.intensity / 1.15);
      const overcast = weatherRef.current.overcastFactor;

      // Strict zero-cost culling: skip occlusion & composite when facing away, night, overcast, or off-screen
      if (sunFacing <= 0.12 || sunVisualAlpha <= 0.04 || overcast >= 0.85) {
        renderer.render(scene, camera);
        lastFrameCalls = renderer.info.render.calls;
        lastFrameTris = renderer.info.render.triangles;
        return;
      }

      _sunProj.copy(camera.position).addScaledVector(sunState.dir, 1000).project(camera);
      const sunU = _sunProj.x * 0.5 + 0.5;
      const sunV = _sunProj.y * 0.5 + 0.5;
      if (
        _sunProj.z >= 1.0 ||
        sunU < -0.20 || sunU > 1.20 ||
        sunV < -0.20 || sunV > 1.20
      ) {
        renderer.render(scene, camera);
        lastFrameCalls = renderer.info.render.calls;
        lastFrameTris = renderer.info.render.triangles;
        return;
      }

      const offScreenDist = Math.max(
        Math.max(0, -sunU),
        Math.max(0, sunU - 1),
        Math.max(0, -sunV),
        Math.max(0, sunV - 1),
      );
      const edgeKeep = 1.0 - smoothStep01((offScreenDist - 0.05) / 0.18);
      if (edgeKeep <= 0.01) {
        renderer.render(scene, camera);
        lastFrameCalls = renderer.info.render.calls;
        lastFrameTris = renderer.info.render.triangles;
        return;
      }

      // Dynamic modulation: stronger & warmer at low sun, cleaner & subtler at high noon
      const lowSunFactor = 1.0 - smoothStep01((sunState.dir.y - 0.08) / 0.64);
      const facingFactor = smoothStep01((sunFacing - 0.12) / 0.65);
      const rayStrength = facingFactor * (0.72 + lowSunFactor * 0.68) * sunVisualAlpha * edgeKeep;
      godRayMat.uniforms.uSunUv.value.set(sunU, sunV);
      godRayMat.uniforms.uRayStrength.value = rayStrength;
      godRayMat.uniforms.uOvercastFactor.value = overcast;

      // Smart mobile throttle: refresh occlTarget 1 of every 2 frames when camera & sun are steady
      const camDirDelta =
        Math.abs(_sunCamForward.x - _prevOcclCamDir.x) +
        Math.abs(_sunCamForward.y - _prevOcclCamDir.y) +
        Math.abs(_sunCamForward.z - _prevOcclCamDir.z);
      const camPosDeltaSq = camera.position.distanceToSquared(_prevOcclCamPos);
      const stateChanged =
        occlDirty ||
        !occlHasValid ||
        dayNight.phaseIndex !== prevOcclPhase ||
        Math.abs(overcast - prevOcclOvercast) > 0.02;
      occlThrottleTick++;
      const needOcclUpdate =
        !isMobile ||
        stateChanged ||
        camDirDelta > 0.008 ||
        camPosDeltaSq > 0.12 ||
        occlThrottleTick % 2 === 0;

      let occlCalls = 0;
      let occlTris = 0;
      if (needOcclUpdate) {
        const sunOcclDist = Math.min(camera.far * 0.72, 1600);
        sunOcclMesh.position.set(
          camera.position.x + sunState.dir.x * sunOcclDist,
          camera.position.y + sunState.dir.y * sunOcclDist,
          camera.position.z + sunState.dir.z * sunOcclDist,
        );
        sunOcclMesh.quaternion.copy(camera.quaternion);
        sunOcclMat.uniforms.uSunVisualAlpha.value = sunVisualAlpha;

        // Save renderer state & disable shadow map re-renders during the capped 0.20x occlusion pass
        const prevShadowAuto = renderer.shadowMap.autoUpdate;
        const prevAutoClear = renderer.autoClear;
        const prevOverride = scene.overrideMaterial;
        const prevLayersMask = camera.layers.mask;
        const prevTarget = renderer.getRenderTarget();
        const prevClearAlpha = renderer.getClearAlpha();
        renderer.getClearColor(_prevClearColor);

        renderer.shadowMap.autoUpdate = false;
        renderer.setRenderTarget(occlTarget);
        renderer.autoClear = true;
        renderer.setClearColor(0x000000, 1);
        renderer.clear(true, true, false);
        renderer.render(sunOcclScene, camera);

        // Paint essential solid occluders on OCCLUDER_LAYER pure black over the bright solar disc
        renderer.autoClear = false;
        scene.overrideMaterial = blackOccluderMat;
        camera.layers.set(OCCLUDER_LAYER);
        renderer.render(scene, camera);
        occlCalls = renderer.info.render.calls + 1;
        occlTris = renderer.info.render.triangles + 2;

        // Restore scene/camera/renderer state cleanly before main frame & additive composite
        camera.layers.mask = prevLayersMask;
        scene.overrideMaterial = prevOverride;
        renderer.setClearColor(_prevClearColor, prevClearAlpha);
        renderer.setRenderTarget(prevTarget);
        renderer.autoClear = prevAutoClear;
        renderer.shadowMap.autoUpdate = prevShadowAuto;

        _prevOcclCamDir.copy(_sunCamForward);
        _prevOcclCamPos.copy(camera.position);
        prevOcclPhase = dayNight.phaseIndex;
        prevOcclOvercast = overcast;
        occlDirty = false;
        occlHasValid = true;
      }

      // Main scene pass first, then additive volumetric ray composite
      renderer.render(scene, camera);
      const mainCalls = renderer.info.render.calls;
      const mainTris = renderer.info.render.triangles;
      const restoreAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(godRayScene, godRayCamera);
      renderer.autoClear = restoreAutoClear;

      lastFrameCalls = mainCalls + occlCalls + 1;
      lastFrameTris = mainTris + occlTris + 2;
    };
    syncSunUniforms();

    // Pre-allocated zero-GC scratch normal & clear-check helper for horizontal flight collision
    const _flightSurfNormal = { x: 0, y: 1, z: 0 };
    const isFlightSpotClear = (
      cx: number,
      cz: number,
      curY: number,
      probeX: number,
      probeZ: number,
    ): boolean => {
      const hCenter = getExactRenderSurfaceHeight(cx, cz);
      const px = cx + probeX * FLIGHT_BODY_RADIUS;
      const pz = cz + probeZ * FLIGHT_BODY_RADIUS;
      const hFront = getExactRenderSurfaceHeight(px, pz);
      const maxH = hCenter > hFront ? hCenter : hFront;
      if (maxH + FLIGHT_MIN_CLEARANCE <= curY) return true;
      // Tiny tolerance only on nearly flat ground (never climbs real slopes/walls)
      getDawnTerrainSmoothNormal(px, pz, _flightSurfNormal);
      return (
        _flightSurfNormal.y > FLIGHT_GENTLE_SLOPE_NY &&
        maxH + FLIGHT_MIN_CLEARANCE - curY <= FLIGHT_GENTLE_STEP_TOL
      );
    };

    evaluateGymPose(sim, targetPose);
    dampGymPose(pose, targetPose, 1, false, true, null, false, false, false, false, true);
    applyUeMannequinPose(rig, pose);
    rig.root.position.set(sim.x, sim.y + soleOffsetY, sim.z);
    rig.root.rotation.y = sim.yaw;
    updateContactShadow(sim.x, sim.y, sim.z);
    snapShadowCamera(sim.x, sim.y, sim.z);
    refreshTerrainChunkLods(sim.x, sim.z, true);
    computeDesiredCamera(sim.y + soleOffsetY);
    camCurrentPos.copy(camDesired);
    camCurrentLook.copy(camTarget);
    camera.position.copy(camCurrentPos);
    camera.lookAt(camCurrentLook);
    refreshPropLods(sim.x, sim.z, camYaw, true);
    rebuildGrassRings(sim.x, sim.z, true);
    syncSkyAndSun(sim.x, sim.z, 0.016, true);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const pressedKeys = new Set<string>();
    let joyX = 0;
    let joyY = 0;
    let sprintToggle = false;
    let jumpBtnHeld = false;
    let jumpQueued = false;
    let crouchQueued = false;
    let lastGaitStep = 0;

    // Adaptive DPR + FPS guard + zero-setState perf monitor (updates every 500 ms via ref.textContent)
    let fpsAccumTime = 0;
    let fpsFrames = 0;
    let lowFpsStreakSec = 0;
    let highFpsStreakSec = 0;
    let perfAccumTime = 0;
    let perfFrames = 0;

    let lastHudKey = '';
    let lastHudEmitMs = 0;
    const emitHud = (force: boolean) => {
      const now = performance.now();
      const kbSprint = pressedKeys.has('ShiftLeft') || pressedKeys.has('ShiftRight');
      const sprintActive =
        (sprintToggle || kbSprint) &&
        (flightModeRef.current || (!sim.staminaExhausted && sim.stamina > 0));
      const hpInt = Math.round(sim.hp);
      const stamBucket = Math.round(sim.stamina / 2) * 2;
      const key = `${sim.state}|${sim.punchMove}|${sim.kickMove}|${sprintActive ? 1 : 0}|${flightModeRef.current ? 1 : 0}|${sim.crouching ? 1 : 0}|${sim.slideTimer > 0 ? 1 : 0}|${sim.dead ? 1 : 0}|${sim.staggerTimer > 0 && sim.landActionLocked ? 1 : 0}|${hpInt}|${stamBucket}|${sim.staminaExhausted ? 1 : 0}|${deaths}`;
      if (!force && key === lastHudKey) return;
      if (!force && now - lastHudEmitMs < 80) return;
      lastHudKey = key;
      lastHudEmitMs = now;
      setHud(buildHudSnapshot(sim, profile, sprintActive, deaths));
    };

    const resetCharacter = () => {
      sim = createInitialGymCharacter();
      placeAtSpawn(sim);
      sprintToggle = false;
      jumpBtnHeld = false;
      jumpQueued = false;
      crouchQueued = false;
      flightHoverBob = 0;
      geppoCycle = 0;
      geppoHorizBlend = 0;
      geppoTurboBlend = 0;
      geppoTriggerLeft = false;
      geppoTriggerRight = false;
      for (let i = 0; i < GEPPO_RING_POOL_SIZE; i++) {
        geppoRings[i].active = false;
        geppoRings[i].group.visible = false;
      }
      safeLandingFromFlight = false;
      flyUpPtrsRef.current.clear();
      flyDownPtrsRef.current.clear();
      targetCamYaw = INITIAL_CAM_YAW;
      camYaw = INITIAL_CAM_YAW;
      targetCamPitch = CAM_PITCH_INITIAL;
      camPitch = CAM_PITCH_INITIAL;
      targetCamDist = CAM_DIST_INITIAL;
      camDist = CAM_DIST_INITIAL;
      camSnapNext = true;
      audio.unlock();
      audio.playUiClick();
      refreshTerrainChunkLods(sim.x, sim.z, true);
      refreshPropLods(sim.x, sim.z, camYaw, true);
      rebuildGrassRings(sim.x, sim.z, true);
      emitHud(true);
    };

    bridgeRef.current = {
      setMove: (x: number, y: number) => {
        joyX = x;
        joyY = y;
      },
      setSprintToggle: (active: boolean) => {
        audio.unlock();
        sprintToggle = active;
        emitHud(true);
      },
      triggerCrouch: () => {
        audio.unlock();
        if (!flightModeRef.current) crouchQueued = true;
      },
      setJumpHeld: (pressed: boolean) => {
        audio.unlock();
        if (flightModeRef.current) {
          jumpBtnHeld = false;
          jumpQueued = false;
          return;
        }
        if (pressed && !jumpBtnHeld) jumpQueued = true;
        jumpBtnHeld = pressed;
      },
      triggerPunch: () => {
        audio.unlock();
        if (!pausedRef.current && !flightModeRef.current && requestGymAttack(sim, 'PUNCH')) {
          audio.playPunchHit();
        }
      },
      triggerKick: () => {
        audio.unlock();
        if (!pausedRef.current && !flightModeRef.current && requestGymAttack(sim, 'KICK')) {
          audio.playDash();
        }
      },
      triggerSpinKick: () => {
        audio.unlock();
        if (!pausedRef.current && !flightModeRef.current && requestSpinKick(sim)) {
          audio.playDash();
        }
      },
      setFlightMode: (enabled: boolean) => {
        audio.unlock();
        audio.playUiClick();
        flyUpPtrsRef.current.clear();
        flyDownPtrsRef.current.clear();
        jumpBtnHeld = false;
        jumpQueued = false;
        crouchQueued = false;
        geppoTriggerLeft = false;
        geppoTriggerRight = false;
        if (enabled) {
          safeLandingFromFlight = false;
          const gBelow = getExactRenderSurfaceHeight(sim.x, sim.z);
          sim.grounded = false;
          sim.vy = 0;
          sim.crouching = false;
          sim.slideTimer = 0;
          sim.staggerTimer = 0;
          sim.hardLandTimer = 0;
          sim.landActionLocked = false;
          sim.fallTracking = false;
          sim.fallStartY = sim.y;
          sim.lastFallDamage = 0;
          sim.dead = false;
          sim.staminaExhausted = false;
          sim.staminaRegenDelay = 0;
          if (sim.y < gBelow + FLIGHT_MIN_CLEARANCE) {
            sim.y = gBelow + FLIGHT_MIN_CLEARANCE;
          }
          sim.groundY = gBelow;
          sim.stairVisualY = sim.y;
        } else {
          const gBelow = getFootSupportHeight(sim.x, sim.z);
          sim.vy = 0;
          sim.fallTracking = false;
          sim.fallStartY = sim.y;
          sim.lastFallDamage = 0;
          sim.fallDamageEvent = 0;
          sim.staggerTimer = 0;
          sim.hardLandTimer = 0;
          sim.landActionLocked = false;
          flightHoverBob = 0;
          if (sim.y <= gBelow + FLIGHT_MIN_CLEARANCE + 0.05) {
            sim.y = gBelow;
            sim.groundY = gBelow;
            sim.stairVisualY = gBelow;
            sim.grounded = true;
            sim.jumpPhase = 'none';
            safeLandingFromFlight = false;
          } else {
            sim.grounded = false;
            sim.jumpPhase = 'airborne';
            safeLandingFromFlight = true;
            safeLandingHpFloor = sim.hp;
          }
        }
        emitHud(true);
      },
      clearFlightInputs: () => {
        pressedKeys.clear();
        flyUpPtrsRef.current.clear();
        flyDownPtrsRef.current.clear();
        joyX = 0;
        joyY = 0;
        jumpBtnHeld = false;
        jumpQueued = false;
        crouchQueued = false;
      },
      resetCharacter,
    };

    const lookPointers = new Map<number, { x: number; y: number; type: string }>();
    let pinchLastDist: number | null = null;
    let exitPinchAccum = 0;
    let exitScrollAccum = 0;

    const triggerExitToGlobe = () => {
      if (exitLockedRef.current || !onExitRef.current) return;
      exitLockedRef.current = true;
      onExitRef.current();
    };

    const computePinchDist = (): number | null => {
      if (lookPointers.size !== 2) return null;
      const vals = Array.from(lookPointers.values());
      return Math.hypot(vals[0].x - vals[1].x, vals[0].y - vals[1].y);
    };

    const dom = renderer.domElement;

    const onCanvasPointerDown = (e: PointerEvent) => {
      audio.unlock();
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      lookPointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      try {
        dom.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic events
      }
      pinchLastDist = lookPointers.size === 2 ? computePinchDist() : null;
      exitPinchAccum = 0;
    };

    const onCanvasPointerMove = (e: PointerEvent) => {
      const prev = lookPointers.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      prev.x = e.clientX;
      prev.y = e.clientY;
      if (pausedRef.current) return;

      if (lookPointers.size === 2 && pinchLastDist !== null) {
        const curDist = computePinchDist();
        if (curDist !== null) {
          const delta = curDist - pinchLastDist;
          pinchLastDist = curDist;
          if (delta > 0) {
            if (targetCamDist < CAM_DIST_MAX - 0.05) {
              targetCamDist = clamp(targetCamDist + delta * 0.04, CAM_DIST_MIN, CAM_DIST_MAX);
              exitPinchAccum = 0;
            } else {
              exitPinchAccum += delta;
              if (exitPinchAccum >= EXIT_PINCH_DELTA) triggerExitToGlobe();
            }
          } else {
            targetCamDist = clamp(targetCamDist + delta * 0.04, CAM_DIST_MIN, CAM_DIST_MAX);
            exitPinchAccum = 0;
          }
        }
        return;
      }

      if (lookPointers.size === 1) {
        const sens = prev.type === 'mouse' ? LOOK_SENS_MOUSE : LOOK_SENS_TOUCH;
        targetCamYaw -= dx * sens;
        targetCamPitch = clamp(targetCamPitch + dy * sens, CAM_PITCH_MIN, CAM_PITCH_MAX);
      }
    };

    const onCanvasPointerUp = (e: PointerEvent) => {
      if (lookPointers.has(e.pointerId)) {
        lookPointers.delete(e.pointerId);
        try {
          dom.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }
      if (lookPointers.size < 2) {
        pinchLastDist = null;
        exitPinchAccum = 0;
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (pausedRef.current) return;
      e.preventDefault();
      if (e.deltaY > 0) {
        if (targetCamDist < CAM_DIST_MAX - 0.05) {
          targetCamDist = clamp(targetCamDist + e.deltaY * 0.012, CAM_DIST_MIN, CAM_DIST_MAX);
          exitScrollAccum = 0;
        } else {
          exitScrollAccum += e.deltaY;
          if (exitScrollAccum >= EXIT_SCROLL_THRESHOLD) triggerExitToGlobe();
        }
      } else if (e.deltaY < 0) {
        targetCamDist = clamp(targetCamDist + e.deltaY * 0.012, CAM_DIST_MIN, CAM_DIST_MAX);
        exitScrollAccum = 0;
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      audio.unlock();
      if (
        e.code === 'ArrowUp' ||
        e.code === 'ArrowDown' ||
        e.code === 'ArrowLeft' ||
        e.code === 'ArrowRight' ||
        e.code === 'Space'
      ) {
        e.preventDefault();
      }
      if (!e.repeat) {
        if (!flightModeRef.current) {
          if (e.code === 'Space') jumpQueued = true;
          if (e.code === 'KeyC' || e.code === 'ControlLeft' || e.code === 'ControlRight') {
            crouchQueued = true;
          }
          if (e.code === 'KeyJ' && !pausedRef.current) {
            if (requestGymAttack(sim, 'PUNCH')) audio.playPunchHit();
          }
          if (e.code === 'KeyK' && !pausedRef.current) {
            if (requestGymAttack(sim, 'KICK')) audio.playDash();
          }
          if (e.code === 'KeyL' && !pausedRef.current) {
            if (requestSpinKick(sim)) audio.playDash();
          }
        }
      }
      pressedKeys.add(e.code);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      pressedKeys.delete(e.code);
    };

    const onBlur = () => {
      pressedKeys.clear();
      lookPointers.clear();
      flyUpPtrsRef.current.clear();
      flyDownPtrsRef.current.clear();
      pinchLastDist = null;
      exitPinchAccum = 0;
      joyX = 0;
      joyY = 0;
      jumpBtnHeld = false;
      jumpQueued = false;
      crouchQueued = false;
    };

    dom.addEventListener('pointerdown', onCanvasPointerDown);
    dom.addEventListener('pointermove', onCanvasPointerMove);
    dom.addEventListener('pointerup', onCanvasPointerUp);
    dom.addEventListener('pointercancel', onCanvasPointerUp);
    dom.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown, { passive: false });
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    const resizeObserver = new ResizeObserver(() => {
      const cw = Math.max(1, container.clientWidth || window.innerWidth);
      const ch = Math.max(1, container.clientHeight || window.innerHeight);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
      renderer.setSize(cw, ch, false);
      resizeGodRayTarget();
    });
    resizeObserver.observe(container);

    const stepInput: GymInput = {
      moveX: 0,
      moveY: 0,
      sprint: false,
      jumpHeld: false,
      jumpJustPressed: false,
      crouchHeld: false,
      crouchJustPressed: false,
      cameraYaw: camYaw,
    };

    let disposed = false;
    let frameId = 0;
    let lastMs = performance.now();
    let simTime = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const rawDt = Math.max((now - lastMs) / 1000, 0.001);
      const dt = Math.min(rawDt, 0.05);
      lastMs = now;

      if (!pausedRef.current) {
        simTime += dt;
        if (dayAutoRef.current) {
          currentDayHour = normalizeHour24(currentDayHour + dt * DEFAULT_DAY_HOURS_PER_SEC);
          evaluateDayNightCycle(currentDayHour, dayNight);
          syncSunUniforms();
        }
        skyMat.uniforms.uTime.value = simTime;
        clouds.nearMaterial.uniforms.uTime.value = simTime;
        clouds.farMaterial.uniforms.uTime.value = simTime;
        terrainMat.uniforms.uTime.value = simTime;
        oceanMat.uniforms.uTime.value = simTime;
        riverMat.uniforms.uTime.value = simTime;
        lowGrassMat.uniforms.uTime.value = simTime;
        tallGrassMat.uniforms.uTime.value = simTime;
        broadCanopyMat0.uniforms.uTime.value = simTime;
        broadCanopyMat1.uniforms.uTime.value = simTime;
        pineCanopyMat0.uniforms.uTime.value = simTime;
        pineCanopyMat1.uniforms.uTime.value = simTime;
        shrubMat.uniforms.uTime.value = simTime;

        if (!isSoftwareGl) {
          fpsAccumTime += rawDt;
          fpsFrames++;
          if (fpsAccumTime >= 0.5) {
            const fps = fpsFrames / fpsAccumTime;
            if (fps < 30) {
              lowFpsStreakSec += fpsAccumTime;
              highFpsStreakSec = 0;
              if (lowFpsStreakSec >= 2.0) {
                if (currentDpr > minDpr + 0.01) {
                  currentDpr = Math.max(minDpr, Math.round((currentDpr - 0.15) * 100) / 100);
                  renderer.setPixelRatio(currentDpr);
                  resizeGodRayTarget();
                } else if (lowGrassRadius > LOW_GRASS_RADIUS_LOW_FPS) {
                  lowGrassRadius = LOW_GRASS_RADIUS_LOW_FPS;
                  tallGrassRadius = TALL_GRASS_RADIUS_LOW_FPS;
                  rebuildGrassRings(sim.x, sim.z, true);
                }
                lowFpsStreakSec = 0;
              }
            } else if (fps > 52) {
              highFpsStreakSec += fpsAccumTime;
              lowFpsStreakSec = 0;
              if (highFpsStreakSec >= 4.0 && currentDpr < maxDpr - 0.01) {
                currentDpr = Math.min(maxDpr, Math.round((currentDpr + 0.12) * 100) / 100);
                renderer.setPixelRatio(currentDpr);
                resizeGodRayTarget();
                highFpsStreakSec = 0;
              }
            } else {
              lowFpsStreakSec = 0;
              highFpsStreakSec = 0;
            }
            fpsAccumTime = 0;
            fpsFrames = 0;
          }
        }

        if (exitScrollAccum > 0) {
          exitScrollAccum = Math.max(0, exitScrollAccum - 220 * dt);
        }

        const kbX =
          (pressedKeys.has('KeyD') || pressedKeys.has('ArrowRight') ? 1 : 0) -
          (pressedKeys.has('KeyA') || pressedKeys.has('ArrowLeft') ? 1 : 0);
        const kbY =
          (pressedKeys.has('KeyW') || pressedKeys.has('ArrowUp') ? 1 : 0) -
          (pressedKeys.has('KeyS') || pressedKeys.has('ArrowDown') ? 1 : 0);
        const kbSprint = pressedKeys.has('ShiftLeft') || pressedKeys.has('ShiftRight');
        const kbJumpHeld = pressedKeys.has('Space');
        const kbCrouchHeld =
          pressedKeys.has('KeyC') ||
          pressedKeys.has('ControlLeft') ||
          pressedKeys.has('ControlRight');

        stepInput.moveX = clamp(joyX + kbX, -1, 1);
        stepInput.moveY = clamp(joyY + kbY, -1, 1);
        stepInput.sprint = sprintToggle || kbSprint;
        stepInput.jumpHeld = jumpBtnHeld || kbJumpHeld;
        stepInput.jumpJustPressed = jumpQueued;
        stepInput.crouchHeld = kbCrouchHeld;
        stepInput.crouchJustPressed = crouchQueued;
        stepInput.cameraYaw = camYaw;
        jumpQueued = false;
        crouchQueued = false;

        let groundBelowY = getExactRenderSurfaceHeight(sim.x, sim.z);

        if (flightModeRef.current) {
          const moveMag = Math.hypot(stepInput.moveX, stepInput.moveY);
          const normScale = moveMag > 1 ? 1 / moveMag : 1;
          const mx = stepInput.moveX * normScale;
          const my = stepInput.moveY * normScale;

          // Strictly XZ horizontal basis from camYaw only (camera pitch NEVER lifts player)
          const fwdX = -Math.sin(camYaw);
          const fwdZ = -Math.cos(camYaw);
          const rightX = Math.cos(camYaw);
          const rightZ = -Math.sin(camYaw);
          const dirX = fwdX * my + rightX * mx;
          const dirZ = fwdZ * my + rightZ * mx;

          const flyTurbo = stepInput.sprint;
          const horizTargetSpeed = flyTurbo ? FLIGHT_TURBO_SPEED : FLIGHT_HORIZ_SPEED;
          sim.vx = dirX * horizTargetSpeed;
          sim.vz = dirZ * horizTargetSpeed;

          const flyUp = kbJumpHeld || flyUpPtrsRef.current.size > 0;
          const flyDown = kbCrouchHeld || flyDownPtrsRef.current.size > 0;
          const vertDir = (flyUp ? 1 : 0) - (flyDown ? 1 : 0);
          sim.vy = 0;

          // 1) Vertical movement exclusively driven by ▲ SUBIR / Space or ▼ BAJAR / C / Ctrl
          //    Floor safety clamp uses CURRENT (sim.x, sim.z) ONLY (never next hillside point).
          const startMinY = groundBelowY + FLIGHT_MIN_CLEARANCE;
          sim.y = Math.min(FLIGHT_MAX_Y, sim.y + vertDir * FLIGHT_VERT_SPEED * dt);
          if (sim.y < startMinY) {
            sim.y = startMinY;
          }

          // 2) Sub-stepped horizontal collision + tangent wall-slide (ZERO automatic elevation)
          const dxTotal = sim.vx * dt;
          const dzTotal = sim.vz * dt;
          const totalDist = Math.hypot(dxTotal, dzTotal);
          if (totalDist > 1e-4) {
            const steps = Math.min(
              FLIGHT_MAX_SUBSTEPS,
              Math.max(1, Math.ceil(totalDist / FLIGHT_SUBSTEP_MAX)),
            );
            const stepDx = dxTotal / steps;
            const stepDz = dzTotal / steps;
            const stepLen = totalDist / steps;
            const uDirX = stepDx / stepLen;
            const uDirZ = stepDz / stepLen;

            for (let s = 0; s < steps; s++) {
              const nx = clamp(sim.x + stepDx, -FLIGHT_BOUND_X, FLIGHT_BOUND_X);
              const nz = clamp(sim.z + stepDz, -FLIGHT_BOUND_Z, FLIGHT_BOUND_Z);
              if (isFlightSpotClear(nx, nz, sim.y, uDirX, uDirZ)) {
                sim.x = nx;
                sim.z = nz;
                continue;
              }

              // Wall slide along outward horizontal tangent of the mountain slope
              let moved = false;
              const probePx = sim.x + uDirX * FLIGHT_BODY_RADIUS;
              const probePz = sim.z + uDirZ * FLIGHT_BODY_RADIUS;
              getDawnTerrainSmoothNormal(probePx, probePz, _flightSurfNormal);
              const nLenXZ = Math.hypot(_flightSurfNormal.x, _flightSurfNormal.z);
              if (nLenXZ > 1e-3) {
                const onx = _flightSurfNormal.x / nLenXZ;
                const onz = _flightSurfNormal.z / nLenXZ;
                const into = stepDx * onx + stepDz * onz;
                if (into < 0) {
                  const sdx = stepDx - onx * into;
                  const sdz = stepDz - onz * into;
                  const sLen = Math.hypot(sdx, sdz);
                  if (sLen > 1e-4) {
                    const sx = clamp(sim.x + sdx, -FLIGHT_BOUND_X, FLIGHT_BOUND_X);
                    const sz = clamp(sim.z + sdz, -FLIGHT_BOUND_Z, FLIGHT_BOUND_Z);
                    if (isFlightSpotClear(sx, sz, sim.y, sdx / sLen, sdz / sLen)) {
                      sim.x = sx;
                      sim.z = sz;
                      moved = true;
                    }
                  }
                }
              }

              // Fallback axis-only checks if tangent slide is blocked (corners / steep ribs)
              if (!moved && Math.abs(stepDx) > 1e-4) {
                const ax = clamp(sim.x + stepDx, -FLIGHT_BOUND_X, FLIGHT_BOUND_X);
                if (isFlightSpotClear(ax, sim.z, sim.y, stepDx > 0 ? 1 : -1, 0)) {
                  sim.x = ax;
                  moved = true;
                }
              }
              if (!moved && Math.abs(stepDz) > 1e-4) {
                const az = clamp(sim.z + stepDz, -FLIGHT_BOUND_Z, FLIGHT_BOUND_Z);
                if (isFlightSpotClear(sim.x, az, sim.y, 0, stepDz > 0 ? 1 : -1)) {
                  sim.z = az;
                  moved = true;
                }
              }
              if (!moved) break;
            }
          }

          resolveNearbyPropCollisions(sim);
          groundBelowY = getExactRenderSurfaceHeight(sim.x, sim.z);
          sim.groundY = groundBelowY;
          sim.stairVisualY = sim.y;
          sim.grounded = false;
          sim.crouching = false;
          sim.slideTimer = 0;
          sim.fallTracking = false;
          sim.fallStartY = sim.y;
          sim.lastFallDamage = 0;
          sim.jumpPhase = 'airborne';
          sim.airSubPhase = vertDir > 0 ? 'rise' : vertDir < 0 ? 'fall' : 'apex';
          sim.state = 'JUMP';

          // Zero stamina drain while flying (keep intact or gently regenerate)
          sim.staminaExhausted = false;
          sim.staminaRegenDelay = 0;
          if (sim.stamina < sim.maxStamina) {
            sim.stamina = Math.min(sim.maxStamina, sim.stamina + 28 * dt);
          }

          const hSpd = Math.hypot(sim.vx, sim.vz);
          sim.horizontalSpeed = hSpd;
          sim.speedNorm = clamp(hSpd / FLIGHT_TURBO_SPEED, 0, 1);

          const movingHoriz = hSpd > 0.5;
          geppoLastMovingHoriz = movingHoriz;
          geppoLastSpeedRatio = sim.speedNorm;
          geppoLastVertDir = vertDir;

          if (movingHoriz) {
            geppoLastMoveDirX = dirX;
            geppoLastMoveDirZ = dirZ;
            const targetYaw = Math.atan2(dirX, dirZ);
            let dYaw = targetYaw - sim.yaw;
            while (dYaw > Math.PI) dYaw -= Math.PI * 2;
            while (dYaw < -Math.PI) dYaw += Math.PI * 2;
            sim.yaw += dYaw * (1 - Math.exp(-10 * dt));
          }

          // Smoothly blend hover <-> forward <-> turbo posture silhouettes
          geppoHorizBlend = damp(geppoHorizBlend, movingHoriz ? 1 : 0, 8.5, dt);
          geppoTurboBlend = damp(
            geppoTurboBlend,
            movingHoriz ? clamp((sim.speedNorm - 0.5) / 0.5, 0, 1) : 0,
            7.5,
            dt,
          );

          // Dynamic Geppo kick cadence (kicks/sec, 0.5 full cycle per alternating foot stomp)
          const kicksPerSec = movingHoriz
            ? GEPPO_KICKS_FWD_MIN + (GEPPO_KICKS_FWD_MAX - GEPPO_KICKS_FWD_MIN) * sim.speedNorm
            : vertDir > 0
              ? GEPPO_KICKS_UP
              : vertDir < 0
                ? GEPPO_KICKS_DOWN
                : GEPPO_KICKS_HOVER;

          const prevCycle = geppoCycle;
          geppoCycle += kicksPerSec * 0.5 * dt;
          // Exact trigger at legPhase === 0.50 (straight-leg impact lock!)
          // Left hits 0.50 when cycle crosses n + 0.5; Right hits 0.50 when cycle crosses n + 1.0
          geppoTriggerLeft = Math.floor(geppoCycle + 0.5) > Math.floor(prevCycle + 0.5);
          geppoTriggerRight = Math.floor(geppoCycle) > Math.floor(prevCycle);

          // Crisp dry upward micro-impulse (+0.16 u hover/up, +0.07 u fwd) right at legPhase === 0.50
          const lpL = geppoCycle - Math.floor(geppoCycle);
          const lpR = lpL + 0.5 - Math.floor(lpL + 0.5);
          const sinceL = lpL >= 0.5 ? lpL - 0.5 : lpL + 0.5;
          const sinceR = lpR >= 0.5 ? lpR - 0.5 : lpR + 0.5;
          const sinceAny = sinceL < sinceR ? sinceL : sinceR;
          const impulseEnv = Math.exp(-sinceAny * 14.0);
          const bobAmp = movingHoriz ? 0.07 : vertDir < 0 ? 0.11 : 0.16;
          flightHoverBob = impulseEnv * bobAmp;
        } else {
          flightHoverBob = 0;
          geppoHorizBlend = 0;
          geppoTurboBlend = 0;
          geppoTriggerLeft = false;
          geppoTriggerRight = false;

          if (safeLandingFromFlight) {
            sim.fallTracking = false;
            sim.fallStartY = sim.y;
          }

          stepGymCharacter(sim, stepInput, dt, [], DAWN_EXTERNAL_TERRAIN);
          resolveNearbyPropCollisions(sim);

          if (safeLandingFromFlight) {
            sim.hp = Math.max(sim.hp, safeLandingHpFloor);
            sim.dead = false;
            sim.fallDeathEvent = false;
            sim.fallDamageEvent = 0;
            sim.lastFallDamage = 0;
            sim.staggerTimer = 0;
            sim.hardLandTimer = 0;
            sim.landActionLocked = false;
            if (sim.grounded) {
              safeLandingFromFlight = false;
            }
          }

          if (sim.grounded) {
            const exactFootY = getFootSupportHeight(sim.x, sim.z);
            sim.y = exactFootY;
            sim.groundY = exactFootY;
            sim.stairVisualY = exactFootY;
          }
          groundBelowY = getExactRenderSurfaceHeight(sim.x, sim.z);

          if (sim.jumpEvent) audio.playJump();
          if (sim.landEvent > 0) audio.playLand(sim.landEvent);
          if (sim.fallDeathEvent) deaths += 1;
          if (sim.grounded && sim.horizontalSpeed > 0.6 && sim.slideTimer <= 0) {
            const stepIdx = Math.floor(sim.gaitPhase / Math.PI);
            if (stepIdx !== lastGaitStep) {
              lastGaitStep = stepIdx;
              audio.playFootstep(sim.speedNorm, stepIdx % 2 === 0 ? 1 : -1);
            }
          }
        }

        // Animation priority: while flying, flightStyle='geppo' completely overrides jump/fall pose
        const isGeppoActive = flightModeRef.current && flightStyleRef.current === 'geppo';
        if (isGeppoActive) {
          evaluateGeppoPose(targetPose, geppoCycle, geppoHorizBlend, geppoTurboBlend, geppoLastVertDir);
        } else {
          evaluateGymPose(sim, targetPose);
        }
        const isCrouchStrafe =
          sim.state === 'CROUCH_WALK' &&
          (sim.crouchDirLabel === 'CROUCH_STRAFE_L' ||
            sim.crouchDirLabel === 'CROUCH_STRAFE_R');
        dampGymPose(
          pose,
          targetPose,
          dt,
          !flightModeRef.current && sim.attackPhase !== 'NONE' && sim.punchTimer > 0,
          sim.punchCombo === 0,
          null,
          !flightModeRef.current &&
            (sim.jumpPhase === 'takeoff' ||
              sim.jumpPhase === 'airborne' ||
              sim.jumpPhase === 'land') &&
            (sim.jumpVariant === 'JUMP_IDLE' || sim.jumpLandingVariant === 'JUMP_IDLE'),
          false,
          isGeppoActive || (!flightModeRef.current && (sim.state === 'SLIDE' || sim.slideTimer > 0)),
          isGeppoActive || (!flightModeRef.current && isCrouchStrafe),
          sim.dead ||
            sim.state === 'FALL_DEATH' ||
            sim.state === 'DEAD' ||
            sim.state === 'LAND_HEAVY_DAMAGE' ||
            sim.state === 'LAND_ABSORB' ||
            camSnapNext,
        );

        const renderRootY = sim.y + soleOffsetY + flightHoverBob;
        applyUeMannequinPose(rig, pose);
        rig.root.position.set(sim.x, renderRootY, sim.z);
        rig.root.rotation.y = sim.yaw;

        // Spawn & animate pooled world-anchored supersonic Mach cones strictly from real boot sole
        if (isGeppoActive && (geppoTriggerLeft || geppoTriggerRight)) {
          rig.root.updateMatrixWorld(true);
          if (geppoTriggerLeft) {
            spawnGeppoRing(
              rig.leftFoot,
              geppoLastMoveDirX,
              geppoLastMoveDirZ,
              geppoLastMovingHoriz,
              geppoLastSpeedRatio,
            );
            geppoTriggerLeft = false;
          }
          if (geppoTriggerRight) {
            spawnGeppoRing(
              rig.rightFoot,
              geppoLastMoveDirX,
              geppoLastMoveDirZ,
              geppoLastMovingHoriz,
              geppoLastSpeedRatio,
            );
            geppoTriggerRight = false;
          }
        }
        updateGeppoRings(dt);

        lowGrassMat.uniforms.uPlayerPos.value.set(sim.x, sim.y, sim.z);
        tallGrassMat.uniforms.uPlayerPos.value.set(sim.x, sim.y, sim.z);

        updateContactShadow(sim.x, sim.y, sim.z);
        // Keep directional shadow frustum anchored to real ground below player while flying!
        snapShadowCamera(sim.x, groundBelowY, sim.z);
        refreshTerrainChunkLods(sim.x, sim.z, false);
        refreshPropLods(sim.x, sim.z, camYaw, false);
        rebuildGrassRings(sim.x, sim.z, false);

        const jogRef = GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed;
        const sprintTarget = sim.grounded
          ? smoothStep01((sim.speedNorm - (jogRef + 0.04)) / (1 - (jogRef + 0.08)))
          : 0;
        sprintCamT = damp(sprintCamT, sprintTarget, 7.5, dt);
        const nextFov = damp(camFov, 52 + sprintCamT * 7.5, 7.5, dt);
        if (Math.abs(nextFov - camFov) > 0.01) {
          camFov = nextFov;
          camera.fov = nextFov;
          camera.updateProjectionMatrix();
        }

        camYaw = damp(camYaw, targetCamYaw, 18, dt);
        camPitch = damp(camPitch, targetCamPitch, 18, dt);
        camDist = damp(camDist, targetCamDist + sprintCamT * 0.68, 10, dt);

        computeDesiredCamera(renderRootY);
        if (camSnapNext) {
          camCurrentPos.copy(camDesired);
          camCurrentLook.copy(camTarget);
          camSnapNext = false;
        } else {
          camCurrentPos.lerp(camDesired, 1 - Math.exp(-16 * dt));
          camCurrentLook.lerp(camTarget, 1 - Math.exp(-16 * dt));
        }
        camera.position.copy(camCurrentPos);
        camera.lookAt(camCurrentLook);
        syncSkyAndSun(sim.x, sim.z, dt, false);

        emitHud(false);
      }

      // Capped 0.20x occlusion pass + main scene render + additive volumetric god-ray composite
      if (pausedRef.current) {
        renderer.render(scene, camera);
        lastFrameCalls = renderer.info.render.calls;
        lastFrameTris = renderer.info.render.triangles;
      } else {
        camera.getWorldDirection(_sunCamForward);
        const canGodRay =
          weatherRef.current.overcastFactor < 0.85 &&
          _sunCamForward.dot(sunState.dir) > 0.12 &&
          smoothStep01((sunState.dir.y + 0.02) / 0.16) * (sunState.intensity / 1.15) > 0.04;
        if (canGodRay) {
          renderGodRaysPass();
        } else {
          renderer.render(scene, camera);
          lastFrameCalls = renderer.info.render.calls;
          lastFrameTris = renderer.info.render.triangles;
        }
      }

      // Zero-setState mini perf monitor updated strictly every 500 ms via ref.textContent
      perfAccumTime += rawDt;
      perfFrames++;
      if (perfAccumTime >= 0.5 && perfRef.current) {
        const avgMs = (perfAccumTime * 1000) / Math.max(1, perfFrames);
        const fps = Math.round(perfFrames / perfAccumTime);
        const calls = lastFrameCalls || renderer.info.render.calls;
        const trisK = ((lastFrameTris || renderer.info.render.triangles) / 1000).toFixed(0);
        perfRef.current.textContent = `${fps} FPS | ${avgMs.toFixed(1)} ms | ${calls} calls | ${trisK}k tris | DPR ${currentDpr.toFixed(2)}`;
        perfAccumTime = 0;
        perfFrames = 0;
      }

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = window.requestAnimationFrame(tick);
      }
    };

    emitHud(true);
    tick();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      resizeObserver.disconnect();

      dom.removeEventListener('pointerdown', onCanvasPointerDown);
      dom.removeEventListener('pointermove', onCanvasPointerMove);
      dom.removeEventListener('pointerup', onCanvasPointerUp);
      dom.removeEventListener('pointercancel', onCanvasPointerUp);
      dom.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);

      flyUpPtrsRef.current.clear();
      flyDownPtrsRef.current.clear();

      bridgeRef.current = {
        setMove: noop,
        setSprintToggle: noop,
        triggerCrouch: noop,
        setJumpHeld: noop,
        triggerPunch: noop,
        triggerKick: noop,
        triggerSpinKick: noop,
        setFlightMode: noop,
        clearFlightInputs: noop,
        resetCharacter: noop,
      };
      dayBridgeRef.current = {
        setPhase: noop,
        stepPhase: noop,
        setAuto: noop,
      };

      rig.dispose();
      audio.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  void getRiverInfo;

  return (
    <div
      data-testid="dawn-island-scene"
      className="relative h-[100dvh] w-[100vw] overflow-hidden bg-[#C8EBFF] select-none touch-none"
      aria-label="Isla Dawn 3D"
    >
      <div ref={mountRef} className="h-full w-full" />

      {/* 3 subtle ref-driven DOM lens flare halos (zero setState inside tick) */}
      <div
        ref={flare0Ref}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-[5] h-[68px] w-[68px] rounded-full opacity-0 will-change-transform"
        style={{
          background:
            'radial-gradient(circle, rgba(255,252,240,0.92) 0%, rgba(255,244,210,0.34) 48%, rgba(255,240,200,0) 74%)',
        }}
      />
      <div
        ref={flare1Ref}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-[5] h-[104px] w-[104px] rounded-full opacity-0 will-change-transform"
        style={{
          background:
            'radial-gradient(circle, rgba(255,222,150,0.12) 0%, rgba(255,214,130,0.48) 54%, rgba(255,200,115,0) 76%)',
        }}
      />
      <div
        ref={flare2Ref}
        aria-hidden="true"
        className="pointer-events-none fixed left-0 top-0 z-[5] h-[56px] w-[56px] rounded-full opacity-0 will-change-transform"
        style={{
          background:
            'radial-gradient(circle, rgba(165,225,255,0.16) 0%, rgba(145,215,255,0.52) 58%, rgba(135,208,255,0) 78%)',
        }}
      />

      <div
        ref={perfRef}
        data-testid="perf-monitor"
        className="pointer-events-none fixed left-3 top-[64px] z-20 rounded-md border border-white/15 bg-slate-950/55 px-2 py-0.5 font-mono text-[10px] leading-tight text-slate-100/90 backdrop-blur-[2px]"
      >
        -- FPS | -- ms | -- calls | -- tris | DPR --
      </div>

      {/* ADMIN flight toggle placed cleanly below the FPS/DPR perf monitor row */}
      <button
        type="button"
        data-testid="btn-flight-toggle"
        aria-pressed={flightMode}
        aria-label={flightMode ? 'Desactivar vuelo admin' : 'Activar vuelo admin'}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={toggleFlightMode}
        className={`fixed right-[max(0.75rem,env(safe-area-inset-right))] top-[calc(max(0.6rem,env(safe-area-inset-top))+5.25rem)] z-30 flex touch-none items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-extrabold tracking-wide shadow-md transition active:scale-95 ${
          flightMode
            ? 'border-2 border-amber-200 bg-sky-400/95 text-slate-950 shadow-sky-400/35'
            : 'border border-white/25 bg-slate-950/70 text-slate-100'
        }`}
      >
        {flightMode ? 'VOLAR: ON' : 'VOLAR'}
      </button>

      {/* Compact day/night cycle capsule right below VOLAR (never overlaps HUD or moves camera) */}
      <div
        onPointerDown={(e) => e.stopPropagation()}
        className="fixed right-[max(0.75rem,env(safe-area-inset-right))] top-[calc(max(0.6rem,env(safe-area-inset-top))+7.45rem)] z-30 flex flex-col items-end gap-1.5"
      >
        <div className="flex h-7 items-center overflow-hidden rounded-full border border-white/25 bg-slate-950/70 text-slate-100 shadow-md backdrop-blur-[2px]">
          <button
            type="button"
            data-testid="btn-day-prev"
            aria-label="Fase anterior del día"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => dayBridgeRef.current.stepPhase(-1)}
            className="flex h-full w-7 touch-none items-center justify-center text-[13px] font-bold transition hover:bg-white/10 active:scale-95 active:bg-white/20"
          >
            ‹
          </button>
          <button
            type="button"
            data-testid="btn-day-phase"
            aria-expanded={dayMenuOpen}
            aria-label="Seleccionar fase del día"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setDayMenuOpen((prev) => !prev)}
            className="flex h-full min-w-[66px] touch-none items-center justify-center border-x border-white/15 px-2 text-[9px] font-extrabold tracking-wide transition hover:bg-white/10 active:bg-white/20"
          >
            <span ref={phaseLabelRef}>DÍA</span>
          </button>
          <button
            type="button"
            data-testid="btn-day-next"
            aria-label="Siguiente fase del día"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => dayBridgeRef.current.stepPhase(1)}
            className="flex h-full w-7 touch-none items-center justify-center text-[13px] font-bold transition hover:bg-white/10 active:scale-95 active:bg-white/20"
          >
            ›
          </button>
        </div>

        {dayMenuOpen && (
          <div
            data-testid="day-phase-menu"
            className="grid w-[166px] grid-cols-2 gap-1 rounded-xl border border-white/20 bg-slate-950/80 p-1.5 shadow-xl backdrop-blur-sm"
          >
            {DAY_PHASES.map((phase, idx) => (
              <button
                key={phase.id}
                type="button"
                data-testid={`btn-day-${phase.id}`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => dayBridgeRef.current.setPhase(idx)}
                className={`flex touch-none flex-col items-center justify-center rounded-lg px-1.5 py-1 text-[9px] font-bold leading-tight transition active:scale-95 ${
                  activeDayPhase === idx
                    ? 'bg-amber-300/95 text-slate-950 shadow'
                    : 'bg-white/10 text-slate-100 hover:bg-white/20'
                }`}
              >
                <span>{phase.shortLabel}</span>
                <span className="text-[8px] font-normal opacity-75">{phase.timeLabel}</span>
              </button>
            ))}
            <button
              type="button"
              data-testid="btn-day-auto"
              aria-pressed={dayAuto}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => dayBridgeRef.current.setAuto(!dayAuto)}
              className={`col-span-2 touch-none rounded-lg px-2 py-1 text-[9px] font-extrabold tracking-wide transition active:scale-95 ${
                dayAuto
                  ? 'bg-sky-400/90 text-slate-950'
                  : 'border border-amber-200/60 bg-slate-900/90 text-amber-200'
              }`}
            >
              {dayAuto ? 'AUTO' : 'FIJO · Reanudar AUTO'}
            </button>
          </div>
        )}
      </div>

      {/* Stacked multi-touch vertical controls shown ONLY while flightMode is active */}
      {flightMode && (
        <div className="fixed bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+10.75rem)] right-[max(0.75rem,env(safe-area-inset-right))] z-30 flex flex-col items-end gap-2">
          <button
            type="button"
            data-testid="btn-fly-up"
            aria-label="Subir en vuelo"
            onPointerDown={(e) => handleFlyVerticalDown('up', e)}
            onPointerUp={(e) => handleFlyVerticalUp('up', e)}
            onPointerCancel={(e) => handleFlyVerticalUp('up', e)}
            onPointerLeave={(e) => handleFlyVerticalUp('up', e)}
            className="flex h-11 min-w-[82px] touch-none items-center justify-center rounded-full border-2 border-sky-200/90 bg-slate-950/75 px-3 text-[11px] font-extrabold tracking-wide text-sky-200 shadow-md transition active:scale-95 active:bg-sky-400/90 active:text-slate-950"
          >
            ▲ SUBIR
          </button>
          <button
            type="button"
            data-testid="btn-fly-down"
            aria-label="Bajar en vuelo"
            onPointerDown={(e) => handleFlyVerticalDown('down', e)}
            onPointerUp={(e) => handleFlyVerticalUp('down', e)}
            onPointerCancel={(e) => handleFlyVerticalUp('down', e)}
            onPointerLeave={(e) => handleFlyVerticalUp('down', e)}
            className="flex h-11 min-w-[82px] touch-none items-center justify-center rounded-full border-2 border-amber-200/90 bg-slate-950/75 px-3 text-[11px] font-extrabold tracking-wide text-amber-200 shadow-md transition active:scale-95 active:bg-amber-400/90 active:text-slate-950"
          >
            ▼ BAJAR
          </button>
        </div>
      )}

      <GymHud
        hud={hud}
        hidePauseButton={true}
        onMove={(x, y) => bridgeRef.current.setMove(x, y)}
        onSprintToggle={(active) => bridgeRef.current.setSprintToggle(active)}
        onCrouch={() => bridgeRef.current.triggerCrouch()}
        onJump={(pressed) => bridgeRef.current.setJumpHeld(pressed)}
        onPunch={() => bridgeRef.current.triggerPunch()}
        onKick={() => bridgeRef.current.triggerKick()}
        onSpinKick={() => bridgeRef.current.triggerSpinKick()}
        onClimb={noop}
        onLedgeClimbUp={noop}
        onLedgeDrop={noop}
        onNpcTalk={noop}
        onNpcDialogClose={noop}
        onQuestOpen={noop}
        onQuestClose={noop}
        onQuestAccept={noop}
        onQuestClaim={noop}
        onNpcBehaviorModeChange={noop}
        onRecruiterOpen={noop}
        onRecruiterClose={noop}
        onStartMarineTrial={noop}
        onCancelMarineTrial={noop}
        onPauseToggle={noop}
        onResume={noop}
        onReset={() => bridgeRef.current.resetCharacter()}
      />
    </div>
  );
};

export default DawnIslandScene;
