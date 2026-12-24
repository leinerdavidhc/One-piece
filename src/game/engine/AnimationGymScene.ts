import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  GYM_PHYSICS,
  GYM_PROPS,
  STAIR_SOLE_OFFSET,
  applyPerFootStepIK,
  computeDummyHitCheck,
  createInitialDummy,
  createInitialGymCharacter,
  createZeroGymPose,
  damp,
  dampGymPose,
  evaluateGymPose,
  queryStairSurfaceAt,
  requestClimbToggle,
  requestGymAttack,
  requestLedgeClimbUp,
  requestLedgeDrop,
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
  type PunchMove,
  type TestDummyState,
} from '../systems/gymKinematics';
import { PrototypeAudio } from '../systems/audio';
import { createGymTextures, type GymTextureSet } from './gymTextures';
import { applyUeMannequinPose, buildUeMannequin, type UeMannequinRig } from './ueMannequin';

export interface GymHudSnapshot {
  state: GymState;
  jumpVariant: JumpVariant;
  punchMove: PunchMove;
  nearLadder: boolean;
  onLadder: boolean;
  ladderExiting: boolean;
  onLedge: boolean;
  sprinting: boolean;
  stanceFoot: 'L' | 'R';
  footSlip: number;
  anchorBlend: number;
  clampHits: number;
  leftDriftX: number;
  rightDriftX: number;
  leftStepIndex: number;
  rightStepIndex: number;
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
  private contactShadow: THREE.Mesh;
  private dummyPivot: THREE.Group;
  private dummyBodyMat: THREE.MeshStandardMaterial;
  private disposables: Array<{ dispose: () => void }> = [];

  private audio = new PrototypeAudio();
  private sim: GymCharacterState = createInitialGymCharacter();
  private dummy: TestDummyState = createInitialDummy();
  private pose: GymPose = createZeroGymPose();
  private targetPose: GymPose = createZeroGymPose();

