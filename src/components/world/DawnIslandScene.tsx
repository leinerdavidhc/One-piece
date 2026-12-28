import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Pass } from 'three/examples/jsm/postprocessing/Pass.js';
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
  DAWN_TERRACE_PLATEAUS,
  DAWN_TERRAIN_SPAN_X,
  DAWN_TERRAIN_SPAN_Z,
  DAWN_TREE_SEED,
  DAWN_ZONE_ANCHORS,
  HERO_LANDMARK_SPOTS,
  createSeededRng,
  generateDawnTreePlacements,
  getDawnGroveDensity,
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
const SHADOW_FRUSTUM_HALF = 85.0;
const SHADOW_NEAR = 1.0;
const SHADOW_FAR = 300.0;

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

const ROCK_LOD0_DIST = 180.0;
const ROCK_LOD1_DIST = 1150.0;
const SHRUB_LOD_DIST = 210.0;

// Ring-buffered lush Windrise meadow layers around player (PC high density, ~0.45x on small touch mobile)
const GRASS_CELL_SIZE = 8.0;
const MID_GRASS_CELL_SIZE = 16.0;
const LOW_GRASS_RADIUS_DEFAULT = 80.0;
const LOW_GRASS_RADIUS_LOW_FPS = 48.0;
const TALL_GRASS_RADIUS_DEFAULT = 224.0;
const TALL_GRASS_RADIUS_LOW_FPS = 136.0;
const LOW_GRASS_PER_CELL_PC = 152; // ~48k-52k active tufts inside 0..80 u!
const LOW_GRASS_PER_CELL_MOBILE = 68; // ~0.45x on touch mobile
const TALL_GRASS_PER_CELL_PC = 32; // ~19k mid/far clumps covering 0..224 u
const TALL_GRASS_PER_CELL_MOBILE = 14; // ~0.44x on touch mobile
const FLOWERS_PER_CELL_PC = 18;
const FLOWERS_PER_CELL_MOBILE = 9;
const MAX_LOW_GRASS_CELLS = 441; // 21x21 toroidal wrap covering +/-80 u
const MAX_TALL_GRASS_CELLS = 841; // 29x29 toroidal wrap covering +/-224 u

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
  uniform vec3 uCycleFogCol;
  uniform vec3 uCycleInscatterCol;
  uniform vec3 uCycleShadowTint;
  uniform vec3 uCycleKeyCol;
  uniform float uCycleLightScale;
  uniform float uCycleMoonFactor;
  uniform float uCycleSunY;

  vec3 applyAnimeColorGrade(vec3 c) {
    // 1) Crisp dynamic S-curve preserving deep shadows & HDR headroom for AgX
    vec3 clamped = clamp(c, 0.0, 3.2);
    vec3 t = clamp(clamped, 0.0, 1.0);
    vec3 sCurve = t * t * (3.0 - 2.0 * t);
    c = mix(clamped, mix(sCurve, clamped, step(1.0, clamped)), 0.30);

    // 2) Phase-reactive split-toning: deeper chromatic turquoise/sapphire shadows, warm/silver sunlit highlights
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec3 coolTint = mix(uCycleShadowTint * 0.68, vec3(0.06, 0.20, 0.46), 0.14);
    vec3 warmTint = mix(vec3(1.000, 0.945, 0.800), max(uCycleKeyCol, vec3(0.45)), 0.55);
    float hiMask = smoothstep(0.32, 0.90, luma);
    float loMask = 1.0 - smoothstep(0.03, 0.36, luma);
    c = mix(c, c * mix(vec3(1.0), warmTint * 1.06, hiMask), 0.24);
    c = mix(c, mix(c, coolTint, mix(0.20, 0.30, uCycleMoonFactor)), loMask * 0.46);

    // 3) Rich saturation boost (~1.22x daytime, ~1.18x luminous sapphire night)
    luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = max(vec3(0.0), mix(vec3(luma), c, mix(1.22, 1.18, uCycleMoonFactor)));
    return c;
  }

  /** Shared atmospheric sky gradient + clean Mie sun halo (used identically by sky dome & water Fresnel). */
  vec3 evalSkyGradient(vec3 dir, vec3 sunDir) {
    vec3 d = normalize(dir);
    vec3 sun = normalize(sunDir);
    float h = clamp(d.y, 0.0, 1.0);

    // Linear approximations of zenith #105CE0 -> mid #3BA2FF -> horizon #CBEFFF
    vec3 horizonCol = vec3(0.597, 0.863, 1.000);
    vec3 midCol = vec3(0.044, 0.361, 1.000);
    vec3 zenithCol = vec3(0.005, 0.107, 0.745);

    vec3 col = mix(horizonCol, midCol, smoothstep(0.0, 0.34, h));
    col = mix(col, zenithCol, smoothstep(0.26, 0.92, h));

    float sunAmt = max(dot(d, sun), 0.0);
    col = mix(col, vec3(0.687, 0.905, 1.000), pow(sunAmt, 6.0) * (1.0 - smoothstep(0.0, 0.45, h)) * 0.24);
    col += vec3(1.000, 0.900, 0.580) * pow(sunAmt, 20.0) * 0.20;
    col += vec3(1.000, 0.960, 0.840) * pow(sunAmt, 84.0) * 0.58;
    return col;
  }

  /** Unified live aerial perspective synced to dayNightCycle (used by trees, trunks, shrubs, rocks, grass & LOD2 impostors). */
  vec3 applyAerialPerspective(vec3 col, vec3 worldPos, vec3 viewDirFromCam, vec3 sunDir) {
    float dist = length(worldPos - cameraPosition);
    float distFactor = smoothstep(${AERIAL_NEAR.toFixed(1)}, ${AERIAL_FAR.toFixed(1)}, dist);
    float heightClear = mix(1.0, 0.52, smoothstep(12.0, 108.0, worldPos.y));
    float hazeAmt = clamp(pow(distFactor, 1.12) * heightClear, 0.0, 0.92);

    float highSunT = smoothstep(0.18, 0.45, uCycleSunY);
    float sunDot = max(dot(normalize(viewDirFromCam), normalize(sunDir)), 0.0);
    float sunAlign = pow(sunDot, mix(5.0, 16.0, highSunT));
    vec3 atmoCol = mix(uCycleFogCol, uCycleInscatterCol, sunAlign * mix(0.46, 0.30, highSunT) * clamp(uCycleLightScale, 0.28, 1.0));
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
    vec3 col = mix(horizonCol, midCol, smoothstep(0.0, 0.34, h));
    col = mix(col, zenithCol, smoothstep(0.26, 0.92, h));

    float sunAmt = max(dot(d, sun), 0.0);
    float highSunT = smoothstep(0.18, 0.45, sun.y);
    float mieExp = mix(4.0, 10.0, highSunT);
    col = mix(col, inscatterCol, pow(sunAmt, mieExp) * (1.0 - smoothstep(0.0, 0.52, h)) * mix(0.46, 0.28, highSunT) * sunAmtScale);
    col += inscatterCol * pow(sunAmt, 16.0) * 0.22 * sunAmtScale;
    col += mix(inscatterCol, vec3(1.0, 0.953, 0.784), 0.55) * pow(sunAmt, 76.0) * 0.56 * sunAmtScale;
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
    float highSunT = smoothstep(0.18, 0.45, sunDir.y);
    float sunAlign = pow(max(dot(normalize(viewDirFromCam), normalize(sunDir)), 0.0), mix(5.0, 14.0, highSunT));
    vec3 atmoCol = mix(hazeHorizon, inscatterCol, sunAlign * mix(0.52, 0.34, highSunT) * sunAmtScale);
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

  // Pure cool slate-grey palette in linear space (ZERO brown/ochre/beige!)
  // Crevices/AO: #263044 -> #3A4558 | Main slabs: #5E6878 -> #768292 (#6E747E / #54647B) | Bevels: #9AA7B8 -> #AEBCCE
  const crevR = srgbByteToLinear01(0x26), crevG = srgbByteToLinear01(0x30), crevB = srgbByteToLinear01(0x44);
  const darkR = srgbByteToLinear01(0x3a), darkG = srgbByteToLinear01(0x45), darkB = srgbByteToLinear01(0x58);
  const slabAR = srgbByteToLinear01(0x5e), slabAG = srgbByteToLinear01(0x68), slabAB = srgbByteToLinear01(0x78);
  const slabBR = srgbByteToLinear01(0x76), slabBG = srgbByteToLinear01(0x82), slabBB = srgbByteToLinear01(0x92);
  const neutR = srgbByteToLinear01(0x6e), neutG = srgbByteToLinear01(0x74), neutB = srgbByteToLinear01(0x7e);
  const coolR = srgbByteToLinear01(0x54), coolG = srgbByteToLinear01(0x64), coolB = srgbByteToLinear01(0x7b);
  const edgeAR = srgbByteToLinear01(0x9a), edgeAG = srgbByteToLinear01(0xa7), edgeAB = srgbByteToLinear01(0xb8);
  const edgeBR = srgbByteToLinear01(0xae), edgeBG = srgbByteToLinear01(0xbc), edgeBB = srgbByteToLinear01(0xce);

  const albedoData = new Uint8Array(size * size * 4);
  const normalData = new Uint8Array(size * size * 4);
  const normalStrength = 5.4;

  for (let y = 0; y < size; y++) {
    const yUp = (y - 1) & mask;
    const yDn = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xLt = (x - 1) & mask;
      const xRt = (x + 1) & mask;
      const idx = y * size + x;
      const h = height[idx];
      const p = patch[idx];

      // Hard crevice AO -> main cool slate slabs -> crisp painted bevel highlights
      const tDark = Math.max(0, Math.min(1, (h - 0.14) / 0.18));
      const tSlab = Math.max(0, Math.min(1, (h - 0.30) / 0.28));
      const tEdge = Math.max(0, Math.min(1, (h - 0.64) / 0.24));
      let r = crevR + (darkR - crevR) * tDark;
      let g = crevG + (darkG - crevG) * tDark;
      let b = crevB + (darkB - crevB) * tDark;

      // Subtle cool-blue vs neutral slab variation (zero brown!)
      const slabVarR = slabAR + (slabBR - slabAR) * tSlab;
      const slabVarG = slabAG + (slabBG - slabAG) * tSlab;
      const slabVarB = slabAB + (slabBB - slabAB) * tSlab;
      const coolMix = Math.max(0, Math.min(1, (p - 0.28) / 0.44));
      const tintR = coolR + (neutR - coolR) * coolMix;
      const tintG = coolG + (neutG - coolG) * coolMix;
      const tintB = coolB + (neutB - coolB) * coolMix;

      const sMix = Math.max(0, Math.min(1, (h - 0.24) / 0.18));
      r = r + ((slabVarR * 0.68 + tintR * 0.32) - r) * sMix;
      g = g + ((slabVarG * 0.68 + tintG * 0.32) - g) * sMix;
      b = b + ((slabVarB * 0.68 + tintB * 0.32) - b) * sMix;

      // Painted crisp slate bevel highlights on ridges
      const hMix = tEdge * (0.55 + 0.45 * Math.max(0, Math.min(1, (h - 0.72) / 0.20)));
      const eR = edgeAR + (edgeBR - edgeAR) * tEdge;
      const eG = edgeAG + (edgeBG - edgeAG) * tEdge;
      const eB = edgeAB + (edgeBB - edgeAB) * tEdge;
      r += (eR - r) * hMix * 0.85;
      g += (eG - g) * hMix * 0.85;
      b += (eB - b) * hMix * 0.85;

      const ao = 0.72 + 0.28 * Math.max(0, Math.min(1, (h - 0.12) / 0.44));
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

/**
 * Shared deterministic meadow macro color helper (identical across terrainMat,
 * lowGrassMat, tallGrassMat, and flowerMat stems so blade bases melt seamlessly into soil!).
 */
const SHARED_MEADOW_GLSL = /* glsl */ `
  vec3 evalMeadowMacroColor(vec2 wp, float fooshaMask) {
    float p1 = sin(wp.x * 0.014 + cos(wp.y * 0.011) * 1.4) * 0.5 + 0.5;
    float p2 = sin(wp.y * 0.023 - wp.x * 0.018 + sin(wp.x * 0.009) * 1.2) * 0.5 + 0.5;
    float p3 = sin((wp.x * 0.8 + wp.y * 0.6) * 0.055) * 0.5 + 0.5;
    float patchMix = p1 * 0.48 + p2 * 0.34 + p3 * 0.18;

    // Linear RGB matching: emerald-turquoise #2B7E52, balanced meadow #52B043, warm lime #84D140
    vec3 emeraldShade = vec3(0.024, 0.212, 0.084);
    vec3 meadowBase   = vec3(0.084, 0.440, 0.053);
    vec3 warmLime     = vec3(0.235, 0.644, 0.048);
    vec3 dryOlive     = vec3(0.320, 0.365, 0.105);

    vec3 col = mix(emeraldShade, meadowBase, smoothstep(0.18, 0.62, patchMix));
    col = mix(col, warmLime, smoothstep(0.48, 0.88, patchMix * 0.72 + p2 * 0.28));
    col = mix(col, mix(meadowBase, warmLime, 0.58), fooshaMask * 0.35);
    float dryPatch = smoothstep(0.76, 0.94, p1 * 0.5 + p3 * 0.5);
    col = mix(col, dryOlive, dryPatch * 0.14);
    return col;
  }
`;

/**
 * 512x512 seamless toroidal painted gouache/anime grass ground texture.
 * Hundreds of short painterly blade/clover brushstrokes in rich balanced greens
 * (#469E45, #5EB947, #39894C, #74C643) with zero neon saturation.
 */
function buildGrassGroundTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#479e46';
  ctx.fillRect(0, 0, size, size);

  const rng = createSeededRng(DAWN_TREE_SEED + 7101);
  const palette = ['#469e45', '#5eb947', '#39894c', '#74c643', '#429448', '#68be45'];

  // Subtle broad gouache wash patches wrapped seamlessly across torus
  for (let i = 0; i < 90; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 24 + rng() * 58;
    const col = palette[Math.floor(rng() * palette.length)];
    ctx.globalAlpha = 0.22 + rng() * 0.18;
    ctx.fillStyle = col;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        if (x + ox * size < -r || x + ox * size > size + r || y + oy * size < -r || y + oy * size > size + r) continue;
        ctx.beginPath();
        ctx.ellipse(x + ox * size, y + oy * size, r, r * (0.65 + rng() * 0.35), rng() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Hundreds of short tapered painterly grass tuft strokes & tiny clover dots
  for (let i = 0; i < 1200; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const blades = 2 + Math.floor(rng() * 3);
    const col = palette[Math.floor(rng() * palette.length)];
    const isLight = col === '#74c643' || col === '#68be45';
    ctx.globalAlpha = isLight ? 0.42 + rng() * 0.26 : 0.48 + rng() * 0.28;
    ctx.strokeStyle = col;
    ctx.lineCap = 'round';
    const baseAng = rng() * Math.PI * 2;
    const len = 7 + rng() * 14;
    const lw = 1.6 + rng() * 2.4;

    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const px = x + ox * size;
        const py = y + oy * size;
        if (px < -24 || px > size + 24 || py < -24 || py > size + 24) continue;
        for (let b = 0; b < blades; b++) {
          const ang = baseAng + (b - blades * 0.5) * 0.48;
          ctx.lineWidth = lw * (1 - b * 0.12);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.quadraticCurveTo(
            px + Math.cos(ang + 0.18) * len * 0.55,
            py + Math.sin(ang + 0.18) * len * 0.55,
            px + Math.cos(ang) * len,
            py + Math.sin(ang) * len,
          );
          ctx.stroke();
        }
      }
    }
  }

  // Subtle clover speckles & crisp dark root pinpoints
  for (let i = 0; i < 420; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 1.4 + rng() * 2.6;
    ctx.globalAlpha = rng() < 0.45 ? 0.22 : 0.30;
    ctx.fillStyle = rng() < 0.45 ? '#28643a' : '#86d24c';
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const px = x + ox * size;
        const py = y + oy * size;
        if (px < -6 || px > size + 6 || py < -6 || py > size + 6) continue;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1.0;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.needsUpdate = true;
  return tex;
}

/**
 * 512x512 seamless toroidal painted anime dirt road texture:
 * warm sandy center patches (#D5BF89), darker trampled soil (#A48C62),
 * fine gravel, dry hairline cracks, and pale pebbles (#B9B2A2).
 */
function buildDirtRoadTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#c4ae7c';
  ctx.fillRect(0, 0, size, size);

  const rng = createSeededRng(DAWN_TREE_SEED + 7102);

  // Soft packed dust & trampled soil blotches
  for (let i = 0; i < 160; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rx = 18 + rng() * 54;
    const ry = 14 + rng() * 38;
    const ang = rng() * Math.PI;
    ctx.globalAlpha = 0.18 + rng() * 0.22;
    ctx.fillStyle = rng() < 0.52 ? '#d5bf89' : rng() < 0.85 ? '#a48c62' : '#dfd0a5';
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const px = x + ox * size;
        const py = y + oy * size;
        if (px < -70 || px > size + 70 || py < -70 || py > size + 70) continue;
        ctx.beginPath();
        ctx.ellipse(px, py, rx, ry, ang, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Subtle dry hairline soil cracks & cart-track brush lines
  ctx.strokeStyle = '#7e6a47';
  ctx.lineCap = 'round';
  for (let i = 0; i < 65; i++) {
    let cx = rng() * size;
    let cy = rng() * size;
    let ang = rng() * Math.PI * 2;
    ctx.globalAlpha = 0.16 + rng() * 0.16;
    ctx.lineWidth = 0.9 + rng() * 1.1;
    const steps = 3 + Math.floor(rng() * 4);
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        let px = cx + ox * size;
        let py = cy + oy * size;
        if (px < -60 || px > size + 60 || py < -60 || py > size + 60) continue;
        ctx.beginPath();
        ctx.moveTo(px, py);
        let a2 = ang;
        for (let s = 0; s < steps; s++) {
          a2 += (rng() - 0.5) * 0.7;
          px += Math.cos(a2) * (7 + rng() * 9);
          py += Math.sin(a2) * (7 + rng() * 9);
          ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
  }

  // Fine gravel & pale scattered pebbles (#B9B2A2)
  for (let i = 0; i < 980; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 1.0 + Math.pow(rng(), 2.2) * 4.8;
    const roll = rng();
    ctx.globalAlpha = roll < 0.35 ? 0.58 : 0.42;
    ctx.fillStyle = roll < 0.35 ? '#b9b2a2' : roll < 0.7 ? '#9c8660' : '#dfd2b2';
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const px = x + ox * size;
        const py = y + oy * size;
        if (px < -8 || px > size + 8 || py < -8 || py > size + 8) continue;
        ctx.beginPath();
        ctx.ellipse(px, py, r * 1.15, r * 0.85, rng() * Math.PI, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = 1.0;

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.needsUpdate = true;
  return tex;
}

/** Soft radial blue-green contact AO disc texture (#173A32) anchoring trees, shrubs & rocks. */
function buildContactAoTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, size * 0.04, size * 0.5, size * 0.5, size * 0.48);
  grad.addColorStop(0.0, 'rgba(23, 58, 50, 0.46)');
  grad.addColorStop(0.45, 'rgba(23, 58, 50, 0.24)');
  grad.addColorStop(0.78, 'rgba(23, 58, 50, 0.07)');
  grad.addColorStop(1.0, 'rgba(23, 58, 50, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createTerrainMaterial(
  sunDir: THREE.Vector3,
  maskTex: THREE.DataTexture,
  auxTex: THREE.DataTexture,
  rockAlbedoTex: THREE.DataTexture,
  rockNormalTex: THREE.DataTexture,
  grassGroundTex: THREE.Texture,
  dirtRoadTex: THREE.Texture,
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
      uGrassGroundMap: { value: grassGroundTex },
      uDirtRoadMap: { value: dirtRoadTex },
      uRockUvScale: { value: 0.055 },
      uSpan: { value: new THREE.Vector2(DAWN_TERRAIN_SPAN_X, DAWN_TERRAIN_SPAN_Z) },
      uRoadHalfWidth: { value: DAWN_ROAD_HALF_WIDTH },
      uRoadFeather: { value: DAWN_ROAD_EDGE_FEATHER },
      uPathSegs: { value: pathSegUniforms },
      uGoaCenter: { value: new THREE.Vector2(DAWN_ZONE_ANCHORS.goaCenter.x, DAWN_ZONE_ANCHORS.goaCenter.z) },
      uMicroRange: { value: new THREE.Vector2(isMobile ? 42.0 : 65.0, isMobile ? 68.0 : 98.0) },
      uRoadNoiseRange: { value: new THREE.Vector2(isMobile ? 70.0 : 120.0, isMobile ? 110.0 : 180.0) },
      uShadowTint: { value: new THREE.Color(0x5a96c8) },
      uOuterShadow: { value: new THREE.Color(0x4d88be) },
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
      uniform sampler2D uGrassGroundMap;
      uniform sampler2D uDirtRoadMap;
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
      ${SHARED_MEADOW_GLSL}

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

        // Tight slope warp preserves razor-sharp stepped cliff rims without diagonal artifacts
        float slopeWarp = (vnoise(wp * 0.068 + vec2(wy * 0.042, -wy * 0.032)) - 0.5) * 0.095;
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

        // 1) Painted Windrise meadow: 2 non-harmonic rotated samples of grassGroundTex + shared evalMeadowMacroColor
        mat2 rot37 = mat2(0.7986, 0.6018, -0.6018, 0.7986);
        vec3 gTexA = pow(max(texture2D(uGrassGroundMap, wp / 9.5).rgb, vec3(0.0)), vec3(2.2));
        vec3 gTexB = pow(max(texture2D(uGrassGroundMap, (rot37 * wp) / 34.0).rgb, vec3(0.0)), vec3(2.2));
        vec3 gTex = mix(gTexA, gTexB, 0.44);
        float gLum = dot(gTex, vec3(0.299, 0.587, 0.114));

        vec3 macroCol = evalMeadowMacroColor(wp, fooshaMask);
        // Preserve painterly brushstroke contrast & subtle warm/cool variation with zero tile repetition
        vec3 strokeTint = mix(vec3(0.76, 0.84, 0.82), vec3(1.18, 1.20, 0.94), clamp((gLum - 0.16) / 0.34, 0.0, 1.0));
        vec3 grassCol = macroCol * strokeTint;
        grassCol = mix(grassCol, gTex * 1.12, 0.24);

        // Giant rolling Windrise meadow wave sweeping the valley
        float windWave = sin(wp.x * 0.032 + wp.y * 0.024 - uTime * 1.15) * 0.5 + 0.5;
        grassCol *= mix(0.94, 1.10, smoothstep(0.32, 0.84, windWave));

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

        // 4) Eroded painted dirt road bitten organically by grass clumps (ZERO brown on slopes n.y < 0.80!)
        float roadDist = getExactRoadDist(wp);
        float texBite = (gTexA.g - 0.36) * 2.6 + (gTexB.g - 0.36) * 1.4;
        float clumpWarp = (sin(wp.x * 0.55 + cos(wp.y * 0.48) * 1.8) * 0.55 + texBite * 0.65) * mix(0.55, 1.0, roadNoiseFade);
        float edgeErode = (fbm2(wp * 0.34 + vec2(3.1, 8.7)) - 0.5) * 1.85;
        float effRoadDist = roadDist + edgeErode + clumpWarp;
        float roadOuter = 1.0 - smoothstep(uRoadHalfWidth - 0.95, uRoadHalfWidth + 0.85, effRoadDist);
        float roadInner = 1.0 - smoothstep(uRoadHalfWidth * 0.18, uRoadHalfWidth * 0.72, effRoadDist);
        // Sparse worn patches hugging road bends (flat only)
        float shoulderPatch =
          (1.0 - smoothstep(uRoadHalfWidth, uRoadHalfWidth + 4.2, roadDist)) *
          smoothstep(0.58, 0.84, fbm2(wp * 0.24 + vec2(9.1, -6.3)) + texBite * 0.12) * 0.52;

        float roadSlopeMask = smoothstep(0.80, 0.89, n.y);
        float roadMask = clamp(max(max(roadOuter, shoulderPatch), dadanMask) * smoothstep(1.2, 2.5, wy) * roadSlopeMask, 0.0, 1.0);

        // Narrow dry-earth / olive-moss shoulder transition (~1.0-1.8 u) along eroded grass edge
        float dryRim =
          (1.0 - smoothstep(uRoadHalfWidth - 0.1, uRoadHalfWidth + 1.65, effRoadDist)) *
          (1.0 - roadMask) *
          smoothstep(1.2, 2.5, wy) *
          roadSlopeMask;
        col = mix(col, mix(vec3(0.30, 0.34, 0.11), uPathEdge * 0.85, 0.34), dryRim * 0.52);

        if (roadMask > 0.01) {
          vec3 dTexA = pow(max(texture2D(uDirtRoadMap, wp / 7.5).rgb, vec3(0.0)), vec3(2.2));
          vec3 dTexB = pow(max(texture2D(uDirtRoadMap, (rot37 * wp) / 26.0).rgb, vec3(0.0)), vec3(2.2));
          vec3 dirtTex = mix(dTexA, dTexB, 0.42);
          // Warm sandy center (#D5BF89) -> darker compacted edges (#A48C62) modulated by painted gravel texture
          vec3 centerTint = vec3(0.672, 0.527, 0.254); // #D5BF89 linear
          vec3 edgeTint = vec3(0.376, 0.266, 0.125);   // #A48C62 linear
          vec3 baseRoad = mix(edgeTint, centerTint, clamp(max(roadInner, dadanMask * 0.80), 0.0, 1.0));
          float dLum = dot(dirtTex, vec3(0.299, 0.587, 0.114));
          vec3 roadCol = mix(baseRoad * clamp(dLum / 0.48, 0.68, 1.32), dirtTex * 1.06, 0.58);
          col = mix(col, roadCol, roadMask);
        }

        // 5) Riverbank light sand (strictly flat near shoreline)
        float riverSand = smoothstep(0.32, 0.56, riverProx + (fbm2(wp * 0.09) - 0.5) * 0.16) * (1.0 - smoothstep(2.6, 5.8, wy));
        if (riverSand > 0.01) {
          vec3 rSand = mix(uSandWet, uSandDry, smoothstep(0.0, 1.1, wy));
          col = mix(col, rSand, riverSand * smoothstep(0.76, 0.88, slopePerturbed));
        }

        // 6) Fast baked seamless triplanar COOL SLATE ROCK (crisp grass lip cutting sharply at normal.y 0.68..0.80!)
        float lipNoise = (fbm2(wp * 0.24 + vec2(wy * 0.08, -wy * 0.06)) - 0.5) * 0.035;
        float lipSlope = slopePerturbed + lipNoise;
        float rockMask = 1.0 - smoothstep(0.68, 0.80, lipSlope);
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

          // Subtle macro slate-block coolness variation (strictly blue-grey, zero brown!)
          float macroSlab = fbm2(wp * 0.045 + vec2(wy * 0.03, -wy * 0.02));
          rockCol *= mix(vec3(0.90, 0.94, 1.02), vec3(1.04, 1.06, 1.08), macroSlab);

          vec3 rockNormal = normalize(n + nPerturb * 0.64);
          float isGoaCliff = goaMask * smoothstep(8.0, 52.0, wy) * (1.0 - smoothstep(52.0, 62.0, wy));
          if (isGoaCliff > 0.01) {
            vec3 goaWallCol = mix(uGoaEdge * 0.80, uGoaStone * 0.92, smoothstep(0.25, 0.75, vnoise(wp * 0.18 + wy * 0.25)));
            rockCol = mix(rockCol, goaWallCol, isGoaCliff * 0.62);
          }

          // Tight dark blue-slate AO shadow band directly underneath the overhanging grass lip (n.y 0.56..0.72)
          float edgeLipProx = smoothstep(0.56, 0.66, lipSlope) * (1.0 - smoothstep(0.68, 0.77, lipSlope));
          lipAo = edgeLipProx * 0.26;
          vec3 lipShadeTint = mix(vec3(1.0), vec3(0.72, 0.78, 0.88), lipAo);
          col = mix(col, rockCol, rockMask) * lipShadeTint;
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
        float litAmount = baseLit * mix(0.16, 1.0, shadowFactor);

        // Deep chromatic shadows from live cycle (~18-32% luminance in shaded zones, zero beige wash!)
        float outerMask = smoothstep(-0.42, -0.14, ndl);
        vec3 deepShadow = mix(uOuterShadow * 0.66, uShadowTint * 0.72, outerMask);
        float sunScale = clamp(uSunIntensity / 1.15, 0.38, 1.38);
        float dayWarmT = smoothstep(0.16, 0.42, uCycleSunY);
        float sunsetT = (1.0 - dayWarmT) * (1.0 - uCycleMoonFactor);
        vec3 sunlitTint = mix(vec3(1.12, 1.05, 0.94), vec3(1.20, 1.16, 0.92), dayWarmT);
        sunlitTint = mix(sunlitTint, vec3(1.24, 0.98, 0.76), sunsetT * 0.65);
        sunlitTint = mix(sunlitTint, vec3(0.84, 1.02, 1.26), uCycleMoonFactor * 0.85);
        vec3 litLight = sunlitTint * mix(vec3(1.0), uCycleKeyCol, 0.52) * sunScale;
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
      uMoonDir: { value: new THREE.Vector3(0.5, 0.6, 0.6).normalize() },
      uMoonFactor: { value: 0.0 },
      uWaterHorizonTint: { value: new THREE.Color(0x90d3ff) },
      uWaterGlintColor: { value: new THREE.Color(0xffffff) },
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
      uniform vec3 uMoonDir;
      uniform float uMoonFactor;
      uniform vec3 uWaterHorizonTint;
      uniform vec3 uWaterGlintColor;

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

        // Deep saturated absorption: clear turquoise shallows -> rich sapphire ocean
        vec3 waterCol = mix(uTurquoise, uMidBlue, smoothstep(0.0, 4.4, depth));
        waterCol = mix(waterCol, uDeepBlue, smoothstep(4.4, 17.5, depth));

        // Dual scrolling Voronoi caustics in shallow water (< 6.0 u & within shader LOD range)
        if (depth < 6.0 && inside > 0.5 && camDist < uCausticMaxDist) {
          vec2 cUv = vWorldPos.xz * 0.18 + sun.xz * 0.12;
          float cA = voronoiCaustic(cUv + vec2(uTime * 0.26, uTime * 0.14));
          float cB = voronoiCaustic(cUv * 1.38 - vec2(uTime * 0.20, -uTime * 0.22));
          float caustic = smoothstep(0.42, 0.78, cA * cB * 1.65) * (1.0 - depth / 6.0) * (1.0 - smoothstep(uCausticMaxDist * 0.65, uCausticMaxDist, camDist));
          waterCol += vec3(0.46, 0.94, 1.0) * caustic * 0.72;
        }

        // Turquoise subsurface scattering glow on sunlit wave crests
        float sss = pow(max(dot(viewDir, sun), 0.0), 3.0) * (0.30 + vCrest * 1.05);
        waterCol += vec3(0.04, 0.80, 0.74) * sss * 0.30;

        // Real Schlick Fresnel reflecting vivid sky gradient without turning water milky
        float cosTheta = max(dot(n, toCam), 0.0);
        float fresnel = 0.03 + 0.97 * pow(1.0 - cosTheta, 4.5);
        float sunScaleO = clamp(uSunIntensity / 1.15, 0.15, 1.0);
        vec3 skyRefl = evalSkyGradientDynamic(reflect(viewDir, n), sun, uSkyHorizon, uSkyMid, uSkyZenith, uInscatterCol, sunScaleO);
        vec3 col = mix(waterCol, skyRefl, clamp(fresnel * 0.82, 0.0, 0.78));

        // Vivid HDR solar reflection path & sparkling glints
        vec3 halfVec = normalize(sun + toCam);
        float ndh = max(dot(n, halfVec), 0.0);
        float broadSpec = pow(ndh, 46.0);
        float sharpSpec = pow(ndh, 240.0);
        float glintNoise = sin(vWorldPos.x * 2.1 + uTime * 3.1) * cos(vWorldPos.z * 2.3 - uTime * 2.7);
        float sparkle = smoothstep(0.11, 0.56, sharpSpec * (2.6 + glintNoise * 1.8));
        float sunEnergy = uSunIntensity / 1.15;
        vec3 sunTint = mix(uWaterGlintColor, uSunColor, 0.35);
        col += sunTint * (broadSpec * 0.98 + sharpSpec * 3.85 + sparkle * 1.85) * sunEnergy;

        // Crisp silver-blue lunar reflection trail & shimmering sparkles at NOCHE / MADRUGADA
        if (uMoonFactor > 0.02) {
          vec3 mDir = normalize(uMoonDir);
          vec3 mHalf = normalize(mDir + toCam);
          float mNdh = max(dot(n, mHalf), 0.0);
          float mBroad = pow(mNdh, 38.0);
          float mSharp = pow(mNdh, 200.0);
          float mSpark = smoothstep(0.10, 0.54, mSharp * (2.8 + glintNoise * 1.9));
          col += uWaterGlintColor * (mBroad * 0.72 + mSharp * 2.65 + mSpark * 1.32) * uMoonFactor;
        }

        // Crisp white crest foam on high Gerstner waves
        float crestNoise = sin(vWorldPos.x * 0.25 + vWorldPos.z * 0.19 - uTime * 1.4) * 0.5 + 0.5;
        float crestFoam = smoothstep(0.58, 0.80, vCrest * (0.68 + crestNoise * 0.65)) * 0.86;

        // Animated sharp coastal surf foam lines
        float shoreNoise =
          sin(vWorldPos.x * 0.032 + vWorldPos.z * 0.018 + uTime * 1.15) * 0.42 +
          cos(vWorldPos.x * 0.058 - vWorldPos.z * 0.044 - uTime * 0.95) * 0.26;
        float fDepth = -terrainY + shoreNoise;
        float innerSurf = (1.0 - smoothstep(-0.18, 1.45, fDepth)) * inside;
        float pulse = fract(fDepth * 0.22 - uTime * 0.20);
        float breakMask = smoothstep(-0.10, 0.50, sin(vWorldPos.x * 0.024 - vWorldPos.z * 0.02 + uTime * 0.5));
        float outerRipple =
          (1.0 - smoothstep(0.0, 0.15, abs(pulse - 0.38))) *
          smoothstep(0.65, 1.7, depth) *
          (1.0 - smoothstep(4.5, 9.0, depth)) *
          breakMask *
          inside;
        float foam = smoothstep(0.28, 0.48, clamp(max(max(innerSurf * 1.0, outerRipple * 0.82), crestFoam), 0.0, 1.0));
        vec3 foamTint = mix(vec3(0.98, 1.0, 1.0), mix(uWaterHorizonTint, vec3(0.88, 0.95, 1.0), 0.55), uMoonFactor * 0.58);
        col = mix(col, foamTint, foam);

        vec3 oceanFog = mix(uHazeHorizon, uWaterHorizonTint, 0.45);
        col = applyAerialPerspectiveDynamic(col, vWorldPos, viewDir, sun, oceanFog, uInscatterCol, sunScaleO);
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
      uMoonDir: { value: new THREE.Vector3(0.5, 0.6, 0.6).normalize() },
      uMoonFactor: { value: 0.0 },
      uWaterHorizonTint: { value: new THREE.Color(0x90d3ff) },
      uWaterGlintColor: { value: new THREE.Color(0xffffff) },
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
      uniform vec3 uMoonDir;
      uniform float uMoonFactor;
      uniform vec3 uWaterHorizonTint;
      uniform vec3 uWaterGlintColor;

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

        // Schlick Fresnel reflecting vivid cobalt sky without milky wash
        float fresnel = 0.03 + 0.97 * pow(1.0 - max(dot(n, toCam), 0.0), 4.5);
        float sunScaleR = clamp(uSunIntensity / 1.15, 0.15, 1.0);
        vec3 col = mix(waterCol, evalSkyGradientDynamic(reflect(viewDir, n), sun, uSkyHorizon, uSkyMid, uSkyZenith, uInscatterCol, sunScaleR), clamp(fresnel * 0.78, 0.0, 0.74));

        // Crisp flow streaks & lively white bank foam
        float f1 = sin(vUv.y * 145.0 - uTime * 2.8 + sin(vUv.x * 8.0) * 1.5);
        float centerMask = 1.0 - smoothstep(0.06, 0.44, abs(vUv.x - 0.5));
        float streak = smoothstep(0.72, 0.88, f1) * centerMask * 0.50;
        float edgeDist = min(vUv.x, 1.0 - vUv.x);
        float bankFoam = smoothstep(0.32, 0.62, (1.0 - smoothstep(0.012, 0.16, edgeDist)) * (0.72 + 0.28 * sin(vUv.y * 95.0 - uTime * 2.1)));
        col = mix(col, vec3(0.98, 1.0, 1.0), clamp(streak + bankFoam * 0.85, 0.0, 0.95));

        // Bright solar reflection path + crisp river sparkles
        vec3 halfVec = normalize(sun + toCam);
        float ndh = max(dot(n, halfVec), 0.0);
        float broadSpec = pow(ndh, 46.0);
        float sharpSpec = pow(ndh, 240.0);
        float rGlint = sin(vWorldPos.x * 3.1 + uTime * 3.8) * cos(vWorldPos.z * 2.9 - uTime * 3.4);
        float sparkle = smoothstep(0.12, 0.58, sharpSpec * (2.5 + rGlint * 1.6));
        float sunEnergy = uSunIntensity / 1.15;
        vec3 sunTint = mix(uWaterGlintColor, uSunColor, 0.35);
        col += sunTint * (broadSpec * 0.88 + sharpSpec * 3.35 + sparkle * 1.55) * sunEnergy;

        // Silver-blue moonlight trail on the river at NOCHE / MADRUGADA
        if (uMoonFactor > 0.02) {
          vec3 mHalf = normalize(normalize(uMoonDir) + toCam);
          float mNdh = max(dot(n, mHalf), 0.0);
          float mBroad = pow(mNdh, 38.0);
          float mSharp = pow(mNdh, 200.0);
          float mSpark = smoothstep(0.11, 0.56, mSharp * (2.6 + rGlint * 1.7));
          col += uWaterGlintColor * (mBroad * 0.64 + mSharp * 2.25 + mSpark * 1.10) * uMoonFactor;
        }

        vec3 riverFog = mix(uHazeHorizon, uWaterHorizonTint, 0.42);
        col = applyAerialPerspectiveDynamic(col, vWorldPos, viewDir, sun, riverFog, uInscatterCol, sunScaleR);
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

function createSkyDomeMaterial(
  sunDir: THREE.Vector3,
  highCloudTex: THREE.DataTexture,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uSunColor: { value: SUN_COLOR.clone() },
      uSunIntensity: { value: SUN_INTENSITY },
      uSkyZenith: { value: new THREE.Color(DAWN_COLORS.skyZenith) },
      uSkyMid: { value: new THREE.Color(DAWN_COLORS.skyMid) },
      uSkyHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uInscatterCol: { value: new THREE.Color(0xffe6b8) },
      uCloudLit: { value: new THREE.Color(0xfffdf5) },
      uCloudMid: { value: new THREE.Color(0xddf1ff) },
      uCloudShade: { value: new THREE.Color(0xa2c1e8) },
      uHighCloudTex: { value: highCloudTex },
      uHighWindOffset: { value: new THREE.Vector2(0, 0) },
      uHighCloudCoverage: { value: 0.48 },
      uCloudMorph: { value: 0.2 },
      uMoonDir: { value: new THREE.Vector3(0.5, 0.6, 0.6).normalize() },
      uMoonFactor: { value: 0.0 },
      uStarAlpha: { value: 0.0 },
      uCloudCoverage: { value: 0.55 },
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
      uniform vec3 uCloudLit;
      uniform vec3 uCloudMid;
      uniform vec3 uCloudShade;
      uniform sampler2D uHighCloudTex;
      uniform vec2 uHighWindOffset;
      uniform float uHighCloudCoverage;
      uniform float uCloudMorph;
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

        // Crisp cobalt-to-crystal atmospheric gradient (horizon 0..0.14, mid 0.14..0.45, zenith > 0.45)
        float h = clamp(d.y, 0.0, 1.0);
        float dayFactor = smoothstep(0.08, 0.38, sun.y) * (1.0 - uMoonFactor * 0.92);
        float clearBoost = dayFactor * (1.0 - clamp(uOvercastFactor * 1.1, 0.0, 1.0));

        vec3 horizonBright = mix(uSkyHorizon, uSkyHorizon * vec3(1.02, 1.04, 1.05), clearBoost * (1.0 - smoothstep(0.0, 0.16, h)));
        vec3 midRich = mix(uSkyMid, uSkyMid * vec3(0.92, 0.98, 1.04), clearBoost * 0.45);
        vec3 zenithDeep = mix(uSkyZenith, uSkyZenith * vec3(0.86, 0.92, 1.06), clearBoost * 0.42);

        vec3 col = mix(horizonBright, midRich, smoothstep(0.0, 0.15, h));
        col = mix(col, zenithDeep, smoothstep(0.15, 0.50, h));
        col = mix(col, zenithDeep * vec3(0.86, 0.92, 1.05), smoothstep(0.48, 0.95, h) * clearBoost * 0.35);

        // Mie horizon scatter: gentler at low sun (AMANECER) so peach->gold->lavender stays rich without cream blowout
        float sunAmtH = max(dot(d, sun), 0.0);
        float highSunSkyT = smoothstep(0.18, 0.45, sun.y);
        float lowSunEase = smoothstep(0.06, 0.24, sun.y);
        float mieBand = pow(sunAmtH, mix(6.5, 13.0, highSunSkyT)) * (1.0 - smoothstep(0.0, 0.36, h)) * clamp(sunEnergy, 0.0, 1.0);
        col = mix(col, uInscatterCol, mieBand * mix(0.24, 0.16, highSunSkyT));

        // Weather palette blend (inert when overcast/storm == 0.0)
        float overcastBlend = clamp(uOvercastFactor * 0.85, 0.0, 1.0);
        if (overcastBlend > 0.005 || uStormDarkness > 0.005) {
          vec3 overcastSky = mix(vec3(0.48, 0.52, 0.59), vec3(0.27, 0.32, 0.40), smoothstep(0.0, 0.85, h));
          vec3 stormSky = mix(vec3(0.18, 0.21, 0.27), vec3(0.09, 0.11, 0.16), smoothstep(0.0, 0.85, h));
          col = mix(col, overcastSky, overcastBlend * 0.74);
          col = mix(col, stormSky, uStormDarkness * 0.82);
        }

        // Multi-layer radiant Sun: HDR core triggers selective bloom; tightened corona on low AMANECER prevents washed half-sky
        float sunVis = smoothstep(-0.04, 0.14, sun.y) * sunEnergy;
        if (sunVis > 0.004) {
          float sunAmt = max(dot(d, sun), 0.0);
          float dawnGlowScale = mix(0.58, 1.0, lowSunEase);
          vec3 core = vec3(1.0, 0.992, 0.94) * smoothstep(0.9986, 0.9995, sunAmt) * mix(2.15, 2.75, lowSunEase);
          vec3 corona = mix(vec3(1.0, 0.915, 0.640), uSunColor, 0.42) * exp(-(1.0 - sunAmt) * mix(340.0, 260.0, lowSunEase)) * 1.18 * dawnGlowScale;
          vec3 mieGold = mix(vec3(1.0, 0.865, 0.540), uInscatterCol, 0.45) * pow(sunAmt, mix(28.0, 22.0, lowSunEase)) * 0.22 * dawnGlowScale;
          vec3 mieCyan = vec3(0.687, 0.905, 1.0) * pow(sunAmt, 8.0) * 0.10 * lowSunEase;
          col += (core + corona + mieGold + mieCyan) * sunVis;
        }

        // Luminous moon disc with lunar maria + focused sapphire-blue halo (no giant blurry smudge)
        float moonBlockMask = 1.0;
        if (uMoonFactor > 0.01) {
          vec3 moon = normalize(uMoonDir);
          float moonAmt = max(dot(d, moon), 0.0);
          float moonDisc = smoothstep(0.9979, 0.99895, moonAmt);
          float moonHaloWide = exp(-(1.0 - moonAmt) * 52.0) * 0.17;
          float moonHaloTight = exp(-(1.0 - moonAmt) * 190.0) * 0.36;
          // Subtle procedural lunar maria (2 trig lobes in tangent space, 0 texture reads)
          vec3 mRight = normalize(cross(vec3(0.0, 1.0, 0.01), moon));
          vec3 mUp = cross(moon, mRight);
          vec2 mUv = vec2(dot(d - moon, mRight), dot(d - moon, mUp)) * 18.0;
          float maria = smoothstep(-0.3, 0.85, sin(mUv.x * 1.8 + 0.6) * cos(mUv.y * 1.6 - 0.3) + 0.35 * sin(mUv.x * 3.9 - mUv.y * 2.7));
          vec3 moonSurface = mix(vec3(0.68, 0.81, 0.97), vec3(0.94, 0.98, 1.0), maria) * 1.28;
          float moonKeep = 1.0 - uOvercastFactor * 0.82;
          col += (moonSurface * moonDisc + mix(uInscatterCol, vec3(0.42, 0.72, 1.0), 0.50) * (moonHaloWide + moonHaloTight)) * uMoonFactor * moonKeep;
          moonBlockMask = 1.0 - smoothstep(0.9958, 0.9986, moonAmt) * uMoonFactor;
        }

        // Magical night sky strictly in NOCHE / MADRUGADA (0 cost during day)
        if (uStarAlpha > 0.01) {
          float skyMask = smoothstep(0.06, 0.25, d.y) * moonBlockMask;
          if (skyMask > 0.01) {
            // 1) Subtle painted Milky Way / stardust diagonal band (pure analytic, 0 texture reads)
            vec3 mwAxis = normalize(vec3(0.56, 0.34, 0.75));
            float mwDist = dot(d, mwAxis);
            float mwBand = exp(-mwDist * mwDist * 26.0);
            float mwWave = sin(d.x * 7.2 + d.z * 5.4) * 0.5 + 0.5;
            float mwRift = sin(d.x * 15.0 - d.z * 11.3 + d.y * 6.5) * 0.5 + 0.5;
            float mwGlow = mwBand * (0.45 + 0.55 * mwWave) * (1.0 - smoothstep(0.55, 0.92, mwRift) * 0.42);
            vec3 mwCol = mix(vec3(0.18, 0.34, 0.72), vec3(0.44, 0.58, 0.96), mwWave);
            mwCol = mix(mwCol, vec3(0.62, 0.56, 0.92), smoothstep(0.55, 0.95, mwRift) * 0.32);
            col += mwCol * mwGlow * skyMask * uStarAlpha * 0.26;

            // 2) Dual-layer twinkling stars (dense crisp pinpoints + sparse radiant hero stars)
            vec2 starUvA = (d.xz / max(d.y + 0.24, 0.24)) * 78.0;
            vec2 cellA = floor(starUvA);
            vec2 locA = fract(starUvA) - 0.5;
            float ha1 = fract(sin(dot(cellA, vec2(127.1, 311.7))) * 43758.5453);
            float ha2 = fract(sin(dot(cellA, vec2(269.5, 183.3))) * 43758.5453);
            float ha3 = fract(sin(dot(cellA, vec2(419.2, 371.9))) * 43758.5453);
            vec2 jA = (vec2(ha2, ha3) - 0.5) * 0.42;
            float starProbA = mix(0.955, 0.915, mwBand * 0.85);
            float isStarA = step(starProbA, ha1);
            float twA = 0.65 + 0.35 * sin(uTime * (1.2 + ha2 * 2.6) + ha1 * 47.0);
            float dA = length(locA - jA);
            float discA = smoothstep(mix(0.11, 0.20, ha2), 0.02, dA);
            vec3 colA = ha3 < 0.38 ? vec3(0.76, 0.90, 1.0) : (ha3 < 0.80 ? vec3(0.98, 0.99, 1.0) : vec3(1.0, 0.91, 0.72));
            col += colA * isStarA * discA * twA * skyMask * uStarAlpha * mix(0.72, 1.32, ha2);

            // Hero bright stars with subtle crisp diamond glint
            vec2 starUvB = (d.xz / max(d.y + 0.26, 0.26)) * 31.0 + vec2(13.7, -9.2);
            vec2 cellB = floor(starUvB);
            vec2 locB = fract(starUvB) - 0.5;
            float hb1 = fract(sin(dot(cellB, vec2(73.1, 197.7))) * 43758.5453);
            float hb2 = fract(sin(dot(cellB, vec2(151.3, 389.9))) * 43758.5453);
            float isStarB = step(0.976, hb1);
            float twB = 0.72 + 0.28 * sin(uTime * (1.8 + hb2 * 2.1) + hb1 * 31.0);
            vec2 bp = locB - (vec2(hb1, hb2) - 0.5) * 0.36;
            float bRad = length(bp);
            float bCross = max(exp(-abs(bp.x) * 28.0 - abs(bp.y) * 9.0), exp(-abs(bp.y) * 28.0 - abs(bp.x) * 9.0)) * 0.45;
            float bDisc = smoothstep(0.14, 0.015, bRad) + bCross * smoothstep(0.28, 0.0, bRad);
            vec3 colB = hb2 < 0.45 ? vec3(0.80, 0.92, 1.0) : (hb2 < 0.80 ? vec3(1.0, 1.0, 1.0) : vec3(1.0, 0.90, 0.68));
            col += colB * isStarB * bDisc * twB * skyMask * uStarAlpha * 1.48;

            // 3) Occasional fine shooting star every ~18 s (pure analytic, 0 draw calls)
            float cycle = 18.0;
            float tSeg = mod(uTime, cycle);
            if (tSeg < 1.15 && d.y > 0.14) {
              float seedId = floor(uTime / cycle);
              float sRng = fract(sin(seedId * 91.7) * 43758.5453);
              float p = tSeg / 1.15;
              vec2 sUv = d.xz / max(d.y + 0.24, 0.24);
              vec2 sStart = vec2(mix(-0.75, 0.45, sRng), mix(-0.45, 0.55, fract(sRng * 3.17)));
              vec2 sDir = normalize(vec2(0.86, -0.51));
              vec2 head = sStart + sDir * (p * 0.92);
              vec2 tail = head - sDir * 0.28;
              vec2 pa = sUv - tail;
              vec2 ba = head - tail;
              float proj = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
              float dist = length(pa - ba * proj);
              float fadeEnv = sin(p * 3.14159265);
              float streak = smoothstep(0.011, 0.0012, dist) * pow(proj, 1.65) * fadeEnv;
              col += vec3(0.88, 0.95, 1.0) * streak * skyMask * uStarAlpha * 1.9;
            }
          }
        }

        // Layer 2: Painted high-altitude cirrus & altocumulus (0 extra draw calls; curved-plane projection, zero zenith pinch)
        if (d.y > 0.10 && uHighCloudCoverage > 0.01) {
          vec2 hcUv = d.xz / (d.y + 0.28) * 0.34 + uHighWindOffset;
          vec4 hcA = texture2D(uHighCloudTex, hcUv);
          float hcErode = texture2D(uHighCloudTex, hcUv * 1.55 - uHighWindOffset * 0.62).b;

          float shape = mix(hcA.r, hcA.g, uCloudMorph);
          float combined = shape * 0.86 + hcErode * 0.16;
          // Crisp painted anime brushstrokes leaving ~65-75% open sky
          float thr = mix(0.88, 0.16, uHighCloudCoverage);
          float mask = smoothstep(thr - 0.052, thr + 0.068, combined);
          float horizFade = smoothstep(0.10, 0.28, d.y);
          float alpha = mask * horizFade * mix(0.62, 0.92, uHighCloudCoverage);

          if (alpha > 0.004) {
            vec3 activeOrb = uMoonFactor > 0.5 ? normalize(uMoonDir) : sun;
            float lightTone = clamp(hcA.a * 0.82 + smoothstep(0.12, 0.92, max(dot(d, activeOrb), 0.0)) * 0.28, 0.0, 1.0);
            vec3 hcCol = mix(uCloudShade, uCloudMid, smoothstep(0.18, 0.48, lightTone));
            hcCol = mix(hcCol, uCloudLit, smoothstep(0.44, 0.74, lightTone));
            hcCol = mix(hcCol, vec3(0.44, 0.48, 0.55), uOvercastFactor * 0.58);
            hcCol = mix(hcCol, vec3(0.24, 0.28, 0.34), uStormDarkness * 0.80);
            // Focused sunlit or moonlit silver rim reacting smoothly across all 6 phases
            float rimSun = pow(max(dot(d, sun), 0.0), 9.0) * (1.0 - uOvercastFactor * 0.85) * (1.0 - uMoonFactor * 0.85);
            float rimMoon = pow(max(dot(d, normalize(uMoonDir)), 0.0), 8.0) * (1.0 - uOvercastFactor * 0.85) * uMoonFactor;
            hcCol += uInscatterCol * (rimSun * 0.26 + rimMoon * 0.28);
            // Fade gently into horizon haze near d.y == 0.10
            hcCol = mix(uSkyHorizon, hcCol, smoothstep(0.10, 0.28, d.y));
            col = mix(col, hcCol, alpha);
          }
        }

        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function hashPeriodic2d(ix: number, iy: number, periodX: number, periodY: number, seed: number): number {
  const px = ((ix % periodX) + periodX) % periodX;
  const py = ((iy % periodY) + periodY) % periodY;
  const n = Math.sin(px * 127.1 + py * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function periodicNoise2d(u: number, v: number, periodX: number, periodY: number, seed: number): number {
  const fx = u * periodX;
  const fy = v * periodY;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const a = hashPeriodic2d(ix, iy, periodX, periodY, seed);
  const b = hashPeriodic2d(ix + 1, iy, periodX, periodY, seed);
  const c = hashPeriodic2d(ix, iy + 1, periodX, periodY, seed);
  const d = hashPeriodic2d(ix + 1, iy + 1, periodX, periodY, seed);
  return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
}

/**
 * Seamless 1024x384 RGBA sculpted anime cumulus atlas generated ONCE at load:
 *   R = Bank A sculpted cauliflower cumulus banks (flat bases, stacked crests, wide sky gaps)
 *   G = Bank B distinct distribution/heights for silhouette morphing
 *   B = Crisp fine edge-erosion noise for organic birth/evaporation
 *   A = Internal 3D light relief (0.0-0.3 shaded belly -> 0.3-0.7 mid -> 0.7-1.0 sunlit crests)
 */
function buildHorizonCloudTexture(maxAnisotropy: number): THREE.DataTexture {
  const w = 1024;
  const h = 384;
  const data = new Uint8Array(w * h * 4);

  interface CumulusPuff {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
  }

  // Sculpted cauliflower clusters: flat-grounded base + stacked rounded towers + wide clear gaps
  const bankAPuffs: ReadonlyArray<CumulusPuff> = [
    // Cluster 1 (left-front)
    { cx: 0.085, cy: 0.24, rx: 0.056, ry: 0.145 },
    { cx: 0.125, cy: 0.36, rx: 0.044, ry: 0.215 },
    { cx: 0.155, cy: 0.26, rx: 0.046, ry: 0.145 },
    { cx: 0.112, cy: 0.50, rx: 0.028, ry: 0.135 },
    // Cluster 2 (mid)
    { cx: 0.395, cy: 0.24, rx: 0.054, ry: 0.145 },
    { cx: 0.438, cy: 0.39, rx: 0.048, ry: 0.235 },
    { cx: 0.482, cy: 0.31, rx: 0.042, ry: 0.180 },
    { cx: 0.445, cy: 0.56, rx: 0.030, ry: 0.145 },
    { cx: 0.515, cy: 0.23, rx: 0.036, ry: 0.115 },
    // Cluster 3 (right-mid)
    { cx: 0.725, cy: 0.24, rx: 0.050, ry: 0.140 },
    { cx: 0.768, cy: 0.36, rx: 0.044, ry: 0.215 },
    { cx: 0.806, cy: 0.25, rx: 0.044, ry: 0.140 },
    { cx: 0.758, cy: 0.50, rx: 0.026, ry: 0.125 },
    // Small isolated tuft
    { cx: 0.935, cy: 0.23, rx: 0.032, ry: 0.115 },
    { cx: 0.960, cy: 0.29, rx: 0.022, ry: 0.105 },
  ];

  const bankBPuffs: ReadonlyArray<CumulusPuff> = [
    // Cluster 1
    { cx: 0.235, cy: 0.24, rx: 0.058, ry: 0.150 },
    { cx: 0.278, cy: 0.40, rx: 0.048, ry: 0.240 },
    { cx: 0.318, cy: 0.28, rx: 0.044, ry: 0.165 },
    { cx: 0.268, cy: 0.56, rx: 0.028, ry: 0.140 },
    // Cluster 2
    { cx: 0.585, cy: 0.24, rx: 0.052, ry: 0.140 },
    { cx: 0.625, cy: 0.35, rx: 0.042, ry: 0.205 },
    { cx: 0.658, cy: 0.25, rx: 0.038, ry: 0.130 },
    { cx: 0.618, cy: 0.49, rx: 0.025, ry: 0.120 },
    // Cluster 3 (wraps cleanly across seam 0/1)
    { cx: 0.880, cy: 0.25, rx: 0.052, ry: 0.145 },
    { cx: 0.922, cy: 0.38, rx: 0.046, ry: 0.220 },
    { cx: 0.962, cy: 0.26, rx: 0.042, ry: 0.140 },
    { cx: 0.916, cy: 0.53, rx: 0.027, ry: 0.130 },
    // Small isolated tuft
    { cx: 0.048, cy: 0.22, rx: 0.028, ry: 0.105 },
  ];

  const evalPuffBank = (
    u: number,
    v: number,
    puffs: ReadonlyArray<CumulusPuff>,
    seed: number,
  ): { density: number; relief: number } => {
    let field = -1e6;
    let bestTopRel = 0;
    for (let i = 0; i < puffs.length; i++) {
      const p = puffs[i];
      let du = u - p.cx;
      if (du > 0.5) du -= 1.0;
      if (du < -0.5) du += 1.0;
      const dx = du / p.rx;
      const dy = (v - p.cy) / p.ry;
      // Slightly tighter vertical roundness on top, flat-ish cushion toward bottom
      const dist = Math.hypot(dx, dy);
      const sd = 1.0 - dist;
      if (sd > field) {
        field = sd;
        // Internal sunlit crown vs shaded belly per individual puff lobe
        bestTopRel = clamp(dy * 0.52 + 0.52, 0, 1);
      }
    }

    // Crisp cauliflower ridge detail along puff edges (exact horizontal periodicity)
    const detail =
      (periodicNoise2d(u, v, 18, 8, seed + 2.3) - 0.5) * 0.22 +
      (periodicNoise2d(u, v, 36, 16, seed + 9.1) - 0.5) * 0.11 +
      (periodicNoise2d(u, v, 72, 28, seed + 17.7) - 0.5) * 0.06;

    // Flat cumulus base line around v ~ 0.17 with subtle ripple
    const baseY = 0.165 + (periodicNoise2d(u, 0.25, 12, 2, seed + 29.4) - 0.5) * 0.038;
    const baseCut = smoothstepJs(baseY - 0.025, baseY + 0.045, v);
    const topGuard = 1.0 - smoothstepJs(0.76, 0.90, v);

    // Sharp painted anime silhouette (narrow edge band -> crisp puffy towers, not foggy gradients)
    const shape = smoothstepJs(-0.08, 0.22, field + detail) * baseCut * topGuard;
    // Internal 3D anime relief: belly 0.0-0.3, mid 0.3-0.7, sunlit stacked crown 0.7-1.0
    const heightGrad = clamp((v - baseY) / 0.50, 0, 1);
    const relief = clamp(heightGrad * 0.58 + bestTopRel * 0.42 + detail * 0.35, 0, 1);
    return { density: clamp(shape, 0, 1), relief };
  };

  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const a = evalPuffBank(u, v, bankAPuffs, 11.3);
      const b = evalPuffBank(u, v, bankBPuffs, 47.9);
      const erode =
        periodicNoise2d(u, v, 14, 7, 73.1) * 0.52 +
        periodicNoise2d(u, v, 28, 14, 89.6) * 0.30 +
        periodicNoise2d(u, v, 56, 28, 103.3) * 0.18;
      // Blend internal relief weighted by whichever bank occupies this pixel
      const wSum = a.density + b.density;
      const reliefMix = wSum > 0.01 ? (a.relief * a.density + b.relief * b.density) / wSum : clamp(v * 0.95, 0, 1);

      const idx = (y * w + x) * 4;
      data[idx] = Math.round(a.density * 255);
      data[idx + 1] = Math.round(b.density * 255);
      data[idx + 2] = Math.round(clamp(erode, 0, 1) * 255);
      data[idx + 3] = Math.round(clamp(reliefMix, 0, 1) * 255);
    }
  }

  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Seamless 512x512 RGBA high-altitude cloud atlas generated ONCE at load:
 *   R = fine diagonal wispy cirrus streaks (open blue sky preserved)
 *   G = separated crisp altocumulus tuft groups (~65-75% open blue sky)
 *   B = soft fine erosion noise
 *   A = relative thickness for underside cool shading
 */
function buildHighCloudTexture(maxAnisotropy: number): THREE.DataTexture {
  const size = 512;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Diagonal sheared coordinates (exact periodic wrap in X and Y!)
      const su = (u + v) % 1;
      const sv = (v - u + 1) % 1;
      const warp = (periodicNoise2d(u, v, 4, 4, 5.2) - 0.5) * 0.10;

      // R: delicate wispy diagonal cirrus filaments with crisp open sky gaps (~68-74% sky open)
      const cirrusRaw =
        periodicNoise2d((su + warp + 1) % 1, sv, 4, 14, 17.5) * 0.56 +
        periodicNoise2d((su + warp * 0.5 + 1) % 1, sv, 8, 28, 29.1) * 0.28 +
        periodicNoise2d(su, sv, 16, 56, 41.8) * 0.16;
      const cirrusMaskEnv = smoothstepJs(0.36, 0.64, periodicNoise2d(u, v, 2, 2, 12.4));
      const cirrus = smoothstepJs(0.45, 0.71, cirrusRaw) * (0.48 + 0.52 * cirrusMaskEnv);

      // G: crisp small altocumulus clusters separated by ~68-74% open sky
      const altoGroup = smoothstepJs(0.30, 0.54, periodicNoise2d(u, v, 3, 3, 53.7));
      const altoDetail =
        periodicNoise2d(u, v, 8, 8, 67.3) * 0.58 +
        periodicNoise2d(u, v, 16, 16, 79.9) * 0.28 +
        periodicNoise2d(u, v, 32, 32, 85.1) * 0.14;
      const alto = smoothstepJs(0.34, 0.58, altoDetail) * altoGroup;

      const erode =
        periodicNoise2d(u, v, 8, 8, 91.2) * 0.54 +
        periodicNoise2d(u, v, 16, 16, 107.6) * 0.30 +
        periodicNoise2d(u, v, 32, 32, 121.4) * 0.16;

      // Relative thickness/light relief (cool base -> bright crown)
      const light = clamp(0.28 + cirrus * 0.44 + alto * 0.46 + (erode - 0.5) * 0.22, 0, 1);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round(clamp(cirrus, 0, 1) * 255);
      data[idx + 1] = Math.round(clamp(alto, 0, 1) * 255);
      data[idx + 2] = Math.round(clamp(erode, 0, 1) * 255);
      data[idx + 3] = Math.round(light * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Baked 512x64 RGBA distant archipelago silhouette texture (seamless horizontal):
 *   R = mid-distance island mountain arc mask
 *   G = far phantom mountain arc mask
 * 3 wide sweeping arcs separated by open sea gaps (never encloses the horizon 360°).
 */
function buildHorizonSilhouetteTexture(maxAnisotropy: number): THREE.DataTexture {
  const w = 512;
  const h = 64;
  const data = new Uint8Array(w * h * 4);

  // 3 dramatic distant mountain arcs alternating with wide stretches of open sea (zero soft domes!)
  const midArcs = [
    { c: 0.10, hw: 0.095, peak: 0.56, skew: 0.25 },
    { c: 0.44, hw: 0.115, peak: 0.68, skew: -0.22 },
    { c: 0.80, hw: 0.072, peak: 0.44, skew: 0.18 },
  ];
  const farArcs = [
    { c: 0.14, hw: 0.115, peak: 0.82, skew: -0.28 },
    { c: 0.49, hw: 0.130, peak: 0.92, skew: 0.24 },
    { c: 0.83, hw: 0.088, peak: 0.66, skew: -0.15 },
  ];

  const evalArcHeight = (
    u: number,
    arcs: ReadonlyArray<{ c: number; hw: number; peak: number; skew: number }>,
    seed: number,
  ): number => {
    let best = 0;
    for (let i = 0; i < arcs.length; i++) {
      const a = arcs[i];
      let du = u - a.c;
      if (du > 0.5) du -= 1.0;
      if (du < -0.5) du += 1.0;
      if (Math.abs(du) < a.hw) {
        // Asymmetric jagged peak envelope (sharp angular alpine crest)
        const sideW = du >= 0 ? a.hw * (1.0 + a.skew) : a.hw * (1.0 - a.skew);
        const t = Math.min(1.0, Math.abs(du) / Math.max(0.01, sideW));
        const env = Math.pow(Math.max(0.0, 1.0 - t), 1.38);
        // Ridged sharp sawtooth crags (1 - |sin|) replacing soft sinusoidal bumps
        const r1 = 1.0 - Math.abs(Math.sin(u * Math.PI * 2 * 9.0 + seed));
        const r2 = 1.0 - Math.abs(Math.sin(u * Math.PI * 2 * 21.0 - seed * 1.6));
        const r3 = 1.0 - Math.abs(Math.cos(u * Math.PI * 2 * 43.0 + seed * 0.7));
        const crag = 0.52 + r1 * r1 * 0.34 + r2 * r2 * 0.22 + r3 * 0.12;
        const val = env * a.peak * clamp(crag, 0.28, 1.18);
        if (val > best) best = val;
      }
    }
    return best;
  };

  const midHeights = new Float32Array(w);
  const farHeights = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const u = x / w;
    midHeights[x] = evalArcHeight(u, midArcs, 1.4);
    farHeights[x] = evalArcHeight(u, farArcs, 4.9);
  }

  for (let y = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++) {
      const mh = midHeights[x];
      const fh = farHeights[x];
      const mMask = mh > 0.01 ? 1.0 - smoothstepJs(mh - 0.022, mh + 0.010, v) : 0;
      const fMask = fh > 0.01 ? 1.0 - smoothstepJs(fh - 0.022, fh + 0.010, v) : 0;
      // Channel B: subtle Dragonspine-style snow/frost cap mask on highest distant angular peaks
      const snowM = mh > 0.44 ? smoothstepJs(Math.max(0.36, mh - 0.16), mh - 0.02, v) * mMask * 0.55 : 0;
      const snowF = fh > 0.52 ? smoothstepJs(Math.max(0.42, fh - 0.20), fh - 0.02, v) * fMask : 0;
      const snow = Math.max(snowM, snowF);
      const idx = (y * w + x) * 4;
      data[idx] = Math.round(clamp(mMask, 0, 1) * 255);
      data[idx + 1] = Math.round(clamp(fMask, 0, 1) * 255);
      data[idx + 2] = Math.round(clamp(snow, 0, 1) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(4, maxAnisotropy);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Layer 1: Monumental painted horizon cumulus bank on ONE open cylinder
 * (48 segments = 96 tris, radius = CAMERA_FAR * 0.78, elevation -1°..+24.5°).
 * Hidden completely when cloudCoverage <= 0.005 (0 render cost on clear skies).
 */
function buildHorizonCloudRing(
  sunDir: THREE.Vector3,
  horizonCloudTex: THREE.DataTexture,
): {
  mesh: THREE.Mesh;
  geometry: THREE.CylinderGeometry;
  material: THREE.ShaderMaterial;
  radius: number;
  centerYOffset: number;
} {
  const radius = CAMERA_FAR * 0.78; // 2028 u (safely inside skyDome 2400 & CAMERA_FAR 2600)
  const minY = -radius * Math.tan((1 * Math.PI) / 180); // ~ -35 u
  const maxY = radius * Math.tan((24.5 * Math.PI) / 180); // ~ +924 u (clean ceiling, never climbs to zenith)
  const height = maxY - minY;
  const centerYOffset = (minY + maxY) * 0.5;

  const geometry = new THREE.CylinderGeometry(radius, radius, height, 48, 1, true);
  geometry.computeBoundingSphere();

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uHorizonCloudTex: { value: horizonCloudTex },
      uSunDir: { value: sunDir.clone().normalize() },
      uKeyDir: { value: sunDir.clone().normalize() },
      uSunColor: { value: SUN_COLOR.clone() },
      uSunIntensity: { value: SUN_INTENSITY },
      uSkyHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uHazeHorizon: { value: new THREE.Color(DAWN_COLORS.aerialHaze) },
      uCloudLit: { value: new THREE.Color(0xfffdf5) },
      uCloudMid: { value: new THREE.Color(0xddf1ff) },
      uCloudShade: { value: new THREE.Color(0xa2c1e8) },
      uCloudRim: { value: new THREE.Color(0xffe6b8) },
      uOffsetA: { value: new THREE.Vector2(0, 0) },
      uOffsetB: { value: new THREE.Vector2(0.31, 0) },
      uCloudCoverage: { value: 0.55 },
      uCloudMorph: { value: 0.2 },
      uOvercastFactor: { value: 0.0 },
      uStormDarkness: { value: 0.0 },
      uMoonDir: { value: new THREE.Vector3(0.5, 0.6, 0.6).normalize() },
      uMoonFactor: { value: 0.0 },
    },
    side: THREE.BackSide,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    fog: false,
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
      uniform sampler2D uHorizonCloudTex;
      uniform vec3 uKeyDir;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeHorizon;
      uniform vec3 uCloudLit;
      uniform vec3 uCloudMid;
      uniform vec3 uCloudShade;
      uniform vec3 uCloudRim;
      uniform vec2 uOffsetA;
      uniform vec2 uOffsetB;
      uniform float uCloudCoverage;
      uniform float uCloudMorph;
      uniform float uOvercastFactor;
      uniform float uStormDarkness;
      uniform vec3 uMoonDir;
      uniform float uMoonFactor;

      varying vec2 vUv;
      varying vec3 vWorldPos;

      ${SHARED_ANIME_GLSL}

      void main() {
        // Strictly 2 texture2D reads: sculpted cumulus bank morph + fine drifting edge erosion
        vec4 tA = texture2D(uHorizonCloudTex, vec2(vUv.x * 2.0 + uOffsetA.x, vUv.y));
        float tErode = texture2D(uHorizonCloudTex, vec2(vUv.x * 3.45 + uOffsetB.x, clamp(vUv.y * 1.15 + uOffsetB.y, 0.0, 1.0))).b;

        float baseShape = mix(tA.r, tA.g, uCloudMorph);
        float combinedDensity = baseShape * 0.88 + (tErode - 0.5) * 0.24;

        // Crisp painted anime silhouette: tight crest feather (0.045..0.082), soft melt only at horizon base
        float threshold = mix(0.86, 0.04, uCloudCoverage);
        float baseSoft = 1.0 - smoothstep(0.06, 0.20, vUv.y);
        float feather = mix(mix(0.045, 0.082, 1.0 - uCloudCoverage * 0.45), 0.115, baseSoft);
        float alpha = smoothstep(threshold - feather, threshold + feather, combinedDensity);
        // Clean fade along very base (< 0.19) and top ceiling (> 0.83)
        float baseFade = smoothstep(0.02, 0.19, vUv.y);
        float topFade = 1.0 - smoothstep(0.83, 0.96, vUv.y);
        alpha *= baseFade * topFade * smoothstep(0.005, 0.10, uCloudCoverage);
        if (alpha < 0.008) discard;

        // High-contrast 3-tone anime volume shading (fresh shaded belly -> bright sunlit crests)
        float crestTone = clamp(tA.a * 0.78 + vUv.y * 0.30 + (tErode - 0.5) * 0.14, 0.0, 1.0);
        vec3 shadeCol = mix(uCloudShade, vec3(0.24, 0.28, 0.36), uOvercastFactor * 0.68);
        vec3 midCol = mix(uCloudMid, vec3(0.40, 0.44, 0.52), uOvercastFactor * 0.64);
        vec3 litCol = mix(uCloudLit, vec3(0.58, 0.62, 0.68), uOvercastFactor * 0.58);
        shadeCol = mix(shadeCol, vec3(0.10, 0.13, 0.19), uStormDarkness * 0.85);
        midCol = mix(midCol, vec3(0.19, 0.23, 0.29), uStormDarkness * 0.84);
        litCol = mix(litCol, vec3(0.32, 0.36, 0.43), uStormDarkness * 0.82);

        vec3 col = mix(shadeCol, midCol, smoothstep(0.22, 0.48, crestTone));
        col = mix(col, litCol, smoothstep(0.46, 0.74, crestTone));

        // Crisp narrow silver lining strictly along silhouette edge facing Sun or Moon (no giant blurred wash)
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        float edgeMask = (1.0 - smoothstep(0.18, 0.82, alpha)) * (0.35 + 0.65 * crestTone);
        float silverSun = pow(max(dot(viewDir, normalize(uKeyDir)), 0.0), 11.0) * clamp(uSunIntensity / 1.15, 0.0, 1.0) * (1.0 - uMoonFactor * 0.80);
        float silverMoon = pow(max(dot(viewDir, normalize(uMoonDir)), 0.0), 9.0) * uMoonFactor;
        vec3 rimSunCol = mix(uCloudRim, uSunColor, 0.34);
        col += rimSunCol * silverSun * (0.14 + edgeMask * 0.72) * (1.0 - uOvercastFactor * 0.85);
        col += uCloudRim * silverMoon * (0.12 + edgeMask * 0.55) * (1.0 - uOvercastFactor * 0.85);

        // Seamless haze melt along base (vUv.y < 0.22)
        vec3 horizonMelt = mix(uHazeHorizon, uSkyHorizon, 0.52);
        horizonMelt = mix(horizonMelt, vec3(0.26, 0.30, 0.37), max(uOvercastFactor * 0.55, uStormDarkness * 0.82));
        col = mix(horizonMelt, col, smoothstep(0.04, 0.24, vUv.y));

        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, alpha * 0.96);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 11;
  return { mesh, geometry, material, radius, centerYOffset };
}

/**
 * Giant-world misty horizon silhouettes (1 draw call, 64 segs = 128 tris, open cylinder).
 * Renders AFTER horizonCloudRing (12 > 11) so distant mountain ridges cut cleanly
 * in front of low clouds while real terrain/ocean sit in front via depthTest.
 */
function buildHorizonSilhouetteRing(
  horizonSilTex: THREE.DataTexture,
): {
  mesh: THREE.Mesh;
  geometry: THREE.CylinderGeometry;
  material: THREE.ShaderMaterial;
  radius: number;
  centerYOffset: number;
} {
  const radius = CAMERA_FAR * 0.77; // 2002 u (inside horizonCloudRing 2028)
  const minY = -20;
  const maxY = 250;
  const height = maxY - minY;
  const centerYOffset = (minY + maxY) * 0.5;

  const geometry = new THREE.CylinderGeometry(radius, radius, height, 64, 1, true);
  geometry.computeBoundingSphere();

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSilTex: { value: horizonSilTex },
      uSkyHorizon: { value: new THREE.Color(DAWN_COLORS.skyHorizon) },
      uHazeHorizon: { value: new THREE.Color(DAWN_COLORS.aerialHaze) },
      uSkyMid: { value: new THREE.Color(DAWN_COLORS.skyMid) },
      uOvercastFactor: { value: 0.0 },
      uStormDarkness: { value: 0.0 },
    },
    side: THREE.BackSide,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    fog: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uSilTex;
      uniform vec3 uSkyHorizon;
      uniform vec3 uHazeHorizon;
      uniform vec3 uSkyMid;
      uniform float uOvercastFactor;
      uniform float uStormDarkness;
      varying vec2 vUv;

      ${SHARED_ANIME_GLSL}

      void main() {
        vec3 sil = texture2D(uSilTex, vUv).rgb;
        float midMask = sil.r;
        float farMask = sil.g;
        float snowMask = sil.b;
        float baseFade = smoothstep(0.0, 0.14, vUv.y);
        float alpha = max(midMask * 0.90, farMask * 0.66) * baseFade;
        if (alpha < 0.008) discard;

        // Atmospheric blue-slate layering (~68-78% haze mid, ~86-92% ghost far) + Dragonspine snowy crests
        vec3 baseRange = mix(uSkyMid, uHazeHorizon, 0.35) * vec3(0.68, 0.78, 1.00);
        vec3 farCol = mix(baseRange, mix(uHazeHorizon, uSkyHorizon, 0.65), 0.89);
        vec3 midCol = mix(baseRange, mix(uHazeHorizon, uSkyHorizon, 0.52), 0.73);
        vec3 col = mix(farCol, midCol, smoothstep(0.10, 0.78, midMask));

        // Subtle cool snow/frost peak glint (#DCEBFA blended gently toward sky haze)
        vec3 snowCol = mix(vec3(0.72, 0.84, 0.96), uSkyHorizon, 0.42);
        col = mix(col, snowCol, snowMask * 0.58);

        float weatherMute = clamp(max(uOvercastFactor * 0.5, uStormDarkness * 0.8), 0.0, 1.0);
        col = mix(col, mix(vec3(0.32, 0.36, 0.43), uSkyHorizon, 0.45), weatherMute * 0.65);
        // Melt mountain base into water horizon line
        col = mix(uSkyHorizon, col, smoothstep(0.03, 0.26, vUv.y));

        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 12;
  return { mesh, geometry, material, radius, centerYOffset };
}

/**
 * Single-draw-call sea stack / rocky reef cluster prototype combining 2 asymmetric
 * leaning angular slate spires (~140 tris total) to break up the open ocean horizon.
 */
function buildSeaStackClusterGeo(): THREE.BufferGeometry {
  const sculptSpire = (
    topR: number, botR: number, h: number, segR: number, segH: number,
    leanX: number, leanZ: number, ox: number, oz: number, seed: number,
  ): THREE.BufferGeometry => {
    const g = new THREE.CylinderGeometry(topR, botR, h, segR, segH, false);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      const y = pos.getY(i);
      let z = pos.getZ(i);
      const t = (y + h * 0.5) / h; // 0 base .. 1 apex
      const rAng = Math.atan2(z, x);
      const crag = 0.78 + 0.32 * Math.abs(Math.sin(rAng * 3.0 + seed + t * 2.1));
      x = x * crag + leanX * t * t + ox;
      z = z * crag + leanZ * t * t + oz;
      pos.setXYZ(i, x, y + h * 0.5, z);
    }
    g.computeVertexNormals();
    return g;
  };
  const mainSpire = sculptSpire(0.08, 1.0, 2.35, 7, 3, 0.42, 0.18, 0, 0, 1.2);
  const sideFang = sculptSpire(0.06, 0.62, 1.48, 6, 2, -0.34, 0.22, 0.92, -0.32, 3.7);
  return mergeGeos([mainSpire, sideFang]);
}

function createSeaStackMaterial(sunDir: THREE.Vector3, rockAlbedoTex: THREE.DataTexture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uTime: { value: 0 },
      uRockAlbedoMap: { value: rockAlbedoTex },
    },
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uTime;
      uniform sampler2D uRockAlbedoMap;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;

      ${SHARED_ANIME_GLSL}

      void main() {
        vec3 n = normalize(vNormalW);
        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);

        vec3 triW = pow(abs(n), vec3(3.0));
        triW /= max(triW.x + triW.y + triW.z, 1e-4);
        float uvS = 0.032;
        vec3 rock =
          texture2D(uRockAlbedoMap, vWorldPos.zy * uvS).rgb * triW.x +
          texture2D(uRockAlbedoMap, vWorldPos.xy * uvS).rgb * triW.z +
          texture2D(uRockAlbedoMap, vWorldPos.xz * uvS).rgb * triW.y;
        // Cool slate sea-cliff tint + slight dark wet base near waterline
        float wetBase = 1.0 - smoothstep(${DAWN_SEA_LEVEL.toFixed(2)}, ${(DAWN_SEA_LEVEL + 6.0).toFixed(2)}, vWorldPos.y);
        rock *= mix(vec3(0.92, 0.96, 1.04), vec3(0.56, 0.64, 0.74), wetBase * 0.65);

        float ndl = smoothstep(0.02, 0.24, dot(n, sun));
        vec3 shade = rock * uCycleShadowTint * 0.72;
        vec3 lit = rock * mix(uCycleKeyCol * 1.06, vec3(1.06, 1.08, 1.12), 0.35);
        vec3 col = mix(shade, lit, ndl) * mix(0.56, 1.06, clamp(uCycleLightScale, 0.0, 1.0));

        // Animated white surf foam collar right at sea level
        float foamWave = sin(vWorldPos.x * 0.14 + vWorldPos.z * 0.11 - uTime * 1.9) * 0.65;
        float foamBand = 1.0 - smoothstep(0.2, 2.3, abs(vWorldPos.y - (${DAWN_SEA_LEVEL.toFixed(2)} + 0.65 + foamWave)));
        col = mix(col, mix(vec3(0.94, 0.98, 1.0), uCycleFogCol, 0.35), foamBand * 0.85);

        // Extra misty blue haze near base so stacks sit naturally in the distant sea
        float baseHaze = (1.0 - smoothstep(${DAWN_SEA_LEVEL.toFixed(2)}, ${(DAWN_SEA_LEVEL + 26.0).toFixed(2)}, vWorldPos.y)) * 0.34;
        col = mix(col, uCycleFogCol, baseHaze);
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
// 4-LAYER VARIED VEGETATION (LOW GRASS, TALL REEDS, SHRUBS, FLOWERS)
// ============================================================================

function buildLowGrassGeometry(): THREE.BufferGeometry {
  // Near carpet tuft: 3 slender curved blades, 3 vertical segments each (tapered tip, outward arch, 0.28..0.68 u scaled)
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vi = 0;

  for (let b = 0; b < 3; b++) {
    const ang = (b * Math.PI * 2) / 3 + (b === 1 ? 0.28 : b === 2 ? -0.22 : 0.06);
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const rx = -sin;
    const rz = cos;
    const hMax = 0.42 + (b === 1 ? 0.14 : b === 2 ? -0.06 : 0.04);
    const arch = 0.13 + (b % 2) * 0.06;
    const ox = cos * 0.085;
    const oz = sin * 0.085;
    const w0 = 0.036;
    const w1 = 0.029;
    const w2 = 0.017;

    // 3 vertical segments -> 4 rows (7 verts, 5 tris per blade -> 15 tris/tuft)
    const r0x = ox;
    const r0z = oz;
    const r1x = ox + cos * arch * 0.22;
    const r1z = oz + sin * arch * 0.22;
    const r2x = ox + cos * arch * 0.62;
    const r2z = oz + sin * arch * 0.62;
    const r3x = ox + cos * arch;
    const r3z = oz + sin * arch;

    positions.push(
      r0x - rx * w0, 0.0, r0z - rz * w0,
      r0x + rx * w0, 0.0, r0z + rz * w0,
      r1x - rx * w1, hMax * 0.34, r1z - rz * w1,
      r1x + rx * w1, hMax * 0.34, r1z + rz * w1,
      r2x - rx * w2, hMax * 0.70, r2z - rz * w2,
      r2x + rx * w2, hMax * 0.70, r2z + rz * w2,
      r3x, hMax, r3z,
    );
    uvs.push(
      0, 0,
      1, 0,
      0, 0.35,
      1, 0.35,
      0, 0.72,
      1, 0.72,
      0.5, 1,
    );
    indices.push(
      vi, vi + 1, vi + 2, vi + 1, vi + 3, vi + 2,
      vi + 2, vi + 3, vi + 4, vi + 3, vi + 5, vi + 4,
      vi + 4, vi + 5, vi + 6,
    );
    vi += 7;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildTallGrassGeometry(): THREE.BufferGeometry {
  // Mid/far arching clump: 2 wider curved blades x 2 vertical segments (6 tris/clump for fast 0..224 u coverage)
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vi = 0;

  for (let b = 0; b < 2; b++) {
    const ang = b * Math.PI * 0.62 + 0.25;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    const rx = -sin;
    const rz = cos;
    const hMax = 0.62 + b * 0.14;
    const lean = 0.20 + b * 0.08;
    const ox = cos * 0.08;
    const oz = sin * 0.08;
    const w0 = 0.072;
    const w1 = 0.044;

    positions.push(
      ox - rx * w0, 0.0, oz - rz * w0,
      ox + rx * w0, 0.0, oz + rz * w0,
      ox + cos * lean * 0.42 - rx * w1, hMax * 0.52, oz + sin * lean * 0.42 - rz * w1,
      ox + cos * lean * 0.42 + rx * w1, hMax * 0.52, oz + sin * lean * 0.42 + rz * w1,
      ox + cos * lean, hMax, oz + sin * lean,
    );
    uvs.push(0, 0, 1, 0, 0, 0.54, 1, 0.54, 0.5, 1);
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
      uTipColor: { value: new THREE.Color(tipHex) },
    },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uPlayerPos;
      uniform float uFadeInner;
      uniform float uFadeOuter;
      uniform float uWindAmp;

      attribute vec3 aGroundNorm;
      attribute float aFoosha;

      varying float vHeight;
      varying float vMegaWave;
      varying float vFoosha;
      varying vec3 vGroundNorm;
      varying vec3 vWorldPos;

      void main() {
        vec4 baseWorld = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float dCam = length(baseWorld.xz - cameraPosition.xz);
        // Smooth scaleY -> 0 fade in outer band so grass never pops off sharply
        float distFade = 1.0 - smoothstep(uFadeInner, uFadeOuter, dCam);
        vec3 localPos = vec3(position.x * mix(0.65, 1.0, distFade), position.y * distFade, position.z * mix(0.65, 1.0, distFade));

        float h = uv.y;
        vHeight = h;
        vGroundNorm = normalize(aGroundNorm);
        vFoosha = aFoosha;

        vec4 worldPos = instanceMatrix * vec4(localPos, 1.0);
        // Giant slow Windrise meadow wave + crisp local flutter
        float megaWave = sin(baseWorld.x * 0.032 + baseWorld.z * 0.024 - uTime * 1.15) * 0.5 + 0.5;
        vMegaWave = megaWave;
        float sway = (megaWave * 0.85 + 0.15) * uWindAmp
                   + sin(baseWorld.x * 0.24 + baseWorld.z * 0.19 + uTime * 2.3) * (uWindAmp * 0.42);
        worldPos.x += sway * h * h * distFade;
        worldPos.z += sway * 0.58 * h * h * distFade;

        // Player radial push across 1.8 u radius when mannequin walks/runs through grass
        vec2 toGrass = worldPos.xz - uPlayerPos.xz;
        float pDist = length(toGrass);
        if (pDist < 1.8 && abs(worldPos.y - uPlayerPos.y) < 1.65) {
          float push = pow(1.0 - pDist / 1.8, 1.35) * h * 0.72;
          vec2 pDir = toGrass / max(pDist, 0.001);
          worldPos.xz += pDir * push;
          worldPos.y -= push * 0.34;
        }

        vWorldPos = worldPos.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uTipColor;
      uniform float uBacklight;

      varying float vHeight;
      varying float vMegaWave;
      varying float vFoosha;
      varying vec3 vGroundNorm;
      varying vec3 vWorldPos;

      ${SHARED_ANIME_GLSL}
      ${SHARED_MEADOW_GLSL}

      void main() {
        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        float dayWarm = smoothstep(-0.04, 0.28, uCycleSunY);

        // Exact ground-synchronized root color (x0.86 soft root AO) rising to sunlit lime tip (#9FEE4A)
        vec3 rootCol = evalMeadowMacroColor(vWorldPos.xz, vFoosha) * 0.86;
        vec3 col = mix(rootCol, uTipColor, smoothstep(0.10, 0.96, vHeight));

        // Deep turquoise-blue shadows (~18-32% luminance) vs crisp sunlit lime blades
        float gNdl = dot(normalize(vGroundNorm), sun) * 0.5 + 0.5;
        vec3 shadeMul = mix(uCycleShadowTint * 0.68, vec3(0.28, 0.56, 0.72), dayWarm * 0.28);
        vec3 litMul = mix(uCycleKeyCol * 1.12, vec3(1.14, 1.12, 0.88), dayWarm * 0.44);
        litMul = mix(litMul, vec3(0.64, 0.86, 1.16), uCycleMoonFactor * 0.72);
        float lightMix = clamp(mix(gNdl * 0.85, 1.0, smoothstep(0.25, 0.95, vHeight)), 0.0, 1.0);
        col = mix(col * shadeMul, col * litMul, lightMix);
        col *= mix(0.56, 1.08, clamp(uCycleLightScale, 0.0, 1.0));
        // Rolling meadow wind wave brightness sheen
        col *= mix(0.92, 1.16, smoothstep(0.28, 0.86, vMegaWave));

        // Soft warm solar translucency on upper tips (vHeight > 0.5)
        float tipMask = smoothstep(0.48, 0.98, vHeight);
        float backLight = pow(max(dot(viewDir, sun), 0.0), 2.8);
        vec3 blTint = mix(vec3(0.76, 0.92, 0.24), uCycleKeyCol, mix(0.45, 0.75, uCycleMoonFactor));
        col += blTint * backLight * tipMask * uBacklight * mix(0.32, 1.0, dayWarm);

        col = applyAerialPerspective(col, vWorldPos, viewDir, sun);
        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/**
 * Delicate wildflower bouquet: 3 tiny flowers (0.08-0.14 u radius) atop slender
 * curved green stems (0.28-0.50 u) with 2 basal leaves.
 * `aPartType`: 0 = green stem/leaves, 1 = petals (instanceColor), 2 = warm center button.
 */
function buildFlowerGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const part: number[] = [];
  const hAttr: number[] = [];
  const idx: number[] = [];
  let vi = 0;

  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    pt: number, ha: number, hb: number, hc: number,
  ) => {
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    part.push(pt, pt, pt);
    hAttr.push(ha, hb, hc);
    idx.push(vi, vi + 1, vi + 2);
    vi += 3;
  };

  // 2 delicate basal leaves rising from ground
  for (let l = 0; l < 2; l++) {
    const la = l * Math.PI + 0.5;
    const lx = Math.cos(la), lz = Math.sin(la);
    const rx = -lz * 0.032, rz = lx * 0.032;
    pushTri(-rx, 0, -rz, rx, 0, rz, lx * 0.14, 0.17, lz * 0.14, 0, 0, 0, 0.45);
  }

  // 3 tiny stemmed blossoms at slightly staggered heights & tilts
  const blooms = [
    { x: 0.0, z: 0.0, h: 0.48, r: 0.125, tiltX: 0.18, tiltZ: 0.10 },
    { x: -0.14, z: 0.10, h: 0.36, r: 0.098, tiltX: -0.22, tiltZ: 0.25 },
    { x: 0.13, z: -0.09, h: 0.30, r: 0.088, tiltX: 0.24, tiltZ: -0.20 },
  ];

  for (let bi = 0; bi < blooms.length; bi++) {
    const b = blooms[bi];
    const stemW = 0.014;
    const midX = b.x * 0.45;
    const midZ = b.z * 0.45;
    const midY = b.h * 0.52;
    const rx = -b.z, rz = b.x;
    const rl = Math.hypot(rx, rz) || 1;
    const px = (rx / rl) * stemW;
    const pz = (rz / rl) * stemW;

    // 2-segment slender curved green stem
    pushTri(-px, 0, -pz, px, 0, pz, midX + px * 0.85, midY, midZ + pz * 0.85, 0, 0, 0, 0.5);
    pushTri(-px, 0, -pz, midX + px * 0.85, midY, midZ + pz * 0.85, midX - px * 0.85, midY, midZ - pz * 0.85, 0, 0, 0.5, 0.5);
    pushTri(midX - px * 0.85, midY, midZ - pz * 0.85, midX + px * 0.85, midY, midZ + pz * 0.85, b.x, b.h, b.z, 0, 0.5, 0.5, 1.0);

    // 5 cupped rounded mini-petals around flower center
    const pCount = 5;
    const rCenter = b.r * 0.32;
    for (let pi = 0; pi < pCount; pi++) {
      const a0 = (pi / pCount) * Math.PI * 2;
      const a1 = ((pi + 0.5) / pCount) * Math.PI * 2;
      const a2 = ((pi + 1) / pCount) * Math.PI * 2;
      const x0 = b.x + Math.cos(a0) * rCenter;
      const z0 = b.z + Math.sin(a0) * rCenter;
      const x1 = b.x + Math.cos(a1) * b.r;
      const z1 = b.z + Math.sin(a1) * b.r;
      const x2 = b.x + Math.cos(a2) * rCenter;
      const z2 = b.z + Math.sin(a2) * rCenter;

      // Tiny warm golden center button (part = 2)
      pushTri(
        b.x, b.h + 0.018, b.z,
        x0, b.h + (x0 - b.x) * b.tiltX + (z0 - b.z) * b.tiltZ, z0,
        x2, b.h + (x2 - b.x) * b.tiltX + (z2 - b.z) * b.tiltZ, z2,
        2, 1.0, 1.0, 1.0,
      );
      // Cupped petal (part = 1)
      pushTri(
        x0, b.h + (x0 - b.x) * b.tiltX + (z0 - b.z) * b.tiltZ, z0,
        x1, b.h + 0.022 + (x1 - b.x) * b.tiltX + (z1 - b.z) * b.tiltZ, z1,
        x2, b.h + (x2 - b.x) * b.tiltX + (z2 - b.z) * b.tiltZ, z2,
        1, 1.0, 1.0, 1.0,
      );
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('aPartType', new THREE.Float32BufferAttribute(part, 1));
  geo.setAttribute('aHeight', new THREE.Float32BufferAttribute(hAttr, 1));
  geo.setIndex(idx);
  return geo;
}

function createFlowerMaterial(sunDir: THREE.Vector3, fadeInner: number, fadeOuter: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uPlayerPos: { value: new THREE.Vector3(0, -100, 0) },
      uFadeInner: { value: fadeInner },
      uFadeOuter: { value: fadeOuter },
    },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uPlayerPos;
      uniform float uFadeInner;
      uniform float uFadeOuter;
      attribute float aPartType;
      attribute float aHeight;
      varying float vPartType;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec3 vPetalCol;

      void main() {
        vPartType = aPartType;
        #ifdef USE_INSTANCING_COLOR
          vPetalCol = instanceColor;
        #else
          vPetalCol = vec3(1.0);
        #endif
        vec4 baseW = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float dCam = length(baseW.xz - cameraPosition.xz);
        float distFade = 1.0 - smoothstep(uFadeInner, uFadeOuter, dCam);
        vec3 lp = position * distFade;
        vec4 wp = instanceMatrix * vec4(lp, 1.0);
        float sway = sin(baseW.x * 0.24 + baseW.z * 0.19 + uTime * 2.1) * 0.08 * aHeight * aHeight * distFade;
        wp.x += sway;
        wp.z += sway * 0.55;

        vec2 toP = wp.xz - uPlayerPos.xz;
        float pd = length(toP);
        if (pd < 1.5 && abs(wp.y - uPlayerPos.y) < 1.5) {
          float push = (1.0 - pd / 1.5) * aHeight * 0.45;
          wp.xz += (toP / max(pd, 0.001)) * push;
        }
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(instanceMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      varying float vPartType;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec3 vPetalCol;

      ${SHARED_ANIME_GLSL}

      void main() {
        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        vec3 col = vPetalCol;
        if (vPartType < 0.5) {
          col = vec3(0.068, 0.365, 0.056); // slender green stem
        } else if (vPartType > 1.5) {
          col = vec3(0.92, 0.60, 0.06); // warm golden center button (#F5C93B linear-ish)
        }
        float lit = smoothstep(-0.1, 0.65, dot(normalize(vNormalW), sun)) * 0.48 + 0.52;
        col *= mix(uCycleShadowTint * 0.68, uCycleKeyCol * 1.12, lit);
        col *= mix(0.56, 1.08, clamp(uCycleLightScale, 0.0, 1.0));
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
// 2 TREE PROTOTYPES + SHRUBS + 3 LARGE BOULDER VARIANTS
// ============================================================================

function mergeGeos(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIdx = 0;
  let allHaveUv = list.length > 0;
  let allHaveCrown = list.length > 0;
  for (const g of list) {
    totalVerts += g.attributes.position.count;
    totalIdx += g.index ? g.index.count : g.attributes.position.count;
    if (!g.attributes.uv) allHaveUv = false;
    if (!g.attributes.aCrownData) allHaveCrown = false;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = allHaveUv ? new Float32Array(totalVerts * 2) : null;
  const crown = allHaveCrown ? new Float32Array(totalVerts * 3) : null;
  const indices = new Uint32Array(totalIdx);
  let vOff = 0;
  let iOff = 0;

  for (const g of list) {
    const pos = g.attributes.position;
    const norm = g.attributes.normal;
    const uv = uvs ? g.attributes.uv : null;
    const cd = crown ? g.attributes.aCrownData : null;
    for (let i = 0; i < pos.count; i++) {
      const vi3 = (vOff + i) * 3;
      positions[vi3] = pos.getX(i);
      positions[vi3 + 1] = pos.getY(i);
      positions[vi3 + 2] = pos.getZ(i);
      normals[vi3] = norm.getX(i);
      normals[vi3 + 1] = norm.getY(i);
      normals[vi3 + 2] = norm.getZ(i);
      if (uvs && uv) {
        const vi2 = (vOff + i) * 2;
        uvs[vi2] = uv.getX(i);
        uvs[vi2 + 1] = uv.getY(i);
      }
      if (crown && cd) {
        crown[vi3] = cd.getX(i);
        crown[vi3 + 1] = cd.getY(i);
        crown[vi3 + 2] = cd.getZ(i);
      }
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
  if (uvs) merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (crown) merged.setAttribute('aCrownData', new THREE.BufferAttribute(crown, 3));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Exact O(N) BFS RGB bleed dilation for RGBA cutout foliage atlases.
 * Copies R,G,B from nearest opaque pixel into every alpha == 0 pixel so
 * mipmaps and bilinear filtering never show dark or white halos.
 */
function dilateRgbaBleed(data: Uint8ClampedArray, size: number): void {
  const total = size * size;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < total; i++) {
    if (data[i * 4 + 3] >= 16) {
      visited[i] = 1;
      queue[tail++] = i;
    }
  }
  if (tail === 0) return;

  const dx = [-1, 1, 0, 0, -1, 1, -1, 1];
  const dy = [0, 0, -1, 1, -1, -1, 1, 1];
  while (head < tail) {
    const idx = queue[head++];
    const x = idx % size;
    const y = (idx - x) / size;
    const sOff = idx * 4;
    const sr = data[sOff];
    const sg = data[sOff + 1];
    const sb = data[sOff + 2];

    for (let d = 0; d < 8; d++) {
      const nx = x + dx[d];
      const ny = y + dy[d];
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const nIdx = ny * size + nx;
      if (visited[nIdx]) continue;
      visited[nIdx] = 1;
      const nOff = nIdx * 4;
      data[nOff] = sr;
      data[nOff + 1] = sg;
      data[nOff + 2] = sb;
      // Preserve alpha == 0 strictly for cutout transparency
      if (data[nOff + 3] < 16) data[nOff + 3] = 0;
      queue[tail++] = nIdx;
    }
  }
}

/**
 * 512x512 painted anime broadleaf cluster atlas (~46 tapered leaves, subtle veins,
 * 32-38% transparent gaps, neutral tintable green-grey + exact RGB bleed dilation).
 */
function buildLeafClusterTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rng = createSeededRng(DAWN_TREE_SEED + 5001);

  // Subtle branching twig scaffold behind the leaves (muted grey-brown)
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgb(112, 102, 92)';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(256, 452);
  ctx.quadraticCurveTo(252, 340, 256, 152);
  ctx.stroke();

  const twigs: [number, number, number, number, number][] = [
    [256, 376, 138, 294, 4.5],
    [256, 360, 382, 280, 4.5],
    [256, 282, 154, 186, 3.8],
    [256, 268, 364, 178, 3.8],
    [256, 206, 204, 114, 3.0],
    [256, 202, 312, 118, 3.0],
  ];
  for (let i = 0; i < twigs.length; i++) {
    const [x0, y0, x1, y1, lw] = twigs[i];
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo((x0 + x1) * 0.5, (y0 + y1) * 0.5 + 14, x1, y1);
    ctx.stroke();
  }

  // Paint 46 asymmetric anime leaves (light neutral green-grey 0.68..1.0 for clean instanceColor tinting)
  const leafCount = 46;
  const drawLeaf = (cx: number, cy: number, len: number, wid: number, ang: number, shade: number, backLayer: boolean) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(ang);

    const gBase = Math.round((backLayer ? 176 : 210) + shade * 42);
    const rBase = Math.round(gBase * (0.83 + (rng() - 0.5) * 0.06));
    const bBase = Math.round(gBase * (0.76 + (rng() - 0.5) * 0.07));
    const tipBoost = backLayer ? 1.04 : 1.12;

    const grad = ctx.createLinearGradient(0, 0, len, 0);
    grad.addColorStop(0, `rgb(${Math.round(rBase * 0.84)}, ${Math.round(gBase * 0.86)}, ${Math.round(bBase * 0.88)})`);
    grad.addColorStop(0.55, `rgb(${rBase}, ${gBase}, ${bBase})`);
    grad.addColorStop(1, `rgb(${Math.min(255, Math.round(rBase * tipBoost))}, ${Math.min(255, Math.round(gBase * tipBoost))}, ${Math.min(255, Math.round(bBase * tipBoost))})`);

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(len * 0.28, -wid * 1.12, len * 0.72, -wid * 0.88, len, 0);
    ctx.bezierCurveTo(len * 0.72, wid * 0.92, len * 0.28, wid * 1.08, 0, 0);
    ctx.closePath();
    ctx.fill();

    // Subtle crisp mid-vein highlight for painterly anime readability
    ctx.strokeStyle = `rgba(${Math.min(255, rBase + 26)}, ${Math.min(255, gBase + 28)}, ${Math.min(255, bBase + 18)}, 0.45)`;
    ctx.lineWidth = Math.max(1.2, wid * 0.08);
    ctx.beginPath();
    ctx.moveTo(len * 0.08, 0);
    ctx.quadraticCurveTo(len * 0.52, wid * 0.04, len * 0.86, 0);
    ctx.stroke();

    ctx.restore();
  };

  for (let i = 0; i < leafCount; i++) {
    const backLayer = i < 20;
    // Clustered organic radial rings with deliberate airy gaps (leaves ~34% transparent!)
    const ring = i / leafCount;
    const theta = i * 2.39996 + (rng() - 0.5) * 0.42; // golden-angle spiral + organic break
    const rad = Math.pow(ring, 0.58) * (backLayer ? 148 : 168) * (0.76 + rng() * 0.42);
    const cx = 256 + Math.cos(theta) * rad * 0.92;
    const cy = 248 + Math.sin(theta) * rad * 0.86;
    // Leave occasional peek holes so silhouettes are airy & never disc-like
    if (rng() < 0.08 && rad < 95) continue;
    const ang = theta + (rng() - 0.5) * 0.95;
    const len = (backLayer ? 72 : 66) + rng() * 44;
    const wid = (backLayer ? 24 : 20) + rng() * 14;
    drawLeaf(cx, cy, len, wid, ang, rng(), backLayer);
  }

  const img = ctx.getImageData(0, 0, size, size);
  dilateRgbaBleed(img.data, size);
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}

/**
 * 512x512 painted feathered serrated pine needle frond atlas (light tintable color,
 * central woody twig + 5 asymmetric sub-branchlets, transparent gaps + RGB bleed dilation).
 */
function buildPineFrondTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rng = createSeededRng(DAWN_TREE_SEED + 5002);

  // Tapered central twig + asymmetric side sprigs
  ctx.lineCap = 'round';
  const drawSprig = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    needleLenMax: number,
    needleCount: number,
    shadeBoost: number,
  ) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const segLen = Math.hypot(dx, dy);
    const baseAng = Math.atan2(dy, dx);

    ctx.strokeStyle = 'rgb(104, 96, 86)';
    ctx.lineWidth = Math.max(2.0, needleLenMax * 0.085);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    for (let i = 0; i < needleCount; i++) {
      const t = i / Math.max(1, needleCount - 1);
      const px = x0 + dx * t;
      const py = y0 + dy * t;
      const profile = Math.sin(Math.pow(t, 0.72) * Math.PI * 0.96 + 0.14);
      const side = i % 2 === 0 ? -1 : 1;
      const nLen = (needleLenMax * (0.34 + 0.66 * profile)) * (0.76 + rng() * 0.42);
      const spread = 0.56 + (1.0 - t) * 0.42 + (rng() - 0.5) * 0.24;
      const nAng = baseAng + side * spread;

      const gVal = Math.min(252, Math.round((176 + shadeBoost * 24 + t * 34 + rng() * 20)));
      const rVal = Math.round(gVal * 0.77);
      const bVal = Math.round(gVal * 0.85);
      const nWid = Math.max(2.6, Math.min(6.4, segLen * 0.022 + rng() * 2.2));

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(nAng);
      ctx.fillStyle = `rgb(${rVal}, ${gVal}, ${bVal})`;
      ctx.beginPath();
      ctx.moveTo(0, -nWid * 0.55);
      ctx.quadraticCurveTo(nLen * 0.55, -nWid * 0.72, nLen, 0);
      ctx.quadraticCurveTo(nLen * 0.55, nWid * 0.72, 0, nWid * 0.55);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  };

  // Main spine
  drawSprig(256, 474, 256, 44, 62, 62, 0.2);

  // Asymmetric lateral sub-branchlets forming a serrated feathered conifer fan
  const sprigs: [number, number, number, number, number, number, number][] = [
    [256, 420, 74, 294, 48, 38, -0.3],
    [256, 408, 434, 286, 48, 38, -0.2],
    [256, 336, 92, 198, 46, 34, 0.15],
    [256, 322, 418, 190, 44, 34, 0.22],
    [256, 242, 134, 118, 38, 28, 0.55],
    [256, 228, 376, 112, 38, 28, 0.6],
    [256, 146, 192, 58, 30, 20, 0.9],
    [256, 142, 322, 58, 30, 20, 0.95],
  ];
  for (let i = 0; i < sprigs.length; i++) {
    const s = sprigs[i];
    drawSprig(s[0], s[1], s[2], s[3], s[4], s[5], s[6]);
  }

  const img = ctx.getImageData(0, 0, size, size);
  dilateRgbaBleed(img.data, size);
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}

/**
 * 256x512 seamless cool neutral greyish-brown bark texture (#463C38 -> #6A5D55),
 * vertical furrows, subtle knots, and delicate desaturated base moss.
 */
function buildBarkTexture(renderer: THREE.WebGLRenderer): THREE.CanvasTexture {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const d = img.data;
  const TAU = Math.PI * 2;

  for (let y = 0; y < h; y++) {
    const v = y / h;
    const ay = v * TAU;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const ax = u * TAU;
      // Seamless periodic multi-octave vertical furrow noise (tiles seamlessly in X and Y!)
      const warp = Math.sin(ay * 2.0 + Math.cos(ax * 2.0)) * 0.28 + Math.cos(ay * 4.0 - Math.sin(ax * 3.0)) * 0.14;
      const f1 = Math.sin(ax * 9.0 + warp * 4.5);
      const f2 = Math.sin(ax * 19.0 - warp * 3.2 + Math.sin(ay * 6.0) * 0.8);
      const f3 = Math.cos(ax * 37.0 + Math.cos(ay * 10.0) * 1.1);
      const plate = Math.sin(ay * 5.0 + f1 * 0.9) * 0.15;
      const ridge = clamp(0.50 + f1 * 0.24 + f2 * 0.14 + f3 * 0.06 + plate * 0.18, 0, 1);

      // Cool knot spots (subtle darker eye rings)
      const knotD = Math.hypot((u - 0.34 + 1.5) % 1.0 - 0.5, (v - 0.62) * 2.2);
      const knot = Math.exp(-knotD * knotD * 85.0) * 0.28;
      const t = clamp(ridge - knot, 0, 1);

      // Cool neutral grey-brown #463C38 -> #6A5D55 (never saturated orange)
      let r = 70 + (106 - 70) * t;
      let g = 60 + (93 - 60) * t;
      let b = 56 + (85 - 56) * t;

      // Subtle cool moss tint near base (remember canvas y=h-1 is bottom v=0)
      const bottomMask = clamp(1.0 - (1.0 - v) * 4.4, 0, 1);
      const mossPatch = clamp((Math.sin(ax * 5.0 + Math.cos(ay * 3.0)) * 0.5 + 0.5) * bottomMask - 0.18, 0, 1) * 0.52;
      r = r * (1.0 - mossPatch) + 74 * mossPatch;
      g = g * (1.0 - mossPatch) + 92 * mossPatch;
      b = b * (1.0 - mossPatch) + 70 * mossPatch;

      const idx = (y * w + x) * 4;
      d[idx] = Math.round(r);
      d[idx + 1] = Math.round(g);
      d[idx + 2] = Math.round(b);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}

/** Build a tapered tube segment with clean bark UV mapping (u=around, v=length). */
function buildTaperedBranchTube(
  points: THREE.Vector3[],
  rStart: number,
  rEnd: number,
  tubularSegs: number,
  radialSegs: number,
  uvVScale = 1.6,
  flareBase = 0.0,
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const geo = new THREE.TubeGeometry(curve, tubularSegs, 1.0, radialSegs, false);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const center = new THREE.Vector3();
  const ringStride = radialSegs + 1;

  for (let ti = 0; ti <= tubularSegs; ti++) {
    const t = ti / tubularSegs;
    curve.getPointAt(t, center);
    const baseR = rStart + (rEnd - rStart) * t;
    const flare = flareBase > 0 ? flareBase * Math.pow(1.0 - t, 4.0) : 0.0;
    const r = baseR + flare;
    for (let ri = 0; ri <= radialSegs; ri++) {
      const idx = ti * ringStride + ri;
      const vx = pos.getX(idx) - center.x;
      const vy = pos.getY(idx) - center.y;
      const vz = pos.getZ(idx) - center.z;
      pos.setXYZ(idx, center.x + vx * r, center.y + vy * r, center.z + vz * r);
      uv.setXY(idx, ri / radialSegs, t * uvVScale);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Create a gently domed curved 2x2 leaf/frond card (8 tris) with transferred outward
 * crown normals and `aCrownData` (x=interiorAO, y=relHeight, z=windWeight).
 */
function buildCurvedFoliageCard(
  cx: number,
  cy: number,
  cz: number,
  width: number,
  height: number,
  dome: number,
  quat: THREE.Quaternion,
  subCrownCenter: THREE.Vector3,
  crownCenter: THREE.Vector3,
  minY: number,
  maxY: number,
  windPhaseBias: number,
  normalUpBlend = 0.35,
  isPineFrond = false,
): THREE.BufferGeometry {
  const seg = 2; // 2x2 grid = 9 verts, 8 tris
  const verts = (seg + 1) * (seg + 1);
  const pos = new Float32Array(verts * 3);
  const norm = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const crownData = new Float32Array(verts * 3);
  const indices: number[] = [];

  const vTmp = new THREE.Vector3();
  const nTmp = new THREE.Vector3();

  let vi = 0;
  for (let iy = 0; iy <= seg; iy++) {
    const v = iy / seg; // 0 = base near twig, 1 = outer tip
    for (let ix = 0; ix <= seg; ix++) {
      const u = ix / seg;
      const lx = (u - 0.5) * width;
      const ly = isPineFrond ? v * height : (v - 0.5) * height;
      // Gentle dome/droop curve so cards keep lush volume even viewed near edge-on
      const cupX = 1.0 - Math.pow((u - 0.5) * 2.0, 2.0);
      const cupY = isPineFrond ? -v * v * dome * 1.15 : 1.0 - Math.pow((v - 0.5) * 2.0, 2.0);
      const lz = isPineFrond ? cupY + (cupX - 0.5) * dome * 0.45 : (cupX * 0.65 + cupY * 0.35 - 0.35) * dome;

      vTmp.set(lx, ly, lz).applyQuaternion(quat);
      const wx = cx + vTmp.x;
      const wy = cy + vTmp.y;
      const wz = cz + vTmp.z;

      pos[vi * 3] = wx;
      pos[vi * 3 + 1] = wy;
      pos[vi * 3 + 2] = wz;
      uv[vi * 2] = u;
      uv[vi * 2 + 1] = v;

      // Transferred spherical normal from sub-crown center blended upward (0.35)
      nTmp.set(wx - subCrownCenter.x, wy - subCrownCenter.y, wz - subCrownCenter.z);
      if (nTmp.lengthSq() < 1e-5) nTmp.set(0, 1, 0);
      else nTmp.normalize();
      nTmp.y = nTmp.y * (1.0 - normalUpBlend) + normalUpBlend;
      nTmp.normalize();
      norm[vi * 3] = nTmp.x;
      norm[vi * 3 + 1] = nTmp.y;
      norm[vi * 3 + 2] = nTmp.z;

      // aCrownData: x=interior AO (0.30..1.0), y=relative height (0..1), z=wind weight/phase
      const relH = clamp((wy - minY) / Math.max(0.1, maxY - minY), 0, 1);
      const distOut = Math.hypot(wx - crownCenter.x, (wy - crownCenter.y) * 0.85, wz - crownCenter.z);
      const radialAo = clamp((distOut - 0.45) / 2.6, 0, 1);
      const interiorAo = clamp(0.30 + radialAo * 0.46 + relH * 0.32, 0.30, 1.0);
      const edgeWeight = isPineFrond ? v : Math.max(0.15, Math.hypot(u - 0.5, v - 0.5) * 1.41);
      const windWeight = clamp(edgeWeight * (0.45 + relH * 0.55) * windPhaseBias, 0.08, 1.0);

      crownData[vi * 3] = interiorAo;
      crownData[vi * 3 + 1] = relH;
      crownData[vi * 3 + 2] = windWeight;
      vi++;
    }
  }

  const row = seg + 1;
  for (let iy = 0; iy < seg; iy++) {
    for (let ix = 0; ix < seg; ix++) {
      const a = iy * row + ix;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aCrownData', new THREE.BufferAttribute(crownData, 3));
  geo.setIndex(indices);
  return geo;
}

/** Prototype A trunk: curved tapered trunk with 4-5 flared roots below y=0 & 3 bifurcated branches. */
function buildBroadleafTrunkGeo(detail: 0 | 1): THREE.BufferGeometry {
  const high = detail === 0;
  const parts: THREE.BufferGeometry[] = [];
  const mainSeg = high ? 8 : 5;
  const radSeg = high ? 8 : 5;

  // Main curved tapered trunk anchored below ground (-0.55 u)
  parts.push(buildTaperedBranchTube([
    new THREE.Vector3(0, -0.55, 0),
    new THREE.Vector3(0.08, 1.25, 0.06),
    new THREE.Vector3(-0.14, 2.85, -0.05),
    new THREE.Vector3(-0.04, 4.35, 0.04),
  ], 0.42, 0.16, mainSeg, radSeg, 1.9, 0.24));

  // 5 (LOD0) / 4 (LOD1) flared roots plunging below y = 0 so slopes never expose flat bases
  const rootCount = high ? 5 : 4;
  for (let i = 0; i < rootCount; i++) {
    const a = (i / rootCount) * Math.PI * 2 + 0.35 + (i % 2) * 0.18;
    const reach = 0.88 + (i % 3) * 0.18;
    parts.push(buildTaperedBranchTube([
      new THREE.Vector3(Math.cos(a) * 0.22, 0.82, Math.sin(a) * 0.22),
      new THREE.Vector3(Math.cos(a) * reach * 0.56, 0.14, Math.sin(a) * reach * 0.56),
      new THREE.Vector3(Math.cos(a) * reach, -0.62, Math.sin(a) * reach),
    ], 0.22, 0.09, 3, high ? 5 : 4, 0.65));
  }

  // Bifurcated main branches reaching into the sub-crowns
  const branches: [THREE.Vector3[], number, number][] = [
    [
      [new THREE.Vector3(-0.06, 2.85, -0.02), new THREE.Vector3(-0.92, 3.85, 0.56), new THREE.Vector3(-1.72, 4.65, 0.88)],
      0.19, 0.075,
    ],
    [
      [new THREE.Vector3(-0.05, 3.05, -0.04), new THREE.Vector3(0.88, 4.02, -0.45), new THREE.Vector3(1.68, 4.82, -0.66)],
      0.18, 0.075,
    ],
    [
      [new THREE.Vector3(-0.08, 3.35, 0.02), new THREE.Vector3(0.18, 4.22, 0.86), new THREE.Vector3(0.42, 4.92, 1.56)],
      0.16, 0.068,
    ],
  ];
  if (high) {
    branches.push([
      [new THREE.Vector3(-0.06, 3.55, -0.06), new THREE.Vector3(-0.34, 4.45, -0.88), new THREE.Vector3(-0.62, 5.18, -1.52)],
      0.15, 0.065,
    ]);
  }
  for (let i = 0; i < branches.length; i++) {
    parts.push(buildTaperedBranchTube(branches[i][0], branches[i][1], branches[i][2], 3, high ? 5 : 4, 0.9));
  }

  return mergeGeos(parts);
}

/**
 * Prototype A canopy: 5 asymmetric sub-crowns of domed curved 2x2 leaf cards
 * (LOD0: 42 cards / LOD1: 20 wider cards), transferred normals + aCrownData.
 */
function buildBroadleafCanopyGeo(detail: 0 | 1): THREE.BufferGeometry {
  const high = detail === 0;
  const rng = createSeededRng(DAWN_TREE_SEED + (high ? 6101 : 6102));
  const subCrowns = [
    { x: 0.0, y: 6.38, z: 0.0, rx: 1.95, ry: 1.25, rz: 1.88, cards: high ? 11 : 5 },
    { x: -1.78, y: 5.05, z: 0.82, rx: 1.42, ry: 0.92, rz: 1.38, cards: high ? 8 : 4 },
    { x: 1.72, y: 5.22, z: -0.62, rx: 1.48, ry: 0.95, rz: 1.40, cards: high ? 8 : 4 },
    { x: 0.42, y: 5.18, z: 1.56, rx: 1.36, ry: 0.88, rz: 1.32, cards: high ? 8 : 4 },
    { x: -0.58, y: 5.42, z: -1.52, rx: 1.38, ry: 0.90, rz: 1.35, cards: high ? 7 : 3 },
  ];
  const crownCenter = new THREE.Vector3(0.0, 5.42, 0.0);
  const subCenter = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const cardGeos: THREE.BufferGeometry[] = [];
  const scaleBoost = high ? 1.0 : 1.28;

  for (let si = 0; si < subCrowns.length; si++) {
    const sc = subCrowns[si];
    subCenter.set(sc.x, sc.y, sc.z);
    for (let ci = 0; ci < sc.cards; ci++) {
      // Fibonacci-like distribution over sub-crown shell with slight radial jitter
      const u = (ci + 0.5) / sc.cards;
      const phi = Math.acos(clamp(1.0 - u * 1.48, -0.75, 0.96));
      const theta = ci * 2.39996 + si * 1.15 + (rng() - 0.5) * 0.45;
      const rMul = 0.52 + rng() * 0.46;
      const lx = Math.sin(phi) * Math.cos(theta) * sc.rx * rMul;
      const ly = Math.cos(phi) * sc.ry * rMul;
      const lz = Math.sin(phi) * Math.sin(theta) * sc.rz * rMul;

      const wx = sc.x + lx;
      const wy = sc.y + ly;
      const wz = sc.z + lz;

      // Orient card outward from sub-crown center with painterly random twist
      const outDir = new THREE.Vector3(lx, ly * 0.8 + 0.45, lz).normalize();
      q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), outDir);
      e.set((rng() - 0.5) * 0.62, (rng() - 0.5) * 0.65, rng() * Math.PI * 2);
      q.multiply(new THREE.Quaternion().setFromEuler(e));

      const w = (2.15 + rng() * 0.82) * scaleBoost;
      const h = (2.05 + rng() * 0.78) * scaleBoost;
      const dome = 0.52 + rng() * 0.28;
      cardGeos.push(
        buildCurvedFoliageCard(
          wx, wy, wz, w, h, dome, q,
          subCenter, crownCenter, 3.8, 8.2,
          0.62 + rng() * 0.38, 0.35, false,
        ),
      );
    }
  }

  return mergeGeos(cardGeos);
}

/** Prototype B trunk: tall tapered slightly curved pine trunk with 4 flared roots below y=0. */
function buildPineTrunkGeo(detail: 0 | 1): THREE.BufferGeometry {
  const high = detail === 0;
  const parts: THREE.BufferGeometry[] = [];
  parts.push(buildTaperedBranchTube([
    new THREE.Vector3(0, -0.58, 0),
    new THREE.Vector3(0.18, 2.35, 0.06),
    new THREE.Vector3(-0.14, 5.45, -0.10),
    new THREE.Vector3(0.06, 8.95, 0.04),
  ], 0.36, 0.08, high ? 8 : 5, high ? 7 : 5, 2.5, 0.20));

  const rootCount = high ? 4 : 3;
  for (let i = 0; i < rootCount; i++) {
    const a = (i / rootCount) * Math.PI * 2 + 0.55;
    const reach = 0.82 + (i % 2) * 0.16;
    parts.push(buildTaperedBranchTube([
      new THREE.Vector3(Math.cos(a) * 0.18, 0.72, Math.sin(a) * 0.18),
      new THREE.Vector3(Math.cos(a) * reach * 0.55, 0.10, Math.sin(a) * reach * 0.55),
      new THREE.Vector3(Math.cos(a) * reach, -0.60, Math.sin(a) * reach),
    ], 0.18, 0.07, 3, 4, 0.55));
  }
  return mergeGeos(parts);
}

/**
 * Prototype B canopy: 7 irregular spiral whorls of drooping curved pineFrondTex cards
 * (24% -> 100% height, 5-7 fronds/tier tilted down 20-35 deg), transferred normals + aCrownData.
 */
function buildPineCanopyGeo(detail: 0 | 1): THREE.BufferGeometry {
  const high = detail === 0;
  const rng = createSeededRng(DAWN_TREE_SEED + (high ? 6201 : 6202));
  const tiers = [
    { y: 2.65, r: 3.15, fronds: high ? 7 : 4, cx: 0.12, cz: 0.04, droop: 0.52 },
    { y: 3.85, r: 2.82, fronds: high ? 7 : 3, cx: 0.05, cz: -0.02, droop: 0.48 },
    { y: 5.05, r: 2.42, fronds: high ? 6 : 3, cx: -0.08, cz: -0.06, droop: 0.44 },
    { y: 6.18, r: 2.02, fronds: high ? 6 : 3, cx: -0.10, cz: -0.04, droop: 0.40 },
    { y: 7.25, r: 1.60, fronds: high ? 6 : 3, cx: -0.04, cz: 0.02, droop: 0.34 },
    { y: 8.20, r: 1.18, fronds: high ? 5 : 3, cx: 0.02, cz: 0.03, droop: 0.24 },
    { y: 9.02, r: 0.72, fronds: high ? 5 : 2, cx: 0.05, cz: 0.04, droop: -0.35 },
  ];
  const crownCenter = new THREE.Vector3(0.0, 5.8, 0.0);
  const subCenter = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const qTilt = new THREE.Quaternion();
  const qRoll = new THREE.Quaternion();
  const xAxis = new THREE.Vector3(1, 0, 0);
  const yAxis = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3(0, 0, 1);
  const cardGeos: THREE.BufferGeometry[] = [];
  const scaleBoost = high ? 1.0 : 1.24;

  for (let ti = 0; ti < tiers.length; ti++) {
    const t = tiers[ti];
    const phaseOff = ti * 0.73;
    subCenter.set(t.cx, t.y - 0.55, t.cz);
    for (let fi = 0; fi < t.fronds; fi++) {
      const ang = phaseOff + (fi / t.fronds) * Math.PI * 2 + (rng() - 0.5) * 0.46;
      const yOff = (rng() - 0.5) * 0.42;
      const fLen = t.r * (0.94 + rng() * 0.28) * scaleBoost;
      const fWid = Math.max(1.25, t.r * (0.64 + rng() * 0.16) * scaleBoost);
      const droop = t.droop + (rng() - 0.5) * 0.14; // ~20-35 deg downward pitch

      // Rotate local +Y outward along radial azimuth, then droop around local X
      q.setFromAxisAngle(yAxis, ang);
      qTilt.setFromAxisAngle(xAxis, Math.PI * 0.5 + droop);
      qRoll.setFromAxisAngle(zAxis, (rng() - 0.5) * 0.34);
      q.multiply(qTilt).multiply(qRoll);

      cardGeos.push(
        buildCurvedFoliageCard(
          t.cx + Math.sin(ang) * 0.08,
          t.y + yOff,
          t.cz + Math.cos(ang) * 0.08,
          fWid,
          fLen,
          0.42 + (1.0 - ti / tiers.length) * 0.36,
          q,
          subCenter,
          crownCenter,
          2.1,
          9.9,
          0.58 + rng() * 0.42,
          0.35,
          true,
        ),
      );
    }
  }

  return mergeGeos(cardGeos);
}

/**
 * Windrise-inspired Hero Landmark trunk: thick twisted trunk, 5 pronounced gnarled roots
 * extending deep below y=0, and 6 wide horizontal spreading boughs.
 */
function buildHeroBroadleafTrunkGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(buildTaperedBranchTube([
    new THREE.Vector3(0, -0.85, 0),
    new THREE.Vector3(0.24, 1.35, 0.12),
    new THREE.Vector3(-0.28, 3.05, -0.18),
    new THREE.Vector3(0.08, 4.95, 0.06),
  ], 0.72, 0.30, 10, 10, 2.1, 0.38));

  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.25;
    const reach = 1.95 + (i % 2) * 0.42;
    parts.push(buildTaperedBranchTube([
      new THREE.Vector3(Math.cos(a) * 0.38, 1.25, Math.sin(a) * 0.38),
      new THREE.Vector3(Math.cos(a + 0.12) * reach * 0.56, 0.18, Math.sin(a + 0.12) * reach * 0.56),
      new THREE.Vector3(Math.cos(a) * reach, -0.92, Math.sin(a) * reach),
    ], 0.38, 0.13, 4, 6, 0.9));
  }

  // 6 sweeping horizontal Windrise boughs
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.18;
    const reach = 3.85 + (i % 2) * 0.85;
    const midY = 4.35 + (i % 3) * 0.35;
    const tipY = 5.45 + (i % 2) * 0.58;
    parts.push(buildTaperedBranchTube([
      new THREE.Vector3(Math.cos(a) * 0.16, 3.45 + (i % 2) * 0.28, Math.sin(a) * 0.16),
      new THREE.Vector3(Math.cos(a + 0.18) * reach * 0.54, midY, Math.sin(a + 0.18) * reach * 0.54),
      new THREE.Vector3(Math.cos(a) * reach, tipY, Math.sin(a) * reach),
    ], 0.28, 0.11, 5, 6, 1.3));
  }

  return mergeGeos(parts);
}

/** Windrise-inspired Hero Landmark umbrella canopy (~86 curved leaf cards). */
function buildHeroBroadleafCanopyGeo(): THREE.BufferGeometry {
  const rng = createSeededRng(DAWN_TREE_SEED + 6301);
  const subCrowns = [
    { x: 0.0, y: 7.45, z: 0.0, rx: 3.15, ry: 1.55, rz: 3.05, cards: 16 },
    { x: -3.65, y: 5.95, z: 1.25, rx: 2.35, ry: 1.15, rz: 2.25, cards: 10 },
    { x: 3.72, y: 6.18, z: -0.95, rx: 2.40, ry: 1.18, rz: 2.28, cards: 10 },
    { x: 0.85, y: 6.08, z: 3.65, rx: 2.22, ry: 1.10, rz: 2.18, cards: 10 },
    { x: -1.15, y: 6.28, z: -3.52, rx: 2.25, ry: 1.12, rz: 2.15, cards: 10 },
    { x: -2.95, y: 6.45, z: -2.55, rx: 2.10, ry: 1.05, rz: 2.05, cards: 10 },
    { x: 3.05, y: 6.38, z: 2.48, rx: 2.10, ry: 1.05, rz: 2.05, cards: 10 },
    { x: 0.15, y: 8.15, z: -0.15, rx: 2.15, ry: 1.02, rz: 2.05, cards: 10 },
  ];
  const crownCenter = new THREE.Vector3(0.0, 6.25, 0.0);
  const subCenter = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const cardGeos: THREE.BufferGeometry[] = [];

  for (let si = 0; si < subCrowns.length; si++) {
    const sc = subCrowns[si];
    subCenter.set(sc.x, sc.y, sc.z);
    for (let ci = 0; ci < sc.cards; ci++) {
      const u = (ci + 0.5) / sc.cards;
      const phi = Math.acos(clamp(1.0 - u * 1.42, -0.68, 0.96));
      const theta = ci * 2.39996 + si * 0.95 + (rng() - 0.5) * 0.4;
      const rMul = 0.50 + rng() * 0.50;
      const lx = Math.sin(phi) * Math.cos(theta) * sc.rx * rMul;
      const ly = Math.cos(phi) * sc.ry * rMul;
      const lz = Math.sin(phi) * Math.sin(theta) * sc.rz * rMul;

      const outDir = new THREE.Vector3(lx, ly * 0.8 + 0.48, lz).normalize();
      q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), outDir);
      e.set((rng() - 0.5) * 0.58, (rng() - 0.5) * 0.62, rng() * Math.PI * 2);
      q.multiply(new THREE.Quaternion().setFromEuler(e));

      cardGeos.push(
        buildCurvedFoliageCard(
          sc.x + lx, sc.y + ly, sc.z + lz,
          2.65 + rng() * 0.95, 2.55 + rng() * 0.90, 0.65 + rng() * 0.28,
          q, subCenter, crownCenter, 4.6, 9.6,
          0.55 + rng() * 0.45, 0.35, false,
        ),
      );
    }
  }
  return mergeGeos(cardGeos);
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

/**
 * Anime cutout foliage card shader (alphaTest 0.44, DoubleSide, depthWrite true):
 * interior-to-exterior AO contrast driven by aCrownData.x/.y, backlit SSS glow,
 * 2-layer wind (respects pausedRef via simTime), and Bayer 4x4 LOD crossfade.
 */
function createTreeCanopyMaterial(
  sunDir: THREE.Vector3,
  foliageTex: THREE.Texture,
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
      uFoliageMap: { value: foliageTex },
      uColDark: { value: new THREE.Color(darkHex) },
      uColMid: { value: new THREE.Color(midHex) },
      uColLight: { value: new THREE.Color(lightHex) },
      uFadeMin: { value: fadeMinDist },
      uFadeMax: { value: fadeMaxDist },
    },
    side: THREE.DoubleSide,
    alphaTest: 0.44,
    transparent: false,
    depthWrite: true,
    vertexShader: /* glsl */ `
      uniform float uTime;
      attribute vec3 aCrownData;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      varying vec3 vCrownData;
      varying float vCamDist;
      varying float vTreeSeed;
      varying vec3 vInstColor;

      void main() {
        vUv = uv;
        vCrownData = aCrownData;
        #ifdef USE_INSTANCING_COLOR
          vInstColor = instanceColor;
        #else
          vInstColor = vec3(1.0);
        #endif
        vec4 baseW = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        vTreeSeed = fract(sin(dot(baseW.xz, vec2(12.9898, 78.233))) * 43758.5453);

        // 2-layer organic wind (slow crown sway + fine fluttering tip motion scaled by aCrownData.z)
        float crownSway = sin(uTime * 1.1 + baseW.x * 0.14 + baseW.z * 0.11) * 0.18;
        float topMask = clamp(aCrownData.y, 0.0, 1.0);
        float tipFlutter = sin(uTime * 3.6 + baseW.x * 0.37 + aCrownData.z * 6.28318 + position.y * 1.15) * 0.085 * aCrownData.z;

        vec3 p = position;
        p.x += crownSway * (0.35 + topMask * 0.65) + tipFlutter;
        p.z += crownSway * 0.48 * (0.35 + topMask * 0.65) + tipFlutter * 0.55;
        p.y += tipFlutter * 0.35;

        vec4 worldPos = modelMatrix * instanceMatrix * vec4(p, 1.0);
        vWorldPos = worldPos.xyz;
        vCamDist = length(worldPos.xyz - cameraPosition);
        // Keep transferred outward crown normals for both front & back faces (zero flat flips)
        vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform sampler2D uFoliageMap;
      uniform vec3 uColDark;
      uniform vec3 uColMid;
      uniform vec3 uColLight;
      uniform float uFadeMin;
      uniform float uFadeMax;

      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      varying vec3 vCrownData;
      varying float vCamDist;
      varying float vTreeSeed;
      varying vec3 vInstColor;

      ${SHARED_ANIME_GLSL}

      void main() {
        vec4 tex = texture2D(uFoliageMap, vUv);
        if (tex.a < 0.44) discard;

        // Complementary Bayer 4x4 crossfade (zero sky holes at LOD0<->LOD1<->LOD2 seams!)
        float dIn = uFadeMin <= 0.0 ? 1.0 : smoothstep(uFadeMin - ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, uFadeMin + ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, vCamDist);
        float dOut = 1.0 - smoothstep(uFadeMax - ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, uFadeMax + ${ (LOD_CROSSFADE_BAND * 0.5).toFixed(1) }, vCamDist);
        if (dIn < 0.01 || dOut < 0.01) discard;
        float bayer = bayer4x4Shared(gl_FragCoord.xy);
        if (dIn < 0.99 && bayer >= dIn) discard;
        if (dOut < 0.99 && bayer < 1.0 - dOut) discard;

        // Decode painted sRGB atlas to linear for exact light/tint response
        vec3 leafTex = pow(max(tex.rgb, vec3(0.0)), vec3(2.2));
        float texLum = clamp(dot(leafTex, vec3(0.299, 0.587, 0.114)), 0.42, 1.15);

        vec3 n = normalize(vNormalW);
        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);

        float crownAo = clamp(vCrownData.x, 0.30, 1.0);
        float relH = clamp(vCrownData.y, 0.0, 1.0);
        float ndl = dot(n, sun) * 0.5 + 0.5 + (texLum - 0.72) * 0.24;

        float band1 = smoothstep(0.30, 0.48, ndl * mix(0.76, 1.08, crownAo));
        float band2 = smoothstep(0.58, 0.76, ndl * mix(0.84, 1.10, crownAo));

        vec3 col = mix(uColDark, uColMid, band1 * mix(0.46, 1.0, crownAo));
        col = mix(col, uColLight, band2 * clamp(relH * 0.58 + crownAo * 0.48, 0.15, 0.96));

        #ifdef USE_INSTANCING_COLOR
          // Luminance-preserving zone tint so emerald, meadow, lime, pine-blue & golden amber stay cohesive
          float lum = dot(col, vec3(0.299, 0.587, 0.114));
          float instLum = max(dot(vInstColor, vec3(0.299, 0.587, 0.114)), 0.001);
          float depthBias = mix(0.84, 1.14, clamp(instLum / 0.45, 0.0, 1.0));
          vec3 tinted = vInstColor * (lum / instLum) * depthBias;
          col = mix(col, tinted, 0.80);
        #endif

        // Preserve delicate painterly leaf-vein & back-layer depth variation from atlas
        col *= mix(0.80, 1.14, clamp((texLum - 0.42) / 0.62, 0.0, 1.0));
        col *= mix(vec3(0.95, 0.99, 0.97), vec3(1.04, 1.02, 0.94), vTreeSeed);

        // Deep blue-green heart (~shadowTint * 0.58-0.72) vs warm sunlit outer crown
        float dayPop = smoothstep(-0.04, 0.28, uCycleSunY);
        vec3 deepHeart = mix(uCycleShadowTint * 0.58, vec3(0.20, 0.46, 0.58), dayPop * 0.28);
        vec3 outerShade = mix(uCycleShadowTint * 0.72, vec3(0.34, 0.60, 0.76), dayPop * 0.34);
        vec3 cShade = mix(deepHeart, outerShade, smoothstep(0.32, 0.85, crownAo));
        vec3 cLit = mix(uCycleKeyCol * 1.12, vec3(1.16, 1.14, 0.88), dayPop * 0.44);
        cLit = mix(cLit, vec3(0.62, 0.86, 1.18), uCycleMoonFactor * 0.72);
        col = mix(col * cShade, col * cLit, mix(band1, band2, 0.52));
        col *= mix(0.56, 1.08, clamp(uCycleLightScale, 0.0, 1.0));

        // Backlit SSS translucency on outer sunlit foliage edges (viewDir = camera -> frag)
        float outerMask = smoothstep(0.55, 0.95, crownAo);
        float backSun = pow(max(dot(viewDir, sun), 0.0), 3.0);
        float rim = pow(1.0 - max(dot(n, -viewDir), 0.0), 2.5);
        vec3 sssCol = mix(vec3(0.58, 0.86, 0.18), uCycleKeyCol * 0.70, uCycleMoonFactor);
        col += sssCol * backSun * (0.20 + 0.34 * outerMask) * mix(0.36, 1.0, dayPop);
        col += mix(uCycleKeyCol, vec3(1.0, 0.95, 0.74), 0.35) * rim * mix(0.12, 0.22, outerMask);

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
  barkTex: THREE.Texture,
  fadeMaxDist: number,
  fadeMinDist: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uBarkMap: { value: barkTex },
      uBarkTint: { value: new THREE.Color(0xdad2cc) },
      uFadeMin: { value: fadeMinDist },
      uFadeMax: { value: fadeMaxDist },
    },
    side: THREE.FrontSide,
    vertexShader: /* glsl */ `
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec2 vUv;
      varying float vLocalY;
      varying float vCamDist;
      void main() {
        vUv = uv;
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
      uniform sampler2D uBarkMap;
      uniform vec3 uBarkTint;
      uniform float uFadeMin;
      uniform float uFadeMax;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying vec2 vUv;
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

        vec3 barkLinear = pow(max(texture2D(uBarkMap, vUv * vec2(1.0, 1.35)).rgb, vec3(0.0)), vec3(2.2)) * uBarkTint;
        vec3 n = normalize(vNormalW);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);
        float ndl = smoothstep(0.02, 0.28, dot(n, normalize(uSunDir)));
        float rootAo = smoothstep(-0.25, 0.95, vLocalY);
        float crownAo = 1.0 - smoothstep(3.0, 5.2, vLocalY) * 0.36;
        vec3 litBark = barkLinear * 1.32 * mix(uCycleKeyCol, vec3(1.0), 0.48);
        vec3 shadeBark = barkLinear * mix(vec3(0.22, 0.26, 0.34), uCycleShadowTint * 0.68, 0.58);
        vec3 col = mix(shadeBark, litBark, ndl) * mix(0.58, 1.0, rootAo) * crownAo * mix(0.56, 1.06, clamp(uCycleLightScale, 0.0, 1.0));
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
        vec3 shade = uCycleShadowTint * base * 0.68;
        vec3 lit = base * mix(uCycleKeyCol * 1.12, vec3(1.12, 1.08, 0.90), smoothstep(0.12, 0.40, uCycleSunY) * 0.4);
        vec3 col = mix(shade, lit, ndl) * mix(0.56, 1.06, clamp(uCycleLightScale, 0.0, 1.0));
        col = applyAerialPerspective(col, vWorldPos, viewDir, sun);
        col = applyAnimeColorGrade(col);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createLargeRockMaterial(
  sunDir: THREE.Vector3,
  rockAlbedoTex: THREE.DataTexture,
  rockNormalTex: THREE.DataTexture,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: sunDir.clone().normalize() },
      uRockAlbedoMap: { value: rockAlbedoTex },
      uRockNormalMap: { value: rockNormalTex },
      uRockUvScale: { value: 0.085 },
      uRockLight: { value: new THREE.Color(0xb5c1cf) },
      uRockMid: { value: new THREE.Color(0x768292) },
      uRockShade: { value: new THREE.Color(0x3a4558) },
      uOuterShade: { value: new THREE.Color(0x2b3444) },
      uMoss: { value: new THREE.Color(0x69ca42) },
      uMossShade: { value: new THREE.Color(0x398c36) },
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
      uniform sampler2D uRockAlbedoMap;
      uniform sampler2D uRockNormalMap;
      uniform float uRockUvScale;
      uniform vec3 uRockLight;
      uniform vec3 uRockMid;
      uniform vec3 uRockShade;
      uniform vec3 uOuterShade;
      uniform vec3 uMoss;
      uniform vec3 uMossShade;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      varying float vLocalY;

      ${SHARED_ANIME_GLSL}

      void main() {
        vec3 n = normalize(vNormalW);
        vec3 sun = normalize(uSunDir);
        vec3 viewDir = normalize(vWorldPos - cameraPosition);

        // Fast pruned triplanar sampling using cool slate-grey baked rockAlbedoTex / rockNormalTex
        vec3 triW = pow(abs(n), vec3(4.0));
        triW /= max(triW.x + triW.y + triW.z, 1e-4);
        triW = max(triW - 0.08, vec3(0.0));
        triW /= max(triW.x + triW.y + triW.z, 1e-4);
        float uvS = uRockUvScale;
        vec3 rock = vec3(0.0);
        vec3 nPerturb = vec3(0.0);
        if (triW.x > 0.001) {
          vec2 uvX = vWorldPos.zy * uvS;
          rock += texture2D(uRockAlbedoMap, uvX).rgb * triW.x;
          vec3 tX = texture2D(uRockNormalMap, uvX).rgb * 2.0 - 1.0;
          nPerturb += vec3(0.0, tX.y, tX.x) * triW.x;
        }
        if (triW.z > 0.001) {
          vec2 uvZ = vWorldPos.xy * uvS;
          rock += texture2D(uRockAlbedoMap, uvZ).rgb * triW.z;
          vec3 tZ = texture2D(uRockNormalMap, uvZ).rgb * 2.0 - 1.0;
          nPerturb += vec3(tZ.x, tZ.y, 0.0) * triW.z;
        }
        if (triW.y > 0.001) {
          vec2 uvY = vWorldPos.xz * uvS;
          rock += texture2D(uRockAlbedoMap, uvY).rgb * triW.y;
          vec3 tY = texture2D(uRockNormalMap, uvY).rgb * 2.0 - 1.0;
          nPerturb += vec3(tY.x, 0.0, tY.y) * triW.y;
        }
        vec3 nRock = normalize(n + nPerturb * 0.45);
        // Subtle bevel highlight accent along facet crests (#9AA7B8 -> #B5C1CF)
        float bevel = pow(1.0 - abs(dot(n, viewDir)), 2.2) * smoothstep(0.0, 0.7, n.y + 0.35);
        rock = mix(rock, uRockLight, bevel * 0.16);

        // Crisp green meadow cap ending sharply on rock ledge (normal.y 0.68..0.80)
        float mossNoise = (sin(vWorldPos.x * 0.42 + vWorldPos.z * 0.36) * 0.028);
        float mossSlope = n.y + mossNoise;
        float mossMask = smoothstep(0.68, 0.80, mossSlope);
        float mossVar = 0.5 + 0.5 * sin(vWorldPos.x * 0.22 + vWorldPos.z * 0.19);
        vec3 grassCap = mix(uMossShade, uMoss, 0.45 + 0.55 * mossVar);
        rock = mix(rock, grassCap, mossMask * 0.94);

        // Tight cool blue-slate AO band directly underneath overhanging grass lip (normal.y 0.56..0.72)
        float rockLipAo = smoothstep(0.56, 0.66, mossSlope) * (1.0 - smoothstep(0.68, 0.77, mossSlope)) * 0.24;
        rock *= mix(vec3(1.0), vec3(0.74, 0.80, 0.88), rockLipAo);

        // Dark occlusion grounding base where rock sinks into terrain
        float baseAo = smoothstep(-0.35, 0.42, vLocalY);
        float ndl = dot(mix(nRock, n, mossMask), sun);
        float mainBand = smoothstep(0.02, 0.16, ndl);
        float outerMask = smoothstep(-0.42, -0.15, ndl);
        // Deep cool slate-blue shadow faces (zero washed grey or muddy brown!)
        vec3 coolShadow = mix(uOuterShade * 0.72, uCycleShadowTint * 0.72, 0.65);
        coolShadow = mix(coolShadow, uRockShade * 0.68, outerMask * 0.25);
        vec3 litTint = mix(uCycleKeyCol * 1.08, vec3(1.08, 1.10, 1.12), 0.35);
        vec3 col = mix(rock * coolShadow, rock * litTint, mainBand) * mix(0.54, 1.0, baseAo);
        col *= mix(0.56, 1.08, clamp(uCycleLightScale, 0.0, 1.0));

        // Crisp anime slate rim + subtle facet specular
        vec3 halfVec = normalize(sun - viewDir);
        col += mix(uRockLight, uCycleKeyCol, 0.5) * pow(max(dot(nRock, halfVec), 0.0), 22.0) * mainBand * (1.0 - mossMask) * 0.16;
        float rim = pow(1.0 - max(dot(n, -viewDir), 0.0), 3.0);
        col += mix(uCycleKeyCol, uCycleInscatterCol, 0.4) * rim * smoothstep(-0.05, 0.8, dot(viewDir, sun)) * mix(0.14, 0.22, uCycleMoonFactor);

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
// 4 ANGULAR SCULPTED CLIFF/CURB/SLAB/BOULDER PROTOTYPES + RUSTIC PROPS
// (Zero Math.random(), indexed bevelled geometry, grounded bottom pivots)
// ============================================================================

/** Prototype 1: Tapered mountain buttress wedge (wide base, narrow crest, sloped rear leans into cliff). */
function buildCliffWallGeo(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1.0, 1.0, 1.0, 5, 4, 3);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i); // -0.5..+0.5
    let y = pos.getY(i); // -0.5..+0.5
    let z = pos.getZ(i); // -0.5..+0.5 (+Z faces downhill, -Z buries into hillside)
    const tY = y + 0.5; // 0 bottom .. 1 crest
    // Wide flared root tapering sharply to a narrow jagged crest (zero rectangular pillar silhouette!)
    const widthScale = 1.38 - tY * 0.78 - tY * tY * 0.04;
    const depthScale = 1.28 - tY * 0.80;
    // Lean front (+Z) strongly back toward -Z (~24°) as height rises so it hugs the slope
    const slopeLean = -tY * 0.42;
    const facet = Math.sin(x * 7.8 + y * 5.2) * 0.06 + Math.cos(x * 12.1 - z * 4.5) * 0.035;
    const ridgeBreak = tY > 0.75 ? Math.sin(x * 9.5 + 0.6) * 0.055 * ((tY - 0.75) / 0.25) : 0.0;
    x *= widthScale;
    z = z * depthScale + slopeLean + (z > 0 ? facet : facet * 0.35);
    y = y + ridgeBreak - (z > 0 && tY > 0.82 ? 0.04 : 0.0);
    // Pivot bottom at y = 0 for predictable 48–54% vertical sink + horizontal back-embed
    pos.setXYZ(i, x, y + 0.5, z);
  }
  g.computeVertexNormals();
  return g;
}

/** Prototype 2: Low elongated fractured rocky curb / meadow step (1.0–2.2 u high). */
function buildMeadowCurbGeo(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1.0, 1.0, 1.0, 6, 2, 2);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const tY = y + 0.5;
    const slabBreak = Math.sin(x * 10.5) * 0.08 + Math.cos(x * 17.3 + 1.2) * 0.04;
    const zJitter = (Math.sin(x * 8.2 + tY * 3.1) * 0.12) + (z > 0 ? (tY * 0.09) : 0);
    // Keep top relatively flat so green grass cap pops cleanly across the step lip
    if (y > 0.35) {
      y = 0.5 + slabBreak * 0.35;
    }
    z = z * (1.0 + (1.0 - tY) * 0.25) + zJitter;
    pos.setXYZ(i, x, y + 0.5, z);
  }
  g.computeVertexNormals();
  return g;
}

/** Prototype 3: Asymmetric embedded crag spur wedge leaning back into the hillside. */
function buildDiagonalSlabGeo(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1.0, 1.0, 1.0, 3, 4, 2);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const tY = y + 0.5;
    // Broad anchored base tapering to a sharp asymmetric crest fin leaning back into -Z
    x = x * (1.24 - tY * 0.88) + tY * 0.30;
    z = z * (1.16 - tY * 0.82) - tY * 0.36 + Math.sin(y * 6.5 + x * 4.2) * 0.06;
    y += Math.max(0, x) * 0.14 - tY * tY * 0.05;
    pos.setXYZ(i, x, y + 0.5, z);
  }
  g.computeVertexNormals();
  return g;
}

/** Prototype 4: Angular faceted meadow boulder (1–3.5 u) for clusters beside trails & trees. */
function buildMeadowBoulderGeo(): THREE.BufferGeometry {
  const g = new THREE.DodecahedronGeometry(0.65, 1);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const n = hash2d(x * 3.1 + z * 1.9, y * 4.3 - x * 1.7);
    const k = 0.84 + n * 0.28;
    // Flatten top softly for clean grass cap
    y = y > 0.32 ? 0.32 + (y - 0.32) * 0.42 : y * 0.78;
    pos.setXYZ(i, x * 1.24 * k, (y + 0.44) * k, z * 1.05 * k);
  }
  g.computeVertexNormals();
  return g;
}

/** Rustic wooden fence segment (3 crooked posts + 2 irregular crossbars, bottom sunk). */
function buildRusticFenceGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const xs = [-1.45, 0.0, 1.45];
  const tilts = [-0.07, 0.04, 0.06];
  for (let i = 0; i < xs.length; i++) {
    const post = new THREE.BoxGeometry(0.16, 1.55, 0.16);
    post.rotateZ(tilts[i]);
    post.translate(xs[i], 0.52, (i - 1) * 0.04);
    parts.push(post);
  }
  const railTop = new THREE.BoxGeometry(3.35, 0.12, 0.08);
  railTop.rotateZ(0.03);
  railTop.translate(0, 1.02, 0.09);
  parts.push(railTop);
  const railLow = new THREE.BoxGeometry(3.25, 0.11, 0.08);
  railLow.rotateZ(-0.025);
  railLow.translate(0.04, 0.52, 0.09);
  parts.push(railLow);
  return mergeGeos(parts);
}

/** Broken wooden cartwheel leaning against weathered barrel & crate (lightweight One Piece vignette). */
function buildCartCrateGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const crate = new THREE.BoxGeometry(0.95, 0.78, 0.85);
  crate.rotateY(0.28);
  crate.translate(-0.22, 0.34, 0);
  parts.push(crate);

  const barrel = new THREE.CylinderGeometry(0.36, 0.39, 0.92, 8);
  barrel.translate(0.62, 0.42, 0.18);
  parts.push(barrel);

  const wheel = new THREE.TorusGeometry(0.56, 0.08, 6, 12);
  wheel.rotateY(0.35);
  wheel.rotateX(-0.34);
  wheel.translate(-0.25, 0.48, 0.55);
  parts.push(wheel);
  for (let s = 0; s < 4; s++) {
    const spoke = new THREE.BoxGeometry(1.06, 0.06, 0.05);
    spoke.rotateZ((s * Math.PI) / 4);
    spoke.rotateY(0.35);
    spoke.rotateX(-0.34);
    spoke.translate(-0.25, 0.48, 0.55);
    parts.push(spoke);
  }
  return mergeGeos(parts);
}

/** Fallen mossy log + cut tree stump vignette. */
function buildLogStumpGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const log = new THREE.CylinderGeometry(0.28, 0.33, 2.85, 7);
  log.rotateZ(Math.PI * 0.5 + 0.04);
  log.rotateY(0.22);
  log.translate(0.25, 0.22, 0);
  parts.push(log);

  const stump = new THREE.CylinderGeometry(0.36, 0.46, 0.68, 7);
  stump.translate(-1.35, 0.26, 0.42);
  parts.push(stump);
  return mergeGeos(parts);
}

/** Trail signpost with 2 angled direction boards. */
function buildSignpostGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const pole = new THREE.BoxGeometry(0.16, 2.55, 0.16);
  pole.rotateZ(0.03);
  pole.translate(0, 1.05, 0);
  parts.push(pole);

  const b1 = new THREE.BoxGeometry(1.18, 0.26, 0.06);
  b1.rotateY(0.22);
  b1.rotateZ(0.05);
  b1.translate(0.45, 2.02, 0.10);
  parts.push(b1);

  const b2 = new THREE.BoxGeometry(1.02, 0.24, 0.06);
  b2.rotateY(-0.55);
  b2.rotateZ(-0.04);
  b2.translate(-0.35, 1.66, 0.10);
  parts.push(b2);
  return mergeGeos(parts);
}

/** Stacked slate stone cairn marker (uses cool slate rockMat). */
function buildCairnGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const tiers = [
    { y: 0.18, sx: 0.72, sy: 0.34, sz: 0.62, ry: 0.1 },
    { y: 0.48, sx: 0.52, sy: 0.26, sz: 0.46, ry: 0.7 },
    { y: 0.72, sx: 0.36, sy: 0.20, sz: 0.32, ry: 1.4 },
    { y: 0.90, sx: 0.22, sy: 0.16, sz: 0.20, ry: 2.1 },
  ];
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i];
    const g = new THREE.DodecahedronGeometry(0.55, 0);
    g.scale(t.sx, t.sy, t.sz);
    g.rotateY(t.ry);
    g.translate(0, t.y, 0);
    parts.push(g);
  }
  return mergeGeos(parts);
}

// ============================================================================
// ZERO-GC EXACT LOCAL-SPACE TRIANGLE ROCK COLLIDERS + 2D SPATIAL HASH GRID
// (Covers rockMeshes0/1, cliffWall, meadowCurb, diagonalSlab, meadowBoulder, cairn)
// ============================================================================

const ROCK_GRID_CELL = 24.0;
const ROCK_BODY_RADIUS = 0.42;
const ROCK_BODY_HEIGHT = 1.75;
const ROCK_STEP_UP = 0.42;
const ROCK_WALKABLE_NY = 0.55;
const ROCK_MIN_HEIGHT = 0.25;
const ROCK_MIN_RADIUS_OR_H = 0.32;

interface RockProtoTris {
  /** Flat world-ready local triangle vertices [ax,ay,az, bx,by,bz, cx,cy,cz, ...]. */
  triVerts: Float32Array;
  /** Flat unit outward local face normals [nx,ny,nz, ...]. */
  triNormals: Float32Array;
  triCount: number;
  localMinX: number;
  localMaxX: number;
  localMinY: number;
  localMaxY: number;
  localMinZ: number;
  localMaxZ: number;
}

interface RockCollider {
  proto: RockProtoTris;
  /** Exact final world matrix (elements column-major) matching the InstancedMesh. */
  matE: Float32Array;
  /** Precomputed inverse world matrix (elements column-major). */
  invE: Float32Array;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  cx: number;
  cy: number;
  cz: number;
  radiusXZ: number;
}

function buildRockProtoTris(geo: THREE.BufferGeometry): RockProtoTris {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const normAttr = geo.attributes.normal as THREE.BufferAttribute | undefined;
  const idx = geo.index;
  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  const triVerts = new Float32Array(triCount * 9);
  const triNormals = new Float32Array(triCount * 3);

  let lMinX = Infinity, lMaxX = -Infinity;
  let lMinY = Infinity, lMaxY = -Infinity;
  let lMinZ = Infinity, lMaxZ = -Infinity;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

    const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
    let bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
    let cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);

    let e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    let e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;

    // Guarantee outward-facing winding relative to geometry vertex normals if present
    if (normAttr) {
      const vnx = normAttr.getX(i0) + normAttr.getX(i1) + normAttr.getX(i2);
      const vny = normAttr.getY(i0) + normAttr.getY(i1) + normAttr.getY(i2);
      const vnz = normAttr.getZ(i0) + normAttr.getZ(i1) + normAttr.getZ(i2);
      if (nx * vnx + ny * vny + nz * vnz < 0) {
        const tx = bx, ty = by, tz = bz;
        bx = cx; by = cy; bz = cz;
        cx = tx; cy = ty; cz = tz;
        nx = -nx; ny = -ny; nz = -nz;
      }
    }

    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-8) {
      nx /= nLen; ny /= nLen; nz /= nLen;
    }

    const o = t * 9;
    triVerts[o] = ax; triVerts[o + 1] = ay; triVerts[o + 2] = az;
    triVerts[o + 3] = bx; triVerts[o + 4] = by; triVerts[o + 5] = bz;
    triVerts[o + 6] = cx; triVerts[o + 7] = cy; triVerts[o + 8] = cz;

    const no = t * 3;
    triNormals[no] = nx; triNormals[no + 1] = ny; triNormals[no + 2] = nz;

    if (ax < lMinX) lMinX = ax; if (ax > lMaxX) lMaxX = ax;
    if (ay < lMinY) lMinY = ay; if (ay > lMaxY) lMaxY = ay;
    if (az < lMinZ) lMinZ = az; if (az > lMaxZ) lMaxZ = az;
    if (bx < lMinX) lMinX = bx; if (bx > lMaxX) lMaxX = bx;
    if (by < lMinY) lMinY = by; if (by > lMaxY) lMaxY = by;
    if (bz < lMinZ) lMinZ = bz; if (bz > lMaxZ) lMaxZ = bz;
    if (cx < lMinX) lMinX = cx; if (cx > lMaxX) lMaxX = cx;
    if (cy < lMinY) lMinY = cy; if (cy > lMaxY) lMaxY = cy;
    if (cz < lMinZ) lMinZ = cz; if (cz > lMaxZ) lMaxZ = cz;
  }

  return {
    triVerts,
    triNormals,
    triCount,
    localMinX: lMinX, localMaxX: lMaxX,
    localMinY: lMinY, localMaxY: lMaxY,
    localMinZ: lMinZ, localMaxZ: lMaxZ,
  };
}

