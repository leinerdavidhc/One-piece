import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Anchor, ArrowLeft, Pause, Play, X } from 'lucide-react';
import {
  getIslandsForSea,
  getSeaById,
  type SeaId,
  type SeaIsland,
} from '../../game/data/worldMap';
import { createSeaSurfaceTexture } from './worldTextures';

interface SeaViewProps {
  seaId: SeaId;
  isPaused: boolean;
  onPauseToggle: () => void;
  onBackToGlobe: () => void;
}

const _projVec = new THREE.Vector3();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

/**
 * Builds a stylized composite 3D island (Isla 1 — Base de la Marina) with 12+ parts:
 * sandy shore, foam ring, layered cliffs, grassy plateau, whitewashed fortress base,
 * navy roof & watchtower, flagpole with animated pennant, wooden pier + bollards, and palms.
 */
function buildMarineBaseIsland(disposables: Array<{ dispose: () => void }>): {
  group: THREE.Group;
  pennant: THREE.Mesh;
  foamRing: THREE.Mesh;
} {
  const group = new THREE.Group();
  group.name = 'island_1_marine_base';

  const makeMat = (
    color: number,
    roughness: number,
    metalness = 0.04,
    extra?: Partial<THREE.MeshStandardMaterialParameters>
  ) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
    disposables.push(m);
    return m;
  };
  const track = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };

  const sandMat = makeMat(0xe7cfa0, 0.92);
  const grassMat = makeMat(0x5da054, 0.85);
  const cliffMat = makeMat(0x7c828c, 0.9);
  const wallMat = makeMat(0xf1f5f9, 0.68);
  const navyMat = makeMat(0x16325c, 0.56, 0.14);
  const roofMat = makeMat(0x1e3a5f, 0.6, 0.12);
  const woodMat = makeMat(0x8c5a34, 0.86);
  const goldMat = makeMat(0xfbbf24, 0.32, 0.72);
  const trunkMat = makeMat(0x7c5333, 0.9);
  const leafMat = makeMat(0x3f8a42, 0.78);

  // Subtle translucent surf foam collar around beach
  const foamGeo = track(new THREE.RingGeometry(4.55, 5.15, 40));
  foamGeo.rotateX(-Math.PI / 2);
  const foamMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  disposables.push(foamMat);
  const foamRing = new THREE.Mesh(foamGeo, foamMat);
  foamRing.position.y = 0.06;
  group.add(foamRing);

  // Layered sandy shore base
  const beach = new THREE.Mesh(track(new THREE.CylinderGeometry(4.2, 4.75, 0.55, 28)), sandMat);
  beach.position.y = 0.08;
  beach.castShadow = true;
  beach.receiveShadow = true;
  group.add(beach);

  // Stepped grassy plateau
  const plateau = new THREE.Mesh(track(new THREE.CylinderGeometry(3.15, 3.55, 0.78, 24)), grassMat);
  plateau.position.set(0, 0.72, -0.15);
  plateau.castShadow = true;
  plateau.receiveShadow = true;
  group.add(plateau);

  // Coastal rocky outcrops
  const rockGeo = track(new THREE.DodecahedronGeometry(0.62, 0));
  const rockPositions: Array<[number, number, number, number]> = [
    [-3.1, 0.35, 1.35, 1.0],
    [-2.5, 0.45, -2.15, 1.15],
    [2.95, 0.38, -1.6, 0.92],
    [1.8, 0.32, 2.7, 0.72],
  ];
  for (const [rx, ry, rz, s] of rockPositions) {
    const r = new THREE.Mesh(rockGeo, cliffMat);
    r.position.set(rx, ry, rz);
    r.scale.set(s * 1.15, s * 0.78, s);
    r.rotation.set(0.2, rx * 0.9, 0.15);
    r.castShadow = true;
    r.receiveShadow = true;
    group.add(r);
  }

  // Marine Base Fortress — courtyard & main building
  const fortress = new THREE.Mesh(track(new THREE.BoxGeometry(2.6, 1.15, 2.0)), wallMat);
  fortress.position.set(0, 1.66, -0.35);
  fortress.castShadow = true;
  fortress.receiveShadow = true;
  group.add(fortress);

  const fortressTrim = new THREE.Mesh(track(new THREE.BoxGeometry(2.74, 0.16, 2.14)), navyMat);
  fortressTrim.position.set(0, 2.26, -0.35);
  group.add(fortressTrim);

  // Central watchtower
  const tower = new THREE.Mesh(track(new THREE.BoxGeometry(1.12, 1.45, 1.12)), wallMat);
  tower.position.set(0, 2.95, -0.5);
  tower.castShadow = true;
  tower.receiveShadow = true;
  group.add(tower);

  // Navy peaked tower roof
  const towerRoof = new THREE.Mesh(track(new THREE.ConeGeometry(1.02, 0.68, 4)), roofMat);
  towerRoof.position.set(0, 3.98, -0.5);
  towerRoof.rotation.y = Math.PI / 4;
  towerRoof.castShadow = true;
  group.add(towerRoof);

  // Flagpole + fluttering pennant
  const pole = new THREE.Mesh(track(new THREE.CylinderGeometry(0.03, 0.035, 1.25, 10)), goldMat);
  pole.position.set(0, 4.82, -0.5);
  group.add(pole);

  const pennantGeo = track(new THREE.BoxGeometry(0.72, 0.34, 0.04));
  pennantGeo.translate(0.36, 0, 0);
  const pennant = new THREE.Mesh(pennantGeo, navyMat);
  pennant.position.set(0.02, 5.22, -0.5);
  group.add(pennant);

  // Gate arch trim facing the wooden pier (+Z)
  const gate = new THREE.Mesh(track(new THREE.BoxGeometry(0.78, 0.72, 0.14)), navyMat);
  gate.position.set(0, 1.46, 0.66);
  group.add(gate);

  // Wooden harbor pier extending south into turquoise surf
  const pierDeck = new THREE.Mesh(track(new THREE.BoxGeometry(1.25, 0.16, 3.1)), woodMat);
  pierDeck.position.set(0, 0.42, 4.25);
  pierDeck.castShadow = true;
  pierDeck.receiveShadow = true;
  group.add(pierDeck);

  const pilingGeo = track(new THREE.CylinderGeometry(0.09, 0.1, 0.95, 10));
  for (const px of [-0.52, 0.52]) {
    for (const pz of [3.2, 4.4, 5.5]) {
      const piling = new THREE.Mesh(pilingGeo, woodMat);
      piling.position.set(px, 0.12, pz);
      group.add(piling);
    }
  }

  // Stylized coastal palm trees (trunk + layered fronds)
  const trunkGeo = track(new THREE.CylinderGeometry(0.075, 0.11, 1.3, 8));
  const frondGeo = track(new THREE.ConeGeometry(0.45, 0.9, 5));
  const treeCoords: Array<[number, number, number]> = [
    [-2.05, 1.1, 0.35],
    [1.95, 1.1, 0.1],
    [-1.7, 1.1, -1.65],
    [1.8, 1.1, -1.45],
  ];
  for (const [tx, ty, tz] of treeCoords) {
    const tGroup = new THREE.Group();
    tGroup.position.set(tx, ty, tz);
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    trunk.position.y = 0.62;
    trunk.rotation.z = tx < 0 ? 0.14 : -0.14;
    trunk.castShadow = true;
    tGroup.add(trunk);

    const canopy = new THREE.Mesh(frondGeo, leafMat);
    canopy.position.set(tx < 0 ? -0.09 : 0.09, 1.38, 0);
    canopy.castShadow = true;
    tGroup.add(canopy);
    group.add(tGroup);
  }

  return { group, pennant, foamRing };
}