  private input: GymInput = {
    moveX: 0,
    moveY: 0,
    sprint: false,
    jumpHeld: false,
    jumpJustPressed: false,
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

  // Pre-allocated scratch vectors for zero-GC matrix-world stair sole sampling & clamping
  private _footLWorld = new THREE.Vector3();
  private _footRWorld = new THREE.Vector3();
  private _soleCheckTmp = new THREE.Vector3();
  private sampledFeetWorld = { lx: 0, lz: 0, rx: 0, rz: 0 };
  private hasSampledFeetWorld = false;
  private stairHipClampOffset = 0;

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
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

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

    this.camera = new THREE.PerspectiveCamera(52, w / h, 0.1, 200);
    this.textures = createGymTextures(this.renderer.capabilities.getMaxAnisotropy());

    // === Studio 3-point lighting rig ===
    const hemi = new THREE.HemisphereLight(0xf1f5f9, 0x64748b, 0.88);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff5e4, 2.05);
    keyLight.position.set(12, 20, 14);
    keyLight.castShadow = !this.isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    const sd = 14;
    keyLight.shadow.camera.left = -sd;
    keyLight.shadow.camera.right = sd;
    keyLight.shadow.camera.top = sd;
    keyLight.shadow.camera.bottom = -sd;
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 56;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xbae6fd, 0.65);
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

    // === ARTICULATED UE5 MANNEQUIN ===
    this.rig = buildUeMannequin();
    evaluateGymPose(this.sim, this.pose);
    evaluateGymPose(this.sim, this.targetPose);
    applyUeMannequinPose(this.rig, this.pose);
    this.rig.root.position.set(this.sim.x, this.sim.y, this.sim.z);
    this.rig.root.rotation.y = this.sim.yaw;
    this.scene.add(this.rig.root);

    // Soft grounded contact shadow decal
    const csGeo = new THREE.CircleGeometry(0.58, 20).rotateX(-Math.PI / 2);
    const csMat = new THREE.MeshBasicMaterial({
      map: this.textures.contactShadow,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    });
    this.contactShadow = new THREE.Mesh(csGeo, csMat);
    this.contactShadow.position.set(this.sim.x, 0.015, this.sim.z);
    this.scene.add(this.contactShadow);
    this.disposables.push(csGeo, csMat);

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
    pivot.add(band);

    group.add(pivot);
    this.disposables.push(concreteMat, poleMat, bodyMat, bandMat, baseGeo, poleGeo, bagGeo, bandGeo);
    return { group, pivot, bodyMat };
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
      group.add(rail);
    }

    const rungGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.76, 10).rotateZ(Math.PI / 2);
    const rungCount = Math.floor(l.topY / l.rungSpacing);
    for (let i = 1; i <= rungCount; i++) {
      const rung = new THREE.Mesh(rungGeo, rungMat);
      rung.position.set(l.x, i * l.rungSpacing - 0.05, l.z);
      rung.castShadow = true;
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

      const noseGeo = new THREE.BoxGeometry(w + 0.04, 0.022, 0.045);
      const nose = new THREE.Mesh(noseGeo, noseMat);
      nose.position.set(cx, st.topY - 0.011, st.maxZ - 0.012);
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
    this.sim = createInitialGymCharacter();
    this.dummy = createInitialDummy();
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

  public setVirtualMove(x: number, y: number): void {
    this.virtualMoveX = THREE.MathUtils.clamp(x, -1, 1);
    this.virtualMoveY = THREE.MathUtils.clamp(y, -1, 1);
  }

  public setVirtualSprint(active: boolean): void {
    this.virtualSprint = active;
    this.emitHud(true);
  }

  public triggerJump(pressed: boolean): void {
    if (pressed) {
      this.audio.unlock();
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
    this.audio.unlock();
    requestGymAttack(this.sim, 'PUNCH', this.dummy);
  }

  public triggerClimb(): void {
    this.audio.unlock();
    if (requestClimbToggle(this.sim)) {
      this.audio.playJump();
      this.emitHud(true);
    }
  }

  public triggerLedgeClimbUp(): void {
    this.audio.unlock();
    if (requestLedgeClimbUp(this.sim)) {
      this.audio.playJump();
      this.emitHud(true);
    }
  }

  public triggerLedgeDrop(): void {
    this.audio.unlock();
    if (requestLedgeDrop(this.sim)) {
      this.emitHud(true);
    }
  }

  public orbitCamera(dx: number, dy: number, isTouch = false): void {
    const sens = isTouch ? 0.0085 : 0.0055;
    this.targetCamYaw -= dx * sens;
    this.targetCamPitch = THREE.MathUtils.clamp(
      this.targetCamPitch + dy * sens * 0.85,
      0.08,
      1.15
    );
  }

  public zoomCamera(deltaY: number): void {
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
    if (e.code === 'KeyJ' && !e.repeat) this.triggerPunch();
    if (e.code === 'KeyE' && !e.repeat) this.triggerClimb();
    if (e.code === 'KeyR' && !e.repeat) this.resetPosition();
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
    const key = `${this.sim.state}|${jumpVariant}|${this.sim.punchMove}|${this.sim.nearLadder}|${this.sim.ladderActive}|${this.sim.ladderCresting}|${this.sim.ledgeActive}|${sprinting}|${this.sim.leftStepIndex}|${this.sim.rightStepIndex}`;
    if (!force && key === this.lastHudKey) return;
    this.lastHudKey = key;
    this.onHudUpdate({
      state: this.sim.state,
      jumpVariant,
      punchMove: this.sim.punchMove,
      nearLadder: this.sim.nearLadder,
      onLadder: this.sim.ladderActive,
      ladderExiting: this.sim.ladderCresting,
      onLedge: this.sim.ledgeActive,
      sprinting,
      stanceFoot,
      footSlip: footSlipRounded,
      anchorBlend: anchorBlendRounded,
      clampHits,
      leftDriftX,
      rightDriftX,
      leftStepIndex: this.sim.leftStepIndex,
      rightStepIndex: this.sim.rightStepIndex,
    });
  }

  private tick = (): void => {
    if (this.disposed) return;

    const now = performance.now();
    const dt = Math.min(Math.max((now - this.lastTimeMs) / 1000, 0.001), 0.05);
    this.lastTimeMs = now;

    const { mx, my } = this.getAxes();
    const keySprint =
      this.heldKeys.has('ShiftLeft') || this.heldKeys.has('ShiftRight');

    this.input.moveX = mx;
    this.input.moveY = my;
    this.input.sprint = keySprint || this.virtualSprint;
    this.input.jumpHeld = this.heldKeys.has('Space') || this.virtualJumpHeld;
    this.input.jumpJustPressed = this.queuedJump;
    this.input.cameraYaw = this.camYaw;
    this.queuedJump = false;

    stepGymCharacter(this.sim, this.input, dt);

    if (this.sim.jumpEvent) {
      this.audio.playJump();
    }
    if (this.sim.landEvent > 0) {
      this.audio.playLand(this.sim.landEvent);
      this.landCamDip = -Math.min(0.22, this.sim.landEvent * 0.2);
      this.shakeTrauma = Math.min(0.25, this.shakeTrauma + this.sim.landEvent * 0.14);
    }
    if (this.sim.punchHitEvent) {
      const hitCheck = computeDummyHitCheck(this.sim, this.dummy);
      if (hitCheck.hit) {
        triggerDummyHit(this.dummy, this.sim.x, this.sim.z);
        this.audio.playPunchHit();
        this.shakeTrauma = Math.min(0.32, this.shakeTrauma + 0.18);
      }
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

    // Ensure rig matrices reflect current transform before sampling world feet against stair steps
    const prevRenderRootY = this.sim.grounded ? this.sim.stairVisualY : this.sim.y;
    this.rig.root.position.set(this.sim.x, prevRenderRootY, this.sim.z);
    this.rig.root.rotation.y = this.sim.yaw;
    this.rig.root.updateMatrixWorld(true);
    if (
      this.sim.grounded &&
      !this.sim.ladderActive &&
      !this.sim.ladderCresting &&
      !this.sim.ledgeActive &&
      !this.sim.ledgeClimbing &&
      this.sim.jumpPhase === 'none'
    ) {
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
      onStairs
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

    // Contact shadow grounding (tracks smooth stairVisualY when climbing/descending)
    const groundRef = this.sim.grounded ? this.sim.stairVisualY : this.sim.groundY;
    this.contactShadow.position.set(this.sim.x, groundRef + 0.015, this.sim.z);
    const airH = Math.max(0, this.sim.y - this.sim.groundY);
    const shadowScale = 1 + airH * 0.14;
    this.contactShadow.scale.setScalar(shadowScale);
    (this.contactShadow.material as THREE.MeshBasicMaterial).opacity =
      0.72 * THREE.MathUtils.clamp(1 - airH * 0.24, 0.35, 1);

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
    _camTarget.set(this.sim.x, renderRootY + 1.15 + this.landCamDip, this.sim.z);
    _camDesired.set(
      _camTarget.x + Math.sin(this.camYaw) * cosP * this.camDist,
      Math.max(0.75, _camTarget.y + Math.sin(this.camPitch) * this.camDist),
      _camTarget.z + Math.cos(this.camYaw) * cosP * this.camDist
    );
    this.camCurrentPos.lerp(_camDesired, 1 - Math.exp(-16 * dt));
    this.camCurrentLook.lerp(_camTarget, 1 - Math.exp(-16 * dt));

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

    this.emitHud(false);
    this.renderer.render(this.scene, this.camera);
    this.scheduleNextFrame();
  };

  /**
   * Forces matrix world sync and clamps left/right rendered soles strictly above
   * each hysteresis-stabilized stair step topY + STAIR_SOLE_OFFSET without bouncing hips.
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
      this.stairHipClampOffset = damp(this.stairHipClampOffset, 0, 18, dt);
      return;
    }

    const isIdleStop =
      this.sim.state === 'IDLE' &&
      this.sim.horizontalSpeed <= 0.12 &&
      this.sim.landTimer <= 0 &&
      this.sim.attackPhase === 'NONE';

    const measureFootFloorPenetration = (
      footObj: THREE.Group,
      stableStepIdx: number,
      stableStepY: number
    ): number => {
      if (stableStepIdx <= 0) return 0;
      let maxPen = 0;
      const zPts = isIdleStop ? ([-0.03, 0.05] as const) : ([-0.03, 0.05, 0.12] as const);
      for (let i = 0; i < zPts.length; i++) {
        this._soleCheckTmp.set(0, -0.06, zPts[i]);
        footObj.localToWorld(this._soleCheckTmp);
        const minAllowedY = stableStepY + STAIR_SOLE_OFFSET;
        const pen = minAllowedY - this._soleCheckTmp.y;
        if (pen > maxPen) {
          maxPen = pen;
        }
      }
      return maxPen;
    };

    const liftLeg = (
      isLeft: boolean,
      footObj: THREE.Group,
      hipObj: THREE.Group,
      kneeObj: THREE.Group,
      pen: number
    ): void => {
      const hipXCur = isLeft ? this.pose.leftHipX : this.pose.rightHipX;
      const kneeXCur = isLeft ? this.pose.leftKneeX : this.pose.rightKneeX;
      const footXCur = isLeft ? this.pose.leftFootX : this.pose.rightFootX;
      const a1 = this.pose.hipsPitch + hipXCur;
      const a2 = a1 + kneeXCur;
      const reachZ = -(0.44 * Math.sin(a1) + 0.42 * Math.sin(a2));
      const ankleRelY = -0.44 * Math.cos(a1) - 0.42 * Math.cos(a2);
      const targetY = ankleRelY + pen + 0.002;
      const worldFoot = Math.max(-0.2, Math.min(0.2, a2 + footXCur)) * 0.55;
      const ik = solveTwoBoneLegIK(reachZ, targetY, worldFoot);
      hipObj.rotation.x = ik.hipX - this.pose.hipsPitch;
      kneeObj.rotation.x = ik.kneeX;
      footObj.rotation.x = ik.footX;
    };

    let adjusted = false;
    const lPen = measureFootFloorPenetration(
      this.rig.leftFoot,
      this.sim.leftStepIndex,
      this.sim.leftFootStepY
    );
    if (lPen > 0.001) {
      liftLeg(true, this.rig.leftFoot, this.rig.leftHip, this.rig.leftKnee, lPen);
      adjusted = true;
    }
    const rPen = measureFootFloorPenetration(
      this.rig.rightFoot,
      this.sim.rightStepIndex,
      this.sim.rightFootStepY
    );
    if (rPen > 0.001) {
      liftLeg(false, this.rig.rightFoot, this.rig.rightHip, this.rig.rightKnee, rPen);
      adjusted = true;
    }

    let residualTarget = 0;
    if (adjusted) {
      this.rig.root.updateMatrixWorld(true);
      const lRes = measureFootFloorPenetration(
        this.rig.leftFoot,
        this.sim.leftStepIndex,
        this.sim.leftFootStepY
      );
      const rRes = measureFootFloorPenetration(
        this.rig.rightFoot,
        this.sim.rightStepIndex,
        this.sim.rightFootStepY
      );
      residualTarget = Math.min(0.08, Math.max(lRes, rRes));
    }

    // Smoothly damp any tiny residual hip lift (zero 1-frame vertical pop!)
    this.stairHipClampOffset = damp(this.stairHipClampOffset, residualTarget, 16, dt);
    if (this.stairHipClampOffset > 0.0005) {
      this.rig.hips.position.y += this.stairHipClampOffset;
      this.rig.root.updateMatrixWorld(true);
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
    this.textures.dispose();
    this.disposables.forEach((d) => d.dispose());
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