function rockGridKey(gx: number, gz: number): number {
  return (gx + 2048) * 4096 + (gz + 2048);
}

// Reusable scalar output registers for closestPointOnTri (zero allocations in tick())
let _rcCpX = 0;
let _rcCpY = 0;
let _rcCpZ = 0;

function closestPointOnTri(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): void {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { _rcCpX = ax; _rcCpY = ay; _rcCpZ = az; return; }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { _rcCpX = bx; _rcCpY = by; _rcCpZ = bz; return; }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    _rcCpX = ax + v * abx; _rcCpY = ay + v * aby; _rcCpZ = az + v * abz; return;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { _rcCpX = cx; _rcCpY = cy; _rcCpZ = cz; return; }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    _rcCpX = ax + w * acx; _rcCpY = ay + w * acy; _rcCpZ = az + w * acz; return;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    _rcCpX = bx + w * (cx - bx); _rcCpY = by + w * (cy - by); _rcCpZ = bz + w * (cz - bz); return;
  }

  const denom = 1.0 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  _rcCpX = ax + abx * v + acx * w;
  _rcCpY = ay + aby * v + acy * w;
  _rcCpZ = az + abz * v + acz * w;
}

function rayTriLocal(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (det < 1e-8 && det > -1e-8) return -1;
  const invDet = 1.0 / det;
  const sx = ox - ax, sy = oy - ay, sz = oz - az;
  const u = (sx * hx + sy * hy + sz * hz) * invDet;
  if (u < -1e-5 || u > 1.00001) return -1;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-5 || u + v > 1.00001) return -1;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t >= 0 ? t : -1;
}

