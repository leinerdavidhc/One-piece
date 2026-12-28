import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  FOOT_SOLE_HEIGHT,
  GYM_PHYSICS,
  GYM_PROPS,
  CROUCH_HAND_SOLE_PADDING,
  STAIR_FLOOR_SOLE_OFFSET,
  STAIR_SOLE_OFFSET,
  applyPerFootStepIK,
  applyPlayerCombatDamage,
  computeDummyHitCheck,
  createInitialDummy,
  createInitialGymCharacter,
  createZeroGymPose,
  damp,
  dampGymPose,
  evaluateGymPose,
  getSurfaceHeightAt,
  requestClimbToggle,
  requestGymAttack,
  requestLedgeClimbUp,
  requestLedgeDrop,
  requestSpinKick,
  smoothStep01,
  solveTwoBoneLegIK,
  stepDummy,
  stepGymCharacter,
  triggerDummyHit,
  type GymCharacterState,
  type GymInput,
  type GymPose,
  type GymState,
  type JumpVariant,
  type KickMove,
  type PunchMove,
  type TestDummyState,
} from '../systems/gymKinematics';
import {
  NPC_CONFIG,
  applyNpcHit,
  buildGymNpcObstacles,
  clearNpcsState,
  closeNpcDialog as closeNpcDialogState,
  computeNpcSeatAnchorY,
  computePlayerNpcHitCheck,
  createDefaultNpcs,
  createGymBenchSlots,
  evaluateNpcPose,
  broadcastNpcWitnessEvent,
  loadNpcsState,
  saveNpcsState,
  selectAutoLockByGaze,
  setNpcBehaviorMode as setNpcBehaviorModeState,
  stepNpcBrain,
  triggerNpcTalk as triggerNpcTalkState,
  type BenchSlot,
  type NpcAiState,
  type NpcBehaviorMode,
  type NpcCombatPhase,
  type NpcObstacleBox,
  type NpcPlayerSnapshot,
  type NpcRole,
  type NpcRoutinePhase,
  type NpcState,
} from '../systems/npcBrain';
import {
  NPC_ROUTINE_TIMING,
  QUEST_GIVER_ANCHOR,
  MARINE_RECRUITER_ANCHOR,
  createDefaultFarmState,
  loadFarmState,
  saveFarmState,
  stepFarmState,
  type FarmZoneState,
} from '../systems/npcSchedules';
import {
  acceptQuest as acceptQuestState,
  buildQuestViewList,
  claimQuestReward as claimQuestRewardState,
  computeClaimedMaxHpBonus,
  hasQuestStatus,
  loadQuestState,
  recordQuestEvent,
  saveQuestState,
  type QuestSystemState,
  type QuestViewItem,
} from '../systems/questSystem';
import {
  computeProfileMaxHp,
  computeProfileMaxStamina,
  loadPlayerProfile,
  savePlayerProfile,
  setRecruitmentStatus,
  type PlayerProfile,
} from '../systems/playerProfile';
import { PrototypeAudio } from '../systems/audio';
import { createGymTextures, type GymTextureSet } from './gymTextures';
import { applyUeMannequinPose, buildUeMannequin, type UeMannequinRig } from './ueMannequin';

export interface GymHudSnapshot {
  state: GymState;
  jumpVariant: JumpVariant;
  punchMove: PunchMove;
  kickMove: KickMove;
  nearLadder: boolean;
  onLadder: boolean;
  ladderExiting: boolean;
  onLedge: boolean;
  sprinting: boolean;
  crouching: boolean;
  crouchDirLabel: string;
  sliding: boolean;
  stanceFoot: 'L' | 'R';
  footSlip: number;
  anchorBlend: number;
  clampHits: number;
  leftDriftX: number;
  rightDriftX: number;
  leftStepIndex: number;
  rightStepIndex: number;
  hp: number;
  maxHp: number;
  stamina: number;
  maxStamina: number;
  staminaExhausted: boolean;
  dead: boolean;
  staggered: boolean;
  lastFallDistance: number;
  lastFallDamage: number;
  lastFallSeverity: number;
  lastFallDamageRatio: number;
  deaths: number;
  // Local-AI reactive NPC snapshot
  npcName: string;
  npcRole: NpcRole;
  npcRoutinePhase: NpcRoutinePhase;
  npcEnergy: number;
  npcSocial: number;
  npcBoredom: number;
  npcAiState: NpcAiState;
  npcBehaviorMode: NpcBehaviorMode;
  npcCombatPhase: NpcCombatPhase;
  npcAttackType: 'PUNCH' | 'KICK';
  npcFear: number;
  npcAnger: number;
  npcTrust: number;
  npcHp: number;
  npcMaxHp: number;
  npcNear: boolean;
  npcJumping: boolean;
  npcKnockedOut: boolean;
  npcDialogOpen: boolean;
  npcDialogText: string;
  npcLineToast: string;
  // Lock-on & multi-NPC social snapshot
  lockedNpcId: string | null;
  lockedNpcName: string;
  lockedNpcDistance: number;
  npcCount: number;
  npcChatSpeaker: string;
  npcChatText: string;
  farmHarvestCount: number;
  // Compact offline quest snapshot
  nearQuestGiver: boolean;
  questPanelOpen: boolean;
  questHasReady: boolean;
  questHasAvailable: boolean;
  quests: QuestViewItem[];
  // Marine recruiter contextual interaction
  nearRecruiter: boolean;
  recruiterModalOpen: boolean;
  recruiterName: string;
  // Pause & saved player profile snapshot
  isPaused: boolean;
  profile: PlayerProfile;
}

const FALL_STORAGE_KEY = 'animation_gym_fall_stats_v1';

interface StoredFallStats {
  deaths: number;
  maxFallDistance: number;
  lastFallDistance: number;
  lastFallDamage: number;
}

function loadFallStats(): StoredFallStats {
  try {
    const raw = window.localStorage.getItem(FALL_STORAGE_KEY);
    if (!raw) return { deaths: 0, maxFallDistance: 0, lastFallDistance: 0, lastFallDamage: 0 };
    const parsed = JSON.parse(raw) as Partial<StoredFallStats>;
    return {
      deaths: Number.isFinite(parsed.deaths) ? Math.max(0, Number(parsed.deaths)) : 0,
      maxFallDistance: Number.isFinite(parsed.maxFallDistance) ? Math.max(0, Number(parsed.maxFallDistance)) : 0,
      lastFallDistance: Number.isFinite(parsed.lastFallDistance) ? Math.max(0, Number(parsed.lastFallDistance)) : 0,
      lastFallDamage: Number.isFinite(parsed.lastFallDamage) ? Math.max(0, Number(parsed.lastFallDamage)) : 0,
    };
  } catch {
    return { deaths: 0, maxFallDistance: 0, lastFallDistance: 0, lastFallDamage: 0 };
  }
}