export const SeaView: React.FC<SeaViewProps> = ({
  seaId,
  isPaused,
  onPauseToggle,
  onBackToGlobe,
}) => {
  const sea = getSeaById(seaId);
  const islands = getIslandsForSea(seaId);
  const primaryIsland = islands[0] ?? null;

  const mountRef = useRef<HTMLDivElement | null>(null);
  const islandPinRef = useRef<HTMLButtonElement | null>(null);
  const pausedRef = useRef(isPaused);
  const [selectedIsland, setSelectedIsland] = useState<SeaIsland | null>(null);

  useEffect(() => {
    pausedRef.current = isPaused;
  }, [isPaused]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(
      isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2)
    );
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.setSize(width, height);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xa6daf7);
    scene.fog = new THREE.FogExp2(0xb2e0f8, 0.014);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const disposables: Array<{ dispose: () => void }> = [envTex];
    const maxAniso = renderer.capabilities.getMaxAnisotropy();

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.2, 220);

    // Warm tropical key sun + cool sea sky hemisphere fill
    const hemi = new THREE.HemisphereLight(0xcbeaff, 0x165a8a, 0.9);
    scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4da, 2.15);
    sun.position.set(14, 18, 12);
    if (!isSoftwareGl) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(1024, 1024);
      sun.shadow.camera.left = -10;
      sun.shadow.camera.right = 10;
      sun.shadow.camera.top = 10;
      sun.shadow.camera.bottom = -10;
      sun.shadow.bias = -0.0005;
      sun.shadow.normalBias = 0.02;
    }
    scene.add(sun);

    // Animated East Blue ocean surface
    const seaGeo = new THREE.PlaneGeometry(180, 180, 36, 36);
    seaGeo.rotateX(-Math.PI / 2);
    const seaTex = createSeaSurfaceTexture(maxAniso);
    const seaMat = new THREE.MeshStandardMaterial({
      map: seaTex,
      color: 0x0d8ec8,
      roughness: 0.3,
      metalness: 0.12,
    });
    const seaMesh = new THREE.Mesh(seaGeo, seaMat);
    seaMesh.receiveShadow = true;
    scene.add(seaMesh);
    disposables.push(seaGeo, seaMat, seaTex);

    // Build Island 1 — Base de la Marina
    const { group: islandGroup, pennant, foamRing } = buildMarineBaseIsland(disposables);
    scene.add(islandGroup);

    // Soft distant horizon ring clouds (low-cost composite arcs)
    const cloudMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.52,
    });
    const cloudGeo = new THREE.SphereGeometry(2.6, 12, 8);
    disposables.push(cloudMat, cloudGeo);
    const cloudPositions: Array<[number, number, number, number]> = [
      [-18, 9.5, -26, 2.2],
      [20, 10.8, -28, 2.6],
      [-24, 8.8, 12, 1.9],
      [24, 9.2, 14, 2.1],
    ];
    for (const [cx, cy, cz, cs] of cloudPositions) {
      const c = new THREE.Mesh(cloudGeo, cloudMat);
      c.position.set(cx, cy, cz);
      c.scale.set(cs * 1.45, cs * 0.42, cs * 0.9);
      scene.add(c);
    }

    // Gentle orbit camera controls
    let yaw = 0.52;
    let pitch = 0.42;
    const dist = 18.8;
    let dragging = false;
    let dragId: number | null = null;
    let lastX = 0;
    let lastY = 0;
    let idleTimer = 0;

    const updateCam = () => {
      const cy = Math.sin(pitch) * dist;
      const horiz = Math.cos(pitch) * dist;
      camera.position.set(Math.sin(yaw) * horiz, Math.max(3.8, cy), Math.cos(yaw) * horiz);
      camera.lookAt(0, 1.4, 0.2);
    };
    updateCam();

    const onPointerDown = (e: PointerEvent) => {
      if (pausedRef.current) return;
      dragging = true;
      dragId = e.pointerId;
      lastX = e.clientX;
      lastY = e.clientY;
      idleTimer = 0;
      renderer.domElement.setPointerCapture?.(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragging || dragId !== e.pointerId || pausedRef.current) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      const sens = e.pointerType === 'touch' ? 0.0075 : 0.0055;
      yaw -= dx * sens;
      pitch = THREE.MathUtils.clamp(pitch + dy * sens * 0.7, 0.22, 0.92);
      idleTimer = 0;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (dragId !== e.pointerId) return;
      dragging = false;
      dragId = null;
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointercancel', onPointerUp);

    const resizeObserver = new ResizeObserver(() => {
      const w = Math.max(1, container.clientWidth || window.innerWidth);
      const h = Math.max(1, container.clientHeight || window.innerHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    const seaPosAttr = seaGeo.attributes.position as THREE.BufferAttribute;
    const baseY = new Float32Array(seaPosAttr.count);
    for (let i = 0; i < seaPosAttr.count; i++) {
      baseY[i] = seaPosAttr.getY(i);
    }

    let disposed = false;
    let frameId = 0;
    let lastMs = performance.now();
    let elapsed = 0;

    const scheduleNext = () => {
      if (disposed) return;
      if (isSoftwareGl) {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(tick, 45);
          }
        };
        frameId = window.setTimeout(poll, 5);
      } else {
        frameId = window.requestAnimationFrame(tick);
      }
    };

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min(Math.max((now - lastMs) / 1000, 0.001), 0.05);
      lastMs = now;

      if (!pausedRef.current) {
        elapsed += dt;
        // Drift texture gently + mild ocean undulation
        seaTex.offset.x = (elapsed * 0.018) % 1;
        seaTex.offset.y = (elapsed * 0.012) % 1;
        for (let i = 0; i < seaPosAttr.count; i++) {
          const x = seaPosAttr.getX(i);
          const z = seaPosAttr.getZ(i);
          const calm = Math.min(1, Math.max(0, (Math.hypot(x, z) - 9.5) / 5.0));
          const wave =
            (Math.sin(x * 0.14 + elapsed * 1.15) * 0.12 +
              Math.cos(z * 0.16 + elapsed * 0.9) * 0.1) *
            calm;
          seaPosAttr.setY(i, baseY[i] + wave);
        }
        seaPosAttr.needsUpdate = true;

        pennant.rotation.y = Math.sin(elapsed * 3.8) * 0.22;
        const fScale = 1 + 0.035 * Math.sin(elapsed * 1.9);
        foamRing.scale.set(fScale, 1, fScale);

        if (!dragging) {
          idleTimer += dt;
          if (idleTimer > 1.8) {
            yaw += 0.055 * dt;
          }
        }
        updateCam();
      }

      // Project Island 1 floating marker button
      const pin = islandPinRef.current;
      if (pin) {
        const cw = Math.max(1, container.clientWidth || window.innerWidth);
        const ch = Math.max(1, container.clientHeight || window.innerHeight);
        _projVec.set(0, 5.75, -0.3);
        _projVec.project(camera);
        const sx = (_projVec.x * 0.5 + 0.5) * cw;
        const sy = (-_projVec.y * 0.5 + 0.5) * ch;
        pin.style.transform = `translate(-50%, -100%) translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
      }

      renderer.render(scene, camera);
      scheduleNext();
    };

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }
    tick();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerUp);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
    };
  }, [seaId]);

  return (
    <div
      data-testid="sea-view"
      className="relative h-[100dvh] w-[100vw] overflow-hidden bg-[#9bd2f2] select-none touch-none"
    >
      {/* Isolated WebGL canvas container */}
      <div ref={mountRef} className="absolute inset-0 h-full w-full" />

      {/* Projected Island 1 interactive marker */}
      {primaryIsland && !isPaused && !selectedIsland && (
        <button
          ref={islandPinRef}
          type="button"
          data-testid="island-marker-1"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setSelectedIsland(primaryIsland)}
          className="absolute left-0 top-0 z-10 flex items-center gap-1.5 rounded-full border-2 border-sky-200 px-3 py-1 text-[11px] font-extrabold tracking-wide text-white shadow-lg transition-transform active:scale-95"
          style={{ backgroundColor: 'rgba(22, 50, 92, 0.94)' }}
        >
          <Anchor className="h-3.5 w-3.5 text-amber-300" />
          <span>{primaryIsland.name}</span>
        </button>
      )}

      {/* Minimal landscape HUD */}
      <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-2.5 sm:p-3 [padding-top:max(0.6rem,env(safe-area-inset-top))] [padding-right:max(0.75rem,env(safe-area-inset-right))] [padding-bottom:max(0.65rem,env(safe-area-inset-bottom))] [padding-left:max(0.75rem,env(safe-area-inset-left))]">
        {/* Top bar: Volver al Globo + Sea Title grouped left (zero overlap with Island 1 marker) + Pausa */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="btn-back-globe"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onBackToGlobe}
              className="pointer-events-auto flex h-8 items-center gap-1.5 rounded-full border border-white/20 px-3 text-xs font-bold text-slate-100 shadow-md transition active:scale-95"
              style={{ backgroundColor: 'rgba(15, 23, 42, 0.84)' }}
            >
              <ArrowLeft className="h-3.5 w-3.5 text-sky-300" />
              <span>Volver al Globo</span>
            </button>

            <div
              data-testid="sea-name-badge"
              className="hidden items-center gap-1.5 rounded-full border border-white/15 px-3 py-1 text-xs font-extrabold tracking-wide text-white shadow-sm md:flex"
              style={{ backgroundColor: 'rgba(15, 23, 42, 0.72)' }}
            >
              <span>{sea.name}</span>
            </div>
          </div>

          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onPauseToggle}
            aria-label={isPaused ? 'Reanudar juego' : 'Pausar juego'}
            data-testid="btn-pause"
            className="pointer-events-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/20 text-slate-100 shadow-md transition active:scale-95"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.84)' }}
          >
            {isPaused ? (
              <Play className="h-4 w-4 fill-current" />
            ) : (
              <Pause className="h-4 w-4 fill-current" />
            )}
          </button>
        </div>

        {/* Bottom quick island dock */}
        <div className="flex justify-center">
          {primaryIsland && !selectedIsland && (
            <button
              type="button"
              data-testid="dock-island-1"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setSelectedIsland(primaryIsland)}
              className="pointer-events-auto flex h-9 items-center gap-2 rounded-full border border-sky-200/80 px-4 text-xs font-extrabold text-white shadow-lg transition active:scale-95"
              style={{ backgroundColor: 'rgba(22, 50, 92, 0.92)' }}
            >
              <Anchor className="h-3.5 w-3.5 text-amber-300" />
              <span>{primaryIsland.name}</span>
            </button>
          )}
        </div>
      </div>

      {/* Compact Island 1 selection card (ready to wire playable scene in Paso 4B) */}
      {selectedIsland && !isPaused && (
        <div
          data-testid="island-card-overlay"
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto fixed inset-0 z-30 flex items-center justify-center p-3"
          style={{ backgroundColor: 'rgba(2, 6, 23, 0.56)' }}
        >
          <div
            data-testid="island-card-modal"
            className="flex max-h-[92dvh] w-full max-w-md flex-col gap-2.5 overflow-y-auto rounded-2xl border border-sky-300/35 p-3.5 text-slate-100 shadow-2xl sm:p-4"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.96)' }}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
              <div className="flex items-center gap-2">
                <Anchor className="h-4 w-4 text-amber-300" />
                <h2 className="text-sm font-extrabold tracking-wide text-white">
                  {selectedIsland.name}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSelectedIsland(null)}
                aria-label="Cerrar tarjeta de isla"
                data-testid="btn-island-close"
                className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-800 text-slate-200 transition active:scale-95"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="text-xs leading-relaxed text-slate-200">
              {selectedIsland.description}
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSelectedIsland(null)}
                className="flex h-9 items-center rounded-xl border border-white/15 bg-slate-800 px-4 text-xs font-bold text-slate-100 transition active:scale-95"
              >
                Cerrar
              </button>
              <button
                type="button"
                disabled
                data-testid="btn-island-enter"
                className="flex h-9 items-center rounded-xl bg-sky-400/35 px-4 text-xs font-extrabold text-sky-100"
              >
                Próximamente (Paso 4B)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