// ============================================================================
// DETERMINISTIC SCATTER CATALOG (GROVE-CLUSTERED TREES, SHRUBS, LARGE ROCKS)
// ============================================================================

interface TreeEntry {
  x: number;
  y: number;
  z: number;
  scale: number;
  scaleXZ: number;
  scaleY: number;
  rotY: number;
  radius: number;
  kind: 0 | 1; // 0 = broadleaf lush, 1 = gnarled mountain/coastal pine
  tintHex: number;
  isHero?: boolean;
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

function pickGroupedTreeTintHex(x: number, z: number, kind: 0 | 1, isHero: boolean): number {
  if (isHero) return 0x49a844; // Iconic Windrise lush meadow-emerald crown

  // 4 golden-amber valley & river accent clusters (~8% of all trees)
  const goldenSpots: [number, number, number][] = [
    [680, -280, 132],
    [-120, -200, 124],
    [280, -360, 120],
    [440, -40, 116],
  ];
  const n1 = Math.sin(x * 0.017 + z * 0.013) * 0.5 + Math.cos(x * 0.011 - z * 0.019) * 0.5;
  const n2 = hash2d(x * 0.13 + 7.1, z * 0.11 - 3.7);

  if (kind === 0) {
    for (let i = 0; i < goldenSpots.length; i++) {
      const [gx, gz, gr] = goldenSpots[i];
      const d = Math.hypot(x - gx, z - gz);
      if (d < gr * (0.76 + n2 * 0.34)) {
        return n2 > 0.45 ? 0xe5b832 : 0xf0cb46;
      }
    }
    // Broadleaf organic patch palette: deep emerald / vibrant meadow / warm sunlit lime
    const patch = n1 * 0.72 + (n2 - 0.5) * 0.48;
    if (patch < -0.34) return n2 > 0.5 ? 0x226f4a : 0x2b7e4f;
    if (patch < 0.10) return n2 > 0.48 ? 0x49a844 : 0x55b848;
    return 0x7ac740;
  }

  // Conifer / Pine organic grouping: cool bluish pine + deep emerald + occasional sunlit meadow
  const pinePatch = n1 * 0.65 + (n2 - 0.5) * 0.55;
  if (pinePatch < -0.22) return n2 > 0.5 ? 0x245f57 : 0x2d6f5a;
  if (pinePatch < 0.28) return n2 > 0.5 ? 0x226f4a : 0x2b7e4f;
  return 0x49a844;
}

function buildSpatialPropCatalog(): {
  sectors: SpatialSector[];
  sectorMap: Map<string, SpatialSector>;
  heroTrees: TreeEntry[];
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
  const heroTrees: TreeEntry[] = [];
  let totalTrees = 0;
  let totalRocks = 0;
  let totalShrubs = 0;

  // 1) Natural zone-masked groves (mother + satellites + 2 hero landmarks), single fixed seed
  const treePlacements = generateDawnTreePlacements(DAWN_SPAWN_X, DAWN_SPAWN_Z, DAWN_TREE_SEED);
  const roadNudgeRng = createSeededRng(DAWN_TREE_SEED + 8819);
  for (let i = 0; i < treePlacements.length; i++) {
    const tp = treePlacements[i];
    let tx = tp.x;
    let ty = tp.y;
    let tz = tp.z;

    // Subtle deterministic lateral perturbation (+/- 3.5 u) only on aligned roadside pairs
    if (!tp.isHero) {
      const roadDist = getDawnPathWorldDistance(tx, tz);
      if (roadDist >= 9.0 && roadDist <= 28.0) {
        const eps = 2.0;
        const gx = getDawnPathWorldDistance(tx + eps, tz) - getDawnPathWorldDistance(tx - eps, tz);
        const gz = getDawnPathWorldDistance(tx, tz + eps) - getDawnPathWorldDistance(tx, tz - eps);
        const gLen = Math.hypot(gx, gz) || 1;
        const nudge = (roadNudgeRng() * 2.0 - 1.0) * 3.5;
        const nx = tx + (gx / gLen) * nudge;
        const nz = tz + (gz / gLen) * nudge;
        if (isInsideDawnIsland(nx, nz) && Math.hypot(nx - DAWN_SPAWN_X, nz - DAWN_SPAWN_Z) >= 14.0) {
          const nRoad = getDawnPathWorldDistance(nx, nz);
          const nMask = getDawnTerrainMask(nx, nz);
          if (nRoad >= 9.2 && nMask.riverDist >= nMask.riverHalfWidth + 4.5 && nMask.goa <= 0.35) {
            tx = nx;
            tz = nz;
            ty = getExactRenderSurfaceHeight(nx, nz);
          }
        }
      }
    }

    const entry: TreeEntry = {
      x: tx,
      y: ty,
      z: tz,
      scale: tp.scaleXZ,
      scaleXZ: tp.scaleXZ,
      scaleY: tp.scaleY,
      rotY: tp.rotY,
      radius: tp.radius,
      kind: tp.kind,
      tintHex: pickGroupedTreeTintHex(tx, tz, tp.kind, Boolean(tp.isHero)),
      isHero: tp.isHero,
    };
    // Keep hero trees inside sec.trees so exact trunk collision continues seamlessly
    getOrAdd(tx, tz).trees.push(entry);
    if (tp.isHero) heroTrees.push(entry);
    totalTrees++;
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
      if (!nearGrayRim && !nearRiver && !nearCoast && !onSlope && hash2d(jx * 0.5, jz * 0.5) > 0.12) {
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

  // 3) Volumetric shrubs (0.9–2.2 u; loose singles & pairs framing boulders, curbs & hero mounds)
  const shrubStep = 24;
  for (let z = DAWN_HEIGHTFIELD_MIN_Z + 110; z <= DAWN_HEIGHTFIELD_MAX_Z - 110; z += shrubStep) {
    for (let x = DAWN_HEIGHTFIELD_MIN_X + 110; x <= DAWN_HEIGHTFIELD_MAX_X - 110; x += shrubStep) {
      const jx = x + (hash2d(x * 0.37, z * 0.29) - 0.5) * 20;
      const jz = z + (hash2d(z * 0.43, x * 0.21) - 0.5) * 20;
      if (!isInsideDawnIsland(jx, jz)) continue;
      if (Math.hypot(jx - DAWN_SPAWN_X, jz - DAWN_SPAWN_Z) < 10) continue;
      if (getDawnPathWorldDistance(jx, jz) < 5.0) continue;
      const mask = getDawnTerrainMask(jx, jz);
      if (mask.goa > 0.26 || mask.riverDist < mask.riverHalfWidth + 4.5) continue;
      const y = getExactRenderSurfaceHeight(jx, jz);
      if (y < 2.8 || y > 96) continue;
      getExactRenderSurfaceNormal(jx, jz, nTmp);
      if (nTmp.y < 0.78) continue;

      const dry = mask.gray > 0.24;
      const groveVal = getDawnGroveDensity(jx, jz, DAWN_TREE_SEED);
      const isOpenMeadow = !dry && (mask.foosha > 0.18 || Math.hypot(jx - DAWN_SPAWN_X, jz - DAWN_SPAWN_Z) < 95);
      const shrubKeepProb = dry ? 0.48 : isOpenMeadow ? (groveVal > 0.52 ? 0.28 : 0.11) : groveVal > 0.42 ? 0.58 : 0.14;
      if (hash2d(jx * 0.61, jz * 0.53) > shrubKeepProb) continue;
      const scale = 0.90 + hash2d(jx * 0.91, jz * 0.83) * 1.18;
      getOrAdd(jx, jz).shrubs.push({
        x: jx,
        y: y - 0.10 * scale,
        z: jz,
        scale,
        rotY: hash2d(jx * 2.1, jz * 1.7) * Math.PI * 2,
        dry,
      });
      totalShrubs++;
      // Occasional organic companion shrub (pair cluster, never uniform row)
      if (!dry && hash2d(jx * 1.37, jz * 1.91) > 0.54) {
        const ang = hash2d(jz * 2.3, jx * 1.5) * Math.PI * 2;
        const px = jx + Math.cos(ang) * (1.8 + scale * 0.8);
        const pz = jz + Math.sin(ang) * (1.8 + scale * 0.8);
        if (isInsideDawnIsland(px, pz) && getDawnPathWorldDistance(px, pz) >= 5.0) {
          const py = getExactRenderSurfaceHeight(px, pz);
          getExactRenderSurfaceNormal(px, pz, nTmp);
          if (py >= 2.8 && nTmp.y >= 0.78) {
            const pScale = scale * (0.58 + hash2d(px, pz) * 0.32);
            getOrAdd(px, pz).shrubs.push({
              x: px,
              y: py - 0.10 * pScale,
              z: pz,
              scale: pScale,
              rotY: hash2d(px * 1.1, pz * 2.7) * Math.PI * 2,
              dry: false,
            });
            totalShrubs++;
          }
        }
      }
    }
  }

  return { sectors: Array.from(sectorMap.values()), sectorMap, heroTrees, totalTrees, totalRocks, totalShrubs };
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
  // Shared dynamic weather state (autonomous cloud cycle; ready for future rain/storm hooks)
  const weatherRef = useRef({
    autoClouds: true,
    cloudCoverage: 0.55,
    highCloudCoverage: 0.48,
    cloudMorph: 0.2,
    overrideCoverage: null as number | null,
    overcastFactor: 0.0,
    stormDarkness: 0.0,
    // Internal smooth transition trackers (zero allocations, zero setState)
    targetCloudCoverage: 0.55,
    targetHighCloudCoverage: 0.48,
    nextChangeSec: 52.0,
    morphPhase: 0.2,
    offsetAx: 0.0,
    offsetBx: 0.31,
    offsetBy: 0.0,
    highWindX: 0.0,
    highWindZ: 0.0,
    rngStep: 1,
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

    // 1) WebGL2 renderer with modern AgX Tone Mapping (EffectComposer HDR on desktop, direct fast path on mobile)
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.11;
    // Adaptive DPR caps (1.35 on mobile, up to 2.0 on desktop)
    const maxDpr = isMobile
      ? Math.min(window.devicePixelRatio || 1, 1.35)
      : Math.min(window.devicePixelRatio || 1, 2.0);
    const minDpr = 1.0;
    let currentDpr = maxDpr;
    renderer.setPixelRatio(currentDpr);
    renderer.setSize(width, height, false);
    renderer.shadowMap.enabled = true;
    // Three.js r188 removed PCFSoftShadowMap; PCFShadowMap is the hardware soft PCF filter (zero warnings)
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.touchAction = 'none';
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xcbefff);

    const camera = new THREE.PerspectiveCamera(52, width / height, CAMERA_NEAR, CAMERA_FAR);
    camera.up.set(0, 1, 0);

    const disposables: Array<{ dispose: () => void }> = [];

    // 2) Sunlit anime lighting rig + texel-snapped directional shadow map (±34 u / 1024 mobile, ±85 u / 2048 desktop)
    const shadowFrustumHalf = isMobile ? 34.0 : SHADOW_FRUSTUM_HALF;
    const hemiLight = new THREE.HemisphereLight(0x6ec1ff, 0x70ba4c, 1.04);
    const sunLight = new THREE.DirectionalLight(0xfff7df, 3.32);
    sunLight.castShadow = true;
    const shadowSize = isMobile ? 1024 : 2048;
    sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    sunLight.shadow.camera.left = -shadowFrustumHalf;
    sunLight.shadow.camera.right = shadowFrustumHalf;
    sunLight.shadow.camera.top = shadowFrustumHalf;
    sunLight.shadow.camera.bottom = -shadowFrustumHalf;
    sunLight.shadow.camera.near = SHADOW_NEAR;
    sunLight.shadow.camera.far = SHADOW_FAR;
    sunLight.shadow.bias = -0.00035;
    sunLight.shadow.normalBias = 0.045;
    sunLight.shadow.radius = 2.0;
    const rimLight = new THREE.DirectionalLight(0xb2e3ff, 0.86);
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

    // 3) Deep atmospheric sky dome + painted high cirrus + monumental horizon clouds + misty silhouettes
    // Drawn AFTER opaque terrain/ocean so hardware Early-Z skips hidden sky pixels!
    const maxAniso = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    const highCloudTex = buildHighCloudTexture(maxAniso);
    const horizonCloudTex = buildHorizonCloudTexture(maxAniso);
    const horizonSilTex = buildHorizonSilhouetteTexture(maxAniso);

    const skyGeo = new THREE.SphereGeometry(2400, 28, 16);
    const skyMat = createSkyDomeMaterial(sunState.dir, highCloudTex);
    skyMat.depthTest = true;
    const skyMesh = new THREE.Mesh(skyGeo, skyMat);
    skyMesh.frustumCulled = false;
    skyMesh.castShadow = false;
    skyMesh.receiveShadow = false;
    skyMesh.renderOrder = 10;
    scene.add(skyMesh);

    const horizonClouds = buildHorizonCloudRing(sunState.dir, horizonCloudTex);
    scene.add(horizonClouds.mesh);

    const horizonSil = buildHorizonSilhouetteRing(horizonSilTex);
    scene.add(horizonSil.mesh);

    disposables.push(
      skyGeo,
      skyMat,
      highCloudTex,
      horizonCloudTex,
      horizonSilTex,
      horizonClouds.geometry,
      horizonClouds.material,
      horizonSil.geometry,
      horizonSil.material,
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
    // 3c) Desktop HDR EffectComposer pipeline (God Rays INSIDE composer before bloom/vibrance/OutputPass)
    const useComposer = !isMobile;
    let composer: EffectComposer | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    let godRayComposerPass: Pass | null = null;
    if (useComposer) {
      const rtType = renderer.capabilities.isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType;
      const composerTarget = new THREE.WebGLRenderTarget(
        Math.max(1, Math.floor(width * currentDpr)),
        Math.max(1, Math.floor(height * currentDpr)),
        {
          type: rtType,
          minFilter: THREE.LinearFilter,
          magFilter: THREE.LinearFilter,
          depthBuffer: true,
          stencilBuffer: false,
          samples: renderer.capabilities.isWebGL2 && !isSoftwareGl ? 4 : 0,
        },
      );
      composer = new EffectComposer(renderer, composerTarget);
      composer.setPixelRatio(currentDpr);
      composer.setSize(width, height);

      const renderPass = new RenderPass(scene, camera);
      composer.addPass(renderPass);

      class GodRayAdditivePass extends Pass {
        constructor() {
          super();
          this.needsSwap = false;
          this.clear = false;
        }
        override render(
          r: THREE.WebGLRenderer,
          _writeBuffer: THREE.WebGLRenderTarget,
          readBuffer: THREE.WebGLRenderTarget,
        ): void {
          r.setRenderTarget(this.renderToScreen ? null : readBuffer);
          const prevAuto = r.autoClear;
          r.autoClear = false;
          r.render(godRayScene, godRayCamera);
          r.autoClear = prevAuto;
        }
      }
      godRayComposerPass = new GodRayAdditivePass();
      godRayComposerPass.enabled = false;
      composer.addPass(godRayComposerPass);

      bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.20, 0.48, 0.95);
      composer.addPass(bloomPass);

      const vibrancePass = new ShaderPass({
        uniforms: {
          tDiffuse: { value: null },
          uVibrance: { value: 0.14 },
          uContrast: { value: 1.06 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D tDiffuse;
          uniform float uVibrance;
          uniform float uContrast;
          varying vec2 vUv;
          void main() {
            vec4 tex = texture2D(tDiffuse, vUv);
            vec3 c = max(tex.rgb, vec3(0.0));
            // Smart vibrance: boosts muted tones ~12% while protecting already-saturated colors & neutral whites
            float maxC = max(c.r, max(c.g, c.b));
            float minC = min(c.r, min(c.g, c.b));
            float sat = maxC - minC;
            float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
            float whiteGuard = 1.0 - smoothstep(0.62, 1.05, luma);
            float vibMask = uVibrance * (1.0 - clamp(sat * 1.4, 0.0, 1.0)) * mix(0.35, 1.0, whiteGuard);
            c = max(vec3(0.0), mix(vec3(luma), c, 1.0 + vibMask));
            // Gentle filmic micro-contrast preserving HDR highlights for OutputPass AgX
            c = mix(c, pow(max(c / 0.18, vec3(1e-4)), vec3(uContrast)) * 0.18, 0.55);
            gl_FragColor = vec4(c, tex.a);
          }
        `,
      });
      composer.addPass(vibrancePass);

      const outputPass = new OutputPass();
      composer.addPass(outputPass);

      disposables.push(composerTarget, renderPass, godRayComposerPass, bloomPass, vibrancePass, outputPass, composer);
    }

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

    // 6) Seamless 8 x 5 = 40 terrain chunks + baked seamless CPU meadow/road textures
    const { rockAlbedoTex, rockNormalTex } = buildSeamlessRockTextures(
      renderer.capabilities.getMaxAnisotropy(),
    );
    const grassGroundTex = buildGrassGroundTexture(renderer);
    const dirtRoadTex = buildDirtRoadTexture(renderer);
    const terrainMat = createTerrainMaterial(
      SUN_DIR,
      maskTex,
      auxTex,
      rockAlbedoTex,
      rockNormalTex,
      grassGroundTex,
      dirtRoadTex,
      isMobile,
    );
    disposables.push(rockAlbedoTex, rockNormalTex, grassGroundTex, dirtRoadTex, terrainMat);

    // 6b) Offshore sea stack / farallón clusters (1 InstancedMesh draw call, zero shadows/collision)
    const seaStackGeo = buildSeaStackClusterGeo();
    const seaStackMat = createSeaStackMaterial(SUN_DIR, rockAlbedoTex);
    const seaStackSpots: ReadonlyArray<{ x: number; z: number; sx: number; sy: number; sz: number; rot: number }> = [
      { x: -120, z: 1080, sx: 26, sy: 34, sz: 24, rot: 0.42 },
      { x: 460, z: 1080, sx: 32, sy: 44, sz: 28, rot: 1.55 },
      { x: 1080, z: 860, sx: 24, sy: 30, sz: 22, rot: 2.38 },
      { x: 1580, z: 340, sx: 36, sy: 48, sz: 30, rot: 0.94 },
      { x: 1480, z: -420, sx: 28, sy: 38, sz: 26, rot: 3.72 },
      { x: 1020, z: -1020, sx: 30, sy: 42, sz: 25, rot: 4.86 },
      { x: 240, z: -1160, sx: 34, sy: 46, sz: 29, rot: 2.04 },
      { x: -780, z: -1080, sx: 26, sy: 36, sz: 24, rot: 5.31 },
      { x: -1460, z: -380, sx: 38, sy: 52, sz: 32, rot: 1.18 },
      { x: -640, z: 1060, sx: 22, sy: 28, sz: 20, rot: 4.15 },
    ];
    const seaStackMesh = new THREE.InstancedMesh(seaStackGeo, seaStackMat, seaStackSpots.length);
    const _ssMat = new THREE.Matrix4();
    const _ssPos = new THREE.Vector3();
    const _ssQuat = new THREE.Quaternion();
    const _ssScale = new THREE.Vector3();
    const _ssUp = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < seaStackSpots.length; i++) {
      const sp = seaStackSpots[i];
      _ssPos.set(sp.x, DAWN_SEA_LEVEL - 2.0, sp.z);
      _ssQuat.setFromAxisAngle(_ssUp, sp.rot);
      _ssScale.set(sp.sx, sp.sy, sp.sz);
      _ssMat.compose(_ssPos, _ssQuat, _ssScale);
      seaStackMesh.setMatrixAt(i, _ssMat);
    }
    seaStackMesh.instanceMatrix.needsUpdate = true;
    seaStackMesh.computeBoundingSphere();
    seaStackMesh.castShadow = false;
    seaStackMesh.receiveShadow = false;
    seaStackMesh.frustumCulled = true;
    seaStackMesh.renderOrder = 3;
    scene.add(seaStackMesh);
    disposables.push(seaStackGeo, seaStackMat);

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

    // 8) Bake 3 CPU painted foliage/bark atlases ONCE at init (mipmaps + anisotropy + RGB bleed!)
    const leafClusterTex = buildLeafClusterTexture(renderer);
    const pineFrondTex = buildPineFrondTexture(renderer);
    const barkTex = buildBarkTexture(renderer);

    const broadTrunk0 = buildBroadleafTrunkGeo(0);
    const broadCanopy0 = buildBroadleafCanopyGeo(0);
    const broadTrunk1 = buildBroadleafTrunkGeo(1);
    const broadCanopy1 = buildBroadleafCanopyGeo(1);

    const pineTrunk0 = buildPineTrunkGeo(0);
    const pineCanopy0 = buildPineCanopyGeo(0);
    const pineTrunk1 = buildPineTrunkGeo(1);
    const pineCanopy1 = buildPineCanopyGeo(1);

    const heroTrunkGeo = buildHeroBroadleafTrunkGeo();
    const heroCanopyGeo = buildHeroBroadleafCanopyGeo();

    // Sync LOD 2 Hemi-Octahedral Impostor atlases with alphaTest cutout foliage cards!
    const impostorRes = isMobile ? 1024 : 1536;
    const broadAtlas = bakeHemiOctahedralImpostor(
      renderer,
      [
        { geometry: broadTrunk0, albedoHex: 0xc2b8b0, shadeBottom: 0.62, map: barkTex },
        {
          geometry: broadCanopy0,
          albedoHex: 0x6cb85c,
          shadeBottom: 0.56,
          map: leafClusterTex,
          alphaTest: 0.44,
          doubleSide: true,
          useCrownAo: true,
        },
      ],
      { gridSize: 6, atlasRes: impostorRes },
    );
    const pineAtlas = bakeHemiOctahedralImpostor(
      renderer,
      [
        { geometry: pineTrunk0, albedoHex: 0xbab0a8, shadeBottom: 0.60, map: barkTex },
        {
          geometry: pineCanopy0,
          albedoHex: 0x4ea064,
          shadeBottom: 0.54,
          map: pineFrondTex,
          alphaTest: 0.44,
          doubleSide: true,
          useCrownAo: true,
        },
      ],
      { gridSize: 6, atlasRes: impostorRes },
    );
    disposables.push(leafClusterTex, pineFrondTex, barkTex, broadAtlas, pineAtlas);

    const impostorQuadGeo = new THREE.PlaneGeometry(2, 2);
    const broadImpostorMat = createHemiOctImpostorMaterial({
      atlas: broadAtlas,
      sunDir: SUN_DIR,
      sharedAnimeGlsl: SHARED_ANIME_GLSL,
      fadeStart: TREE_LOD1_DIST,
      fadeBand: LOD_CROSSFADE_BAND,
      maxDist: TREE_LOD2_DIST,
      shadowTintHex: 0x4e8dc2,
      outerShadowHex: 0x3f78a8,
    });
    const pineImpostorMat = createHemiOctImpostorMaterial({
      atlas: pineAtlas,
      sunDir: SUN_DIR,
      sharedAnimeGlsl: SHARED_ANIME_GLSL,
      fadeStart: TREE_LOD1_DIST,
      fadeBand: LOD_CROSSFADE_BAND,
      maxDist: TREE_LOD2_DIST,
      shadowTintHex: 0x4e8dc2,
      outerShadowHex: 0x3f78a8,
    });

    const trunkMat0 = createTreeTrunkMaterial(SUN_DIR, barkTex, TREE_LOD0_DIST, 0);
    const trunkMat1 = createTreeTrunkMaterial(SUN_DIR, barkTex, TREE_LOD1_DIST, TREE_LOD0_DIST);
    const heroTrunkMat = createTreeTrunkMaterial(SUN_DIR, barkTex, 1800, 0);

    const broadCanopyMat0 = createTreeCanopyMaterial(SUN_DIR, leafClusterTex, 0x164a3b, 0x3ea240, 0x92df4b, TREE_LOD0_DIST, 0);
    const broadCanopyMat1 = createTreeCanopyMaterial(SUN_DIR, leafClusterTex, 0x164a3b, 0x3ea240, 0x92df4b, TREE_LOD1_DIST, TREE_LOD0_DIST);
    const heroCanopyMat = createTreeCanopyMaterial(SUN_DIR, leafClusterTex, 0x164a3b, 0x44aa44, 0x9ee654, 1800, 0);
    const pineCanopyMat0 = createTreeCanopyMaterial(SUN_DIR, pineFrondTex, 0x113a36, 0x266c4c, 0x5eaf57, TREE_LOD0_DIST, 0);
    const pineCanopyMat1 = createTreeCanopyMaterial(SUN_DIR, pineFrondTex, 0x113a36, 0x266c4c, 0x5eaf57, TREE_LOD1_DIST, TREE_LOD0_DIST);

    // Real leaf-shaped dappled shadow maps (RGBADepthPacking + alphaTest cutout)
    const broadDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: leafClusterTex,
      alphaTest: 0.44,
      side: THREE.DoubleSide,
    });
    const pineDepthMat = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: pineFrondTex,
      alphaTest: 0.44,
      side: THREE.DoubleSide,
    });

    disposables.push(
      broadTrunk0, broadCanopy0, broadTrunk1, broadCanopy1,
      pineTrunk0, pineCanopy0, pineTrunk1, pineCanopy1,
      heroTrunkGeo, heroCanopyGeo,
      impostorQuadGeo, broadImpostorMat, pineImpostorMat,
      trunkMat0, trunkMat1, heroTrunkMat,
      broadCanopyMat0, broadCanopyMat1, heroCanopyMat,
      pineCanopyMat0, pineCanopyMat1,
      broadDepthMat, pineDepthMat,
    );

    const { sectors, sectorMap, heroTrees } = buildSpatialPropCatalog();

    const MAX_T0 = 320;
    const MAX_T1 = 820;
    const MAX_T2 = 3400;

    // Only SOLID trunks & branches enter OCCLUDER_LAYER (blackOccluderMat has NO alphaTest!)
    const broadT0Trunk = new THREE.InstancedMesh(broadTrunk0, trunkMat0, MAX_T0);
    const broadT0Canopy = new THREE.InstancedMesh(broadCanopy0, broadCanopyMat0, MAX_T0);
    broadT0Trunk.castShadow = true;
    broadT0Canopy.castShadow = true;
    broadT0Canopy.customDepthMaterial = broadDepthMat;
    broadT0Trunk.renderOrder = 1;
    broadT0Canopy.renderOrder = 2;
    broadT0Trunk.frustumCulled = false;
    broadT0Canopy.frustumCulled = false;
    broadT0Trunk.layers.enable(OCCLUDER_LAYER);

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
    pineT0Canopy.customDepthMaterial = pineDepthMat;
    pineT0Trunk.renderOrder = 1;
    pineT0Canopy.renderOrder = 2;
    pineT0Trunk.frustumCulled = false;
    pineT0Canopy.frustumCulled = false;
    pineT0Trunk.layers.enable(OCCLUDER_LAYER);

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

    // Dedicated monumental Windrise-style hero trees (trunk on OCCLUDER_LAYER, canopy excluded!)
    const heroCount = Math.max(1, heroTrees.length);
    const heroTrunkMesh = new THREE.InstancedMesh(heroTrunkGeo, heroTrunkMat, heroCount);
    const heroCanopyMesh = new THREE.InstancedMesh(heroCanopyGeo, heroCanopyMat, heroCount);
    heroTrunkMesh.castShadow = true;
    heroCanopyMesh.castShadow = true;
    heroCanopyMesh.customDepthMaterial = broadDepthMat;
    heroTrunkMesh.renderOrder = 1;
    heroCanopyMesh.renderOrder = 2;
    heroTrunkMesh.frustumCulled = false;
    heroCanopyMesh.frustumCulled = false;
    heroTrunkMesh.layers.enable(OCCLUDER_LAYER);
    {
      const hm = new THREE.Matrix4();
      const hp = new THREE.Vector3();
      const hq = new THREE.Quaternion();
      const hs = new THREE.Vector3();
      const hUp = new THREE.Vector3(0, 1, 0);
      const hc = new THREE.Color();
      for (let i = 0; i < heroTrees.length; i++) {
        const ht = heroTrees[i];
        hp.set(ht.x, ht.y, ht.z);
        hq.setFromAxisAngle(hUp, ht.rotY);
        hs.set(ht.scaleXZ, ht.scaleY, ht.scaleXZ);
        hm.compose(hp, hq, hs);
        heroTrunkMesh.setMatrixAt(i, hm);
        heroCanopyMesh.setMatrixAt(i, hm);
        hc.setHex(ht.tintHex);
        heroCanopyMesh.setColorAt(i, hc);
      }
      heroTrunkMesh.count = heroTrees.length;
      heroCanopyMesh.count = heroTrees.length;
      heroTrunkMesh.instanceMatrix.needsUpdate = true;
      heroCanopyMesh.instanceMatrix.needsUpdate = true;
      if (heroCanopyMesh.instanceColor) heroCanopyMesh.instanceColor.needsUpdate = true;
    }

    // Pre-allocate boundingSpheres & instanceColor attributes so tick()/refreshPropLods allocate zero objects
    const treeMeshesAll = [
      broadT0Trunk, broadT0Canopy, broadT1Trunk, broadT1Canopy, broadT2Imp,
      pineT0Trunk, pineT0Canopy, pineT1Trunk, pineT1Canopy, pineT2Imp,
      heroTrunkMesh, heroCanopyMesh,
    ];
    for (let i = 0; i < treeMeshesAll.length; i++) {
      treeMeshesAll[i].boundingSphere = new THREE.Sphere();
    }
    const initCanopyWhite = new THREE.Color(0x49a844);
    broadT0Canopy.setColorAt(0, initCanopyWhite);
    broadT1Canopy.setColorAt(0, initCanopyWhite);
    broadT2Imp.setColorAt(0, initCanopyWhite);
    pineT0Canopy.setColorAt(0, initCanopyWhite);
    pineT1Canopy.setColorAt(0, initCanopyWhite);
    pineT2Imp.setColorAt(0, initCanopyWhite);

    scene.add(
      broadT0Trunk, broadT0Canopy, broadT1Trunk, broadT1Canopy, broadT2Imp,
      pineT0Trunk, pineT0Canopy, pineT1Trunk, pineT1Canopy, pineT2Imp,
      heroTrunkMesh, heroCanopyMesh,
    );

    // 3 Large Rock Boulder variants (cool slate grey + grass cap, long-range visibility)
    const rockGeos0 = [buildLargeRockGeo(0, 1), buildLargeRockGeo(1, 1), buildLargeRockGeo(2, 1)];
    const rockGeos1 = [buildLargeRockGeo(0, 0), buildLargeRockGeo(1, 0), buildLargeRockGeo(2, 0)];
    const rockMat = createLargeRockMaterial(SUN_DIR, rockAlbedoTex, rockNormalTex);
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

    // 4 Sculpted Angular 3D Cliff/Curb/Slab/Boulder InstancedMeshes (embedded 30–40%, visible ~1150 u!)
    const cliffWallGeo = buildCliffWallGeo();
    const meadowCurbGeo = buildMeadowCurbGeo();
    const diagonalSlabGeo = buildDiagonalSlabGeo();
    const meadowBoulderGeo = buildMeadowBoulderGeo();
    const propRng = createSeededRng(DAWN_TREE_SEED + 731);
    const _pMat = new THREE.Matrix4();
    const _pPos = new THREE.Vector3();
    const _pScale = new THREE.Vector3();
    const _pQuat = new THREE.Quaternion();
    const _pEuler = new THREE.Euler();

    const cliffWallMats: THREE.Matrix4[] = [];
    const meadowCurbMats: THREE.Matrix4[] = [];
    const diagonalSlabMats: THREE.Matrix4[] = [];
    const meadowBoulderMats: THREE.Matrix4[] = [];
    const nProp = { x: 0, y: 1, z: 0 };

    const MAX_CLIFFS = 36;
    const MAX_CURBS = 54;
    const MAX_SLABS = 28;
    const MAX_BOULDERS = 86;
    const tallRockXZ: Array<{ x: number; z: number }> = [];
    const isFarFromTallRocks = (x: number, z: number, minDist: number): boolean => {
      const m2 = minDist * minDist;
      for (let i = 0; i < tallRockXZ.length; i++) {
        const dx = x - tallRockXZ[i].x;
        const dz = z - tallRockXZ[i].z;
        if (dx * dx + dz * dz < m2) return false;
      }
      return true;
    };

    const pushCliff = (x: number, y: number, z: number, sx: number, sy: number, sz: number, nX: number, nZ: number) => {
      if (cliffWallMats.length >= MAX_CLIFFS) return;
      const gLen = Math.hypot(nX, nZ) || 1;
      const gx = nX / gLen;
      const gz = nZ / gLen;
      // +Z exposed rock face points strictly downhill; push center back into the mountain along -gradient
      const downYaw = Math.atan2(gx, gz) + (propRng() - 0.5) * 0.16;
      const backEmbed = sz * (0.30 + propRng() * 0.12);
      const sinkFrac = 0.48 + propRng() * 0.06;
      _pPos.set(x - gx * backEmbed, y - sy * sinkFrac, z - gz * backEmbed);
      _pEuler.set(0.04, downYaw, (propRng() - 0.5) * 0.06);
      _pQuat.setFromEuler(_pEuler);
      _pScale.set(sx, sy, sz);
      _pMat.compose(_pPos, _pQuat, _pScale);
      cliffWallMats.push(_pMat.clone());
      tallRockXZ.push({ x, z });
    };
    const pushCurb = (x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number) => {
      if (meadowCurbMats.length >= MAX_CURBS) return;
      _pPos.set(x, y - sy * 0.42, z);
      _pEuler.set((propRng() - 0.5) * 0.07, yaw, (propRng() - 0.5) * 0.06);
      _pQuat.setFromEuler(_pEuler);
      _pScale.set(sx, sy, sz);
      _pMat.compose(_pPos, _pQuat, _pScale);
      meadowCurbMats.push(_pMat.clone());
    };
    const pushSlab = (x: number, y: number, z: number, sx: number, sy: number, sz: number, nX: number, nZ: number) => {
      if (diagonalSlabMats.length >= MAX_SLABS) return;
      const gLen = Math.hypot(nX, nZ) || 1;
      const gx = nX / gLen;
      const gz = nZ / gLen;
      const downYaw = Math.atan2(gx, gz) + (propRng() - 0.5) * 0.28;
      const backEmbed = sz * (0.28 + propRng() * 0.12);
      const sinkFrac = 0.48 + propRng() * 0.06;
      _pPos.set(x - gx * backEmbed, y - sy * sinkFrac, z - gz * backEmbed);
      _pEuler.set(0.05, downYaw, (propRng() - 0.5) * 0.12);
      _pQuat.setFromEuler(_pEuler);
      _pScale.set(sx, sy, sz);
      _pMat.compose(_pPos, _pQuat, _pScale);
      diagonalSlabMats.push(_pMat.clone());
      tallRockXZ.push({ x, z });
    };
    const pushBoulder = (x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number) => {
      if (meadowBoulderMats.length >= MAX_BOULDERS) return;
      _pPos.set(x, y - sy * 0.40, z);
      _pEuler.set((propRng() - 0.5) * 0.16, yaw, (propRng() - 0.5) * 0.16);
      _pQuat.setFromEuler(_pEuler);
      _pScale.set(sx, sy, sz);
      _pMat.compose(_pPos, _pQuat, _pScale);
      meadowBoulderMats.push(_pMat.clone());
    };

    // A) Sample steep rims of the 7 connected multi-lobed foothill terrace complexes
    //    (Strict nProp.y < 0.72 gate for all tall cliff/slab wedges; zero isolated pasture columns!)
    for (let ti = 0; ti < DAWN_TERRACE_PLATEAUS.length; ti++) {
      const tp = DAWN_TERRACE_PLATEAUS[ti];
      const cosT = Math.cos(tp.angle);
      const sinT = Math.sin(tp.angle);
      for (let tierIdx = 0; tierIdx < tp.tiers.length; tierIdx++) {
        const tier = tp.tiers[tierIdx];
        for (let li = 0; li < tier.lobes.length; li++) {
          const lobe = tier.lobes[li];
          const cL = Math.cos(lobe.angle);
          const sL = Math.sin(lobe.angle);
          const rimSamples = 22;
          for (let k = 0; k < rimSamples; k++) {
            const theta = (k / rimSamples) * Math.PI * 2 + (propRng() - 0.5) * 0.24;
            const localX = Math.cos(theta) * (lobe.rx - 2.0 + propRng() * 9.0);
            const localZ = Math.sin(theta) * (lobe.rz - 2.0 + propRng() * 9.0);
            // Transform lobe-local -> terrace-local -> world XZ
            const tx = lobe.dx + localX * cL - localZ * sL;
            const tz = lobe.dz + localX * sL + localZ * cL;
            const wx = tp.x + tx * cosT - tz * sinT;
            const wz = tp.z + tx * sinT + tz * cosT;
            if (!isInsideDawnIsland(wx, wz)) continue;
            if (Math.hypot(wx - DAWN_SPAWN_X, wz - DAWN_SPAWN_Z) < 30) continue;
            if (getDawnPathWorldDistance(wx, wz) < 10.5) continue;
            const mask = getDawnTerrainMask(wx, wz);
            if (mask.goa > 0.12 || mask.riverDist < mask.riverHalfWidth + 6.5) continue;
            const wy = getExactRenderSurfaceHeight(wx, wz);
            if (wy < 2.2) continue;
            getExactRenderSurfaceNormal(wx, wz, nProp);

            if (nProp.y < 0.72) {
              // Steep real cut: anchor tapered buttress/spur wedges leaning backward into the terrace
              if (!isFarFromTallRocks(wx, wz, 22)) continue;
              const roll = propRng();
              if (roll < 0.54) {
                const h = 10.0 + propRng() * 7.5;
                pushCliff(wx, wy, wz, 13.0 + propRng() * 9.0, h, 8.5 + propRng() * 4.5, nProp.x, nProp.z);
              } else {
                const h = 9.0 + propRng() * 6.5;
                pushSlab(wx, wy, wz, 7.5 + propRng() * 5.0, h, 6.2 + propRng() * 3.8, nProp.x, nProp.z);
              }
            } else if (nProp.y < 0.90 && propRng() < 0.42) {
              // Low stepped stone ledge right at terrace foot/lip
              const outYaw = Math.atan2(nProp.x, nProp.z);
              pushCurb(wx, wy, wz, 6.2 + propRng() * 4.8, 1.1 + propRng() * 1.1, 2.4 + propRng() * 1.4, outYaw);
            }
          }
        }
      }
    }

    // B) Mt. Corvo steep perimeter buttresses & crag spurs (STRICT nProp.y < 0.72!)
    const corvoCx = DAWN_ZONE_ANCHORS.mtCorvoPeak.x;
    const corvoCz = DAWN_ZONE_ANCHORS.mtCorvoPeak.z + 65;
    for (let k = 0; k < 180 && (cliffWallMats.length < MAX_CLIFFS || diagonalSlabMats.length < MAX_SLABS); k++) {
      const ang = (k / 180) * Math.PI * 2 + (propRng() - 0.5) * 0.14;
      const rad = 85 + propRng() * 135;
      const wx = corvoCx + Math.cos(ang) * rad * 0.95;
      const wz = corvoCz + Math.sin(ang) * rad * 1.15;
      if (!isInsideDawnIsland(wx, wz)) continue;
      if (getDawnPathWorldDistance(wx, wz) < 11.5) continue;
      const mask = getDawnTerrainMask(wx, wz);
      if (mask.dadan > 0.25 || mask.goa > 0.20) continue;
      const wy = getExactRenderSurfaceHeight(wx, wz);
      if (wy < 12.0 || wy > 78.0) continue;
      getExactRenderSurfaceNormal(wx, wz, nProp);
      if (nProp.y >= 0.72 || !isFarFromTallRocks(wx, wz, 26)) continue;
      if (propRng() < 0.52 && cliffWallMats.length < MAX_CLIFFS) {
        pushCliff(wx, wy, wz, 16 + propRng() * 12, 16 + propRng() * 16, 10 + propRng() * 6, nProp.x, nProp.z);
      } else if (diagonalSlabMats.length < MAX_SLABS) {
        pushSlab(wx, wy, wz, 9 + propRng() * 6, 14 + propRng() * 14, 7 + propRng() * 4, nProp.x, nProp.z);
      }
    }

    // C) NW/N horseshoe cliff spurs (deeply embedded buttresses uniting upper walls with foothills)
    for (let k = 0; k < 140 && (cliffWallMats.length < MAX_CLIFFS || diagonalSlabMats.length < MAX_SLABS); k++) {
      const wx = -640 + propRng() * 880;
      const wz = -500 + propRng() * 380;
      if (!isInsideDawnIsland(wx, wz) || getDawnPathWorldDistance(wx, wz) < 12.0) continue;
      const mask = getDawnTerrainMask(wx, wz);
      if (mask.riverDist < mask.riverHalfWidth + 8.0 || mask.goa > 0.16) continue;
      const wy = getExactRenderSurfaceHeight(wx, wz);
      if (wy < 18.0 || wy > 96.0) continue;
      getExactRenderSurfaceNormal(wx, wz, nProp);
      if (nProp.y >= 0.72 || !isFarFromTallRocks(wx, wz, 34)) continue;
      if (propRng() < 0.58 && cliffWallMats.length < MAX_CLIFFS) {
        pushCliff(wx, wy, wz, 18 + propRng() * 14, 18 + propRng() * 16, 11 + propRng() * 6, nProp.x, nProp.z);
      } else if (diagonalSlabMats.length < MAX_SLABS) {
        pushSlab(wx, wy, wz, 10 + propRng() * 6, 14 + propRng() * 14, 8 + propRng() * 4, nProp.x, nProp.z);
      }
    }

    // D) Outer Goa escarpment buttresses (strictly outside flat upper royal terrace, nProp.y < 0.72!)
    for (let k = 0; k < 60 && cliffWallMats.length < MAX_CLIFFS; k++) {
      const ang = Math.PI * 0.65 + (k / 60) * Math.PI * 1.35;
      const radScale = 0.90 + propRng() * 0.18;
      const wx = DAWN_ZONE_ANCHORS.goaCenter.x + Math.cos(ang) * 285 * radScale;
      const wz = DAWN_ZONE_ANCHORS.goaCenter.z + Math.sin(ang) * 270 * radScale;
      if (!isInsideDawnIsland(wx, wz) || getDawnPathWorldDistance(wx, wz) < 12.0) continue;
      const wy = getExactRenderSurfaceHeight(wx, wz);
      if (wy < 8.0) continue;
      getExactRenderSurfaceNormal(wx, wz, nProp);
      if (nProp.y >= 0.72 || !isFarFromTallRocks(wx, wz, 32)) continue;
      pushCliff(wx, wy, wz, 16 + propRng() * 10, 14 + propRng() * 12, 10 + propRng() * 5, nProp.x, nProp.z);
    }

    // E) Hero landmark rocky mounds & lush base shrub rings
    const staticHeroShrubs: Array<{ x: number; y: number; z: number; scale: number; rotY: number }> = [];
    for (let hi = 0; hi < HERO_LANDMARK_SPOTS.length; hi++) {
      const hs = HERO_LANDMARK_SPOTS[hi];
      const hy = getExactRenderSurfaceHeight(hs.x, hs.z);
      const moundCount = 7;
      for (let m = 0; m < moundCount; m++) {
        const a = (m / moundCount) * Math.PI * 2 + propRng() * 0.35;
        const r = 4.2 + propRng() * 2.8;
        const mx = hs.x + Math.cos(a) * r;
        const mz = hs.z + Math.sin(a) * r;
        if (m < 5) {
          const my = getExactRenderSurfaceHeight(mx, mz);
          const bs = 1.5 + propRng() * 1.3;
          pushBoulder(mx, my, mz, bs * 1.25, bs * 0.85, bs * 1.05, propRng() * Math.PI * 2);
        }
        // Keep full ring of lush shrubs around each hero landmark base
        const sa = a + 0.32;
        const sx = hs.x + Math.cos(sa) * (r + 1.8);
        const sz = hs.z + Math.sin(sa) * (r + 1.8);
        staticHeroShrubs.push({
          x: sx,
          y: getExactRenderSurfaceHeight(sx, sz) - 0.12,
          z: sz,
          scale: 1.35 + propRng() * 0.65,
          rotY: propRng() * Math.PI * 2,
        });
      }
      void hy;
    }

    // F) Grouped low meadow boulders & curb ledges near terrace feet, river bends & slope toes
    //    (Leaves wide open grass clearings clean & breathable!)
    for (let bi = 0; bi < 900 && (meadowBoulderMats.length < MAX_BOULDERS || meadowCurbMats.length < MAX_CURBS); bi++) {
      const bx = DAWN_HEIGHTFIELD_MIN_X + 180 + propRng() * (DAWN_TERRAIN_SPAN_X - 360);
      const bz = DAWN_HEIGHTFIELD_MIN_Z + 160 + propRng() * (DAWN_TERRAIN_SPAN_Z - 320);
      if (!isInsideDawnIsland(bx, bz)) continue;
      if (Math.hypot(bx - DAWN_SPAWN_X, bz - DAWN_SPAWN_Z) < 22) continue;
      const rDist = getDawnPathWorldDistance(bx, bz);
      if (rDist < 8.5) continue;
      const mask = getDawnTerrainMask(bx, bz);
      if (mask.goa > 0.25 || mask.riverDist < mask.riverHalfWidth + 4.2) continue;
      const by = getExactRenderSurfaceHeight(bx, bz);
      if (by < 3.0) continue;
      getExactRenderSurfaceNormal(bx, bz, nProp);
      if (nProp.y < 0.72) continue;
      const nearRiverBend = mask.riverDist < mask.riverHalfWidth + 22.0;
      const nearSlopeToe = nProp.y < 0.92;
      if (!nearRiverBend && !nearSlopeToe && propRng() > 0.14) continue;

      if (nearSlopeToe && nProp.y < 0.90 && propRng() < 0.56 && meadowCurbMats.length < MAX_CURBS) {
        const curbYaw = Math.atan2(nProp.x, nProp.z) + (propRng() - 0.5) * 0.25;
        pushCurb(bx, by, bz, 5.4 + propRng() * 4.4, 1.0 + propRng() * 1.1, 2.2 + propRng() * 1.2, curbYaw);
      } else if (meadowBoulderMats.length < MAX_BOULDERS) {
        const s = 1.2 + propRng() * 1.9;
        pushBoulder(bx, by, bz, s * 1.15, s * 0.82, s * 1.0, propRng() * Math.PI * 2);
        // 1 small companion pebble nestled beside parent boulder
        if (meadowBoulderMats.length < MAX_BOULDERS && propRng() < 0.60) {
          const pa = propRng() * Math.PI * 2;
          const pd = s * 0.85 + 0.6 + propRng() * 1.1;
          const px = bx + Math.cos(pa) * pd;
          const pz = bz + Math.sin(pa) * pd;
          if (getDawnPathWorldDistance(px, pz) >= 7.5) {
            const ps = 0.48 + propRng() * 0.52;
            pushBoulder(px, getExactRenderSurfaceHeight(px, pz), pz, ps, ps * 0.75, ps * 0.9, propRng() * Math.PI * 2);
          }
        }
      }
    }

    const cliffWallMesh = new THREE.InstancedMesh(cliffWallGeo, rockMat, Math.max(1, cliffWallMats.length));
    const meadowCurbMesh = new THREE.InstancedMesh(meadowCurbGeo, rockMat, Math.max(1, meadowCurbMats.length));
    const diagonalSlabMesh = new THREE.InstancedMesh(diagonalSlabGeo, rockMat, Math.max(1, diagonalSlabMats.length));
    const meadowBoulderMesh = new THREE.InstancedMesh(meadowBoulderGeo, rockMat, Math.max(1, meadowBoulderMats.length));
    cliffWallMesh.count = cliffWallMats.length;
    meadowCurbMesh.count = meadowCurbMats.length;
    diagonalSlabMesh.count = diagonalSlabMats.length;
    meadowBoulderMesh.count = meadowBoulderMats.length;
    for (let i = 0; i < cliffWallMats.length; i++) cliffWallMesh.setMatrixAt(i, cliffWallMats[i]);
    for (let i = 0; i < meadowCurbMats.length; i++) meadowCurbMesh.setMatrixAt(i, meadowCurbMats[i]);
    for (let i = 0; i < diagonalSlabMats.length; i++) diagonalSlabMesh.setMatrixAt(i, diagonalSlabMats[i]);
    for (let i = 0; i < meadowBoulderMats.length; i++) meadowBoulderMesh.setMatrixAt(i, meadowBoulderMats[i]);
    cliffWallMesh.instanceMatrix.needsUpdate = true;
    meadowCurbMesh.instanceMatrix.needsUpdate = true;
    diagonalSlabMesh.instanceMatrix.needsUpdate = true;
    meadowBoulderMesh.instanceMatrix.needsUpdate = true;
    cliffWallMesh.computeBoundingSphere();
    meadowCurbMesh.computeBoundingSphere();
    diagonalSlabMesh.computeBoundingSphere();
    meadowBoulderMesh.computeBoundingSphere();
    for (const rm of [cliffWallMesh, meadowCurbMesh, diagonalSlabMesh, meadowBoulderMesh]) {
      rm.castShadow = false;
      rm.receiveShadow = true;
      rm.renderOrder = 1;
      rm.frustumCulled = true;
      scene.add(rm);
    }
    disposables.push(cliffWallGeo, meadowCurbGeo, diagonalSlabGeo, meadowBoulderGeo);

    // Subtle soft radial Contact AO discs (#173A32) anchoring trees, shrubs & boulders onto slopes (+0.03 u)
    const contactAoTex = buildContactAoTexture();
    const contactAoGeo = new THREE.PlaneGeometry(2, 2);
    contactAoGeo.rotateX(-Math.PI * 0.5);
    const contactAoMat = new THREE.MeshBasicMaterial({
      map: contactAoTex,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const aoEntries: Array<{ x: number; y: number; z: number; rx: number; rz: number }> = [];
    const aoUp = new THREE.Vector3(0, 1, 0);
    const aoN = { x: 0, y: 1, z: 0 };
    const aoNormV = new THREE.Vector3();
    for (let si = 0; si < sectors.length; si++) {
      const s = sectors[si];
      for (let i = 0; i < s.trees.length; i++) {
        const tr = s.trees[i];
        const r = tr.isHero ? tr.scaleXZ * 3.8 : tr.scaleXZ * (tr.kind === 1 ? 1.85 : 2.15);
        aoEntries.push({ x: tr.x, y: tr.y, z: tr.z, rx: r, rz: r });
      }
      for (let i = 0; i < s.rocks.length; i++) {
        const rk = s.rocks[i];
        const r = rk.scale * 1.48;
        aoEntries.push({ x: rk.x, y: rk.y + rk.scale * 0.26, z: rk.z, rx: r, rz: r });
      }
      for (let i = 0; i < s.shrubs.length; i++) {
        const sh = s.shrubs[i];
        const r = sh.scale * 1.25;
        aoEntries.push({ x: sh.x, y: sh.y + 0.1 * sh.scale, z: sh.z, rx: r, rz: r });
      }
    }
    const _aoDecompPos = new THREE.Vector3();
    const _aoDecompQ = new THREE.Quaternion();
    const _aoDecompS = new THREE.Vector3();
    for (let i = 0; i < meadowBoulderMats.length; i++) {
      meadowBoulderMats[i].decompose(_aoDecompPos, _aoDecompQ, _aoDecompS);
      const gy = getExactRenderSurfaceHeight(_aoDecompPos.x, _aoDecompPos.z);
      aoEntries.push({ x: _aoDecompPos.x, y: gy, z: _aoDecompPos.z, rx: _aoDecompS.x * 1.15, rz: _aoDecompS.z * 1.15 });
    }
    for (let i = 0; i < meadowCurbMats.length; i++) {
      meadowCurbMats[i].decompose(_aoDecompPos, _aoDecompQ, _aoDecompS);
      const gy = getExactRenderSurfaceHeight(_aoDecompPos.x, _aoDecompPos.z);
      aoEntries.push({ x: _aoDecompPos.x, y: gy, z: _aoDecompPos.z, rx: _aoDecompS.x * 0.72, rz: _aoDecompS.z * 1.05 });
    }
    const contactAoMesh = new THREE.InstancedMesh(contactAoGeo, contactAoMat, Math.max(1, aoEntries.length));
    for (let i = 0; i < aoEntries.length; i++) {
      const a = aoEntries[i];
      getDawnTerrainSmoothNormal(a.x, a.z, aoN);
      aoNormV.set(aoN.x, aoN.y, aoN.z).normalize();
      _pQuat.setFromUnitVectors(aoUp, aoNormV);
      _pPos.set(a.x, a.y + 0.03, a.z);
      _pScale.set(a.rx, 1.0, a.rz);
      _pMat.compose(_pPos, _pQuat, _pScale);
      contactAoMesh.setMatrixAt(i, _pMat);
    }
    contactAoMesh.count = aoEntries.length;
    contactAoMesh.instanceMatrix.needsUpdate = true;
    contactAoMesh.computeBoundingSphere();
    contactAoMesh.renderOrder = 1;
    contactAoMesh.frustumCulled = true;
    scene.add(contactAoMesh);
    disposables.push(contactAoTex, contactAoGeo, contactAoMat);

    // Small flat cool-slate pebbles (0.08-0.28 u) scattered sparsely along eroded road borders
    const roadPebbleGeo = new THREE.DodecahedronGeometry(0.14, 0);
    roadPebbleGeo.scale(1.18, 0.42, 0.94);
    roadPebbleGeo.computeVertexNormals();
    const roadPebbleMat = new THREE.MeshLambertMaterial({ color: 0x8d97a5 });
    const pebRng = createSeededRng(DAWN_TREE_SEED + 7309);
    const pebMats: THREE.Matrix4[] = [];
    for (let si = 0; si < DAWN_PATH_SEGMENTS_WORLD.length; si++) {
      const seg = DAWN_PATH_SEGMENTS_WORLD[si];
      const dx = seg.bx - seg.ax;
      const dz = seg.bz - seg.az;
      const segLen = Math.hypot(dx, dz) || 1;
      const nx = -dz / segLen;
      const nz = dx / segLen;
      const count = Math.min(34, Math.max(8, Math.round(segLen * 0.36)));
      for (let k = 0; k < count; k++) {
        const t = pebRng();
        const side = pebRng() < 0.5 ? -1 : 1;
        const off = DAWN_ROAD_HALF_WIDTH - 0.55 + pebRng() * 2.05;
        const px = seg.ax + dx * t + nx * side * off;
        const pz = seg.az + dz * t + nz * side * off;
        if (!isInsideDawnIsland(px, pz)) continue;
        const py = getExactRenderSurfaceHeight(px, pz);
        if (py < 2.2) continue;
        getExactRenderSurfaceNormal(px, pz, aoN);
        if (aoN.y < 0.82) continue;
        const sc = 0.62 + pebRng() * 1.38; // ~0.08..0.28 u
        _pPos.set(px, py - sc * 0.02, pz);
        _pEuler.set((pebRng() - 0.5) * 0.18, pebRng() * Math.PI * 2, (pebRng() - 0.5) * 0.18);
        _pQuat.setFromEuler(_pEuler);
        _pScale.set(sc * (0.85 + pebRng() * 0.35), sc, sc * (0.85 + pebRng() * 0.35));
        _pMat.compose(_pPos, _pQuat, _pScale);
        pebMats.push(_pMat.clone());
      }
    }
    const roadPebbleMesh = new THREE.InstancedMesh(roadPebbleGeo, roadPebbleMat, Math.max(1, pebMats.length));
    for (let i = 0; i < pebMats.length; i++) roadPebbleMesh.setMatrixAt(i, pebMats[i]);
    roadPebbleMesh.count = pebMats.length;
    roadPebbleMesh.instanceMatrix.needsUpdate = true;
    roadPebbleMesh.computeBoundingSphere();
    roadPebbleMesh.receiveShadow = true;
    roadPebbleMesh.renderOrder = 1;
    roadPebbleMesh.frustumCulled = true;
    scene.add(roadPebbleMesh);
    disposables.push(roadPebbleGeo, roadPebbleMat);

    // ~58 Rustic One Piece / Windrise micro-scenes (fences, crates/wheel, logs/stumps, signposts, cairns)
    const rusticWoodMat = new THREE.MeshLambertMaterial({ color: 0x5c4332 });
    const fenceGeo = buildRusticFenceGeo();
    const cartCrateGeo = buildCartCrateGeo();
    const logStumpGeo = buildLogStumpGeo();
    const signpostGeo = buildSignpostGeo();
    const cairnGeo = buildCairnGeo();
    const vigRng = createSeededRng(DAWN_TREE_SEED + 1441);

    const fenceMats: THREE.Matrix4[] = [];
    const cartCrateMats: THREE.Matrix4[] = [];
    const logStumpMats: THREE.Matrix4[] = [];
    const signpostMats: THREE.Matrix4[] = [];
    const cairnMats: THREE.Matrix4[] = [];

    const pushVig = (arr: THREE.Matrix4[], x: number, z: number, scale: number, yaw: number) => {
      const y = getExactRenderSurfaceHeight(x, z);
      _pPos.set(x, y - 0.08, z);
      _pEuler.set(0, yaw, 0);
      _pQuat.setFromEuler(_pEuler);
      _pScale.set(scale, scale, scale);
      _pMat.compose(_pPos, _pQuat, _pScale);
      arr.push(_pMat.clone());
    };

    // Place scenic vignettes along road edges & open meadows near spawn/Foosha/valley
    for (let attempt = 0; attempt < 950 && (fenceMats.length + cartCrateMats.length + logStumpMats.length + signpostMats.length + cairnMats.length) < 62; attempt++) {
      // Half biased around mid-vista from Foosha spawn/roads, half across open island plains
      const nearBias = attempt < 480;
      const vx = nearBias
        ? DAWN_SPAWN_X - 420 + vigRng() * 680
        : DAWN_HEIGHTFIELD_MIN_X + 200 + vigRng() * (DAWN_TERRAIN_SPAN_X - 400);
      const vz = nearBias
        ? DAWN_SPAWN_Z - 380 + vigRng() * 540
        : DAWN_HEIGHTFIELD_MIN_Z + 180 + vigRng() * (DAWN_TERRAIN_SPAN_Z - 360);
      if (!isInsideDawnIsland(vx, vz)) continue;
      if (Math.hypot(vx - DAWN_SPAWN_X, vz - DAWN_SPAWN_Z) < 13) continue;
      const rDist = getDawnPathWorldDistance(vx, vz);
      if (rDist < 4.5) continue;
      const mask = getDawnTerrainMask(vx, vz);
      if (mask.goa > 0.25 || mask.riverDist < mask.riverHalfWidth + 4.8) continue;
      const vy = getExactRenderSurfaceHeight(vx, vz);
      if (vy < 3.0) continue;
      getExactRenderSurfaceNormal(vx, vz, nProp);
      if (nProp.y < 0.84) continue;

      const s = 0.92 + vigRng() * 0.28;
      const yaw = vigRng() * Math.PI * 2;
      if (rDist < 12.5) {
        const pick = vigRng();
        if (pick < 0.36 && fenceMats.length < 18) {
          pushVig(fenceMats, vx, vz, s, yaw);
        } else if (pick < 0.66 && cartCrateMats.length < 16) {
          pushVig(cartCrateMats, vx, vz, s, yaw);
        } else if (pick < 0.84 && signpostMats.length < 8) {
          pushVig(signpostMats, vx, vz, s, yaw);
        } else if (cairnMats.length < 12) {
          pushVig(cairnMats, vx, vz, s, yaw);
        }
      } else {
        const pick = vigRng();
        if (pick < 0.45 && logStumpMats.length < 14) {
          pushVig(logStumpMats, vx, vz, s, yaw);
        } else if (pick < 0.72 && cairnMats.length < 12) {
          pushVig(cairnMats, vx, vz, s, yaw);
        } else if (fenceMats.length < 18) {
          pushVig(fenceMats, vx, vz, s, yaw);
        }
      }
    }

    const addVigMesh = (geo: THREE.BufferGeometry, mat: THREE.Material, mats: THREE.Matrix4[]) => {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, mats.length));
      m.count = mats.length;
      for (let i = 0; i < mats.length; i++) m.setMatrixAt(i, mats[i]);
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
      m.castShadow = true;
      m.receiveShadow = true;
      m.renderOrder = 1;
      scene.add(m);
      return m;
    };
    addVigMesh(fenceGeo, rusticWoodMat, fenceMats);
    addVigMesh(cartCrateGeo, rusticWoodMat, cartCrateMats);
    addVigMesh(logStumpGeo, rusticWoodMat, logStumpMats);
    addVigMesh(signpostGeo, rusticWoodMat, signpostMats);
    addVigMesh(cairnGeo, rockMat, cairnMats);
    disposables.push(rusticWoodMat, fenceGeo, cartCrateGeo, logStumpGeo, signpostGeo, cairnGeo);

    // ------------------------------------------------------------------------
    // Build Zero-GC Exact Local-Space Triangle Rock Colliders & 2D Spatial Hash
    // Covers ALL 6 rock families: rockMeshes0/1 (s.rocks), cliffWall, meadowCurb,
    // diagonalSlab, meadowBoulder, and cairn. Excludes only pebbles < 0.28 u high.
    // ------------------------------------------------------------------------
    const rockProtosLarge = [
      buildRockProtoTris(rockGeos0[0]),
      buildRockProtoTris(rockGeos0[1]),
      buildRockProtoTris(rockGeos0[2]),
    ];
    const rockProtoCliff = buildRockProtoTris(cliffWallGeo);
    const rockProtoCurb = buildRockProtoTris(meadowCurbGeo);
    const rockProtoSlab = buildRockProtoTris(diagonalSlabGeo);
    const rockProtoBoulder = buildRockProtoTris(meadowBoulderGeo);
    const rockProtoCairn = buildRockProtoTris(cairnGeo);

    const rockColliders: RockCollider[] = [];
    const rockGrid = new Map<number, number[]>();
    const _rcInvTmp = new THREE.Matrix4();

    const addRockCollider = (proto: RockProtoTris, worldMat: THREE.Matrix4) => {
      const m = worldMat.elements;
      let minX = Infinity, maxX = -Infinity;
      let minY = Infinity, maxY = -Infinity;
      let minZ = Infinity, maxZ = -Infinity;
      // Compute tight worldAABB from the 8 corners of proto's local AABB
      for (let cx = 0; cx < 2; cx++) {
        const lx = cx === 0 ? proto.localMinX : proto.localMaxX;
        for (let cy = 0; cy < 2; cy++) {
          const ly = cy === 0 ? proto.localMinY : proto.localMaxY;
          for (let cz = 0; cz < 2; cz++) {
            const lz = cz === 0 ? proto.localMinZ : proto.localMaxZ;
            const wx = m[0] * lx + m[4] * ly + m[8] * lz + m[12];
            const wy = m[1] * lx + m[5] * ly + m[9] * lz + m[13];
            const wz = m[2] * lx + m[6] * ly + m[10] * lz + m[14];
            if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
            if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
            if (wz < minZ) minZ = wz; if (wz > maxZ) maxZ = wz;
          }
        }
      }
      const height = maxY - minY;
      const radiusXZ = Math.hypot((maxX - minX) * 0.5, (maxZ - minZ) * 0.5);
      // Exclude only tiny flat pebbles (< 0.28 u high) so player never snags on gravel
      if (height < ROCK_MIN_HEIGHT || (height < ROCK_MIN_RADIUS_OR_H && radiusXZ < ROCK_MIN_RADIUS_OR_H)) {
        return;
      }

      _rcInvTmp.copy(worldMat).invert();
      const idx = rockColliders.length;
      rockColliders.push({
        proto,
        matE: new Float32Array(worldMat.elements),
        invE: new Float32Array(_rcInvTmp.elements),
        minX, maxX, minY, maxY, minZ, maxZ,
        cx: (minX + maxX) * 0.5,
        cy: (minY + maxY) * 0.5,
        cz: (minZ + maxZ) * 0.5,
        radiusXZ,
      });

      const gx0 = Math.floor(minX / ROCK_GRID_CELL);
      const gx1 = Math.floor(maxX / ROCK_GRID_CELL);
      const gz0 = Math.floor(minZ / ROCK_GRID_CELL);
      const gz1 = Math.floor(maxZ / ROCK_GRID_CELL);
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const key = rockGridKey(gx, gz);
          let bucket = rockGrid.get(key);
          if (!bucket) {
            bucket = [];
            rockGrid.set(key, bucket);
          }
          bucket.push(idx);
        }
      }
    };

    // 1) All sculpted rock InstancedMeshes (exact final instance matrices)
    for (let i = 0; i < cliffWallMats.length; i++) addRockCollider(rockProtoCliff, cliffWallMats[i]);
    for (let i = 0; i < meadowCurbMats.length; i++) addRockCollider(rockProtoCurb, meadowCurbMats[i]);
    for (let i = 0; i < diagonalSlabMats.length; i++) addRockCollider(rockProtoSlab, diagonalSlabMats[i]);
    for (let i = 0; i < meadowBoulderMats.length; i++) addRockCollider(rockProtoBoulder, meadowBoulderMats[i]);
    for (let i = 0; i < cairnMats.length; i++) addRockCollider(rockProtoCairn, cairnMats[i]);

    // 2) All streamed rockMeshes0/1 (s.rocks) using identical compose(pos, yawQuat, scale)
    const _rkPos = new THREE.Vector3();
    const _rkQuat = new THREE.Quaternion();
    const _rkScale = new THREE.Vector3();
    const _rkMat = new THREE.Matrix4();
    const _rkUp = new THREE.Vector3(0, 1, 0);
    for (let si = 0; si < sectors.length; si++) {
      const rList = sectors[si].rocks;
      for (let i = 0; i < rList.length; i++) {
        const rk = rList[i];
        _rkPos.set(rk.x, rk.y, rk.z);
        _rkQuat.setFromAxisAngle(_rkUp, rk.rotY);
        _rkScale.set(rk.scale, rk.scale, rk.scale);
        _rkMat.compose(_rkPos, _rkQuat, _rkScale);
        addRockCollider(rockProtosLarge[rk.variant], _rkMat);
      }
    }

    const rockVisitedStamp = new Uint32Array(Math.max(1, rockColliders.length));
    let rockQueryStamp = 1;
    const nextRockStamp = (): number => {
      rockQueryStamp += 1;
      if (rockQueryStamp === 0xffffffff) {
        rockVisitedStamp.fill(0);
        rockQueryStamp = 1;
      }
      return rockQueryStamp;
    };

    const _footProbeOffX = [0, 0.16, -0.16, 0, 0];
    const _footProbeOffZ = [0, 0, 0, 0.16, -0.16];

    /** Highest walkable rock surface (world normal Y >= 0.55) under (x, z) reachable from footY. */
    const queryRockSupportY = (
      x: number,
      z: number,
      footY: number,
      maxStepUp: number,
    ): number => {
      if (rockColliders.length === 0) return -Infinity;
      const footR = 0.18;
      const gx0 = Math.floor((x - footR) / ROCK_GRID_CELL);
      const gx1 = Math.floor((x + footR) / ROCK_GRID_CELL);
      const gz0 = Math.floor((z - footR) / ROCK_GRID_CELL);
      const gz1 = Math.floor((z + footR) / ROCK_GRID_CELL);
      const stamp = nextRockStamp();
      let bestY = -Infinity;
      const maxAllowedY = footY + maxStepUp;

      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const bucket = rockGrid.get(rockGridKey(gx, gz));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi++) {
            const ci = bucket[bi];
            if (rockVisitedStamp[ci] === stamp) continue;
            rockVisitedStamp[ci] = stamp;

            const rc = rockColliders[ci];
            if (
              x + footR < rc.minX || x - footR > rc.maxX ||
              z + footR < rc.minZ || z - footR > rc.maxZ ||
              rc.maxY < footY - 2.0 || rc.minY > maxAllowedY
            ) continue;

            const ie = rc.invE;
            const proto = rc.proto;
            const verts = proto.triVerts;
            const norms = proto.triNormals;
            const rayTop = Math.min(rc.maxY + 0.25, maxAllowedY + 0.12);
            // Local ray direction for world (0, -1, 0) kept unnormalized so t is in world meters
            const dlx = -ie[4];
            const dly = -ie[5];
            const dlz = -ie[6];

            for (let pi = 0; pi < 5; pi++) {
              const px = x + _footProbeOffX[pi];
              const pz = z + _footProbeOffZ[pi];
              if (px < rc.minX || px > rc.maxX || pz < rc.minZ || pz > rc.maxZ) continue;
              const olx = ie[0] * px + ie[4] * rayTop + ie[8] * pz + ie[12];
              const oly = ie[1] * px + ie[5] * rayTop + ie[9] * pz + ie[13];
              const olz = ie[2] * px + ie[6] * rayTop + ie[10] * pz + ie[14];

              for (let t = 0; t < proto.triCount; t++) {
                const no = t * 3;
                const nlx = norms[no], nly = norms[no + 1], nlz = norms[no + 2];
                // World normal = (invMatrix)^T * nL
                const wnx = ie[0] * nlx + ie[1] * nly + ie[2] * nlz;
                const wny = ie[4] * nlx + ie[5] * nly + ie[6] * nlz;
                const wnz = ie[8] * nlx + ie[9] * nly + ie[10] * nlz;
                const wLen = Math.hypot(wnx, wny, wnz);
                if (wLen < 1e-6 || wny / wLen < ROCK_WALKABLE_NY) continue;

                const vo = t * 9;
                const hitT = rayTriLocal(
                  olx, oly, olz, dlx, dly, dlz,
                  verts[vo], verts[vo + 1], verts[vo + 2],
                  verts[vo + 3], verts[vo + 4], verts[vo + 5],
                  verts[vo + 6], verts[vo + 7], verts[vo + 8],
                );
                if (hitT < 0) continue;
                const hitY = rayTop - hitT;
                if (hitY <= maxAllowedY && hitY > bestY) {
                  bestY = hitY;
                }
              }
            }
          }
        }
      }
      return bestY;
    };

    const getEffectiveGroundHeight = (x: number, z: number, refFootY: number): number => {
      const terrY = getFootSupportHeight(x, z);
      const rockY = queryRockSupportY(x, z, refFootY, ROCK_STEP_UP);
      return rockY > terrY ? rockY : terrY;
    };

    /** Returns true if point (px, py, pz) lies inside closed rock mesh (3-ray majority vote eliminates grazing misses). */
    const isPointInsideRockLocal = (rc: RockCollider, px: number, py: number, pz: number): boolean => {
      const ie = rc.invE;
      const sy = py + 1.37e-4;
      const sz = pz + 2.71e-4;
      const olx = ie[0] * px + ie[4] * sy + ie[8] * sz + ie[12];
      const oly = ie[1] * px + ie[5] * sy + ie[9] * sz + ie[13];
      const olz = ie[2] * px + ie[6] * sy + ie[10] * sz + ie[14];
      const verts = rc.proto.triVerts;
      let votes = 0;

      // Cast 3 orthogonal local directions derived from world (+X, -X, +Z)
      for (let ri = 0; ri < 3; ri++) {
        const dlx = ri === 0 ? ie[0] : ri === 1 ? -ie[0] : ie[8];
        const dly = ri === 0 ? ie[1] : ri === 1 ? -ie[1] : ie[9];
        const dlz = ri === 0 ? ie[2] : ri === 1 ? -ie[2] : ie[10];
        let hits = 0;
        for (let t = 0; t < rc.proto.triCount; t++) {
          const vo = t * 9;
          if (
            rayTriLocal(
              olx, oly, olz, dlx, dly, dlz,
              verts[vo], verts[vo + 1], verts[vo + 2],
              verts[vo + 3], verts[vo + 4], verts[vo + 5],
              verts[vo + 6], verts[vo + 7], verts[vo + 8],
            ) > 0
          ) {
            hits++;
          }
        }
        if ((hits & 1) === 1) votes++;
      }
      return votes >= 2;
    };

    const _capSampleY = new Float32Array(5);

    /**
     * Exact lateral capsule vs. rock mesh triangle collision + wall slide.
     * 5-sample capsule, 2-iteration solver, solid diagonal wedge handling.
     * NEVER modifies state.y (zero auto-elevation in both ground and VOLAR modes).
     */
    const resolveRockCapsuleCollisions = (
      state: GymCharacterState,
      isFlying: boolean,
      forceInsideRescue = false,
    ): boolean => {
      if (rockColliders.length === 0) return false;
      const radius = isFlying ? FLIGHT_BODY_RADIUS : ROCK_BODY_RADIUS;
      const stepClear = isFlying ? 0.05 : ROCK_STEP_UP;
      const capMinY = state.y + stepClear;
      const capMaxY = state.y + ROCK_BODY_HEIGHT;
      let collidedAny = false;

      _capSampleY[0] = capMinY + 0.05;
      _capSampleY[1] = capMinY + (capMaxY - capMinY) * 0.28;
      _capSampleY[2] = (capMinY + capMaxY) * 0.50;
      _capSampleY[3] = capMinY + (capMaxY - capMinY) * 0.76;
      _capSampleY[4] = capMaxY - 0.10;

      const maxIters = forceInsideRescue ? 1 : 2;
      for (let pass = 0; pass < maxIters; pass++) {
        let passCollided = false;
        const gx0 = Math.floor((state.x - radius) / ROCK_GRID_CELL);
        const gx1 = Math.floor((state.x + radius) / ROCK_GRID_CELL);
        const gz0 = Math.floor((state.z - radius) / ROCK_GRID_CELL);
        const gz1 = Math.floor((state.z + radius) / ROCK_GRID_CELL);
        const stamp = nextRockStamp();

        for (let gz = gz0; gz <= gz1; gz++) {
          for (let gx = gx0; gx <= gx1; gx++) {
            const bucket = rockGrid.get(rockGridKey(gx, gz));
            if (!bucket) continue;
            for (let bi = 0; bi < bucket.length; bi++) {
              const ci = bucket[bi];
              if (rockVisitedStamp[ci] === stamp) continue;
              rockVisitedStamp[ci] = stamp;

              const rc = rockColliders[ci];
              if (
                state.x + radius < rc.minX || state.x - radius > rc.maxX ||
                state.z + radius < rc.minZ || state.z - radius > rc.maxZ ||
                capMaxY < rc.minY || capMinY > rc.maxY
              ) continue;

              const me = rc.matE;
              const ie = rc.invE;
              const proto = rc.proto;
              const verts = proto.triVerts;
              const norms = proto.triNormals;

              let bestPen = 0;
              let bestNx = 0;
              let bestNz = 0;
              let hitRock = false;

              const px = state.x;
              const pz = state.z;

              for (let t = 0; t < proto.triCount; t++) {
                const no = t * 3;
                const nlx = norms[no], nly = norms[no + 1], nlz = norms[no + 2];
                const wnxR = ie[0] * nlx + ie[1] * nly + ie[2] * nlz;
                const wnyR = ie[4] * nlx + ie[5] * nly + ie[6] * nlz;
                const wnzR = ie[8] * nlx + ie[9] * nly + ie[10] * nlz;
                const wLen = Math.hypot(wnxR, wnyR, wnzR);
                if (wLen < 1e-6) continue;
                const wnx = wnxR / wLen;
                const wny = wnyR / wLen;
                const wnz = wnzR / wLen;

                const vo = t * 9;
                const l0x = verts[vo], l0y = verts[vo + 1], l0z = verts[vo + 2];
                const l1x = verts[vo + 3], l1y = verts[vo + 4], l1z = verts[vo + 5];
                const l2x = verts[vo + 6], l2y = verts[vo + 7], l2z = verts[vo + 8];

                // Transform triangle to world space (pure scalar math, zero allocation)
                const ax = me[0] * l0x + me[4] * l0y + me[8] * l0z + me[12];
                const ay = me[1] * l0x + me[5] * l0y + me[9] * l0z + me[13];
                const az = me[2] * l0x + me[6] * l0y + me[10] * l0z + me[14];
                const bx = me[0] * l1x + me[4] * l1y + me[8] * l1z + me[12];
                const by = me[1] * l1x + me[5] * l1y + me[9] * l1z + me[13];
                const bz = me[2] * l1x + me[6] * l1y + me[10] * l1z + me[14];
                const cx = me[0] * l2x + me[4] * l2y + me[8] * l2z + me[12];
                const cy = me[1] * l2x + me[5] * l2y + me[9] * l2z + me[13];
                const cz = me[2] * l2x + me[6] * l2y + me[10] * l2z + me[14];

                const tMaxY = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
                const tMinY = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
                if (tMaxY < capMinY || tMinY > capMaxY) continue;

                // Skip walkable faces ONLY when their top edge is safely below step-up/foot level
                // (prevents diagonal slabs & wedges with wny 0.55..0.72 from letting the player walk inside!)
                if (!isFlying && wny >= ROCK_WALKABLE_NY && tMaxY <= state.y + stepClear + 0.04) continue;
                if (isFlying && wny >= ROCK_WALKABLE_NY && tMaxY <= state.y + 0.25) continue;

                const tMaxX = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
                const tMinX = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
                if (tMaxX < px - radius || tMinX > px + radius) continue;

                const tMaxZ = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
                const tMinZ = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
                if (tMaxZ < pz - radius || tMinZ > pz + radius) continue;

                // Test 5 vertical capsule samples (ankle, shin, waist, chest, upper torso/head)
                for (let si = 0; si < 5; si++) {
                  const sy = _capSampleY[si];
                  closestPointOnTri(px, sy, pz, ax, ay, az, bx, by, bz, cx, cy, cz);
                  const dx = px - _rcCpX;
                  const dy = sy - _rcCpY;
                  const dz = pz - _rcCpZ;
                  const distSq = dx * dx + dy * dy + dz * dz;
                  if (distSq >= radius * radius) continue;

                // Determine outward push direction in XZ (use triangle normal if behind face!)
                const side = dx * wnx + dy * wny + dz * wnz;
                const dist = Math.sqrt(distSq);
                let pen = side < 0 ? radius + dist : radius - dist;
                let nx = side < 0 ? wnx : (dist > 1e-4 ? dx / dist : wnx);
                let nz = side < 0 ? wnz : (dist > 1e-4 ? dz / dist : wnz);
                const nXZ = Math.hypot(nx, nz);
                if (nXZ < 0.08) {
                  nx = wnx;
                  nz = wnz;
                  const wnXZ = Math.hypot(nx, nz);
                  if (wnXZ < 0.08) continue;
                  nx /= wnXZ;
                  nz /= wnXZ;
                } else {
                  nx /= nXZ;
                  nz /= nXZ;
                }

                if (pen > bestPen) {
                  bestPen = pen;
                  bestNx = nx;
                  bestNz = nz;
                  hitRock = true;
                }
              }
            }

            // Fallback inside-mesh rescue if capsule center slipped fully inside a closed rock
            if (
              !hitRock &&
              px > rc.minX && px < rc.maxX &&
              pz > rc.minZ && pz < rc.maxZ &&
              _capSampleY[1] > rc.minY && _capSampleY[1] < rc.maxY &&
              isPointInsideRockLocal(rc, px, _capSampleY[1], pz)
            ) {
                let minEscapeDist = Infinity;
                let escNx = px - rc.cx;
                let escNz = pz - rc.cz;
                const fbLen = Math.hypot(escNx, escNz) || 1;
                escNx /= fbLen;
                escNz /= fbLen;
                const pyMid = _capSampleY[1];

                for (let t = 0; t < proto.triCount; t++) {
                  const no = t * 3;
                  const nlx = norms[no], nly = norms[no + 1], nlz = norms[no + 2];
                  const wnxR = ie[0] * nlx + ie[1] * nly + ie[2] * nlz;
                  const wnyR = ie[4] * nlx + ie[5] * nly + ie[6] * nlz;
                  const wnzR = ie[8] * nlx + ie[9] * nly + ie[10] * nlz;
                  const wnXZ = Math.hypot(wnxR, wnzR);
                  if (wnXZ < 0.15) continue;

                  const vo = t * 9;
                  const l0x = verts[vo], l0y = verts[vo + 1], l0z = verts[vo + 2];
                  const l1x = verts[vo + 3], l1y = verts[vo + 4], l1z = verts[vo + 5];
                  const l2x = verts[vo + 6], l2y = verts[vo + 7], l2z = verts[vo + 8];
                  const ax = me[0] * l0x + me[4] * l0y + me[8] * l0z + me[12];
                  const ay = me[1] * l0x + me[5] * l0y + me[9] * l0z + me[13];
                  const az = me[2] * l0x + me[6] * l0y + me[10] * l0z + me[14];
                  const bx = me[0] * l1x + me[4] * l1y + me[8] * l1z + me[12];
                  const by = me[1] * l1x + me[5] * l1y + me[9] * l1z + me[13];
                  const bz = me[2] * l1x + me[6] * l1y + me[10] * l1z + me[14];
                  const cx = me[0] * l2x + me[4] * l2y + me[8] * l2z + me[12];
                  const cy = me[1] * l2x + me[5] * l2y + me[9] * l2z + me[13];
                  const cz = me[2] * l2x + me[6] * l2y + me[10] * l2z + me[14];

                  closestPointOnTri(px, pyMid, pz, ax, ay, az, bx, by, bz, cx, cy, cz);
                  const d = Math.hypot(px - _rcCpX, pyMid - _rcCpY, pz - _rcCpZ);
                  if (d < minEscapeDist) {
                    minEscapeDist = d;
                    escNx = wnxR / wnXZ;
                    escNz = wnzR / wnXZ;
                  }
                }
                if (minEscapeDist < Infinity) {
                  bestPen = minEscapeDist + radius + 0.04;
                  bestNx = escNx;
                  bestNz = escNz;
                  hitRock = true;
                }
            }

            if (hitRock && bestPen > 0) {
              // Cap single-iteration push for stability during normal gameplay
              const pushDist = forceInsideRescue ? bestPen : Math.min(bestPen, radius * 1.45 + 0.25);
              state.x += bestNx * pushDist;
              state.z += bestNz * pushDist;
              const vn = state.vx * bestNx + state.vz * bestNz;
              if (vn < 0) {
                state.vx -= vn * bestNx;
                state.vz -= vn * bestNz;
              }
                collidedAny = true;
                passCollided = true;
              }
            }
          }
        }
        if (!passCollided) break;
      }
      return collidedAny;
    };

    const rescueFromRocks = (state: GymCharacterState) => {
      for (let it = 0; it < 4; it++) {
        if (!resolveRockCapsuleCollisions(state, false, true)) break;
      }
      const gY = getEffectiveGroundHeight(state.x, state.z, state.y);
      state.y = gY;
      state.groundY = gY;
      state.stairVisualY = gY;
    };

    // Static hero landmark ring shrubs (always grounded around monumental trees)
    const shrubGeo = buildShrubGeo();
    const shrubMat = createShrubMaterial(SUN_DIR);
    if (staticHeroShrubs.length > 0) {
      const heroShrubMesh = new THREE.InstancedMesh(shrubGeo, shrubMat, staticHeroShrubs.length);
      const heroShrubCol = new THREE.Color(0x43a83a);
      for (let i = 0; i < staticHeroShrubs.length; i++) {
        const hs = staticHeroShrubs[i];
        _pPos.set(hs.x, hs.y, hs.z);
        _pEuler.set(0, hs.rotY, 0);
        _pQuat.setFromEuler(_pEuler);
        _pScale.set(hs.scale, hs.scale * 0.92, hs.scale);
        _pMat.compose(_pPos, _pQuat, _pScale);
        heroShrubMesh.setMatrixAt(i, _pMat);
        heroShrubMesh.setColorAt(i, heroShrubCol);
      }
      heroShrubMesh.instanceMatrix.needsUpdate = true;
      if (heroShrubMesh.instanceColor) heroShrubMesh.instanceColor.needsUpdate = true;
      heroShrubMesh.computeBoundingSphere();
      heroShrubMesh.castShadow = false;
      heroShrubMesh.renderOrder = 1;
      scene.add(heroShrubMesh);
    }

    // Volumetric shrubs (0.9–2.2 u, lush green & dry Gray Terminal sage)
    const MAX_SHRUBS = 760;
    const shrubMesh = new THREE.InstancedMesh(shrubGeo, shrubMat, MAX_SHRUBS);
    shrubMesh.castShadow = false;
    shrubMesh.renderOrder = 1;
    shrubMesh.frustumCulled = false;
    scene.add(shrubMesh);
    disposables.push(shrubGeo, shrubMat);

    // 9) Dense toroidal-wrapped Windrise grass carpet + mid/far ring + delicate stemmed micro-flowers
    const lowGrassPerCell = isMobile ? LOW_GRASS_PER_CELL_MOBILE : LOW_GRASS_PER_CELL_PC;
    const tallGrassPerCell = isMobile ? TALL_GRASS_PER_CELL_MOBILE : TALL_GRASS_PER_CELL_PC;
    const flowersPerCell = isMobile ? FLOWERS_PER_CELL_MOBILE : FLOWERS_PER_CELL_PC;

    const maxL = MAX_LOW_GRASS_CELLS * lowGrassPerCell;
    const maxT = MAX_TALL_GRASS_CELLS * tallGrassPerCell;
    const maxF = MAX_LOW_GRASS_CELLS * flowersPerCell;

    const lowGrassGeo = buildLowGrassGeometry();
    const lowGroundNormAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxL * 3), 3);
    const lowFooshaAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxL), 1);
    lowGrassGeo.setAttribute('aGroundNorm', lowGroundNormAttr);
    lowGrassGeo.setAttribute('aFoosha', lowFooshaAttr);

    const lowGrassMat = createGrassMaterial(SUN_DIR, 0x9fee4a, 62.0, LOW_GRASS_RADIUS_DEFAULT, 0.14, 0.42);
    const lowGrassMesh = new THREE.InstancedMesh(lowGrassGeo, lowGrassMat, maxL);
    lowGrassMesh.castShadow = false;
    lowGrassMesh.renderOrder = 2;
    lowGrassMesh.frustumCulled = false;

    const tallGrassGeo = buildTallGrassGeometry();
    const tallGroundNormAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxT * 3), 3);
    const tallFooshaAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxT), 1);
    tallGrassGeo.setAttribute('aGroundNorm', tallGroundNormAttr);
    tallGrassGeo.setAttribute('aFoosha', tallFooshaAttr);

    const tallGrassMat = createGrassMaterial(SUN_DIR, 0x9ae848, TALL_GRASS_RADIUS_DEFAULT - 55.0, TALL_GRASS_RADIUS_DEFAULT, 0.22, 0.52);
    const tallGrassMesh = new THREE.InstancedMesh(tallGrassGeo, tallGrassMat, maxT);
    tallGrassMesh.castShadow = false;
    tallGrassMesh.renderOrder = 2;
    tallGrassMesh.frustumCulled = false;

    const flowerGeo = buildFlowerGeometry();
    const flowerMat = createFlowerMaterial(SUN_DIR, 48.0, LOW_GRASS_RADIUS_DEFAULT);
    const flowerMesh = new THREE.InstancedMesh(flowerGeo, flowerMat, maxF);
    flowerMesh.castShadow = false;
    flowerMesh.renderOrder = 2;
    flowerMesh.frustumCulled = false;

    scene.add(lowGrassMesh, tallGrassMesh, flowerMesh);
    disposables.push(lowGrassGeo, lowGrassMat, tallGrassGeo, tallGrassMat, flowerGeo, flowerMat);

    // Shared live day/night cycle uniform references attached across ALL SHARED_ANIME_GLSL materials
    const cycleUniforms = {
      uCycleFogCol: { value: new THREE.Color(0x9ed7ff) },
      uCycleInscatterCol: { value: new THREE.Color(0xd8f4ff) },
      uCycleShadowTint: { value: new THREE.Color(0x4e8dc2) },
      uCycleKeyCol: { value: new THREE.Color(0xfff7df) },
      uCycleLightScale: { value: 1.0 },
      uCycleMoonFactor: { value: 0.0 },
      uCycleSunY: { value: 0.59 },
    };
    const cycleBoundMaterials: THREE.ShaderMaterial[] = [
      skyMat,
      horizonClouds.material,
      horizonSil.material,
      oceanMat,
      riverMat,
      terrainMat,
      broadImpostorMat,
      pineImpostorMat,
      trunkMat0,
      trunkMat1,
      heroTrunkMat,
      broadCanopyMat0,
      broadCanopyMat1,
      heroCanopyMat,
      pineCanopyMat0,
      pineCanopyMat1,
      rockMat,
      seaStackMat,
      shrubMat,
      lowGrassMat,
      tallGrassMat,
      flowerMat,
    ];
    for (let i = 0; i < cycleBoundMaterials.length; i++) {
      Object.assign(cycleBoundMaterials[i].uniforms, cycleUniforms);
    }

    // Zero-GC toroidal slot pool + FIFO queue (follows player smoothly with ZERO `new` in tick!)
    let lowGrassRadius = isMobile ? LOW_GRASS_RADIUS_LOW_FPS : LOW_GRASS_RADIUS_DEFAULT;
    let tallGrassRadius = isMobile ? TALL_GRASS_RADIUS_LOW_FPS : TALL_GRASS_RADIUS_DEFAULT;
    let lastLowCellX = 1e9;
    let lastLowCellZ = 1e9;
    let lastMidCellX = 1e9;
    let lastMidCellZ = 1e9;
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
      new THREE.Color(0xfffdf4), // white daisy
      new THREE.Color(0x75c9ff), // sky-blue flax
      new THREE.Color(0xffe148), // golden buttercup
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
    const _treeTintColor = new THREE.Color();

    const lowSlotByKey = new Map<string, number>();
    const lowFreeSlots: number[] = [];
    for (let s = MAX_LOW_GRASS_CELLS - 1; s >= 0; s--) lowFreeSlots.push(s);
    const tallSlotByKey = new Map<string, number>();
    const tallFreeSlots: number[] = [];
    for (let s = MAX_TALL_GRASS_CELLS - 1; s >= 0; s--) tallFreeSlots.push(s);

    const lowDirtyQueue: Array<{ cellX: number; cellZ: number; slot: number; key: string }> = [];
    const tallDirtyQueue: Array<{ cellX: number; cellZ: number; slot: number; key: string }> = [];
    lowGrassMesh.count = maxL;
    tallGrassMesh.count = maxT;
    flowerMesh.count = maxF;
    for (let i = 0; i < maxL; i++) lowGrassMesh.setMatrixAt(i, _zeroMat);
    for (let i = 0; i < maxT; i++) tallGrassMesh.setMatrixAt(i, _zeroMat);
    for (let i = 0; i < maxF; i++) flowerMesh.setMatrixAt(i, _zeroMat);
    lowGrassMesh.instanceMatrix.needsUpdate = true;
    tallGrassMesh.instanceMatrix.needsUpdate = true;
    flowerMesh.instanceMatrix.needsUpdate = true;
    // Guarantee instanceColor buffer exists before first shader compile so USE_INSTANCING_COLOR is always defined
    flowerMesh.setColorAt(0, _flowerPalette[0]);
    if (flowerMesh.instanceColor) flowerMesh.instanceColor.needsUpdate = true;

    const markAttrRange = (attr: THREE.BufferAttribute, startElem: number, elemCount: number) => {
      if (elemCount <= 0) return;
      attr.addUpdateRange(startElem, elemCount);
      attr.needsUpdate = true;
    };

    const populateLowAndFlowerSlot = (cellX: number, cellZ: number, slot: number) => {
      const wx0 = cellX * GRASS_CELL_SIZE;
      const wz0 = cellZ * GRASS_CELL_SIZE;
      const lBase = slot * lowGrassPerCell;
      const fBase = slot * flowersPerCell;
      let lW = 0;
      let fW = 0;

      // Dense continuous carpet (0..80 u) with organic grass clumps biting into road border
      for (let i = 0; i < lowGrassPerCell; i++) {
        const gx = wx0 + hash2d(cellX * 19.3 + i * 3.1, cellZ * 7.9 + i * 5.7) * GRASS_CELL_SIZE;
        const gz = wz0 + hash2d(cellZ * 13.7 + i * 4.3, cellX * 23.1 + i * 2.9) * GRASS_CELL_SIZE;
        if (!isInsideDawnIsland(gx, gz)) continue;
        const rDist = getDawnPathWorldDistance(gx, gz);
        const edgeWarp = (Math.sin(gx * 0.55 + Math.cos(gz * 0.48) * 1.8) * 0.45);
        if (rDist + edgeWarp < DAWN_ROAD_HALF_WIDTH + 0.15) continue;

        const mask = getDawnTerrainMask(gx, gz);
        if (mask.goa > 0.30 || mask.gray > 0.32 || mask.riverDist < mask.riverHalfWidth + 3.4) continue;

        const gy = getExactRenderSurfaceHeight(gx, gz);
        if (gy < 3.4) continue;
        getDawnTerrainSmoothNormal(gx, gz, _triNormal);
        if (_triNormal.y < 0.78) continue;

        const hScale = 0.68 + hash2d(gx * 2.9, gz * 3.7) * 0.88; // 0.28..0.92 u rich Windrise height mix
        const wScale = 0.92 + hash2d(gz * 3.1, gx * 1.9) * 0.52;
        _dummyPos.set(gx, gy - 0.03, gz);
        _yawQuat.setFromAxisAngle(_upVec, hash2d(gx, gz) * Math.PI * 2);
        _dummyScale.set(wScale, hScale, wScale);
        _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);
        const idx = lBase + lW;
        lowGrassMesh.setMatrixAt(idx, _dummyMat);
        lowGroundNormAttr.setXYZ(idx, _triNormal.x, _triNormal.y, _triNormal.z);
        lowFooshaAttr.setX(idx, mask.foosha);
        lW++;
      }
      for (let i = lW; i < lowGrassPerCell; i++) {
        lowGrassMesh.setMatrixAt(lBase + i, _zeroMat);
      }
      markAttrRange(lowGrassMesh.instanceMatrix, lBase * 16, lowGrassPerCell * 16);
      markAttrRange(lowGroundNormAttr, lBase * 3, lowGrassPerCell * 3);
      markAttrRange(lowFooshaAttr, lBase, lowGrassPerCell);

      // Delicate stemmed wildflower bouquets grouped near eroded roads, sunlit patches & edges
      for (let i = 0; i < flowersPerCell; i++) {
        const gx = wx0 + hash2d(cellX + i * 9.1, cellZ + i * 2.3) * GRASS_CELL_SIZE;
        const gz = wz0 + hash2d(cellZ + i * 7.7, cellX + i * 6.1) * GRASS_CELL_SIZE;
        if (!isInsideDawnIsland(gx, gz)) continue;
        const rDist = getDawnPathWorldDistance(gx, gz);
        if (rDist < DAWN_ROAD_HALF_WIDTH + 0.55) continue;
        const mask = getDawnTerrainMask(gx, gz);
        if (mask.goa > 0.30 || mask.gray > 0.32 || mask.riverDist < mask.riverHalfWidth + 3.8) continue;
        const gy = getExactRenderSurfaceHeight(gx, gz);
        if (gy < 3.4) continue;
        getDawnTerrainSmoothNormal(gx, gz, _triNormal);
        if (_triNormal.y < 0.78) continue;

        const fPatch = fbm2d(gx * 0.14 + 7.2, gz * 0.14 - 5.4);
        const roadBoost = rDist < DAWN_ROAD_HALF_WIDTH + 5.8 ? 0.38 : 0.0;
        const keepThreshold = Math.min(0.95, 0.24 + fPatch * 0.52 + roadBoost);
        if (hash2d(cellX * 5.7 + i, cellZ * 11.3 - i) > keepThreshold) continue;

        const fs = 0.86 + hash2d(gx * 4.1, gz * 3.3) * 0.44;
        _dummyPos.set(gx, gy - 0.01, gz);
        _yawQuat.setFromAxisAngle(_upVec, hash2d(gx * 2, gz * 2) * Math.PI * 2);
        _dummyScale.set(fs, fs, fs);
        _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);
        flowerMesh.setMatrixAt(fBase + fW, _dummyMat);
        // Organic white daisy / sky-blue flax / golden buttercup drifts
        const colRoll = fbm2d(gx * 0.075 - 3.1, gz * 0.075 + 2.7) * 0.62 + hash2d(gx * 7, gz * 13) * 0.38;
        const colIdx = colRoll < 0.38 ? 0 : colRoll < 0.68 ? 1 : 2;
        flowerMesh.setColorAt(fBase + fW, _flowerPalette[colIdx]);
        fW++;
      }
      for (let i = fW; i < flowersPerCell; i++) {
        flowerMesh.setMatrixAt(fBase + i, _zeroMat);
      }
      markAttrRange(flowerMesh.instanceMatrix, fBase * 16, flowersPerCell * 16);
      if (flowerMesh.instanceColor) {
        markAttrRange(flowerMesh.instanceColor, fBase * 3, flowersPerCell * 3);
      }
    };

    const populateTallSlot = (cellX: number, cellZ: number, slot: number) => {
      const wx0 = cellX * MID_GRASS_CELL_SIZE;
      const wz0 = cellZ * MID_GRASS_CELL_SIZE;
      const tBase = slot * tallGrassPerCell;
      let tW = 0;

      for (let i = 0; i < tallGrassPerCell; i++) {
        const gx = wx0 + hash2d(cellX * 11.7 + i * 2.9, cellZ * 5.3 + i * 6.1) * MID_GRASS_CELL_SIZE;
        const gz = wz0 + hash2d(cellZ * 17.1 + i * 4.7, cellX * 9.3 + i * 3.1) * MID_GRASS_CELL_SIZE;
        if (!isInsideDawnIsland(gx, gz)) continue;
        const rDist = getDawnPathWorldDistance(gx, gz);
        if (rDist < DAWN_ROAD_HALF_WIDTH + 0.75) continue;
        const mask = getDawnTerrainMask(gx, gz);
        if (mask.goa > 0.28 || mask.gray > 0.32 || mask.riverDist < mask.riverHalfWidth + 3.4) continue;

        const gy = getExactRenderSurfaceHeight(gx, gz);
        if (gy < 3.4) continue;
        getDawnTerrainSmoothNormal(gx, gz, _triNormal);
        if (_triNormal.y < 0.78) continue;

        const hScale = 0.72 + hash2d(gx * 3.1, gz * 2.3) * 0.62;
        const wScale = 1.05 + hash2d(gz * 2.7, gx * 3.3) * 0.55;
        _dummyPos.set(gx, gy - 0.04, gz);
        _yawQuat.setFromAxisAngle(_upVec, hash2d(gx, gz) * Math.PI * 2);
        _dummyScale.set(wScale, hScale, wScale);
        _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);
        const idx = tBase + tW;
        tallGrassMesh.setMatrixAt(idx, _dummyMat);
        tallGroundNormAttr.setXYZ(idx, _triNormal.x, _triNormal.y, _triNormal.z);
        tallFooshaAttr.setX(idx, mask.foosha);
        tW++;
      }
      for (let i = tW; i < tallGrassPerCell; i++) {
        tallGrassMesh.setMatrixAt(tBase + i, _zeroMat);
      }
      markAttrRange(tallGrassMesh.instanceMatrix, tBase * 16, tallGrassPerCell * 16);
      markAttrRange(tallGroundNormAttr, tBase * 3, tallGrassPerCell * 3);
      markAttrRange(tallFooshaAttr, tBase, tallGrassPerCell);
    };

    const clearSlot = (mesh: THREE.InstancedMesh, base: number, perCell: number) => {
      for (let i = 0; i < perCell; i++) mesh.setMatrixAt(base + i, _zeroMat);
      markAttrRange(mesh.instanceMatrix, base * 16, perCell * 16);
    };

    const rebuildGrassRings = (px: number, pz: number, force: boolean) => {
      const cxLow = Math.floor(px / GRASS_CELL_SIZE);
      const czLow = Math.floor(pz / GRASS_CELL_SIZE);
      const cxMid = Math.floor(px / MID_GRASS_CELL_SIZE);
      const czMid = Math.floor(pz / MID_GRASS_CELL_SIZE);
      const lowChanged = force || cxLow !== lastLowCellX || czLow !== lastLowCellZ || lowGrassRadius !== lastLowRadius;
      const midChanged = force || cxMid !== lastMidCellX || czMid !== lastMidCellZ || lowGrassRadius !== lastLowRadius;

      if (lowChanged || midChanged) {
        lastLowRadius = lowGrassRadius;
        lowGrassMat.uniforms.uFadeOuter.value = lowGrassRadius;
        lowGrassMat.uniforms.uFadeInner.value = Math.max(20, lowGrassRadius - 18);
        flowerMat.uniforms.uFadeOuter.value = lowGrassRadius;
        flowerMat.uniforms.uFadeInner.value = Math.max(18, lowGrassRadius - 20);
        tallGrassMat.uniforms.uFadeOuter.value = tallGrassRadius;
        tallGrassMat.uniforms.uFadeInner.value = Math.max(36, tallGrassRadius - 55);
      }

      if (lowChanged) {
        lastLowCellX = cxLow;
        lastLowCellZ = czLow;
        const lowRadCells = Math.ceil(lowGrassRadius / GRASS_CELL_SIZE);
        const lowRadSq = (lowGrassRadius + GRASS_CELL_SIZE * 0.7) ** 2;

        lowSlotByKey.forEach((slot, key) => {
          const comma = key.indexOf(',');
          const kx = Number(key.slice(0, comma));
          const kz = Number(key.slice(comma + 1));
          const dSq = ((kx + 0.5) * GRASS_CELL_SIZE - px) ** 2 + ((kz + 0.5) * GRASS_CELL_SIZE - pz) ** 2;
          if (force || dSq > lowRadSq) {
            clearSlot(lowGrassMesh, slot * lowGrassPerCell, lowGrassPerCell);
            clearSlot(flowerMesh, slot * flowersPerCell, flowersPerCell);
            lowSlotByKey.delete(key);
            lowFreeSlots.push(slot);
          }
        });
        if (force) lowDirtyQueue.length = 0;

        for (let dz = -lowRadCells; dz <= lowRadCells; dz++) {
          for (let dx = -lowRadCells; dx <= lowRadCells; dx++) {
            const cellX = cxLow + dx;
            const cellZ = czLow + dz;
            const wxC = (cellX + 0.5) * GRASS_CELL_SIZE;
            const wzC = (cellZ + 0.5) * GRASS_CELL_SIZE;
            if ((wxC - px) ** 2 + (wzC - pz) ** 2 > lowRadSq) continue;
            const key = `${cellX},${cellZ}`;
            if (!lowSlotByKey.has(key) && lowFreeSlots.length > 0) {
              const slot = lowFreeSlots.pop()!;
              lowSlotByKey.set(key, slot);
              lowDirtyQueue.push({ cellX, cellZ, slot, key });
            }
          }
        }
      }

      if (midChanged) {
        lastMidCellX = cxMid;
        lastMidCellZ = czMid;
        const midRadCells = Math.ceil(tallGrassRadius / MID_GRASS_CELL_SIZE);
        const tallRadSq = (tallGrassRadius + MID_GRASS_CELL_SIZE * 0.7) ** 2;

        tallSlotByKey.forEach((slot, key) => {
          const comma = key.indexOf(',');
          const kx = Number(key.slice(0, comma));
          const kz = Number(key.slice(comma + 1));
          const dSq = ((kx + 0.5) * MID_GRASS_CELL_SIZE - px) ** 2 + ((kz + 0.5) * MID_GRASS_CELL_SIZE - pz) ** 2;
          if (force || dSq > tallRadSq) {
            clearSlot(tallGrassMesh, slot * tallGrassPerCell, tallGrassPerCell);
            tallSlotByKey.delete(key);
            tallFreeSlots.push(slot);
          }
        });
        if (force) tallDirtyQueue.length = 0;

        for (let dz = -midRadCells; dz <= midRadCells; dz++) {
          for (let dx = -midRadCells; dx <= midRadCells; dx++) {
            const cellX = cxMid + dx;
            const cellZ = czMid + dz;
            const wxC = (cellX + 0.5) * MID_GRASS_CELL_SIZE;
            const wzC = (cellZ + 0.5) * MID_GRASS_CELL_SIZE;
            if ((wxC - px) ** 2 + (wzC - pz) ** 2 > tallRadSq) continue;
            const key = `${cellX},${cellZ}`;
            if (!tallSlotByKey.has(key) && tallFreeSlots.length > 0) {
              const slot = tallFreeSlots.pop()!;
              tallSlotByKey.set(key, slot);
              tallDirtyQueue.push({ cellX, cellZ, slot, key });
            }
          }
        }
      }

      // Budget: drain FULL queue only on spawn/reset; up to 4 cells/frame while running smoothly
      const lowBudget = force ? lowDirtyQueue.length : 4;
      for (let b = 0; b < lowBudget && lowDirtyQueue.length > 0; b++) {
        const job = lowDirtyQueue.shift()!;
        if (lowSlotByKey.get(job.key) === job.slot) {
          populateLowAndFlowerSlot(job.cellX, job.cellZ, job.slot);
        }
      }
      const tallBudget = force ? tallDirtyQueue.length : 4;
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
          if (tr.isHero) continue; // Rendered via dedicated monumental Windrise hero InstancedMeshes
          const dSq = (tr.x - px) ** 2 + (tr.z - pz) ** 2;
          if (dSq > t2Sq) continue;

          _dummyPos.set(tr.x, tr.y, tr.z);
          _yawQuat.setFromAxisAngle(_upVec, tr.rotY);
          _dummyScale.set(tr.scaleXZ, tr.scaleY, tr.scaleXZ);
          _dummyMat.compose(_dummyPos, _yawQuat, _dummyScale);
          _treeTintColor.setHex(tr.tintHex);

          if (tr.kind === 0) {
            if (dSq <= t0Sq && bt0 < MAX_T0) {
              broadT0Trunk.setMatrixAt(bt0, _dummyMat);
              broadT0Canopy.setMatrixAt(bt0, _dummyMat);
              broadT0Canopy.setColorAt(bt0, _treeTintColor);
              bt0++;
            }
            if (dSq >= t0MinSq && dSq <= t1Sq && bt1 < MAX_T1) {
              broadT1Trunk.setMatrixAt(bt1, _dummyMat);
              broadT1Canopy.setMatrixAt(bt1, _dummyMat);
              broadT1Canopy.setColorAt(bt1, _treeTintColor);
              bt1++;
            }
            if (dSq >= t1MinSq && bt2 < MAX_T2) {
              broadT2Imp.setMatrixAt(bt2, _dummyMat);
              broadT2Imp.setColorAt(bt2, _treeTintColor);
              bt2++;
            }
          } else {
            if (dSq <= t0Sq && pt0 < MAX_T0) {
              pineT0Trunk.setMatrixAt(pt0, _dummyMat);
              pineT0Canopy.setMatrixAt(pt0, _dummyMat);
              pineT0Canopy.setColorAt(pt0, _treeTintColor);
              pt0++;
            }
            if (dSq >= t0MinSq && dSq <= t1Sq && pt1 < MAX_T1) {
              pineT1Trunk.setMatrixAt(pt1, _dummyMat);
              pineT1Canopy.setMatrixAt(pt1, _dummyMat);
              pineT1Canopy.setColorAt(pt1, _treeTintColor);
              pt1++;
            }
            if (dSq >= t1MinSq && pt2 < MAX_T2) {
              pineT2Imp.setMatrixAt(pt2, _dummyMat);
              pineT2Imp.setColorAt(pt2, _treeTintColor);
              pt2++;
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
      if (broadT0Canopy.instanceColor) broadT0Canopy.instanceColor.needsUpdate = true;
      broadT0Trunk.computeBoundingSphere();
      broadT0Canopy.computeBoundingSphere();

      broadT1Trunk.count = bt1;
      broadT1Canopy.count = bt1;
      broadT1Trunk.instanceMatrix.needsUpdate = true;
      broadT1Canopy.instanceMatrix.needsUpdate = true;
      if (broadT1Canopy.instanceColor) broadT1Canopy.instanceColor.needsUpdate = true;
      broadT1Trunk.computeBoundingSphere();
      broadT1Canopy.computeBoundingSphere();

      broadT2Imp.count = bt2;
      broadT2Imp.instanceMatrix.needsUpdate = true;
      if (broadT2Imp.instanceColor) broadT2Imp.instanceColor.needsUpdate = true;
      broadT2Imp.computeBoundingSphere();

      pineT0Trunk.count = pt0;
      pineT0Canopy.count = pt0;
      pineT0Trunk.instanceMatrix.needsUpdate = true;
      pineT0Canopy.instanceMatrix.needsUpdate = true;
      if (pineT0Canopy.instanceColor) pineT0Canopy.instanceColor.needsUpdate = true;
      pineT0Trunk.computeBoundingSphere();
      pineT0Canopy.computeBoundingSphere();

      pineT1Trunk.count = pt1;
      pineT1Canopy.count = pt1;
      pineT1Trunk.instanceMatrix.needsUpdate = true;
      pineT1Canopy.instanceMatrix.needsUpdate = true;
      if (pineT1Canopy.instanceColor) pineT1Canopy.instanceColor.needsUpdate = true;
      pineT1Trunk.computeBoundingSphere();
      pineT1Canopy.computeBoundingSphere();

      pineT2Imp.count = pt2;
      pineT2Imp.instanceMatrix.needsUpdate = true;
      if (pineT2Imp.instanceColor) pineT2Imp.instanceColor.needsUpdate = true;
      pineT2Imp.computeBoundingSphere();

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

    // Soft cylindrical collisions ONLY for nearby tree trunks (< 18 u) + exact triangle rock collisions
    const resolveNearbyPropCollisions = (state: GymCharacterState) => {
      const isFlying = flightModeRef.current;
      // 1) Exact triangle-level rock collision runs at ALL altitudes (so tall cliffs/slabs block in VOLAR!)
      resolveRockCapsuleCollisions(state, isFlying, false);

      // 2) Existing tree trunk cylinder collision (unchanged AGL skip & radii)
      if (isFlying) {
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
      // Rescue immediately if spawn ever overlaps a rock collider
      rescueFromRocks(target);
    };
    placeAtSpawn(sim);

    // Zero-GC reusable terrain adapter combining heightfield + walkable rock top surfaces
    const dawnGroundTerrainAdapter: ExternalTerrainAdapter = {
      getHeight: (x: number, z: number) => getEffectiveGroundHeight(x, z, sim.y),
      isWalkable: isInsideDawnIsland,
      minHeight: -0.35,
    };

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
      // Dynamic shadow bias/normalBias: crisp grounded contact at noon (-0.00035 / 0.045) to zero-acne oblique (-0.00095 / 0.14)
      const lowSunShadowT = 1.0 - smoothStep01((dayNight.keyLightDir.y - 0.14) / 0.34);
      sunLight.shadow.bias = -0.00035 - lowSunShadowT * 0.00060;
      sunLight.shadow.normalBias = 0.045 + lowSunShadowT * 0.095;

      renderer.toneMappingExposure = dayNight.exposure;
      if (scene.background instanceof THREE.Color) {
        scene.background.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      }

      // Per-phase subtle selective UnrealBloomPass modulation (PC desktop composer)
      if (bloomPass) {
        bloomPass.threshold = dayNight.bloomThreshold;
        bloomPass.strength = dayNight.bloomStrength;
        bloomPass.radius = dayNight.bloomRadius;
      }

      const w = weatherRef.current;
      const starAlpha = dayNight.moonFactor * (1.0 - smoothStep01(w.overcastFactor / 0.65));

      // Update shared cycle uniforms once -> automatically syncs all 18 shaders including LOD 2 impostors!
      cycleUniforms.uCycleFogCol.value.setRGB(dayNight.hazeHorizon.r, dayNight.hazeHorizon.g, dayNight.hazeHorizon.b);
      cycleUniforms.uCycleInscatterCol.value.setRGB(dayNight.inscatterColor.r, dayNight.inscatterColor.g, dayNight.inscatterColor.b);
      cycleUniforms.uCycleShadowTint.value.setRGB(dayNight.shadowTint.r, dayNight.shadowTint.g, dayNight.shadowTint.b);
      cycleUniforms.uCycleKeyCol.value.setRGB(dayNight.keyLightColor.r, dayNight.keyLightColor.g, dayNight.keyLightColor.b);
      cycleUniforms.uCycleLightScale.value = Math.max(0.42, Math.min(1.12, dayNight.keyLightIntensity / 2.85 + dayNight.moonFactor * 0.24));
      cycleUniforms.uCycleMoonFactor.value = dayNight.moonFactor;
      cycleUniforms.uCycleSunY.value = dayNight.sunDir.y;

      // Keep sun/moon key direction synced across ALL foliage, rock, grass & impostor materials
      trunkMat0.uniforms.uSunDir.value.set(dayNight.keyLightDir.x, dayNight.keyLightDir.y, dayNight.keyLightDir.z);
      trunkMat1.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      heroTrunkMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      broadCanopyMat0.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      broadCanopyMat1.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      heroCanopyMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      pineCanopyMat0.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      pineCanopyMat1.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      broadImpostorMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      pineImpostorMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      rockMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      seaStackMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      shrubMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      lowGrassMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      tallGrassMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);
      flowerMat.uniforms.uSunDir.value.copy(trunkMat0.uniforms.uSunDir.value);

      // Dynamic sky/water/cloud/terrain uniforms (zero allocations)
      skyMat.uniforms.uSunDir.value.copy(sunState.dir);
      skyMat.uniforms.uSunColor.value.copy(sunState.color);
      skyMat.uniforms.uSunIntensity.value = sunState.intensity;
      skyMat.uniforms.uSkyZenith.value.setRGB(dayNight.skyZenith.r, dayNight.skyZenith.g, dayNight.skyZenith.b);
      skyMat.uniforms.uSkyMid.value.setRGB(dayNight.skyMid.r, dayNight.skyMid.g, dayNight.skyMid.b);
      skyMat.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      skyMat.uniforms.uInscatterCol.value.setRGB(dayNight.inscatterColor.r, dayNight.inscatterColor.g, dayNight.inscatterColor.b);
      skyMat.uniforms.uCloudLit.value.setRGB(dayNight.cloudLit.r * 1.08, dayNight.cloudLit.g * 1.08, dayNight.cloudLit.b * 1.08);
      skyMat.uniforms.uCloudMid.value.setRGB(dayNight.cloudMid.r * 0.98, dayNight.cloudMid.g * 0.98, dayNight.cloudMid.b * 0.98);
      skyMat.uniforms.uCloudShade.value.setRGB(dayNight.cloudShade.r, dayNight.cloudShade.g, dayNight.cloudShade.b);
      skyMat.uniforms.uMoonDir.value.set(dayNight.moonDir.x, dayNight.moonDir.y, dayNight.moonDir.z);
      skyMat.uniforms.uMoonFactor.value = dayNight.moonFactor;
      skyMat.uniforms.uStarAlpha.value = starAlpha;
      skyMat.uniforms.uCloudCoverage.value = w.cloudCoverage;
      skyMat.uniforms.uHighCloudCoverage.value = w.highCloudCoverage;
      skyMat.uniforms.uCloudMorph.value = w.cloudMorph;
      skyMat.uniforms.uOvercastFactor.value = w.overcastFactor;
      skyMat.uniforms.uStormDarkness.value = w.stormDarkness;

      horizonClouds.material.uniforms.uSunDir.value.copy(sunState.dir);
      horizonClouds.material.uniforms.uKeyDir.value.set(dayNight.keyLightDir.x, dayNight.keyLightDir.y, dayNight.keyLightDir.z);
      horizonClouds.material.uniforms.uSunColor.value.copy(sunState.color);
      horizonClouds.material.uniforms.uSunIntensity.value = sunState.intensity;
      horizonClouds.material.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      horizonClouds.material.uniforms.uHazeHorizon.value.setRGB(dayNight.hazeHorizon.r, dayNight.hazeHorizon.g, dayNight.hazeHorizon.b);
      horizonClouds.material.uniforms.uCloudLit.value.setRGB(dayNight.cloudLit.r * 1.08, dayNight.cloudLit.g * 1.08, dayNight.cloudLit.b * 1.08);
      horizonClouds.material.uniforms.uCloudMid.value.setRGB(dayNight.cloudMid.r * 0.98, dayNight.cloudMid.g * 0.98, dayNight.cloudMid.b * 0.98);
      horizonClouds.material.uniforms.uCloudShade.value.setRGB(dayNight.cloudShade.r, dayNight.cloudShade.g, dayNight.cloudShade.b);
      horizonClouds.material.uniforms.uCloudRim.value.setRGB(dayNight.cloudRim.r, dayNight.cloudRim.g, dayNight.cloudRim.b);
      horizonClouds.material.uniforms.uMoonDir.value.set(dayNight.moonDir.x, dayNight.moonDir.y, dayNight.moonDir.z);
      horizonClouds.material.uniforms.uMoonFactor.value = dayNight.moonFactor;
      horizonClouds.material.uniforms.uCloudCoverage.value = w.cloudCoverage;
      horizonClouds.material.uniforms.uCloudMorph.value = w.cloudMorph;
      horizonClouds.material.uniforms.uOvercastFactor.value = w.overcastFactor;
      horizonClouds.material.uniforms.uStormDarkness.value = w.stormDarkness;
      horizonClouds.mesh.visible = w.cloudCoverage > 0.005;

      horizonSil.material.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      horizonSil.material.uniforms.uHazeHorizon.value.setRGB(dayNight.hazeHorizon.r, dayNight.hazeHorizon.g, dayNight.hazeHorizon.b);
      horizonSil.material.uniforms.uSkyMid.value.setRGB(dayNight.skyMid.r, dayNight.skyMid.g, dayNight.skyMid.b);
      horizonSil.material.uniforms.uOvercastFactor.value = w.overcastFactor;
      horizonSil.material.uniforms.uStormDarkness.value = w.stormDarkness;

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
      oceanMat.uniforms.uMoonDir.value.set(dayNight.moonDir.x, dayNight.moonDir.y, dayNight.moonDir.z);
      oceanMat.uniforms.uMoonFactor.value = dayNight.moonFactor;
      oceanMat.uniforms.uWaterHorizonTint.value.setRGB(dayNight.waterHorizonTint.r, dayNight.waterHorizonTint.g, dayNight.waterHorizonTint.b);
      oceanMat.uniforms.uWaterGlintColor.value.setRGB(dayNight.waterGlintColor.r, dayNight.waterGlintColor.g, dayNight.waterGlintColor.b);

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
      riverMat.uniforms.uMoonDir.value.set(dayNight.moonDir.x, dayNight.moonDir.y, dayNight.moonDir.z);
      riverMat.uniforms.uMoonFactor.value = dayNight.moonFactor;
      riverMat.uniforms.uWaterHorizonTint.value.setRGB(dayNight.waterHorizonTint.r, dayNight.waterHorizonTint.g, dayNight.waterHorizonTint.b);
      riverMat.uniforms.uWaterGlintColor.value.setRGB(dayNight.waterGlintColor.r, dayNight.waterGlintColor.g, dayNight.waterGlintColor.b);

      terrainMat.uniforms.uSunDir.value.copy(dayNight.keyLightDir);
      terrainMat.uniforms.uSunColor.value.copy(sunState.color);
      terrainMat.uniforms.uSunIntensity.value = Math.max(0.50, sunState.intensity);
      terrainMat.uniforms.uSkyZenith.value.setRGB(dayNight.skyZenith.r, dayNight.skyZenith.g, dayNight.skyZenith.b);
      terrainMat.uniforms.uSkyMid.value.setRGB(dayNight.skyMid.r, dayNight.skyMid.g, dayNight.skyMid.b);
      terrainMat.uniforms.uSkyHorizon.value.setRGB(dayNight.skyHorizon.r, dayNight.skyHorizon.g, dayNight.skyHorizon.b);
      terrainMat.uniforms.uHazeHorizon.value.setRGB(dayNight.hazeHorizon.r, dayNight.hazeHorizon.g, dayNight.hazeHorizon.b);
      terrainMat.uniforms.uInscatterCol.value.setRGB(dayNight.inscatterColor.r, dayNight.inscatterColor.g, dayNight.inscatterColor.b);

      terrainMat.uniforms.uShadowTint.value.setRGB(dayNight.shadowTint.r, dayNight.shadowTint.g, dayNight.shadowTint.b);
      terrainMat.uniforms.uOuterShadow.value.setRGB(dayNight.shadowTint.r * 0.62, dayNight.shadowTint.g * 0.66, dayNight.shadowTint.b * 0.74);
      broadImpostorMat.uniforms.uShadowTint.value.copy(terrainMat.uniforms.uShadowTint.value);
      broadImpostorMat.uniforms.uOuterShadow.value.copy(terrainMat.uniforms.uOuterShadow.value);
      pineImpostorMat.uniforms.uShadowTint.value.copy(terrainMat.uniforms.uShadowTint.value);
      pineImpostorMat.uniforms.uOuterShadow.value.copy(terrainMat.uniforms.uOuterShadow.value);

      sunOcclMat.uniforms.uSunColor.value.copy(sunState.color);
      godRayMat.uniforms.uSunColor.value.copy(sunState.color);
      godRayMat.uniforms.uOvercastFactor.value = w.overcastFactor;

      // Update mannequin white fill compensation scaled & tinted subtly per phase (zero neon glow at night)
      for (let i = 0; i < mannequinBodyMats.length; i++) {
        mannequinBodyMats[i].emissive.setRGB(
          dayNight.mannequinEmissiveColor.r,
          dayNight.mannequinEmissiveColor.g,
          dayNight.mannequinEmissiveColor.b,
        );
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

    const syncSkyAndSun = (_px: number, _pz: number, dt: number, forceOcc: boolean) => {
      skyMesh.position.copy(camera.position);
      horizonClouds.mesh.position.set(
        camera.position.x,
        camera.position.y * 0.15 + horizonClouds.centerYOffset,
        camera.position.z,
      );
      horizonSil.mesh.position.set(
        camera.position.x,
        horizonSil.centerYOffset,
        camera.position.z,
      );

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
    let lastOcclCalls = 0;
    let lastOcclTris = 0;

    /** Shared 0.20x occlusion update returning whether God Rays should composite this frame (zero GC). */
    const updateGodRayOcclusion = (): boolean => {
      lastOcclCalls = 0;
      lastOcclTris = 0;
      camera.updateMatrixWorld();
      camera.getWorldDirection(_sunCamForward);
      const sunFacing = _sunCamForward.dot(sunState.dir);
      const sunElevAlpha = smoothStep01((sunState.dir.y + 0.02) / 0.16);
      const sunVisualAlpha = sunElevAlpha * (sunState.intensity / 1.15);
      const overcast = weatherRef.current.overcastFactor;

      if (sunFacing <= 0.12 || sunVisualAlpha <= 0.04 || overcast >= 0.85) {
        return false;
      }

      _sunProj.copy(camera.position).addScaledVector(sunState.dir, 1000).project(camera);
      const sunU = _sunProj.x * 0.5 + 0.5;
      const sunV = _sunProj.y * 0.5 + 0.5;
      if (
        _sunProj.z >= 1.0 ||
        sunU < -0.20 || sunU > 1.20 ||
        sunV < -0.20 || sunV > 1.20
      ) {
        return false;
      }

      const offScreenDist = Math.max(
        Math.max(0, -sunU),
        Math.max(0, sunU - 1),
        Math.max(0, -sunV),
        Math.max(0, sunV - 1),
      );
      const edgeKeep = 1.0 - smoothStep01((offScreenDist - 0.05) / 0.18);
      if (edgeKeep <= 0.01) {
        return false;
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
        lastOcclCalls = renderer.info.render.calls + 1;
        lastOcclTris = renderer.info.render.triangles + 2;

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

      return true;
    };

    const renderGodRaysPass = () => {
      const active = updateGodRayOcclusion();
      renderer.render(scene, camera);
      const mainCalls = renderer.info.render.calls;
      const mainTris = renderer.info.render.triangles;
      if (!active) {
        lastFrameCalls = mainCalls;
        lastFrameTris = mainTris;
        return;
      }
      const restoreAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(godRayScene, godRayCamera);
      renderer.autoClear = restoreAutoClear;

      lastFrameCalls = mainCalls + lastOcclCalls + 1;
      lastFrameTris = mainTris + lastOcclTris + 2;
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
          const gBelow = Math.max(
            getExactRenderSurfaceHeight(sim.x, sim.z),
            queryRockSupportY(sim.x, sim.z, sim.y, 0.05),
          );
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
          const gBelow = getEffectiveGroundHeight(sim.x, sim.z, sim.y);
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
      if (composer && bloomPass) {
        composer.setPixelRatio(currentDpr);
        composer.setSize(cw, ch);
        bloomPass.resolution.set(cw, ch);
      }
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
        // Autonomous organic cloud coverage & morph evolution (zero allocations, zero setState)
        const w = weatherRef.current;
        if (w.overrideCoverage !== null) {
          w.targetCloudCoverage = clamp(w.overrideCoverage, 0, 1);
          w.targetHighCloudCoverage = clamp(w.overrideCoverage * 0.9, 0, 1);
        } else if (w.autoClouds) {
          w.nextChangeSec -= dt;
          if (w.nextChangeSec <= 0) {
            const pick = hash2d(w.rngStep * 1.37, 9.13);
            const sub = hash2d(w.rngStep * 2.91, 4.71);
            const durPick = hash2d(w.rngStep * 3.73, 12.19);
            const highPick = hash2d(w.rngStep * 4.57, 7.31);
            const highVal = hash2d(w.rngStep * 5.29, 2.83);
            w.rngStep++;

            // 22% clear (0.00), 24% isolated (0.15..0.34), 36% partial anime (0.38..0.64), 18% cloudy (0.68..0.86)
            if (pick < 0.22) {
              w.targetCloudCoverage = 0.0;
            } else if (pick < 0.46) {
              w.targetCloudCoverage = 0.15 + sub * 0.19;
            } else if (pick < 0.82) {
              w.targetCloudCoverage = 0.38 + sub * 0.26;
            } else {
              w.targetCloudCoverage = 0.68 + sub * 0.18;
            }

            // Semi-independent high cirrus/altocumulus target (can also reach 0.0)
            if (highPick < 0.26) {
              w.targetHighCloudCoverage = 0.0;
            } else if (highPick < 0.56) {
              w.targetHighCloudCoverage = 0.18 + highVal * 0.26;
            } else {
              w.targetHighCloudCoverage = 0.42 + highVal * 0.36;
            }

            w.nextChangeSec = 45.0 + durPick * 50.0; // 45–95 s per weather segment
          }
        }

        const covAlpha = 1.0 - Math.exp(-0.045 * dt);
        w.cloudCoverage += (w.targetCloudCoverage - w.cloudCoverage) * covAlpha;
        w.highCloudCoverage += (w.targetHighCloudCoverage - w.highCloudCoverage) * covAlpha;
        if (w.cloudCoverage < 0.002 && w.targetCloudCoverage === 0) w.cloudCoverage = 0;
        if (w.highCloudCoverage < 0.002 && w.targetHighCloudCoverage === 0) w.highCloudCoverage = 0;

        // Soft overcast ramp only above 0.72 so God Rays subtly soften on dense cloudy skies
        w.overcastFactor = smoothStep01((w.cloudCoverage - 0.72) / 0.28) * 0.65;

        // Continuous slow silhouette morph & differential drift
        w.morphPhase += dt * 0.018;
        w.cloudMorph = 0.5 - 0.5 * Math.cos(w.morphPhase);
        w.offsetAx += dt * 0.0018;
        w.offsetBx += dt * 0.0031;
        w.offsetBy = Math.sin(simTime * 0.008) * 0.035;
        w.highWindX += dt * 0.0026;
        w.highWindZ += dt * 0.0011;

        skyMat.uniforms.uTime.value = simTime;
        skyMat.uniforms.uCloudCoverage.value = w.cloudCoverage;
        skyMat.uniforms.uHighCloudCoverage.value = w.highCloudCoverage;
        skyMat.uniforms.uCloudMorph.value = w.cloudMorph;
        skyMat.uniforms.uHighWindOffset.value.set(w.highWindX, w.highWindZ);
        skyMat.uniforms.uOvercastFactor.value = w.overcastFactor;

        horizonClouds.mesh.visible = w.cloudCoverage > 0.005;
        horizonClouds.material.uniforms.uOffsetA.value.set(w.offsetAx, 0);
        horizonClouds.material.uniforms.uOffsetB.value.set(w.offsetBx, w.offsetBy);
        horizonClouds.material.uniforms.uCloudCoverage.value = w.cloudCoverage;
        horizonClouds.material.uniforms.uCloudMorph.value = w.cloudMorph;
        horizonClouds.material.uniforms.uOvercastFactor.value = w.overcastFactor;

        horizonSil.material.uniforms.uOvercastFactor.value = w.overcastFactor;
        terrainMat.uniforms.uTime.value = simTime;
        oceanMat.uniforms.uTime.value = simTime;
        riverMat.uniforms.uTime.value = simTime;
        seaStackMat.uniforms.uTime.value = simTime;
        lowGrassMat.uniforms.uTime.value = simTime;
        tallGrassMat.uniforms.uTime.value = simTime;
        flowerMat.uniforms.uTime.value = simTime;
        broadCanopyMat0.uniforms.uTime.value = simTime;
        broadCanopyMat1.uniforms.uTime.value = simTime;
        heroCanopyMat.uniforms.uTime.value = simTime;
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
                  if (composer && bloomPass) {
                    const cw = Math.max(1, container.clientWidth || window.innerWidth);
                    const ch = Math.max(1, container.clientHeight || window.innerHeight);
                    composer.setPixelRatio(currentDpr);
                    composer.setSize(cw, ch);
                    bloomPass.resolution.set(cw, ch);
                  }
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
                if (composer && bloomPass) {
                  const cw = Math.max(1, container.clientWidth || window.innerWidth);
                  const ch = Math.max(1, container.clientHeight || window.innerHeight);
                  composer.setPixelRatio(currentDpr);
                  composer.setSize(cw, ch);
                  bloomPass.resolution.set(cw, ch);
                }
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
          //    Floor safety clamp checks CURRENT (sim.x, sim.z) terrain AND rock top directly BELOW feet
          //    (maxStepUp = 0.05 prevents auto-elevating when flying horizontally into tall rocks/slabs!).
          const rockFloorY = queryRockSupportY(sim.x, sim.z, sim.y, 0.05);
          const startMinY = Math.max(groundBelowY, rockFloorY) + FLIGHT_MIN_CLEARANCE;
          sim.y = Math.min(FLIGHT_MAX_Y, sim.y + vertDir * FLIGHT_VERT_SPEED * dt);
          if (sim.y < startMinY) {
            sim.y = startMinY;
          }

          // 2) Sub-stepped horizontal collision + tangent wall-slide (ZERO automatic elevation)
          const dxTotal = sim.vx * dt;
          const dzTotal = sim.vz * dt;
          const totalDist = Math.hypot(dxTotal, dzTotal);
          if (totalDist > 1e-4) {
            // Finer sub-step ceiling (< 0.42 u) prevents tunneling at 70 u/s turbo flight through thin slabs
            const steps = Math.min(8, Math.max(1, Math.ceil(totalDist / 0.42)));
            const stepDx = dxTotal / steps;
            const stepDz = dzTotal / steps;
            const stepLen = totalDist / steps;
            const uDirX = stepDx / stepLen;
            const uDirZ = stepDz / stepLen;

            for (let s = 0; s < steps; s++) {
              const prevSubX = sim.x;
              const prevSubZ = sim.z;
              const nx = clamp(sim.x + stepDx, -FLIGHT_BOUND_X, FLIGHT_BOUND_X);
              const nz = clamp(sim.z + stepDz, -FLIGHT_BOUND_Z, FLIGHT_BOUND_Z);
              if (isFlightSpotClear(nx, nz, sim.y, uDirX, uDirZ)) {
                sim.x = nx;
                sim.z = nz;
                resolveRockCapsuleCollisions(sim, true, false);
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
                      resolveRockCapsuleCollisions(sim, true, false);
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
                  resolveRockCapsuleCollisions(sim, true, false);
                  moved = true;
                }
              }
              if (!moved && Math.abs(stepDz) > 1e-4) {
                const az = clamp(sim.z + stepDz, -FLIGHT_BOUND_Z, FLIGHT_BOUND_Z);
                if (isFlightSpotClear(sim.x, az, sim.y, 0, stepDz > 0 ? 1 : -1)) {
                  sim.z = az;
                  resolveRockCapsuleCollisions(sim, true, false);
                  moved = true;
                }
              }
              if (!moved || (Math.abs(sim.x - prevSubX) < 1e-5 && Math.abs(sim.z - prevSubZ) < 1e-5)) {
                break;
              }
            }
          }

          resolveNearbyPropCollisions(sim);
          const groundTerrY = getExactRenderSurfaceHeight(sim.x, sim.z);
          const groundRockY = queryRockSupportY(sim.x, sim.z, sim.y, 0.05);
          groundBelowY = groundRockY > groundTerrY ? groundRockY : groundTerrY;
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

          const prevGroundX = sim.x;
          const prevGroundZ = sim.z;
          stepGymCharacter(sim, stepInput, dt, [], dawnGroundTerrainAdapter);
          const groundMoveDist = Math.hypot(sim.x - prevGroundX, sim.z - prevGroundZ);
          if (groundMoveDist > 0.42) {
            const gSteps = Math.min(6, Math.ceil(groundMoveDist / 0.36));
            const sdx = (sim.x - prevGroundX) / gSteps;
            const sdz = (sim.z - prevGroundZ) / gSteps;
            sim.x = prevGroundX;
            sim.z = prevGroundZ;
            for (let gs = 0; gs < gSteps; gs++) {
              sim.x += sdx;
              sim.z += sdz;
              resolveRockCapsuleCollisions(sim, false, false);
            }
          }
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
            const exactFootY = getEffectiveGroundHeight(sim.x, sim.z, sim.y);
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
        flowerMat.uniforms.uPlayerPos.value.set(sim.x, sim.y, sim.z);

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

      // Capped 0.20x occlusion pass + main scene render (+ desktop HDR EffectComposer w/ God Rays inside chain)
      if (composer && godRayComposerPass) {
        if (pausedRef.current) {
          godRayComposerPass.enabled = false;
          const prevAutoReset = renderer.info.autoReset;
          renderer.info.autoReset = false;
          renderer.info.reset();
          composer.render(dt);
          renderer.info.autoReset = prevAutoReset;
          lastFrameCalls = renderer.info.render.calls;
          lastFrameTris = renderer.info.render.triangles;
        } else {
          camera.getWorldDirection(_sunCamForward);
          const canGodRay =
            weatherRef.current.overcastFactor < 0.85 &&
            _sunCamForward.dot(sunState.dir) > 0.12 &&
            smoothStep01((sunState.dir.y + 0.02) / 0.16) * (sunState.intensity / 1.15) > 0.04;
          const occlActive = canGodRay ? updateGodRayOcclusion() : false;
          if (!canGodRay) {
            lastOcclCalls = 0;
            lastOcclTris = 0;
          }
          godRayComposerPass.enabled = occlActive;
          const prevAutoReset = renderer.info.autoReset;
          renderer.info.autoReset = false;
          renderer.info.reset();
          composer.render(dt);
          renderer.info.autoReset = prevAutoReset;
          lastFrameCalls = renderer.info.render.calls + lastOcclCalls;
          lastFrameTris = renderer.info.render.triangles + lastOcclTris;
        }
      } else if (pausedRef.current) {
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