function saveFallStats(stats: StoredFallStats): void {
  try {
    window.localStorage.setItem(FALL_STORAGE_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage quota/privacy restrictions cleanly (offline safe)
  }
}

const _camTarget = new THREE.Vector3();
const _camDesired = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class AnimationGymScene {
  private container: HTMLElement;
  private onHudUpdate: (snap: GymHudSnapshot) => void;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private textures: GymTextureSet;
  private rig: UeMannequinRig;
  private keyLight: THREE.DirectionalLight;
  private readonly keyLightOffset = new THREE.Vector3(11, 13, 4);
  private shadowTexelSize = 18 / 2048;
  private dummyPivot: THREE.Group;
  private dummyBodyMat: THREE.MeshStandardMaterial;
  private disposables: Array<{ dispose: () => void }> = [];

  private audio = new PrototypeAudio();
  private sim: GymCharacterState = createInitialGymCharacter();
  private dummy: TestDummyState = createInitialDummy();
  private pose: GymPose = createZeroGymPose();
  private targetPose: GymPose = createZeroGymPose();
  private fallStats: StoredFallStats = loadFallStats();

  // Offline reactive NPCs (3 distinct rigs reusing UeMannequinRig), bench slots, farm zone & AUTO_LOCK marker
  private npcs: NpcState[] = loadNpcsState();
  private npcRigs: UeMannequinRig[] = [];
  private npcPoses: GymPose[] = [];
  private npcTargetPoses: GymPose[] = [];
  private npcHipClampOffsets: number[] = [];
  private benchSlots: BenchSlot[] = createGymBenchSlots();
  private farmState: FarmZoneState = loadFarmState();
  private cropMesh!: THREE.InstancedMesh;
  private bedSoilMats: THREE.MeshStandardMaterial[] = [];
  private cropBaseCoords: Array<{ bedIndex: number; x: number; y: number; z: number; yaw: number }> = [];
  private _cropDummy = new THREE.Object3D();
  private _cropColor = new THREE.Color();
  private _cropColorSprout = new THREE.Color(0x65a30d);
  private _cropColorLeaf = new THREE.Color(0x22c55e);
  private _cropColorRipe = new THREE.Color(0xeab308);
  private _soilDryColor = new THREE.Color(0x7c5c3e);
  private _soilWetColor = new THREE.Color(0x432f1c);
  private farmVisualTimer = 0;
  private farmSaveTimer = 0;
  private npcObstacles: NpcObstacleBox[] = buildGymNpcObstacles();
  private npcTime = 0;
  private npcDialogText = '';
  private activeDialogNpcId: string | null = null;
  private autoLockedNpcId: string | null = null;
  private autoLockTimer = 0;
  private questState: QuestSystemState = loadQuestState();
  private playerProfile: PlayerProfile = loadPlayerProfile();
  private paused = false;
  private recruiterModalOpen = false;
  private questPanelOpen = false;
  private questRingMesh: THREE.Mesh | null = null;
  private questMarkerMesh: THREE.Mesh | null = null;
  private recruiterRingMesh: THREE.Mesh | null = null;
  private recruiterMarkerMesh: THREE.Mesh | null = null;
  private lockRingGroup!: THREE.Group;
  private lockRingMesh!: THREE.Mesh;
  private lockChevronMesh!: THREE.Mesh;
  private npcPlayerSnap: NpcPlayerSnapshot = {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    crouching: false,
    dead: false,
  };
  private _npcBoxL = new THREE.Box3();
  private _npcBoxR = new THREE.Box3();
  private _npcBodyBox = new THREE.Box3();
  private _npcCenter = new THREE.Vector3();

  private input: GymInput = {
    moveX: 0,
    moveY: 0,
    sprint: false,
    jumpHeld: false,
    jumpJustPressed: false,
    crouchHeld: false,
    crouchJustPressed: false,
    cameraYaw: 0,
  };

  private isSoftwareGl: boolean;
  private frameId = 0;
  private disposed = false;
  private lastTimeMs = 0;
  private lastHudKey = '';

  // Smooth third-person orbital camera
  private camYaw = 0.25;
  private camPitch = 0.28;
  private camDist = 6.2;
  private targetCamYaw = 0.25;
  private targetCamPitch = 0.28;
  private targetCamDist = 6.2;
  private camCurrentPos = new THREE.Vector3();
  private camCurrentLook = new THREE.Vector3();
  private camFov = 52;
  private sprintCamT = 0;
  private landCamDip = 0;
  private shakeTrauma = 0;

  // Input buffers
  private heldKeys = new Set<string>();
  private virtualMoveX = 0;
  private virtualMoveY = 0;
  private virtualSprint = false;
  private virtualJumpHeld = false;
  private queuedJump = false;
  private virtualCrouch = false;
  private queuedCrouch = false;

  // Pre-allocated scratch vectors & Box3s for zero-GC world-space sole sampling & grounding
  private _footLWorld = new THREE.Vector3();
  private _footRWorld = new THREE.Vector3();
  private _bodyBox = new THREE.Box3();
  private _bodyCenter = new THREE.Vector3();
  private _footBoxL = new THREE.Box3();
  private _footBoxR = new THREE.Box3();
  private _boxCenterL = new THREE.Vector3();
  private _boxCenterR = new THREE.Vector3();
  private sampledFeetWorld = { lx: 0, lz: 0, rx: 0, rz: 0 };
  private hasSampledFeetWorld = false;
  private stairHipClampOffset = 0;
  private teleporterVisuals: {
    ring: THREE.Mesh;
    disc: THREE.Mesh;
    beacon: THREE.Mesh;
    phase: number;
  }[] = [];
  private teleportCameraSnap = false;

  private resizeObserver: ResizeObserver;

  constructor(
    container: HTMLElement,
    onHudUpdate: (snap: GymHudSnapshot) => void
  ) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.isSoftwareGl = detectSoftwareGl();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      preserveDrawingBuffer: this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2)
    );
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const w = Math.max(1, container.clientWidth || window.innerWidth);
    const h = Math.max(1, container.clientHeight || window.innerHeight);
    this.renderer.setSize(w, h);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.setAttribute('data-testid', 'gym-canvas');
    container.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xcfd8e3);
    this.scene.fog = new THREE.Fog(0xcfd8e3, 42, 110);
    this.scene.environment = envTex;
    this.scene.environmentIntensity = 0.28;

    this.camera = new THREE.PerspectiveCamera(52, w / h, 0.1, 200);
    this.textures = createGymTextures(this.renderer.capabilities.getMaxAnisotropy());

    // === Studio 3-point lighting rig with real directional shadow mapping ===
    const hemi = new THREE.HemisphereLight(0xf1f5f9, 0x64748b, 0.52);
    this.scene.add(hemi);

    const isMobile =
      window.matchMedia?.('(pointer: coarse)').matches ||
      /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
    const shadowMapSize = isMobile || this.isSoftwareGl ? 1024 : 2048;
    const sd = 9;
    this.shadowTexelSize = (sd * 2) / shadowMapSize;

    this.keyLight = new THREE.DirectionalLight(0xfff5e4, 2.65);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    this.keyLight.shadow.camera.left = -sd;
    this.keyLight.shadow.camera.right = sd;
    this.keyLight.shadow.camera.top = sd;
    this.keyLight.shadow.camera.bottom = -sd;
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 48;
    this.keyLight.shadow.bias = -0.00035;
    this.keyLight.shadow.normalBias = 0.025;
    this.keyLight.shadow.radius = 2;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);
    this.updateKeyLightShadow(this.sim.x, this.sim.y, this.sim.z);

    const rimLight = new THREE.DirectionalLight(0xbae6fd, 0.42);
    rimLight.position.set(-14, 10, -16);
    this.scene.add(rimLight);

    // === UNREAL ENGINE TEST FLOOR GRID (160 x 160m, 1m grid squares) ===
    const floorGeo = new THREE.PlaneGeometry(160, 160).rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      map: this.textures.floorGrid,
      roughness: 0.9,
      metalness: 0.04,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.receiveShadow = true;
    this.scene.add(floor);
    this.disposables.push(floorGeo, floorMat);

    // === TEST PROP 1: Spring-damped Dummy / Punching Bag ===
    const dummyProps = this.buildTestDummy();
    this.dummyPivot = dummyProps.pivot;
    this.dummyBodyMat = dummyProps.bodyMat;
    this.scene.add(dummyProps.group);

    // === TEST PROP 2: Elevated UE Blockout Platform / Box (3.2 x 2.4 x 3.2m) ===
    this.scene.add(this.buildTestPlatform());

    // === TEST PROP 3: Vertical Hand Ladder mounted flush on south platform face ===
    this.scene.add(this.buildTestLadder());

    // === TEST PROPS 4–6: Ascending UE Obstacle Blocks (0.35m hurdle, 0.55m knee, 0.95m waist) ===
    this.scene.add(this.buildTestObstacles());

    // === TEST PROP 7: Walkable standing staircase (6 wide steps + top landing beside vertical ladder) ===
    this.scene.add(this.buildTestStairs());

    // === TEST PROPS 8–10: 3 Fall-test height platforms (2.6m, 4.6m, 8.4m) + glowing base teleporters ===
    this.scene.add(this.buildFallTestPlatforms());

    // === TEST PROP 11: Interactive 2-seat wooden gym bench (aligned to GYM_PROPS.bench) ===
    this.scene.add(this.buildTestBench());

    // === TEST PROP 12: Compact FARMER zone with raised beds, instanced crops, low fence & crate ===
    this.scene.add(this.buildFarmZone());
    this.updateFarmVisuals();

    // === ARTICULATED UE5 MANNEQUIN ===
    this.rig = buildUeMannequin();
    evaluateGymPose(this.sim, this.pose);
    evaluateGymPose(this.sim, this.targetPose);
    applyUeMannequinPose(this.rig, this.pose);
    this.rig.root.position.set(this.sim.x, this.sim.y, this.sim.z);
    this.rig.root.rotation.y = this.sim.yaw;
    this.scene.add(this.rig.root);

    // === FIVE OFFLINE LOCAL-AI NPCs (Mateo GUARD, Lucía CITIZEN, Tomás FARMER, Elena QUEST_GIVER, Oficial Marco MARINE_RECRUITER) ===
    this.applyProfileBaseCaps(true);
    const npcTints = [
      { bodyColor: 0x93b6b0, bodyShadeColor: 0x739690, jointColor: 0x263534 },
      { bodyColor: 0xc9a38c, bodyShadeColor: 0xa47d67, jointColor: 0x3b2c25 },
      { bodyColor: 0x8ea36f, bodyShadeColor: 0x6b7f50, jointColor: 0x5c4632 },
      { bodyColor: 0xe6b85c, bodyShadeColor: 0xc29239, jointColor: 0x4a3519 },
      { bodyColor: 0xf1f5f9, bodyShadeColor: 0x1e3a5f, jointColor: 0x0f172a },
    ];
    for (let i = 0; i < this.npcs.length; i++) {
      const npc = this.npcs[i];
      const rig = buildUeMannequin(npcTints[i % npcTints.length]);
      rig.root.name = npc.id;
      if (npc.role === 'MARINE_RECRUITER') {
        this.attachNavalUniformAccents(rig);
      }
      const pose = createZeroGymPose();
      const targetPose = createZeroGymPose();
      evaluateNpcPose(npc, pose);
      evaluateNpcPose(npc, targetPose);
      applyUeMannequinPose(rig, pose);
      rig.root.position.set(npc.x, npc.y, npc.z);
      rig.root.rotation.y = npc.yaw;
      rig.root.updateMatrixWorld(true);
      this.scene.add(rig.root);
      this.npcRigs.push(rig);
      this.npcPoses.push(pose);
      this.npcTargetPoses.push(targetPose);
      this.npcHipClampOffsets.push(0);
      this.clampNpcRigToGround(npc, rig, i, 0.016, true);
    }

    // Diegetic golden anchor ring & subtle floating diamond above Elena (QUEST_GIVER)
    const qRing = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.68, 32),
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      })
    );
    qRing.rotation.x = -Math.PI / 2;
    qRing.position.set(QUEST_GIVER_ANCHOR.x, 0.015, QUEST_GIVER_ANCHOR.z);
    this.questRingMesh = qRing;
    this.scene.add(qRing);

    const qMarker = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.14, 0),
      new THREE.MeshBasicMaterial({ color: 0xfbbf24 })
    );
    qMarker.position.set(QUEST_GIVER_ANCHOR.x, 2.25, QUEST_GIVER_ANCHOR.z);
    this.questMarkerMesh = qMarker;
    this.scene.add(qMarker);

    // Diegetic naval anchor ring & subtle floating marker above Oficial Marco (MARINE_RECRUITER)
    const rRing = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 0.69, 32),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
      })
    );
    rRing.rotation.x = -Math.PI / 2;
    rRing.position.set(MARINE_RECRUITER_ANCHOR.x, 0.015, MARINE_RECRUITER_ANCHOR.z);
    this.recruiterRingMesh = rRing;
    this.scene.add(rRing);

    const rMarker = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.14, 0),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
    );
    rMarker.position.set(MARINE_RECRUITER_ANCHOR.x, 2.28, MARINE_RECRUITER_ANCHOR.z);
    this.recruiterMarkerMesh = rMarker;
    this.scene.add(rMarker);

    // === LIGHTWEIGHT LOCK_ON VISUAL INDICATOR (ground ring + subtle overhead diamond) ===
    const lockIndicator = this.buildLockOnIndicator();
    this.lockRingGroup = lockIndicator.group;
    this.lockRingMesh = lockIndicator.ring;
    this.lockChevronMesh = lockIndicator.chevron;
    this.lockRingGroup.visible = false;
    this.scene.add(this.lockRingGroup);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.snapCamera();
    this.emitHud(true);

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('visibilitychange', this.handleVisibility);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    this.lastTimeMs = performance.now();
    this.scheduleNextFrame();
  }

  private buildTestDummy(): {
    group: THREE.Group;
    pivot: THREE.Group;
    bodyMat: THREE.MeshStandardMaterial;
  } {
    const group = new THREE.Group();
    group.name = 'test_dummy';
    group.position.set(GYM_PROPS.dummy.x, 0, GYM_PROPS.dummy.z);

    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.85, metalness: 0.1 });
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.52, metalness: 0.55 });
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xc2410c, roughness: 0.58, metalness: 0.08 });
    const bandMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.48, metalness: 0.1 });

    const baseGeo = new THREE.CylinderGeometry(0.46, 0.54, 0.16, 18);
    const base = new THREE.Mesh(baseGeo, concreteMat);
    base.position.y = 0.08;
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);

    const pivot = new THREE.Group();
    pivot.position.y = 0.16;

    const poleGeo = new THREE.CylinderGeometry(0.06, 0.075, 0.72, 12);
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.y = 0.36;
    pole.castShadow = true;
    pole.receiveShadow = true;
    pivot.add(pole);

    const bagGeo = new THREE.CapsuleGeometry(0.28, 0.86, 8, 16);
    const bag = new THREE.Mesh(bagGeo, bodyMat);
    bag.position.y = 1.06;
    bag.castShadow = true;
    bag.receiveShadow = true;
    pivot.add(bag);

    const bandGeo = new THREE.CylinderGeometry(0.29, 0.29, 0.14, 16);
    const band = new THREE.Mesh(bandGeo, bandMat);
    band.position.y = 1.1;
    band.castShadow = true;
    band.receiveShadow = true;
    pivot.add(band);

    group.add(pivot);
    this.disposables.push(concreteMat, poleMat, bodyMat, bandMat, baseGeo, poleGeo, bagGeo, bandGeo);
    return { group, pivot, bodyMat };
  }

  private buildTestBench(): THREE.Group {
    const b = GYM_PROPS.bench;
    const group = new THREE.Group();
    group.name = 'bench_gym';

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.48,
      metalness: 0.62,
    });
    const woodMat = new THREE.MeshStandardMaterial({
      color: 0xb47b47,
      roughness: 0.66,
      metalness: 0.04,
    });
    const woodDarkMat = new THREE.MeshStandardMaterial({
      color: 0x9c6637,
      roughness: 0.7,
      metalness: 0.04,
    });

    // 4 steel support legs grounded at y = 0
    const legH = b.seatHeight - 0.05;
    const legGeo = new THREE.BoxGeometry(0.07, legH, 0.07);
    const legXs = [b.x - b.width / 2 + 0.14, b.x + b.width / 2 - 0.14];
    const legZs = [b.z - b.depth / 2 + 0.1, b.z + b.depth / 2 - 0.1];
    for (const lx of legXs) {
      for (const lz of legZs) {
        const leg = new THREE.Mesh(legGeo, frameMat);
        leg.position.set(lx, legH / 2, lz);
        leg.castShadow = true;
        leg.receiveShadow = true;
        group.add(leg);
      }
    }

    // Crossbar tying legs together
    const barGeo = new THREE.BoxGeometry(b.width - 0.24, 0.05, 0.05);
    const bar = new THREE.Mesh(barGeo, frameMat);
    bar.position.set(b.x, 0.18, b.z);
    bar.castShadow = true;
    bar.receiveShadow = true;
    group.add(bar);

    // 3 non-coplanar wooden seat slats finishing cleanly at y = b.seatHeight (0.48m)
    const slatDepth = 0.175;
    const slatH = 0.05;
    const slatGeo = new THREE.BoxGeometry(b.width, slatH, slatDepth);
    for (let i = 0; i < 3; i++) {
      const sz = b.z + (i - 1) * 0.2;
      const slat = new THREE.Mesh(slatGeo, i === 1 ? woodDarkMat : woodMat);
      slat.position.set(b.x, b.seatHeight - slatH / 2, sz);
      slat.castShadow = true;
      slat.receiveShadow = true;
      group.add(slat);
    }

    // Rear backrest uprights + wooden backrest plank (on -Z side so NPC faces +Z camera)
    const postH = b.backrestHeight - 0.06;
    const postGeo = new THREE.BoxGeometry(0.06, postH, 0.055);
    for (const lx of legXs) {
      const post = new THREE.Mesh(postGeo, frameMat);
      post.position.set(lx, postH / 2, b.minZ + 0.06);
      post.castShadow = true;
      post.receiveShadow = true;
      group.add(post);
    }
    const backGeo = new THREE.BoxGeometry(b.width, 0.2, 0.05);
    const back = new THREE.Mesh(backGeo, woodMat);
    back.position.set(b.x, b.backrestHeight - 0.12, b.minZ + 0.1);
    back.castShadow = true;
    back.receiveShadow = true;
    group.add(back);

    this.disposables.push(frameMat, woodMat, woodDarkMat, legGeo, barGeo, slatGeo, postGeo, backGeo);
    return group;
  }

  private buildFarmZone(): THREE.Group {
    const f = GYM_PROPS.farm;
    const group = new THREE.Group();
    group.name = 'farm_zone';

    const timberMat = new THREE.MeshStandardMaterial({
      color: 0x8c6239,
      roughness: 0.78,
      metalness: 0.04,
    });
    const crateMat = new THREE.MeshStandardMaterial({
      color: 0xb6864f,
      roughness: 0.7,
      metalness: 0.05,
    });
    const cropMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.65,
      metalness: 0.02,
    });
    const fenceMat = new THREE.MeshStandardMaterial({
      color: 0x9a7046,
      roughness: 0.82,
      metalness: 0.03,
    });

    // Raised soil beds with non-coplanar wooden edging (zero z-fighting)
    this.bedSoilMats = [];
    this.cropBaseCoords = [];
    const rimH = f.bedHeight + 0.03;
    const rimThick = 0.07;

    for (let bIdx = 0; bIdx < f.beds.length; bIdx++) {
      const bed = f.beds[bIdx];
      const soilMat = new THREE.MeshStandardMaterial({
        color: 0x5c4028,
        roughness: 0.96,
        metalness: 0.0,
      });
      this.bedSoilMats.push(soilMat);

      const soilGeo = new THREE.BoxGeometry(bed.width - rimThick * 1.4, bed.height, bed.depth - rimThick * 1.4);
      const soil = new THREE.Mesh(soilGeo, soilMat);
      soil.position.set(bed.x, bed.height / 2, bed.z);
      soil.receiveShadow = true;
      soil.castShadow = true;
      group.add(soil);

      const longRimGeo = new THREE.BoxGeometry(rimThick, rimH, bed.depth);
      const leftRim = new THREE.Mesh(longRimGeo, timberMat);
      leftRim.position.set(bed.minX + rimThick / 2, rimH / 2, bed.z);
      leftRim.castShadow = true;
      leftRim.receiveShadow = true;
      group.add(leftRim);

      const rightRim = new THREE.Mesh(longRimGeo, timberMat);
      rightRim.position.set(bed.maxX - rimThick / 2, rimH / 2, bed.z);
      rightRim.castShadow = true;
      rightRim.receiveShadow = true;
      group.add(rightRim);

      const shortRimGeo = new THREE.BoxGeometry(bed.width - rimThick * 2, rimH, rimThick);
      const northRim = new THREE.Mesh(shortRimGeo, timberMat);
      northRim.position.set(bed.x, rimH / 2, bed.minZ + rimThick / 2);
      northRim.castShadow = true;
      northRim.receiveShadow = true;
      group.add(northRim);

      const southRim = new THREE.Mesh(shortRimGeo, timberMat);
      southRim.position.set(bed.x, rimH / 2, bed.maxZ - rimThick / 2);
      southRim.castShadow = true;
      southRim.receiveShadow = true;
      group.add(southRim);

      this.disposables.push(soilMat, soilGeo, longRimGeo, shortRimGeo);

      // 2x5 = 10 crops per bed (20 total instances)
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 2; c++) {
          const cx = bed.x + (c === 0 ? -0.22 : 0.22);
          const cz = bed.z - 0.8 + r * 0.4;
          this.cropBaseCoords.push({
            bedIndex: bIdx,
            x: cx,
            y: bed.height,
            z: cz,
            yaw: (r * 1.1 + c * 0.7 + bIdx * 0.5) % (Math.PI * 2),
          });
        }
      }
    }

    // Instanced low-poly crops (scale + color shift dynamically as farmer waters/harvests)
    const cropGeo = new THREE.ConeGeometry(0.12, 0.38, 6);
    cropGeo.translate(0, 0.19, 0);
    this.cropMesh = new THREE.InstancedMesh(cropGeo, cropMat, this.cropBaseCoords.length);
    this.cropMesh.castShadow = true;
    this.cropMesh.receiveShadow = true;
    group.add(this.cropMesh);

    // Harvest crate at north end of alley
    const fc = f.crate;
    const crateGeo = new THREE.BoxGeometry(fc.width, fc.height, fc.depth);
    const crate = new THREE.Mesh(crateGeo, crateMat);
    crate.position.set(fc.x, fc.height / 2, fc.z);
    crate.castShadow = true;
    crate.receiveShadow = true;
    group.add(crate);

    // Subtle low border fences aligned strictly to GYM_PROPS.farm.fences colliders
    const northFence = f.fences[0];
    const westFence = f.fences[1];
    const postGeo = new THREE.BoxGeometry(0.08, northFence.height, 0.08);
    const northPosts = [northFence.minX + 0.04, northFence.x, northFence.maxX - 0.04];
    for (const px of northPosts) {
      const post = new THREE.Mesh(postGeo, fenceMat);
      post.position.set(px, northFence.height / 2, northFence.z);
      post.castShadow = true;
      post.receiveShadow = true;
      group.add(post);
    }
    const northRailGeo = new THREE.BoxGeometry(northFence.width - 0.04, 0.06, 0.06);
    const northRail = new THREE.Mesh(northRailGeo, fenceMat);
    northRail.position.set(northFence.x, 0.44, northFence.z);
    northRail.castShadow = true;
    group.add(northRail);

    const westPosts = [westFence.minZ + 0.08, westFence.z, westFence.maxZ - 0.08];
    for (const pz of westPosts) {
      const post = new THREE.Mesh(postGeo, fenceMat);
      post.position.set(westFence.x, westFence.height / 2, pz);
      post.castShadow = true;
      post.receiveShadow = true;
      group.add(post);
    }
    const westRailGeo = new THREE.BoxGeometry(0.06, 0.06, westFence.depth - 0.04);
    const westRail = new THREE.Mesh(westRailGeo, fenceMat);
    westRail.position.set(westFence.x, 0.44, westFence.z);
    westRail.castShadow = true;
    group.add(westRail);

    this.disposables.push(
      timberMat,
      crateMat,
      cropMat,
      fenceMat,
      cropGeo,
      crateGeo,
      postGeo,
      northRailGeo,
      westRailGeo
    );
    return group;
  }

  private updateFarmVisuals(): void {
    if (!this.cropMesh) return;
    for (let b = 0; b < this.bedSoilMats.length; b++) {
      const bed = this.farmState.beds[b];
      if (!bed) continue;
      this.bedSoilMats[b].color.copy(this._soilDryColor).lerp(this._soilWetColor, bed.watered);
    }
    for (let i = 0; i < this.cropBaseCoords.length; i++) {
      const pt = this.cropBaseCoords[i];
      const bed = this.farmState.beds[pt.bedIndex];
      const g = bed ? bed.growth : 0.5;
      const sx = 0.5 + g * 0.65;
      const sy = 0.4 + g * 0.95;
      this._cropDummy.position.set(pt.x, pt.y, pt.z);
      this._cropDummy.rotation.set(0, pt.yaw, 0);
      this._cropDummy.scale.set(sx, sy, sx);
      this._cropDummy.updateMatrix();
      this.cropMesh.setMatrixAt(i, this._cropDummy.matrix);

      if (g < 0.65) {
        this._cropColor.copy(this._cropColorSprout).lerp(this._cropColorLeaf, (g - 0.2) / 0.45);
      } else {
        this._cropColor.copy(this._cropColorLeaf).lerp(this._cropColorRipe, (g - 0.65) / 0.35);
      }
      this.cropMesh.setColorAt(i, this._cropColor);
    }
    this.cropMesh.instanceMatrix.needsUpdate = true;
    if (this.cropMesh.instanceColor) {
      this.cropMesh.instanceColor.needsUpdate = true;
    }
  }

  private attachNavalUniformAccents(rig: UeMannequinRig): void {
    const navyMat = new THREE.MeshStandardMaterial({
      color: 0x16325c,
      roughness: 0.58,
      metalness: 0.12,
    });
    const whiteMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.62,
      metalness: 0.05,
    });
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      roughness: 0.34,
      metalness: 0.65,
    });
    this.disposables.push(navyMat, whiteMat, goldMat);

    const addPart = (
      parent: THREE.Group,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0,
      sx = 1,
      sy = 1,
      sz = 1
    ): THREE.Mesh => {
      this.disposables.push(geo);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      m.scale.set(sx, sy, sz);
      m.castShadow = true;
      m.receiveShadow = true;
      parent.add(m);
      return m;
    };

    // Officer cap (navy band, crisp white top, dark visor brim, gold badge)
    addPart(rig.head, new THREE.CylinderGeometry(0.094, 0.09, 0.042, 18), navyMat, 0, 0.194, -0.004);
    addPart(rig.head, new THREE.CylinderGeometry(0.106, 0.096, 0.032, 18), whiteMat, 0, 0.224, 0.002, 0.04);
    addPart(rig.head, new THREE.BoxGeometry(0.125, 0.014, 0.072), navyMat, 0, 0.18, 0.09, 0.16);
    addPart(rig.head, new THREE.BoxGeometry(0.036, 0.022, 0.014), goldMat, 0, 0.2, 0.09);

    // Naval collar, front sash & gold epaulettes on shoulders
    addPart(rig.chest, new THREE.CylinderGeometry(0.088, 0.096, 0.038, 16), navyMat, 0, 0.298, 0.004);
    addPart(rig.chest, new THREE.BoxGeometry(0.046, 0.21, 0.024), navyMat, 0, 0.16, 0.168);
    addPart(rig.chest, new THREE.BoxGeometry(0.07, 0.02, 0.016), goldMat, 0, 0.245, 0.165);
    addPart(rig.chest, new THREE.BoxGeometry(0.094, 0.024, 0.068), navyMat, -0.17, 0.285, 0, 0, 0, 0.18);
    addPart(rig.chest, new THREE.BoxGeometry(0.094, 0.024, 0.068), navyMat, 0.17, 0.285, 0, 0, 0, -0.18);
    addPart(rig.chest, new THREE.BoxGeometry(0.092, 0.012, 0.024), goldMat, -0.172, 0.299, 0, 0, 0, 0.18);
    addPart(rig.chest, new THREE.BoxGeometry(0.092, 0.012, 0.024), goldMat, 0.172, 0.299, 0, 0, 0, -0.18);

    // Waist belt & gold buckle
    addPart(rig.hips, new THREE.CylinderGeometry(0.128, 0.128, 0.038, 18), navyMat, 0, 0.08, 0, 0, 0, 0, 1.18, 1, 0.88);
    addPart(rig.hips, new THREE.BoxGeometry(0.048, 0.036, 0.02), goldMat, 0, 0.08, 0.114);
  }

  private buildLockOnIndicator(): {
    group: THREE.Group;
    ring: THREE.Mesh;
    chevron: THREE.Mesh;
  } {
    const group = new THREE.Group();
    group.name = 'lock_on_indicator';

    const ringGeo = new THREE.RingGeometry(0.45, 0.56, 32).rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.025;
    group.add(ring);

    const chevGeo = new THREE.OctahedronGeometry(0.11, 0);
    const chevMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.95,
    });
    const chevron = new THREE.Mesh(chevGeo, chevMat);
    chevron.position.y = 2.15;
    group.add(chevron);

    this.disposables.push(ringGeo, ringMat, chevGeo, chevMat);
    return { group, ring, chevron };
  }

  private buildTestObstacles(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'test_obstacles';

    const postMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.52, metalness: 0.55 });
    const hurdleRailMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.42, metalness: 0.12 });
    const kneeCapMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.46, metalness: 0.1 });
    const midCapMat = new THREE.MeshStandardMaterial({ color: 0x10b981, roughness: 0.46, metalness: 0.1 });
    const blockMat = new THREE.MeshStandardMaterial({
      map: this.textures.blockoutGrid,
      roughness: 0.82,
      metalness: 0.08,
    });
    this.disposables.push(postMat, hurdleRailMat, kneeCapMat, midCapMat, blockMat);

    for (const obs of GYM_PROPS.obstacles) {
      if (obs.kind === 'hurdle') {
        // Thin UE hurdle/barrier (0.35m): two side posts + bright orange vault bar with open space below
        const postH = obs.height - 0.06;
        const postGeo = new THREE.BoxGeometry(0.1, postH, 0.14);
        const leftPost = new THREE.Mesh(postGeo, postMat);
        leftPost.position.set(obs.x - obs.width / 2 + 0.09, postH / 2, obs.z);
        leftPost.castShadow = true;
        leftPost.receiveShadow = true;
        const rightPost = new THREE.Mesh(postGeo, postMat);
        rightPost.position.set(obs.x + obs.width / 2 - 0.09, postH / 2, obs.z);
        rightPost.castShadow = true;
        rightPost.receiveShadow = true;

        const barGeo = new THREE.BoxGeometry(obs.width, 0.1, obs.depth);
        const bar = new THREE.Mesh(barGeo, hurdleRailMat);
        bar.position.set(obs.x, obs.height - 0.05, obs.z);
        bar.castShadow = true;
        bar.receiveShadow = true;

        group.add(leftPost, rightPost, bar);
        this.disposables.push(postGeo, barGeo);
      } else {
        // Solid UE blockout step (knee 0.55m cyan rim / mid 0.95m emerald rim)
        const capH = 0.06;
        const bodyH = obs.height - capH;
        const bodyGeo = new THREE.BoxGeometry(obs.width, bodyH, obs.depth);
        const body = new THREE.Mesh(bodyGeo, blockMat);
        body.position.set(obs.x, bodyH / 2, obs.z);
        body.castShadow = true;
        body.receiveShadow = true;

        const capGeo = new THREE.BoxGeometry(obs.width + 0.04, capH, obs.depth + 0.04);
        const cap = new THREE.Mesh(capGeo, obs.kind === 'knee' ? kneeCapMat : midCapMat);
        cap.position.set(obs.x, obs.height - capH / 2, obs.z);
        cap.castShadow = true;
        cap.receiveShadow = true;

        group.add(body, cap);
        this.disposables.push(bodyGeo, capGeo);
      }
    }

    // High ledge walls taller than mannequin (~1.75m) with distinct amber grab rim
    const ledgeRimMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.36, metalness: 0.22 });
    const ledgeStripMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.72, metalness: 0.15 });
    this.disposables.push(ledgeRimMat, ledgeStripMat);

    for (const wall of GYM_PROPS.ledgeWalls) {
      const rimH = 0.09;
      const stripH = 0.07;
      const bodyH = wall.height - rimH;

      const wallBodyGeo = new THREE.BoxGeometry(wall.width, bodyH, wall.depth);
      const wallBody = new THREE.Mesh(wallBodyGeo, blockMat);
      wallBody.position.set(wall.x, bodyH / 2, wall.z);
      wallBody.castShadow = true;
      wallBody.receiveShadow = true;

      // Dark shadow-line collar directly below grab rim for crisp silhouette readability
      const stripGeo = new THREE.BoxGeometry(wall.width + 0.02, stripH, wall.depth + 0.02);
      const strip = new THREE.Mesh(stripGeo, ledgeStripMat);
      strip.position.set(wall.x, wall.height - rimH - stripH / 2, wall.z);
      strip.receiveShadow = true;

      // Overhanging high-contrast amber-gold ledge rim marking the exact grabbable top edge
      const rimGeo = new THREE.BoxGeometry(wall.width + 0.1, rimH, wall.depth + 0.1);
      const rim = new THREE.Mesh(rimGeo, ledgeRimMat);
      rim.position.set(wall.x, wall.height - rimH / 2, wall.z);
      rim.castShadow = true;
      rim.receiveShadow = true;

      group.add(wallBody, strip, rim);
      this.disposables.push(wallBodyGeo, stripGeo, rimGeo);
    }

    return group;
  }

  private buildTestPlatform(): THREE.Group {
    const p = GYM_PROPS.platform;
    const group = new THREE.Group();
    group.name = 'test_platform';

    const boxH = p.height - 0.08;
    const boxGeo = new THREE.BoxGeometry(p.width, boxH, p.depth);
    const boxMat = new THREE.MeshStandardMaterial({
      map: this.textures.blockoutGrid,
      roughness: 0.82,
      metalness: 0.08,
    });
    const box = new THREE.Mesh(boxGeo, boxMat);
    box.position.set(p.x, boxH / 2, p.z);
    box.castShadow = true;
    box.receiveShadow = true;
    group.add(box);

    // Distinct non-coplanar orange top slab (y = 2.32..2.40 -> zero z-fighting!)
    const rimGeo = new THREE.BoxGeometry(p.width + 0.08, 0.08, p.depth + 0.08);
    const rimMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      roughness: 0.45,
      metalness: 0.15,
    });
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.position.set(p.x, p.height - 0.04, p.z);
    rim.castShadow = true;
    rim.receiveShadow = true;
    group.add(rim);

    this.disposables.push(boxGeo, boxMat, rimGeo, rimMat);
    return group;
  }

  private makeSignTexture(text: string, hexColor: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const cssHex = `#${hexColor.toString(16).padStart(6, '0')}`;
      ctx.strokeStyle = cssHex;
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, canvas.width - 8, canvas.height - 8);
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 38px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, canvas.width / 2, canvas.height / 2);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private buildFallTestPlatforms(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'fall_test_platforms';

    for (const fp of GYM_PROPS.fallPlatforms) {
      const boxH = fp.height - 0.08;
      const boxGeo = new THREE.BoxGeometry(fp.width, boxH, fp.depth);
      const boxMat = new THREE.MeshStandardMaterial({
        map: this.textures.blockoutGrid,
        roughness: 0.84,
        metalness: 0.06,
      });
      const box = new THREE.Mesh(boxGeo, boxMat);
      box.position.set(fp.x, boxH / 2, fp.z);
      box.castShadow = true;
      box.receiveShadow = true;
      group.add(box);

      // Non-coplanar colored top slab (zero z-fighting)
      const rimGeo = new THREE.BoxGeometry(fp.width + 0.08, 0.08, fp.depth + 0.08);
      const rimMat = new THREE.MeshStandardMaterial({
        color: fp.color,
        roughness: 0.42,
        metalness: 0.16,
      });
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.position.set(fp.x, fp.height - 0.04, fp.z);
      rim.castShadow = true;
      rim.receiveShadow = true;
      group.add(rim);

      // Procedural canvas height label on south face (offset +0.015m -> zero z-fighting)
      const signTex = this.makeSignTexture(fp.label, fp.color);
      const signGeo = new THREE.PlaneGeometry(1.6, 0.6);
      const signMat = new THREE.MeshStandardMaterial({
        map: signTex,
        roughness: 0.55,
        metalness: 0.05,
      });
      const sign = new THREE.Mesh(signGeo, signMat);
      sign.position.set(fp.x, Math.min(fp.height - 0.48, 1.85), fp.maxZ + 0.018);
      sign.receiveShadow = true;
      group.add(sign);

      this.disposables.push(boxGeo, boxMat, rimGeo, rimMat, signTex, signGeo, signMat);
    }

    // Glowing floor teleporter portals at base of height-test platforms
    for (let i = 0; i < GYM_PROPS.teleporters.length; i++) {
      const tp = GYM_PROPS.teleporters[i];
      const discGeo = new THREE.CircleGeometry(tp.radius, 32);
      const discMat = new THREE.MeshBasicMaterial({
        color: tp.color,
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
      });
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(tp.x, 0.014, tp.z);
      group.add(disc);

      const ringGeo = new THREE.TorusGeometry(tp.radius, 0.048, 10, 36);
      const ringMat = new THREE.MeshStandardMaterial({
        color: tp.color,
        emissive: tp.color,
        emissiveIntensity: 0.9,
        roughness: 0.25,
        metalness: 0.2,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(tp.x, 0.028, tp.z);
      group.add(ring);

      const beaconGeo = new THREE.CylinderGeometry(tp.radius * 0.88, tp.radius * 0.96, 1.15, 24, 1, true);
      const beaconMat = new THREE.MeshBasicMaterial({
        color: tp.color,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const beacon = new THREE.Mesh(beaconGeo, beaconMat);
      beacon.position.set(tp.x, 0.58, tp.z);
      group.add(beacon);

      const padTex = this.makeSignTexture(`↑ ${tp.label}`, tp.color);
      const padGeo = new THREE.PlaneGeometry(0.95, 0.36);
      const padMat = new THREE.MeshBasicMaterial({
        map: padTex,
        transparent: true,
      });
      const padLabel = new THREE.Mesh(padGeo, padMat);
      padLabel.rotation.x = -Math.PI / 2;
      padLabel.position.set(tp.x, 0.018, tp.z + tp.radius + 0.24);
      group.add(padLabel);

      this.teleporterVisuals.push({ ring, disc, beacon, phase: i * 1.4 });
      this.disposables.push(discGeo, discMat, ringGeo, ringMat, beaconGeo, beaconMat, padTex, padGeo, padMat);
    }

    return group;
  }

  private buildTestLadder(): THREE.Group {
    const l = GYM_PROPS.ladder;
    const group = new THREE.Group();
    group.name = 'test_ladder';

    const railMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.38, metalness: 0.72 });
    const rungMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.42, metalness: 0.28 });

    const railH = l.topY + 0.42;
    const railGeo = new THREE.CylinderGeometry(0.04, 0.04, railH, 10);
    for (const rx of [l.x - 0.36, l.x + 0.36]) {
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.position.set(rx, railH / 2, l.z);
      rail.castShadow = true;
      rail.receiveShadow = true;
      group.add(rail);
    }

    const rungGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.76, 10).rotateZ(Math.PI / 2);
    const rungCount = Math.floor(l.topY / l.rungSpacing);
    for (let i = 1; i <= rungCount; i++) {
      const rung = new THREE.Mesh(rungGeo, rungMat);
      rung.position.set(l.x, i * l.rungSpacing - 0.05, l.z);
      rung.castShadow = true;
      rung.receiveShadow = true;
      group.add(rung);
    }

    // Subtle ground entry indicator pad in front of ladder (offset y = 0.012 to prevent z-fighting)
    const padGeo = new THREE.RingGeometry(0.45, 0.56, 24).rotateX(-Math.PI / 2);
    const padMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.position.set(l.x, 0.012, l.grabStandZ);
    group.add(pad);

    this.disposables.push(railMat, rungMat, railGeo, rungGeo, padGeo, padMat);
    return group;
  }

  private buildTestStairs(): THREE.Group {
    const group = new THREE.Group();
    group.name = 'test_stairs';

    const bodyMat = new THREE.MeshStandardMaterial({
      map: this.textures.blockoutGrid,
      roughness: 0.82,
      metalness: 0.08,
    });
    const treadMat = new THREE.MeshStandardMaterial({
      color: 0x0d9488, // crisp UE teal treads for clear step contrast
      roughness: 0.5,
      metalness: 0.1,
    });
    const landingMat = new THREE.MeshStandardMaterial({
      color: 0x14b8a6,
      roughness: 0.46,
      metalness: 0.1,
    });
    const noseMat = new THREE.MeshStandardMaterial({
      color: 0xfbbf24, // high-contrast amber nosing line at each step front edge
      roughness: 0.4,
      metalness: 0.12,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.disposables.push(bodyMat, treadMat, landingMat, noseMat);

    const capH = 0.05;
    for (const st of GYM_PROPS.stairSteps) {
      const w = st.maxX - st.minX;
      const d = st.maxZ - st.minZ;
      const cx = (st.minX + st.maxX) * 0.5;
      const cz = (st.minZ + st.maxZ) * 0.5;
      const bodyH = Math.max(0.06, st.topY - capH);

      const bodyGeo = new THREE.BoxGeometry(w, bodyH, d);
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.position.set(cx, bodyH * 0.5, cz);
      body.castShadow = true;
      body.receiveShadow = true;
      group.add(body);

      const capGeo = new THREE.BoxGeometry(w + 0.03, capH, d + 0.02);
      const cap = new THREE.Mesh(capGeo, st.isLanding ? landingMat : treadMat);
      cap.position.set(cx, st.topY - capH * 0.5, cz);
      cap.castShadow = true;
      cap.receiveShadow = true;
      group.add(cap);

      // Non-coplanar amber nosing: +0.005m above cap top, +0.006m proud of front/side cap faces -> zero z-fighting
      const noseH = 0.026;
      const noseD = 0.052;
      const noseTopOffset = 0.005;
      const noseGeo = new THREE.BoxGeometry(w + 0.042, noseH, noseD);
      const nose = new THREE.Mesh(noseGeo, noseMat);
      nose.position.set(cx, st.topY + noseTopOffset - noseH * 0.5, st.maxZ - 0.01);
      nose.castShadow = true;
      nose.receiveShadow = true;
      group.add(nose);

      this.disposables.push(bodyGeo, capGeo, noseGeo);
    }

    return group;
  }

  private snapCamera(): void {
    this.camYaw = 0.25;
    this.targetCamYaw = 0.25;
    this.camPitch = 0.28;
    this.targetCamPitch = 0.28;
    this.camDist = 6.2;
    this.targetCamDist = 6.2;
    this.camFov = 52;
    this.sprintCamT = 0;
    this.camera.fov = 52;
    this.camera.updateProjectionMatrix();
    this.camCurrentLook.set(this.sim.x, this.sim.y + 1.15, this.sim.z);
    this.camCurrentPos.set(
      this.sim.x + Math.sin(this.camYaw) * Math.cos(this.camPitch) * this.camDist,
      this.sim.y + 1.15 + Math.sin(this.camPitch) * this.camDist,
      this.sim.z + Math.cos(this.camYaw) * Math.cos(this.camPitch) * this.camDist
    );
    this.camera.position.copy(this.camCurrentPos);
    this.camera.lookAt(this.camCurrentLook);
  }

  public resetPosition(): void {
    this.audio.unlock();
    this.audio.playUiClick();
    this.clearInputs();
    this.sim = createInitialGymCharacter();
    this.playerProfile = loadPlayerProfile();
    this.applyProfileBaseCaps(true);
    this.paused = false;
    this.recruiterModalOpen = false;
    this.questPanelOpen = false;
    this.dummy = createInitialDummy();
    this.resetNpc();
    this.landCamDip = 0;
    this.shakeTrauma = 0;
    this.hasSampledFeetWorld = false;
    this.stairHipClampOffset = 0;
    evaluateGymPose(this.sim, this.pose);
    evaluateGymPose(this.sim, this.targetPose);
    applyUeMannequinPose(this.rig, this.pose);
    this.rig.root.position.set(this.sim.x, this.sim.y, this.sim.z);
    this.rig.root.rotation.y = this.sim.yaw;
    this.rig.root.updateMatrixWorld(true);
    this.snapCamera();
    this.emitHud(true);
  }

  public setPaused(nextPaused: boolean): void {
    if (this.paused === nextPaused) return;
    this.audio.unlock();
    this.audio.playUiClick();
    this.paused = nextPaused;
    if (nextPaused) {
      this.recruiterModalOpen = false;
      this.clearInputs();
      this.playerProfile = loadPlayerProfile();
      this.applyProfileBaseCaps(false);
    } else {
      this.lastTimeMs = performance.now();
    }
    this.emitHud(true);
  }

  public togglePause(): void {
    this.setPaused(!this.paused);
  }

  public openRecruiterModal(): void {
    if (this.paused || this.sim.dead) return;
    this.audio.unlock();
    this.audio.playUiClick();
    this.clearInputs();
    this.playerProfile = loadPlayerProfile();
    this.applyProfileBaseCaps(false);
    this.recruiterModalOpen = true;
    this.questPanelOpen = false;
    this.activeDialogNpcId = null;
    this.npcDialogText = '';
    for (let i = 0; i < this.npcs.length; i++) {
      this.npcs[i].dialogOpen = false;
    }
    this.emitHud(true);
  }

  public closeRecruiterModal(): void {
    if (!this.recruiterModalOpen) return;
    this.audio.unlock();
    this.audio.playUiClick();
    this.recruiterModalOpen = false;
    this.lastTimeMs = performance.now();
    this.emitHud(true);
  }

  public startMarineTrial(): void {
    this.audio.unlock();
    this.audio.playUiClick();
    const updated = setRecruitmentStatus(loadPlayerProfile(), 'IN_TRIAL');
    savePlayerProfile(updated);
    this.playerProfile = updated;
    this.recruiterModalOpen = false;
    this.lastTimeMs = performance.now();
    this.emitHud(true);
  }

  public cancelMarineTrial(): void {
    this.audio.unlock();
    this.audio.playUiClick();
    const updated = setRecruitmentStatus(loadPlayerProfile(), 'NONE');
    savePlayerProfile(updated);
    this.playerProfile = updated;
    this.recruiterModalOpen = false;
    this.lastTimeMs = performance.now();
    this.emitHud(true);
  }

  public openQuestPanel(): void {
    if (this.paused || this.recruiterModalOpen) return;
    this.audio.unlock();
    this.audio.playUiClick();
    this.questPanelOpen = true;
    this.activeDialogNpcId = null;
    this.npcDialogText = '';
    for (let i = 0; i < this.npcs.length; i++) {
      this.npcs[i].dialogOpen = false;
    }
    this.emitHud(true);
  }

  public closeQuestPanel(): void {
    this.questPanelOpen = false;
    this.emitHud(true);
  }

  public acceptQuest(questId: string): void {
    this.audio.unlock();
    if (acceptQuestState(this.questState, questId)) {
      this.audio.playUiClick();
      saveQuestState(this.questState);
      this.emitHud(true);
    }
  }

  public claimQuestReward(questId: string): void {
    this.audio.unlock();
    const res = claimQuestRewardState(this.questState, questId);
    if (res.claimed && res.reward) {
      this.audio.playUiClick();
      this.applyProfileBaseCaps(false);
      this.sim.hp = Math.min(this.sim.maxHp, this.sim.hp + res.reward.healAmount);
      saveQuestState(this.questState);
      this.emitHud(true);
    }
  }

  private applyProfileBaseCaps(refill: boolean): void {
    const baseMaxHp = computeProfileMaxHp(this.playerProfile, 100);
    const bonusMaxHp = computeClaimedMaxHpBonus(this.questState);
    this.sim.maxHp = baseMaxHp + bonusMaxHp;
    this.sim.maxStamina = computeProfileMaxStamina(this.playerProfile, 100);
    if (refill) {
      this.sim.hp = this.sim.maxHp;
      this.sim.stamina = this.sim.maxStamina;
    } else {
      this.sim.hp = Math.min(this.sim.maxHp, this.sim.hp);
      this.sim.stamina = Math.min(this.sim.maxStamina, this.sim.stamina);
    }
  }

  private getLockedNpc(): NpcState | null {
    if (!this.autoLockedNpcId) return null;
    return this.npcs.find((n) => n.id === this.autoLockedNpcId && n.aiState !== 'KNOCKED_OUT') ?? null;
  }

  private getNearestNpc(onlyTalkable = false): NpcState {
    let best = this.npcs[0];
    let bestDist = Infinity;
    for (let i = 0; i < this.npcs.length; i++) {
      const n = this.npcs[i];
      if (onlyTalkable && (n.aiState === 'KNOCKED_OUT' || !n.nearPlayer)) continue;
      const d = Math.hypot(n.x - this.sim.x, n.z - this.sim.z);
      if (d < bestDist) {
        bestDist = d;
        best = n;
      }
    }
    return best;
  }

  private getPrimaryHudNpc(): NpcState {
    const dialogNpc = this.activeDialogNpcId
      ? this.npcs.find((n) => n.id === this.activeDialogNpcId && n.dialogOpen)
      : undefined;
    if (dialogNpc) return dialogNpc;
    const locked = this.getLockedNpc();
    if (locked) return locked;
    return this.getNearestNpc();
  }

  private orientTowardLockedNpc(): void {
    const locked = this.getLockedNpc();
    if (!locked) return;
    const dx = locked.x - this.sim.x;
    const dz = locked.z - this.sim.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.05 && dist <= NPC_CONFIG.lockOnAssistRange) {
      // Orient ONLY character yaw toward locked NPC; never alter free camera orbit
      this.sim.yaw = Math.atan2(dx, dz);
    }
  }

  public resetNpc(): void {
    const prevMode = this.npcs[0]?.behaviorMode ?? 'AUTO';
    clearNpcsState();
    this.npcs = createDefaultNpcs();
    this.benchSlots = createGymBenchSlots();
    this.farmState = createDefaultFarmState();
    saveFarmState(this.farmState);
    this.updateFarmVisuals();
    this.autoLockedNpcId = null;
    this.autoLockTimer = 0;
    this.activeDialogNpcId = null;
    this.npcDialogText = '';
    for (let i = 0; i < this.npcs.length; i++) {
      const npc = this.npcs[i];
      npc.behaviorMode = prevMode;
      const rig = this.npcRigs[i];
      if (!rig) continue;
      this.npcHipClampOffsets[i] = 0;
      evaluateNpcPose(npc, this.npcPoses[i]);
      evaluateNpcPose(npc, this.npcTargetPoses[i]);
      applyUeMannequinPose(rig, this.npcPoses[i]);
      rig.root.position.set(npc.x, npc.y, npc.z);
      rig.root.rotation.y = npc.yaw;
      this.clampNpcRigToGround(npc, rig, i, 0.016, true);
    }
    if (prevMode !== 'AUTO') {
      saveNpcsState(this.npcs);
    }
    if (this.lockRingGroup) this.lockRingGroup.visible = false;
    this.emitHud(true);
  }

  public setNpcBehaviorMode(mode: NpcBehaviorMode): void {
    this.audio.unlock();
    this.audio.playUiClick();
    const target = this.getLockedNpc();
    if (target) {
      setNpcBehaviorModeState(target, mode, this.sim.dead);
    } else {
      for (let i = 0; i < this.npcs.length; i++) {
        setNpcBehaviorModeState(this.npcs[i], mode, this.sim.dead);
      }
    }
    saveNpcsState(this.npcs);
    this.emitHud(true);
  }

  public triggerNpcTalk(): void {
    if (this.paused || this.recruiterModalOpen || this.sim.dead) return;
    const locked = this.getLockedNpc();
    const candidate = locked && locked.nearPlayer ? locked : this.getNearestNpc(true);
    if (!candidate || candidate.aiState === 'KNOCKED_OUT' || !candidate.nearPlayer) return;
    this.audio.unlock();
    this.audio.playUiClick();
    this.syncNpcPlayerSnapshot();
    const line = triggerNpcTalkState(candidate, this.npcPlayerSnap, this.npcTime);
    if (line) {
      this.activeDialogNpcId = candidate.id;
      this.npcDialogText = line;
      saveNpcsState(this.npcs);
      this.emitHud(true);
    }
  }

  public closeNpcDialog(): void {
    for (let i = 0; i < this.npcs.length; i++) {
      if (this.npcs[i].dialogOpen) closeNpcDialogState(this.npcs[i]);
    }
    this.activeDialogNpcId = null;
    this.npcDialogText = '';
    this.emitHud(true);
  }

  public setVirtualMove(x: number, y: number): void {
    if (this.paused || this.recruiterModalOpen || this.sim.dead) {
      this.virtualMoveX = 0;
      this.virtualMoveY = 0;
      return;
    }
    this.virtualMoveX = THREE.MathUtils.clamp(x, -1, 1);
    this.virtualMoveY = THREE.MathUtils.clamp(y, -1, 1);
  }

  public setVirtualSprint(active: boolean): void {
    if (this.paused || this.recruiterModalOpen || this.sim.dead) {
      this.virtualSprint = false;
      return;
    }
    this.virtualSprint = active;
    if (active) this.virtualCrouch = false;
    this.emitHud(true);
  }

  public triggerCrouchToggle(): void {
    if (this.paused || this.recruiterModalOpen || this.sim.dead || this.sim.staggerTimer > 0) return;
    this.audio.unlock();
    if (this.sim.ledgeActive) {
      this.triggerLedgeDrop();
      return;
    }
    const isSprintingNow =
      this.virtualSprint ||
      this.heldKeys.has('ShiftLeft') ||
      this.heldKeys.has('ShiftRight') ||
      this.sim.state === 'SPRINT' ||
      this.sim.state === 'SPRINT_TURN' ||
      this.sim.horizontalSpeed >= GYM_PHYSICS.slideMinSpeed;
    if (isSprintingNow && this.sim.slideTimer <= 0 && !this.sim.crouching) {
      this.queuedCrouch = true;
      this.virtualCrouch = false;
    } else {
      this.virtualCrouch = !this.virtualCrouch;
      if (this.virtualCrouch) this.queuedCrouch = true;
    }
    this.emitHud(true);
  }

  public triggerJump(pressed: boolean): void {
    if (this.paused || this.recruiterModalOpen || this.sim.dead) {
      this.virtualJumpHeld = false;
      this.queuedJump = false;
      return;
    }
    if (pressed) {
      this.audio.unlock();
      if (this.sim.staggerTimer > 0) return;
      if (this.sim.ledgeActive) {
        this.triggerLedgeClimbUp();
        return;
      }
      if (!this.virtualJumpHeld) this.queuedJump = true;
      this.virtualJumpHeld = true;
    } else {
      this.virtualJumpHeld = false;
    }
  }

  public triggerPunch(): void {
    if (this.paused || this.recruiterModalOpen || this.sim.dead || this.sim.staggerTimer > 0) return;
    this.audio.unlock();
    if (requestGymAttack(this.sim, 'PUNCH', this.dummy)) {
      this.orientTowardLockedNpc();
    }
  }

  public triggerKick(): void {
    if (this.paused || this.recruiterModalOpen || this.sim.dead || this.sim.staggerTimer > 0) return;
    this.audio.unlock();
    if (requestGymAttack(this.sim, 'KICK', this.dummy)) {
      this.orientTowardLockedNpc();
    }
  }

  public triggerSpinKick(side?: 'L' | 'R'): void {
    if (this.paused || this.recruiterModalOpen || this.sim.dead || this.sim.staggerTimer > 0) return;
    this.audio.unlock();
    if (requestSpinKick(this.sim, side)) {
      this.orientTowardLockedNpc();
    }
  }

  public triggerClimb(): void {
    if (this.paused || this.recruiterModalOpen || this.sim.dead || this.sim.staggerTimer > 0) return;
    this.audio.unlock();
    if (requestClimbToggle(this.sim)) {
      this.audio.playJump();
      this.emitHud(true);
    }
  }

  public triggerLedgeClimbUp(): void {
    if (this.paused || this.recruiterModalOpen) return;
    this.audio.unlock();
    if (requestLedgeClimbUp(this.sim)) {
      this.audio.playJump();
      this.emitHud(true);
    }
  }

  public triggerLedgeDrop(): void {
    if (this.paused || this.recruiterModalOpen) return;
    this.audio.unlock();
    if (requestLedgeDrop(this.sim)) {
      this.emitHud(true);
    }
  }

  public orbitCamera(dx: number, dy: number, isTouch = false): void {
    if (this.paused || this.recruiterModalOpen) return;
    const sens = isTouch ? 0.0085 : 0.0055;
    this.targetCamYaw -= dx * sens;
    this.targetCamPitch = THREE.MathUtils.clamp(
      this.targetCamPitch + dy * sens * 0.85,
      0.08,
      1.15
    );
  }

  public zoomCamera(deltaY: number): void {
    if (this.paused || this.recruiterModalOpen) return;
    this.targetCamDist = THREE.MathUtils.clamp(
      this.targetCamDist + deltaY * 0.0045,
      3.0,
      12.5
    );
  }

  private getAxes(): { mx: number; my: number } {
    let kx = 0;
    let ky = 0;
    if (this.heldKeys.has('KeyA') || this.heldKeys.has('ArrowLeft')) kx -= 1;
    if (this.heldKeys.has('KeyD') || this.heldKeys.has('ArrowRight')) kx += 1;
    if (this.heldKeys.has('KeyW') || this.heldKeys.has('ArrowUp')) ky += 1;
    if (this.heldKeys.has('KeyS') || this.heldKeys.has('ArrowDown')) ky -= 1;
    return {
      mx: Math.abs(this.virtualMoveX) > 0.04 ? this.virtualMoveX : kx,
      my: Math.abs(this.virtualMoveY) > 0.04 ? this.virtualMoveY : ky,
    };
  }

  private clearInputs(): void {
    this.heldKeys.clear();
    this.virtualMoveX = 0;
    this.virtualMoveY = 0;
    this.virtualSprint = false;
    this.virtualJumpHeld = false;
    this.queuedJump = false;
    this.virtualCrouch = false;
    this.queuedCrouch = false;
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }
    this.audio.unlock();
    if (e.code === 'Escape' && !e.repeat) {
      if (this.recruiterModalOpen) {
        this.closeRecruiterModal();
      } else if (this.paused) {
        this.setPaused(false);
      } else if (this.npcs.some((n) => n.dialogOpen)) {
        this.closeNpcDialog();
      } else if (this.questPanelOpen) {
        this.closeQuestPanel();
      } else {
        this.setPaused(true);
      }
      return;
    }
    if (this.paused || this.recruiterModalOpen) return;
    if (e.code === 'KeyR' && !e.repeat) {
      this.resetPosition();
      return;
    }
    if (this.sim.dead) return;
    if (this.sim.ledgeActive && !e.repeat) {
      if (e.code === 'Space' || e.code === 'KeyW' || e.code === 'ArrowUp') {
        this.heldKeys.add(e.code);
        this.triggerLedgeClimbUp();
        return;
      }
      if (e.code === 'KeyS' || e.code === 'ArrowDown' || e.code === 'KeyC') {
        this.heldKeys.add(e.code);
        this.triggerLedgeDrop();
        return;
      }
    }
    if (e.code === 'Space' && !e.repeat) this.triggerJump(true);
    if (
      (e.code === 'KeyC' || e.code === 'ControlLeft' || e.code === 'ControlRight') &&
      !e.repeat
    ) {
      this.audio.unlock();
      this.queuedCrouch = true;
    }
    if (e.code === 'KeyJ' && !e.repeat) this.triggerPunch();
    if (e.code === 'KeyK' && !e.repeat) this.triggerKick();
    if (e.code === 'KeyL' && !e.repeat) this.triggerSpinKick();
    if (e.code === 'KeyE' && !e.repeat) this.triggerClimb();
    if (e.code === 'KeyT' && !e.repeat) {
      const anyOpen = this.npcs.some((n) => n.dialogOpen);
      if (anyOpen) {
        this.closeNpcDialog();
      } else if (this.npcs.some((n) => n.nearPlayer && n.aiState !== 'KNOCKED_OUT')) {
        this.triggerNpcTalk();
      }
    }
    this.heldKeys.add(e.code);
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    this.heldKeys.delete(e.code);
    if (e.code === 'Space') this.triggerJump(false);
  };

  private handleBlur = (): void => this.clearInputs();
  private handleVisibility = (): void => {
    if (document.hidden) this.clearInputs();
  };

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth || window.innerWidth);
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private emitHud(force = false): void {
    const sprinting =
      this.virtualSprint ||
      this.heldKeys.has('ShiftLeft') ||
      this.heldKeys.has('ShiftRight');
    const stanceFoot: 'L' | 'R' = this.sim.footPlant.stanceFoot === 'LEFT' ? 'L' : 'R';
    const footSlipRounded = Math.round(this.sim.footPlant.footSlip * 100) / 100;
    const anchorBlendRounded = Math.round(this.sim.footPlant.anchorBlend * 100) / 100;
    const clampHits = this.sim.footPlant.clampHits;
    const leftDriftX = Math.round(this.sim.footPlant.leftDriftX * 10) / 10;
    const rightDriftX = Math.round(this.sim.footPlant.rightDriftX * 10) / 10;
    const jumpVariant = this.sim.jumpPhase === 'land'
      ? this.sim.jumpLandingVariant
      : this.sim.jumpVariant;
    const crouching = this.sim.crouching || this.virtualCrouch;
    const sliding =
      this.sim.state === 'SLIDE' ||
      this.sim.slideTimer > 0 ||
      this.sim.state === 'SLIDE_EXIT' ||
      this.sim.slideExitTimer > 0;
    const crouchDirLabel = this.sim.crouchDirLabel;
    const fallDistRounded = Math.round(this.sim.lastFallDistance * 10) / 10;
    const fallSevRounded = Math.round(this.sim.landSeverityValue * 100) / 100;
    const fallRatioRounded = Math.round(this.sim.landDamageRatio * 100) / 100;
    const staggered = this.sim.staggerTimer > 0 && this.sim.landActionLocked;
    const primaryNpc = this.getPrimaryHudNpc();
    const lockedNpc = this.getLockedNpc();
    const anyNear = this.npcs.some((n) => n.nearPlayer && n.aiState !== 'KNOCKED_OUT');
    const chatSpeakerNpc = this.npcs.find((n) => n.aiState === 'NPC_CHAT' && n.chatLine);
    const npcFearRounded = Math.round(primaryNpc.emotions.fear);
    const npcAngerRounded = Math.round(primaryNpc.emotions.anger);
    const npcTrustRounded = Math.round(primaryNpc.emotions.trust);
    const npcHpRounded = Math.round(primaryNpc.hp);
    const npcKnockedOut = primaryNpc.aiState === 'KNOCKED_OUT';
    const npcLineToast =
      !primaryNpc.dialogOpen && !chatSpeakerNpc && primaryNpc.lineTimer > 0
        ? primaryNpc.lastLine
        : '';
    const lockedDistRounded = lockedNpc
      ? Math.round(Math.hypot(lockedNpc.x - this.sim.x, lockedNpc.z - this.sim.z) * 10) / 10
      : 0;
    const npcChatSpeaker = chatSpeakerNpc ? chatSpeakerNpc.name : '';
    const npcChatText = chatSpeakerNpc ? chatSpeakerNpc.chatLine : '';
    const qgNpc = this.npcs.find((n) => n.role === 'QUEST_GIVER');
    const nearQuestGiver = Boolean(
      qgNpc &&
        (qgNpc.nearPlayer ||
          Math.hypot(qgNpc.x - this.sim.x, qgNpc.z - this.sim.z) <= NPC_CONFIG.talkRange + 0.6)
    );
    const recNpc = this.npcs.find((n) => n.role === 'MARINE_RECRUITER');
    const nearRecruiter = Boolean(
      recNpc &&
        !this.sim.dead &&
        Math.hypot(recNpc.x - this.sim.x, recNpc.z - this.sim.z) <= 2.5
    );
    const questSig = Object.values(this.questState.quests)
      .map((q) => `${q.id}:${q.status}:${q.progress}:${q.rewardClaimed ? 1 : 0}`)
      .join(',');
    const staminaRounded = Math.round(this.sim.stamina);
    const key = `${this.sim.state}|${crouchDirLabel}|${jumpVariant}|${this.sim.punchMove}|${this.sim.kickMove}|${this.sim.nearLadder}|${this.sim.ladderActive}|${this.sim.ladderCresting}|${this.sim.ledgeActive}|${sprinting}|${crouching}|${sliding}|${this.sim.leftStepIndex}|${this.sim.rightStepIndex}|${this.sim.hp}|${this.sim.maxHp}|${staminaRounded}|${this.sim.maxStamina}|${this.sim.staminaExhausted}|${this.sim.dead}|${staggered}|${fallDistRounded}|${this.sim.lastFallDamage}|${fallSevRounded}|${this.fallStats.deaths}|${primaryNpc.id}|${primaryNpc.role}|${primaryNpc.routinePhase}|${primaryNpc.aiState}|${primaryNpc.behaviorMode}|${primaryNpc.combatPhase}|${primaryNpc.attackType}|${primaryNpc.jumping}|${npcFearRounded}|${npcAngerRounded}|${npcHpRounded}|${anyNear}|${primaryNpc.dialogOpen}|${npcLineToast}|${this.autoLockedNpcId}|${lockedDistRounded}|${npcChatSpeaker}|${npcChatText}|${this.farmState.harvestCount}|${nearQuestGiver}|${this.questPanelOpen}|${questSig}|${nearRecruiter}|${this.recruiterModalOpen}|${this.paused}|${this.playerProfile.faction}|${this.playerProfile.marineRank}|${this.playerProfile.recruitmentStatus}|${this.playerProfile.merits}|${this.playerProfile.statPoints}|${this.playerProfile.skillPoints}|${this.playerProfile.stats.strength}|${this.playerProfile.stats.stamina}|${this.playerProfile.stats.resistance}|${this.playerProfile.stats.agility}`;
    if (!force && key === this.lastHudKey) return;
    this.lastHudKey = key;
    this.onHudUpdate({
      state: this.sim.state,
      jumpVariant,
      punchMove: this.sim.punchMove,
      kickMove: this.sim.kickMove,
      nearLadder: this.sim.nearLadder,
      onLadder: this.sim.ladderActive,
      ladderExiting: this.sim.ladderCresting,
      onLedge: this.sim.ledgeActive,
      sprinting,
      crouching,
      crouchDirLabel,
      sliding,
      stanceFoot,
      footSlip: footSlipRounded,
      anchorBlend: anchorBlendRounded,
      clampHits,
      leftDriftX,
      rightDriftX,
      leftStepIndex: this.sim.leftStepIndex,
      rightStepIndex: this.sim.rightStepIndex,
      hp: Math.round(this.sim.hp),
      maxHp: this.sim.maxHp,
      stamina: staminaRounded,
      maxStamina: this.sim.maxStamina,
      staminaExhausted: this.sim.staminaExhausted,
      dead: this.sim.dead,
      staggered,
      lastFallDistance: fallDistRounded,
      lastFallDamage: this.sim.lastFallDamage,
      lastFallSeverity: fallSevRounded,
      lastFallDamageRatio: fallRatioRounded,
      deaths: this.fallStats.deaths,
      npcName: primaryNpc.name,
      npcRole: primaryNpc.role,
      npcRoutinePhase: primaryNpc.routinePhase,
      npcEnergy: Math.round(primaryNpc.needs.energy),
      npcSocial: Math.round(primaryNpc.needs.social),
      npcBoredom: Math.round(primaryNpc.needs.boredom),
      npcAiState: primaryNpc.aiState,
      npcBehaviorMode: primaryNpc.behaviorMode,
      npcCombatPhase: primaryNpc.combatPhase,
      npcAttackType: primaryNpc.attackType,
      npcFear: npcFearRounded,
      npcAnger: npcAngerRounded,
      npcTrust: npcTrustRounded,
      npcHp: npcHpRounded,
      npcMaxHp: primaryNpc.maxHp,
      npcNear: anyNear,
      npcJumping: primaryNpc.jumping,
      npcKnockedOut,
      npcDialogOpen: primaryNpc.dialogOpen,
      npcDialogText: primaryNpc.dialogOpen ? this.npcDialogText : '',
      npcLineToast,
      lockedNpcId: this.autoLockedNpcId,
      lockedNpcName: lockedNpc ? lockedNpc.name : '',
      lockedNpcDistance: lockedDistRounded,
      npcCount: this.npcs.length,
      npcChatSpeaker,
      npcChatText,
      farmHarvestCount: this.farmState.harvestCount,
      nearQuestGiver,
      questPanelOpen: this.questPanelOpen,
      questHasReady: hasQuestStatus(this.questState, 'READY_TO_TURN_IN'),
      questHasAvailable: hasQuestStatus(this.questState, 'AVAILABLE'),
      quests: buildQuestViewList(this.questState),
      nearRecruiter,
      recruiterModalOpen: this.recruiterModalOpen,
      recruiterName: recNpc ? recNpc.name : 'Oficial Marco',
      isPaused: this.paused,
      profile: this.playerProfile,
    });
  }

  private tick = (): void => {
    if (this.disposed) return;

    const now = performance.now();
    if (this.paused || this.recruiterModalOpen) {
      this.lastTimeMs = now;
      this.renderer.render(this.scene, this.camera);
      this.scheduleNextFrame();
      return;
    }
    const dt = Math.min(Math.max((now - this.lastTimeMs) / 1000, 0.001), 0.05);
    this.lastTimeMs = now;

    const { mx, my } = this.getAxes();
    const keySprint =
      this.heldKeys.has('ShiftLeft') || this.heldKeys.has('ShiftRight');
    const keyCrouch =
      this.heldKeys.has('KeyC') ||
      this.heldKeys.has('ControlLeft') ||
      this.heldKeys.has('ControlRight');

    this.input.moveX = mx;
    this.input.moveY = my;
    this.input.sprint = keySprint || this.virtualSprint;
    this.input.jumpHeld = this.heldKeys.has('Space') || this.virtualJumpHeld;
    this.input.jumpJustPressed = this.queuedJump;
    this.input.crouchHeld = keyCrouch || this.virtualCrouch;
    this.input.crouchJustPressed = this.queuedCrouch;
    this.input.cameraYaw = this.camYaw;
    this.queuedJump = false;
    this.queuedCrouch = false;

    stepGymCharacter(this.sim, this.input, dt);

    if (this.sim.jumpEvent) {
      this.audio.playJump();
    }
    if (this.sim.landEvent > 0) {
      this.audio.playLand(this.sim.landEvent);
      const heavy = this.sim.fallDeathEvent
        ? 0.42
        : this.sim.staggerTimer > 0
          ? 0.34
          : this.sim.hardLandTimer > 0
            ? 0.26
            : 0.2;
      this.landCamDip = -Math.min(0.45, this.sim.landEvent * heavy);
      const shakeBoost = this.sim.fallDeathEvent ? 0.52 : this.sim.staggerTimer > 0 ? 0.42 : 0.16;
      this.shakeTrauma = Math.min(0.65, this.shakeTrauma + this.sim.landEvent * shakeBoost);
    }
    if (this.sim.fallDeathEvent || this.sim.fallDamageEvent > 0) {
      this.fallStats.lastFallDistance = Math.round(this.sim.lastFallDistance * 100) / 100;
      this.fallStats.maxFallDistance = Math.max(
        this.fallStats.maxFallDistance,
        this.fallStats.lastFallDistance
      );
      this.fallStats.lastFallDamage = this.sim.lastFallDamage;
      if (this.sim.fallDeathEvent) {
        this.fallStats.deaths += 1;
        this.clearInputs();
      }
      saveFallStats(this.fallStats);
      this.emitHud(true);
    }
    if (this.sim.teleportEvent) {
      this.audio.playUiClick();
      this.hasSampledFeetWorld = false;
      this.stairHipClampOffset = 0;
      this.teleportCameraSnap = true;
      this.landCamDip = 0;
      const qRes = recordQuestEvent(this.questState, 'USE_TELEPORTER', 1);
      if (qRes.changed) saveQuestState(this.questState);
      this.emitHud(true);
    }
    if (this.sim.punchHitEvent) {
      const isKick = this.sim.attackMode === 'KICK';
      const isSpinKick =
        isKick && (this.sim.kickMove === 'KICK_SPIN_R' || this.sim.kickMove === 'KICK_SPIN_L');
      const power = isSpinKick ? 1.55 : isKick ? 1.25 : 1.0;

      const hitCheck = computeDummyHitCheck(this.sim, this.dummy);
      if (hitCheck.hit) {
        triggerDummyHit(this.dummy, this.sim.x, this.sim.z, power);
        this.audio.playPunchHit();
        this.shakeTrauma = Math.min(0.36, this.shakeTrauma + 0.18 * power);
        const qRes = recordQuestEvent(this.questState, 'HIT_DUMMY', 1);
        if (qRes.changed) saveQuestState(this.questState);
      }

      // Check real punch/kick reach prioritizing AUTO_LOCK target first
      this.syncNpcPlayerSnapshot();
      const orderedNpcs = this.autoLockedNpcId
        ? [...this.npcs].sort((a, b) =>
            a.id === this.autoLockedNpcId ? -1 : b.id === this.autoLockedNpcId ? 1 : 0
          )
        : this.npcs;
      for (let i = 0; i < orderedNpcs.length; i++) {
        const candidate = orderedNpcs[i];
        const isLockedTarget = candidate.id === this.autoLockedNpcId;
        const npcHit = computePlayerNpcHitCheck(
          this.npcPlayerSnap,
          candidate,
          isLockedTarget
        );
        if (npcHit.hit) {
          const dmg = isSpinKick ? 34 : isKick ? 24 : 18;
          const result = applyNpcHit(
            candidate,
            dmg,
            this.sim.x,
            this.sim.z,
            this.npcTime,
            undefined,
            isKick ? 'KICK' : 'PUNCH',
            this.benchSlots
          );
          if (result.applied) {
            this.audio.playPunchHit();
            this.shakeTrauma = Math.min(0.4, this.shakeTrauma + 0.19 * power);
            if (!candidate.questProtected) {
              const severity = candidate.aiState === 'KNOCKED_OUT' ? 'KILL' : 'HIT';
              broadcastNpcWitnessEvent(
                this.npcs,
                {
                  type: severity === 'KILL' ? 'WITNESS_KILL' : 'WITNESS_ASSAULT',
                  perpetrator: 'PLAYER',
                  victimId: candidate.id,
                  victimName: candidate.name,
                  position: { x: candidate.x, z: candidate.z },
                  severity,
                  timestamp: this.npcTime,
                },
                this.benchSlots
              );
            }
            if (candidate.aiState === 'KNOCKED_OUT') {
              const qRes = recordQuestEvent(this.questState, 'DEFEAT_NPC', 1);
              if (qRes.changed) saveQuestState(this.questState);
              if (this.autoLockedNpcId === candidate.id) {
                this.autoLockedNpcId = null;
                this.autoLockTimer = 0;
              }
            } else if (!candidate.questProtected) {
              // AUTO_LOCK by hit: lock onto struck NPC and refresh 5s timer
              this.autoLockedNpcId = candidate.id;
              this.autoLockTimer = NPC_CONFIG.autoLockDurationSec;
            }
            saveNpcsState(this.npcs);
            this.emitHud(true);
            break;
          }
        }
      }
    }

    // Step passive farm growth & all offline local-AI NPCs, roles, bench routines & grounding clamps
    this.npcTime += dt;
    stepFarmState(this.farmState, dt);
    this.farmVisualTimer += dt;
    this.farmSaveTimer += dt;
    if (this.farmVisualTimer >= 0.25) {
      this.farmVisualTimer = 0;
      this.updateFarmVisuals();
    }
    if (this.farmSaveTimer >= 5.0) {
      this.farmSaveTimer = 0;
      saveFarmState(this.farmState);
    }
    this.syncNpcPlayerSnapshot();
    let anyNpcChanged = false;
    for (let i = 0; i < this.npcs.length; i++) {
      const npc = this.npcs[i];
      const rig = this.npcRigs[i];
      const pose = this.npcPoses[i];
      const targetPose = this.npcTargetPoses[i];
      const npcStep = stepNpcBrain(
        npc,
        this.npcPlayerSnap,
        this.npcObstacles,
        dt,
        this.npcTime,
        undefined,
        this.benchSlots,
        this.npcs,
        this.farmState
      );
      if (npcStep.attackHitEvent) {
        const hitRes = applyPlayerCombatDamage(this.sim, npcStep.attackHitEvent.damage);
        if (hitRes.damage > 0) {
          this.audio.playPunchHit();
          const boost = npcStep.attackHitEvent.type === 'KICK' ? 0.34 : 0.24;
          this.shakeTrauma = Math.min(0.6, this.shakeTrauma + boost);
          if (hitRes.killed) {
            this.fallStats.deaths += 1;
            saveFallStats(this.fallStats);
            this.clearInputs();
          }
          this.emitHud(true);
        }
      }
      if (npcStep.bagHitEvent) {
        triggerDummyHit(
          this.dummy,
          npcStep.bagHitEvent.x,
          npcStep.bagHitEvent.z,
          npcStep.bagHitEvent.power
        );
        this.audio.playPunchHit();
      }
      if (npcStep.stateChanged) anyNpcChanged = true;

      evaluateNpcPose(npc, targetPose);
      dampGymPose(
        pose,
        targetPose,
        dt,
        false,
        false,
        null,
        npc.aiState === 'KNOCKED_OUT',
        false,
        false,
        false,
        npc.aiState === 'KNOCKED_OUT'
      );
      applyUeMannequinPose(rig, pose);
      rig.root.position.set(npc.x, npc.y, npc.z);
      rig.root.rotation.y = npc.yaw;
      this.clampNpcRigToGround(npc, rig, i, dt, false);
    }
    if (anyNpcChanged) {
      saveNpcsState(this.npcs);
      this.updateFarmVisuals();
    }

    // Update AUTO_LOCK by camera look vector with hysteresis (auto-releases on KO/range/expiry)
    if (this.sim.dead) {
      this.autoLockedNpcId = null;
      this.autoLockTimer = 0;
    } else {
      const lookX = -Math.sin(this.camYaw);
      const lookZ = -Math.cos(this.camYaw);
      const lockRes = selectAutoLockByGaze(
        this.npcs,
        this.sim.x,
        this.sim.z,
        lookX,
        lookZ,
        this.autoLockedNpcId,
        this.autoLockTimer,
        dt,
        NPC_CONFIG.lockOnRange
      );
      this.autoLockedNpcId = lockRes.lockedId;
      this.autoLockTimer = lockRes.timer;
    }

    const lockedTarget = this.getLockedNpc();
    if (lockedTarget) {
      this.lockRingGroup.visible = true;
      this.lockRingGroup.position.set(lockedTarget.x, lockedTarget.y, lockedTarget.z);
      const pulse = 1 + Math.sin(this.npcTime * 6.5) * 0.06;
      this.lockRingMesh.scale.set(pulse, 1, pulse);
      const isSeated =
        lockedTarget.aiState === 'SITTING' || lockedTarget.aiState === 'SIT_DOWN';
      this.lockChevronMesh.position.y =
        (isSeated ? 1.78 : 2.18) + Math.sin(this.npcTime * 5.0) * 0.07;
      this.lockChevronMesh.rotation.y = this.npcTime * 2.4;
    } else {
      this.autoLockedNpcId = null;
      this.autoLockTimer = 0;
      this.lockRingGroup.visible = false;
    }

    // Update spring-damped test dummy
    stepDummy(this.dummy, dt);
    this.dummyPivot.rotation.set(
      this.dummy.dirZ * this.dummy.angle,
      0,
      -this.dummy.dirX * this.dummy.angle
    );
    if (this.dummy.flashTimer > 0) {
      this.dummyBodyMat.emissive.setHex(0xffedd5);
      this.dummyBodyMat.emissiveIntensity = (this.dummy.flashTimer / 0.16) * 1.1;
    } else {
      this.dummyBodyMat.emissive.setHex(0x000000);
      this.dummyBodyMat.emissiveIntensity = 0;
    }

    // Use matrix-world foot XZ only at low speed / IDLE (avoids 1-frame stale lag during SPRINT!)
    const useSampledFeetWorld =
      this.sim.grounded &&
      this.sim.horizontalSpeed < 0.35 &&
      !this.sim.ladderActive &&
      !this.sim.ladderCresting &&
      !this.sim.ledgeActive &&
      !this.sim.ledgeClimbing &&
      this.sim.jumpPhase === 'none';
    if (useSampledFeetWorld) {
      const prevRenderRootY = this.sim.grounded ? this.sim.stairVisualY : this.sim.y;
      this.rig.root.position.set(this.sim.x, prevRenderRootY, this.sim.z);
      this.rig.root.rotation.y = this.sim.yaw;
      this.rig.root.updateMatrixWorld(true);
      this.rig.leftFoot.getWorldPosition(this._footLWorld);
      this.rig.rightFoot.getWorldPosition(this._footRWorld);
      this.sampledFeetWorld.lx = this._footLWorld.x;
      this.sampledFeetWorld.lz = this._footLWorld.z;
      this.sampledFeetWorld.rx = this._footRWorld.x;
      this.sampledFeetWorld.rz = this._footRWorld.z;
      this.hasSampledFeetWorld = true;
    } else {
      this.hasSampledFeetWorld = false;
    }

    // Evaluate exclusive-channel pose, apply independent per-foot stair IK, then crisp stair-aware damping
    evaluateGymPose(this.sim, this.targetPose);
    applyPerFootStepIK(
      this.sim,
      this.targetPose,
      dt,
      undefined,
      this.hasSampledFeetWorld ? this.sampledFeetWorld : undefined
    );
    const onStairs = this.sim.leftStepIndex > 0 || this.sim.rightStepIndex > 0;
    const isCrouchStrafe =
      this.sim.state === 'CROUCH_WALK' &&
      (this.sim.crouchDirLabel === 'CROUCH_STRAFE_L' ||
        this.sim.crouchDirLabel === 'CROUCH_STRAFE_R');
    dampGymPose(
      this.pose,
      this.targetPose,
      dt,
      this.sim.attackPhase !== 'NONE' && this.sim.punchTimer > 0,
      this.sim.punchCombo === 0,
      null,
      this.sim.ledgeClimbing ||
        this.sim.ledgeActive ||
        this.sim.ladderCresting ||
        ((this.sim.jumpPhase === 'takeoff' ||
          this.sim.jumpPhase === 'airborne' ||
          this.sim.jumpPhase === 'land') &&
          (this.sim.jumpVariant === 'JUMP_IDLE' || this.sim.jumpLandingVariant === 'JUMP_IDLE')),
      onStairs,
      this.sim.state === 'SLIDE' || this.sim.slideTimer > 0,
      isCrouchStrafe,
      this.sim.dead ||
        this.sim.state === 'FALL_DEATH' ||
        this.sim.state === 'DEAD' ||
        this.sim.state === 'LAND_HEAVY_DAMAGE' ||
        this.sim.state === 'LAND_ABSORB' ||
        this.teleportCameraSnap
    );
    const renderRootY = this.sim.grounded ? this.sim.stairVisualY : this.sim.y;
    applyUeMannequinPose(this.rig, this.pose);
    this.rig.root.position.set(this.sim.x, renderRootY, this.sim.z);
    this.rig.root.rotation.y = this.sim.yaw;
    this.clampRigFeetToStairs(dt);

    // Optional console-only debug log: window.__DEBUG_POSE__ = true
    if ((window as unknown as { __DEBUG_POSE__?: boolean }).__DEBUG_POSE__) {
      const deg = (r: number) => ((r * 180) / Math.PI).toFixed(1);
      console.debug(
        `[gym] state=${this.sim.state} jump=${this.sim.jumpPhase}/${this.sim.airSubPhase} atk=${this.sim.attackPhase} rShX=${deg(this.pose.rightShoulderX)}° rElX=${deg(this.pose.rightElbowX)}° lElX=${deg(this.pose.leftElbowX)}°`
      );
    }

    // Smooth third-person orbital camera + damped sprint FOV/distance impulse
    const jogRef = GYM_PHYSICS.jogSpeed / GYM_PHYSICS.sprintSpeed;
    const sprintTarget = this.sim.grounded
      ? smoothStep01((this.sim.speedNorm - (jogRef + 0.04)) / (1 - (jogRef + 0.08)))
      : 0;
    this.sprintCamT = damp(this.sprintCamT, sprintTarget, 7.5, dt);
    const nextFov = damp(this.camFov, 52 + this.sprintCamT * 7.5, 7.5, dt);
    if (Math.abs(nextFov - this.camFov) > 0.01) {
      this.camFov = nextFov;
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }

    this.camYaw = damp(this.camYaw, this.targetCamYaw, 18, dt);
    this.camPitch = damp(this.camPitch, this.targetCamPitch, 18, dt);
    this.camDist = damp(this.camDist, this.targetCamDist + this.sprintCamT * 0.68, 10, dt);
    this.landCamDip = damp(this.landCamDip, 0, 12, dt);

    const cosP = Math.cos(this.camPitch);
    const lookOffsetY = this.sim.dead ? 0.35 : 1.15;
    _camTarget.set(this.sim.x, renderRootY + lookOffsetY + this.landCamDip, this.sim.z);
    _camDesired.set(
      _camTarget.x + Math.sin(this.camYaw) * cosP * this.camDist,
      Math.max(0.75, _camTarget.y + Math.sin(this.camPitch) * this.camDist),
      _camTarget.z + Math.cos(this.camYaw) * cosP * this.camDist
    );
    if (this.teleportCameraSnap) {
      this.camCurrentPos.copy(_camDesired);
      this.camCurrentLook.copy(_camTarget);
      this.teleportCameraSnap = false;
    } else {
      this.camCurrentPos.lerp(_camDesired, 1 - Math.exp(-16 * dt));
      this.camCurrentLook.lerp(_camTarget, 1 - Math.exp(-16 * dt));
    }

    // Subtle pulsing animation on floor teleporter portals (zero GC)
    const tSec = this.lastTimeMs * 0.0035;
    for (let i = 0; i < this.teleporterVisuals.length; i++) {
      const tv = this.teleporterVisuals[i];
      const pulse = 0.5 + 0.5 * Math.sin(tSec + tv.phase);
      tv.ring.position.y = 0.028 + pulse * 0.022;
      (tv.disc.material as THREE.MeshBasicMaterial).opacity = 0.24 + pulse * 0.2;
      (tv.beacon.material as THREE.MeshBasicMaterial).opacity = 0.09 + pulse * 0.1;
    }

    // Subtle bobbing diegetic marker over Elena (QUEST_GIVER)
    const qgNpc = this.npcs.find((n) => n.role === 'QUEST_GIVER');
    if (qgNpc && this.questMarkerMesh) {
      const showMarker =
        hasQuestStatus(this.questState, 'READY_TO_TURN_IN') ||
        hasQuestStatus(this.questState, 'AVAILABLE');
      this.questMarkerMesh.visible = showMarker;
      if (showMarker) {
        this.questMarkerMesh.position.set(
          qgNpc.x,
          qgNpc.y + 2.22 + Math.sin(tSec * 1.4) * 0.08,
          qgNpc.z
        );
        this.questMarkerMesh.rotation.y = tSec * 0.9;
        const mat = this.questMarkerMesh.material as THREE.MeshBasicMaterial;
        mat.color.setHex(
          hasQuestStatus(this.questState, 'READY_TO_TURN_IN') ? 0x34d399 : 0xfbbf24
        );
      }
    }
    if (this.questRingMesh) {
      const pulse = 0.5 + 0.5 * Math.sin(tSec * 0.9);
      (this.questRingMesh.material as THREE.MeshBasicMaterial).opacity = 0.42 + pulse * 0.25;
    }

    // Subtle floating naval indicator over MARINE_RECRUITER ONLY while player is CIVILIAN and not in trial
    const recNpc = this.npcs.find((n) => n.role === 'MARINE_RECRUITER');
    if (recNpc && this.recruiterMarkerMesh) {
      const showRecruiterMarker =
        this.playerProfile.faction === 'CIVILIAN' &&
        this.playerProfile.recruitmentStatus !== 'IN_TRIAL';
      this.recruiterMarkerMesh.visible = showRecruiterMarker;
      if (showRecruiterMarker) {
        this.recruiterMarkerMesh.position.set(
          recNpc.x,
          recNpc.y + 2.28 + Math.sin(tSec * 1.35 + 1.1) * 0.08,
          recNpc.z
        );
        this.recruiterMarkerMesh.rotation.y = -tSec * 0.85;
      }
    }
    if (this.recruiterRingMesh) {
      const pulse = 0.5 + 0.5 * Math.sin(tSec * 0.85 + 1.1);
      (this.recruiterRingMesh.material as THREE.MeshBasicMaterial).opacity =
        0.38 + pulse * 0.24;
    }

    if (this.shakeTrauma > 0.002) {
      const s = this.shakeTrauma * this.shakeTrauma * 0.14;
      this.camera.position.set(
        this.camCurrentPos.x + (Math.random() * 2 - 1) * s,
        this.camCurrentPos.y + (Math.random() * 2 - 1) * s,
        this.camCurrentPos.z
      );
      this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.0);
    } else {
      this.camera.position.copy(this.camCurrentPos);
    }
    this.camera.lookAt(this.camCurrentLook);

    this.updateKeyLightShadow(this.sim.x, renderRootY + 0.5, this.sim.z);
    this.emitHud(false);
    this.renderer.render(this.scene, this.camera);
    this.scheduleNextFrame();
  };

  /** Keeps the directional shadow frustum tightly centered on the mannequin with texel-snapped coordinates. */
  private updateKeyLightShadow(targetX: number, targetY: number, targetZ: number): void {
    const texel = this.shadowTexelSize;
    const sx = Math.round(targetX / texel) * texel;
    const sy = Math.round(targetY / texel) * texel;
    const sz = Math.round(targetZ / texel) * texel;
    this.keyLight.target.position.set(sx, sy, sz);
    this.keyLight.position.set(
      sx + this.keyLightOffset.x,
      sy + this.keyLightOffset.y,
      sz + this.keyLightOffset.z
    );
    this.keyLight.target.updateMatrixWorld();
    this.keyLight.updateMatrixWorld();
  }

  /**
   * FINAL post-animation grounding pass (runs after updateMatrixWorld(true), right before rendering):
   * - Measures exact world-space sole min Y via Box3().setFromObject(leftFoot / rightFoot)
   *   (naturally captures full ankle-pivot -> sole offset FOOT_SOLE_HEIGHT = 0.060m under ALL rotations).
   * - Queries the unified walkableSurfaces array via getSurfaceHeightAt(x, z, sim.y) for obstacles
   *   (hurdle_low, block_knee, block_mid, wall_ledge, platform) and floor.
   * - Keeps strictly decoupled leftSupport / rightSupport planes on stairs (never drags trailFoot upward).
   * - NEVER mutates leftFoot/rightFoot local position.y; compensates via hips.position.y (or thigh/calf IK)
   *   and calls root.updateMatrixWorld(true) immediately before rendering.
   */
  private clampRigFeetToStairs(dt: number): void {
    this.rig.root.updateMatrixWorld(true);
    if (
      !this.sim.grounded ||
      this.sim.ladderActive ||
      this.sim.ladderCresting ||
      this.sim.ledgeActive ||
      this.sim.ledgeClimbing ||
      this.sim.jumpPhase !== 'none'
    ) {
      // Immediately release any residual stair hip clamp when falling off an edge, jumping, or climbing
      this.stairHipClampOffset = 0;
      return;
    }

    // === DEAD / FALL_DEATH full-body prone ground clamp against walkableSurfaces ===
    if (this.sim.dead || this.sim.state === 'FALL_DEATH' || this.sim.state === 'DEAD') {
      this.stairHipClampOffset = 0;
      this._bodyBox.setFromObject(this.rig.hips);
      this._bodyBox.getCenter(this._bodyCenter);
      const bodySurf = getSurfaceHeightAt(
        this._bodyCenter.x,
        this._bodyCenter.z,
        this.sim.y,
        0.04,
        0.48,
        true
      );
      const supportTopY =
        bodySurf.id === 'floor' && this.sim.groundY > 0.05 ? this.sim.groundY : bodySurf.topY;
      const targetMinY = supportTopY + STAIR_FLOOR_SOLE_OFFSET;
      const deltaY = targetMinY - this._bodyBox.min.y;
      if (Math.abs(deltaY) > 0.002) {
        // Clamp immediately so prone torso/head/arms/feet never sink into floor, step, or block top
        if (deltaY > 0 || this._bodyBox.min.y > targetMinY + 0.06) {
          const safeDelta = deltaY > 0 ? Math.min(0.6, deltaY) : Math.max(-0.25, deltaY);
          this.rig.hips.position.y += safeDelta;
          this.rig.root.updateMatrixWorld(true);
        }
      }
      return;
    }

    const isIdleStop =
      this.sim.state === 'IDLE' &&
      this.sim.horizontalSpeed <= 0.12 &&
      this.sim.landTimer <= 0 &&
      this.sim.attackPhase === 'NONE';

    // Exact ankle-pivot -> sole-bottom distance (0.060m matching ueMannequin.ts)
    void FOOT_SOLE_HEIGHT;

    // Exact world-space bounding boxes of the full ankle -> heel -> toe foot hierarchies
    this._footBoxL.setFromObject(this.rig.leftFoot);
    this._footBoxR.setFromObject(this.rig.rightFoot);
    const leftSoleMinY = this._footBoxL.min.y;
    const rightSoleMinY = this._footBoxR.min.y;
    this._footBoxL.getCenter(this._boxCenterL);
    this._footBoxR.getCenter(this._boxCenterR);

    // Query unified walkableSurfaces at each foot's exact world (x, z) after updateMatrixWorld(true)
    const lSurf = getSurfaceHeightAt(
      this._boxCenterL.x,
      this._boxCenterL.z,
      this.sim.y,
      0.04,
      0.48,
      true
    );
    const rSurf = getSurfaceHeightAt(
      this._boxCenterR.x,
      this._boxCenterR.z,
      this.sim.y,
      0.04,
      0.48,
      true
    );

    const lSup = this.sim.leftSupport;
    const rSup = this.sim.rightSupport;
    const onStairs = lSup.stepIndex > 0 || rSup.stepIndex > 0;

    // === NON-STAIR SURFACES: hurdle_low, block_knee, block_mid, wall_ledge, platform, floor ===
    if (!onStairs) {
      // Guard against toe overhanging slightly off an obstacle rim while player.y stands on top
      const lTopY =
        lSurf.id === 'floor' && this.sim.groundY > 0.05 ? this.sim.groundY : lSurf.topY;
      const rTopY =
        rSurf.id === 'floor' && this.sim.groundY > 0.05 ? this.sim.groundY : rSurf.topY;

      const useCrouchPad =
        this.sim.crouching ||
        this.sim.crouchExitTimer > 0 ||
        this.sim.state === 'SLIDE' ||
        this.sim.state === 'SLIDE_EXIT' ||
        this.sim.state === 'LAND_ABSORB' ||
        this.sim.state === 'LAND_HEAVY_DAMAGE';
      const lPad = lTopY > 0 || useCrouchPad ? STAIR_FLOOR_SOLE_OFFSET : 0;
      const rPad = rTopY > 0 || useCrouchPad ? STAIR_FLOOR_SOLE_OFFSET : 0;
      const lPen = Math.max(0, lTopY + lPad - leftSoleMinY);
      const rPen = Math.max(0, rTopY + rPad - rightSoleMinY);
      const maxPen = Math.max(lPen, rPen);

      if (maxPen <= 0.0005 && this.sim.groundY <= 0.01) {
        this.stairHipClampOffset = 0;
        return;
      }

      const maxLift =
        this.sim.state === 'SLIDE' ||
        this.sim.state === 'SLIDE_EXIT' ||
        this.sim.state === 'LAND_ABSORB' ||
        this.sim.state === 'LAND_HEAVY_DAMAGE'
          ? 0.5
          : 0.28;
      const targetHipLift = Math.min(maxLift, maxPen);
      this.stairHipClampOffset = damp(this.stairHipClampOffset, targetHipLift, 20, dt);
      // Immediate same-frame lift on hips.position.y guarantees ZERO pixels sink into obstacle top slabs
      const effectiveLift = Math.max(this.stairHipClampOffset, maxPen);
      if (effectiveLift > 0.0005) {
        this.rig.hips.position.y = 0.94 + this.pose.hipsY + effectiveLift;
        this.rig.root.updateMatrixWorld(true);
      }
      return;
    }

    // === STAIRS (strictly decoupled per-foot StepAnchor + walkableSurfaces check in world XZ) ===
    // In IDLE (both level 1/1..6/6 and split 2/1, 3/2, 0/1) sit FLUSH (+0.004m) with zero float!
    const stairPad = isIdleStop ? STAIR_FLOOR_SOLE_OFFSET : STAIR_SOLE_OFFSET;

    const measureStairPenetration = (
      soleMinY: number,
      support: {
        stepIndex: number;
        stepY: number;
        anchorStepIndex: number;
        anchorY: number;
        lockedUntilRelease: boolean;
      },
      surf: { topY: number; isStair: boolean; stepIndex: number }
    ): number => {
      const aIdx = support.anchorStepIndex;
      const aY = support.anchorY;
      // Out-of-bounds in XZ relative to anchor step: fall back to actual walkable surface underneath (gravity, no air-float!)
      const footOverAnchor = aIdx > 0 ? surf.isStair && surf.stepIndex === aIdx : !surf.isStair;
      const isIdleSplit = isIdleStop && lSup.anchorStepIndex !== rSup.anchorStepIndex;
      const refTopY = isIdleSplit
        ? aIdx > 0
          ? aY
          : !surf.isStair
            ? surf.topY
            : 0
        : !footOverAnchor && isIdleStop
          ? surf.topY
          : support.lockedUntilRelease
            ? footOverAnchor
              ? aY
              : surf.topY
            : Math.max(
                aIdx > 0 && footOverAnchor ? aY : 0,
                surf.isStair && surf.stepIndex <= Math.max(1, aIdx + 1) ? surf.topY : 0
              );
      if (refTopY <= 0) return 0;
      const minAllowedY = refTopY + stairPad;
      return Math.max(0, minAllowedY - soleMinY);
    };

    const liftLegImmediate = (
      hipObj: THREE.Group,
      kneeObj: THREE.Group,
      footObj: THREE.Group,
      pen: number
    ): void => {
      const hipsPitch = this.rig.hips.rotation.x;
      const a1 = hipsPitch + hipObj.rotation.x;
      const a2 = a1 + kneeObj.rotation.x;
      const reachZ = -(0.44 * Math.sin(a1) + 0.42 * Math.sin(a2));
      const ankleRelY = -0.44 * Math.cos(a1) - 0.42 * Math.cos(a2);
      const targetY = ankleRelY + pen + 0.002;
      const worldFoot = Math.max(-0.2, Math.min(0.2, a2 + footObj.rotation.x)) * 0.5;
      const ik = solveTwoBoneLegIK(reachZ, targetY, worldFoot);
      hipObj.rotation.x = ik.hipX - hipsPitch;
      kneeObj.rotation.x = ik.kneeX;
      footObj.rotation.x = ik.footX;
    };

    // === SURGICAL IDLE POST-PASS ===
    // - Level steps (1/1..6/6): flush hips lift only if needed (zero knee flexion, zero float).
    // - Split steps (L !== R): resolve each foot independently via liftLegImmediate so upper foot never floats lower foot!
    if (isIdleStop) {
      const lPenIdle = measureStairPenetration(leftSoleMinY, lSup, lSurf);
      const rPenIdle = measureStairPenetration(rightSoleMinY, rSup, rSurf);
      if (lSup.anchorStepIndex !== rSup.anchorStepIndex) {
        this.stairHipClampOffset = 0;
        let splitAdjusted = false;
        if (lPenIdle > 0.0005) {
          liftLegImmediate(this.rig.leftHip, this.rig.leftKnee, this.rig.leftFoot, lPenIdle);
          splitAdjusted = true;
        }
        if (rPenIdle > 0.0005) {
          liftLegImmediate(this.rig.rightHip, this.rig.rightKnee, this.rig.rightFoot, rPenIdle);
          splitAdjusted = true;
        }
        if (splitAdjusted) {
          this.rig.root.updateMatrixWorld(true);
        }
        return;
      }
      const maxIdlePen = Math.max(lPenIdle, rPenIdle);
      const targetHipLift = Math.min(0.32, Math.max(0, maxIdlePen));
      this.stairHipClampOffset =
        maxIdlePen <= 0.0005 ? 0 : damp(this.stairHipClampOffset, targetHipLift, 18, dt);
      const effectiveLift = Math.max(this.stairHipClampOffset, maxIdlePen);
      if (effectiveLift > 0.0005) {
        this.rig.hips.position.y = 0.94 + this.pose.hipsY + effectiveLift;
        this.rig.root.updateMatrixWorld(true);
      }
      return;
    }

    // Pass 1: elevate each foot strictly relative to its OWN support plane using real Box3 soleMinY + walkableSurfaces
    const lPen = measureStairPenetration(leftSoleMinY, lSup, lSurf);
    const rPen = measureStairPenetration(rightSoleMinY, rSup, rSurf);

    let adjusted = false;
    if (lPen > 0.0005) {
      liftLegImmediate(this.rig.leftHip, this.rig.leftKnee, this.rig.leftFoot, lPen);
      adjusted = true;
    }
    if (rPen > 0.0005) {
      liftLegImmediate(this.rig.rightHip, this.rig.rightKnee, this.rig.rightFoot, rPen);
      adjusted = true;
    }

    // Smoothly compensate hips.y with damp to absorb |leftStepY - rightStepY| cleanly
    let hipLiftTarget = 0;
    if (adjusted) {
      const peakInitialPen = Math.max(lPen, rPen);
      this.rig.root.updateMatrixWorld(true);
      this._footBoxL.setFromObject(this.rig.leftFoot);
      this._footBoxR.setFromObject(this.rig.rightFoot);
      const lRes = measureStairPenetration(this._footBoxL.min.y, lSup, lSurf);
      const rRes = measureStairPenetration(this._footBoxR.min.y, rSup, rSurf);
      const residualPen = Math.max(lRes, rRes);
      const kneeRelief = peakInitialPen > 0.14 ? (peakInitialPen - 0.14) * 0.45 : 0;
      hipLiftTarget = Math.min(0.12, residualPen + kneeRelief);
    }

    const baseHipsY = 0.94 + this.pose.hipsY;
    this.stairHipClampOffset = damp(this.stairHipClampOffset, hipLiftTarget, 16, dt);
    if (this.stairHipClampOffset > 0.0005) {
      this.rig.hips.position.y = baseHipsY + this.stairHipClampOffset;
      this.rig.root.updateMatrixWorld(true);
    } else if (adjusted) {
      this.rig.root.updateMatrixWorld(true);
    }

    // Pass 2 (Zero-Sink Guarantee): re-check Box3 soleMinY against walkableSurfaces at refreshed world (x, z)
    this._footBoxL.setFromObject(this.rig.leftFoot);
    this._footBoxR.setFromObject(this.rig.rightFoot);
    this._footBoxL.getCenter(this._boxCenterL);
    this._footBoxR.getCenter(this._boxCenterR);
    const lSurfFinal = getSurfaceHeightAt(this._boxCenterL.x, this._boxCenterL.z, this.sim.y, 0.04, 0.48, true);
    const rSurfFinal = getSurfaceHeightAt(this._boxCenterR.x, this._boxCenterR.z, this.sim.y, 0.04, 0.48, true);
    let finalAdjusted = false;
    const lFinal = measureStairPenetration(this._footBoxL.min.y, lSup, lSurfFinal);
    if (lFinal > 0.0005) {
      liftLegImmediate(this.rig.leftHip, this.rig.leftKnee, this.rig.leftFoot, lFinal);
      finalAdjusted = true;
    }
    const rFinal = measureStairPenetration(this._footBoxR.min.y, rSup, rSurfFinal);
    if (rFinal > 0.0005) {
      liftLegImmediate(this.rig.rightHip, this.rig.rightKnee, this.rig.rightFoot, rFinal);
      finalAdjusted = true;
    }
    if (finalAdjusted) {
      this.rig.root.updateMatrixWorld(true);
    }

    // Pass 3: Keep CROUCH_IDLE ground-support right hand flush above walkableSurfaces / stepY (zero sink)
    if (
      this.sim.crouching &&
      this.sim.state === 'CROUCH_IDLE' &&
      this.sim.grounded &&
      !this.sim.dead &&
      this.sim.slideTimer <= 0 &&
      this.sim.crouchExitTimer <= 0 &&
      this.sim.horizontalSpeed < 0.12
    ) {
      let handAdjusted = false;
      for (let pass = 0; pass < 3; pass++) {
        this._footBoxR.setFromObject(this.rig.rightHand);
        this._footBoxR.getCenter(this._boxCenterR);
        const hSurf = getSurfaceHeightAt(
          this._boxCenterR.x,
          this._boxCenterR.z,
          this.sim.y,
          0.04,
          0.55,
          true
        );
        const targetMinY = hSurf.topY + CROUCH_HAND_SOLE_PADDING;
        const pen = targetMinY - this._footBoxR.min.y;
        if (pen <= 0.0005) break;
        const lift = Math.min(0.45, pen * 1.9);
        this.rig.rightShoulder.rotation.x -= lift * 0.7;
        this.rig.rightElbow.rotation.x = Math.max(-1.45, this.rig.rightElbow.rotation.x - lift * 0.9);
        this.rig.root.updateMatrixWorld(true);
        handAdjusted = true;
      }
      if (handAdjusted) {
        this.rig.root.updateMatrixWorld(true);
      }
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (status === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private scheduleNextFrame(): void {
    if (this.disposed) return;
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = window.requestAnimationFrame(this.tick);
    }
  }

  private syncNpcPlayerSnapshot(): void {
    this.npcPlayerSnap.x = this.sim.x;
    this.npcPlayerSnap.y = this.sim.y;
    this.npcPlayerSnap.z = this.sim.z;
    this.npcPlayerSnap.yaw = this.sim.yaw;
    this.npcPlayerSnap.vx = this.sim.vx;
    this.npcPlayerSnap.vz = this.sim.vz;
    this.npcPlayerSnap.speed = this.sim.horizontalSpeed;
    this.npcPlayerSnap.crouching = this.sim.crouching;
    this.npcPlayerSnap.dead = this.sim.dead;
    this.npcPlayerSnap.jumping = !this.sim.grounded;
    this.npcPlayerSnap.hitDummyRecent = this.dummy.flashTimer > 0;
    this.npcPlayerSnap.attackMode = this.sim.attackMode;
    this.npcPlayerSnap.punchMove = this.sim.punchMove;
    this.npcPlayerSnap.kickMove = this.sim.kickMove;
  }

  /**
   * Single-pass post-animation grounding clamp for any NPC rig against walkableSurfaces.
   * - SITTING/SIT_DOWN/STAND_UP anchor pelvis cleanly to bench seatHeight and skip floor-sole clamping.
   * - Grounded states run updateMatrixWorld(true) once before measuring soles, using a symmetric deadzone
   *   and damped per-NPC offset to eliminate micro-vibration/jitter.
   */
  private clampNpcRigToGround(
    npc: NpcState,
    rig: UeMannequinRig,
    rigIndex: number,
    dt: number,
    immediate = false
  ): void {
    const isSeated =
      npc.aiState === 'SITTING' ||
      npc.aiState === 'SIT_DOWN' ||
      npc.aiState === 'STAND_UP';
    if (isSeated) {
      const slot = npc.benchSlotId
        ? this.benchSlots.find((s) => s.id === npc.benchSlotId)
        : undefined;
      const seatY = slot ? slot.seatY : GYM_PROPS.bench.seatHeight;
      rig.hips.position.y = computeNpcSeatAnchorY(npc.sitProgress, seatY);
      this.npcHipClampOffsets[rigIndex] = 0;
      rig.root.updateMatrixWorld(true);
      return;
    }

    // Run updateMatrixWorld(true) exactly once before measuring world-space bounds
    rig.root.updateMatrixWorld(true);

    if (npc.aiState === 'KNOCKED_OUT') {
      this.npcHipClampOffsets[rigIndex] = 0;
      this._npcBodyBox.setFromObject(rig.hips);
      this._npcBodyBox.getCenter(this._npcCenter);
      const surf = getSurfaceHeightAt(
        this._npcCenter.x,
        this._npcCenter.z,
        npc.y,
        0.04,
        0.48,
        true
      );
      const targetMinY = surf.topY + STAIR_FLOOR_SOLE_OFFSET;
      const deltaY = targetMinY - this._npcBodyBox.min.y;
      if (Math.abs(deltaY) > NPC_ROUTINE_TIMING.soleClampDeadzoneM) {
        const safeDelta = deltaY > 0 ? Math.min(0.7, deltaY) : Math.max(-0.25, deltaY);
        rig.hips.position.y += safeDelta;
      }
      return;
    }

    this._npcBoxL.setFromObject(rig.leftFoot);
    this._npcBoxR.setFromObject(rig.rightFoot);
    const minSole = Math.min(this._npcBoxL.min.y, this._npcBoxR.min.y);
    const surf = getSurfaceHeightAt(npc.x, npc.z, npc.y, 0.04, 0.45, true);
    const targetMinY = surf.topY + STAIR_FLOOR_SOLE_OFFSET;
    const rawPen = targetMinY - minSole;

    if (npc.jumping || !npc.grounded) {
      this.npcHipClampOffsets[rigIndex] = 0;
      if (rawPen > NPC_ROUTINE_TIMING.soleClampDeadzoneM) {
        rig.hips.position.y += Math.min(0.45, rawPen);
      }
      return;
    }

    const deadzone = NPC_ROUTINE_TIMING.soleClampDeadzoneM;
    let targetOffset = 0;
    if (rawPen > deadzone) {
      targetOffset = Math.min(0.35, rawPen);
    } else if (
      rawPen < -deadzone &&
      npc.aiState !== 'FLEE' &&
      npc.aiState !== 'FIGHT'
    ) {
      targetOffset = Math.max(-0.25, rawPen);
    }

    const prevOffset = this.npcHipClampOffsets[rigIndex] ?? 0;
    let nextOffset: number;
    if (immediate || rawPen > 0.025) {
      // Immediate lift only on spawn/reset or clear deep penetration
      nextOffset = targetOffset;
    } else if (Math.abs(targetOffset - prevOffset) <= deadzone) {
      nextOffset = prevOffset;
    } else {
      nextOffset = damp(prevOffset, targetOffset, 14, dt);
    }
    this.npcHipClampOffsets[rigIndex] = nextOffset;

    if (Math.abs(nextOffset) > 0.0005) {
      rig.hips.position.y += nextOffset;
    }
  }

  public dispose(): void {
    this.disposed = true;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleBlur);
    document.removeEventListener('visibilitychange', this.handleVisibility);
    this.resizeObserver.disconnect();
    this.rig.dispose();
    for (let i = 0; i < this.npcRigs.length; i++) {
      this.npcRigs[i].dispose();
    }
    this.textures.dispose();
    this.disposables.forEach((d) => d.dispose());
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
