import React, { useEffect, useRef, useState } from 'react';
import {
  AnimationGymScene,
  type GymHudSnapshot,
} from './game/engine/AnimationGymScene';
import { GymHud } from './components/hud/GymHud';

const INITIAL_HUD: GymHudSnapshot = {
  state: 'IDLE',
  jumpVariant: 'JUMP_IDLE',
  punchMove: 'JAB',
  kickMove: 'KICK_ROUND_L',
  nearLadder: false,
  onLadder: false,
  ladderExiting: false,
  onLedge: false,
  sprinting: false,
  crouching: false,
  crouchDirLabel: 'CROUCH_IDLE',
  sliding: false,
  stanceFoot: 'L',
  footSlip: 0,
  anchorBlend: 1,
  clampHits: 0,
  leftDriftX: 0,
  rightDriftX: 0,
  leftStepIndex: 0,
  rightStepIndex: 0,
  hp: 100,
  maxHp: 100,
  dead: false,
  staggered: false,
  lastFallDistance: 0,
  lastFallDamage: 0,
  lastFallSeverity: 0,
  lastFallDamageRatio: 0,
  deaths: 0,
  npcName: 'Mateo',
  npcRole: 'GUARD',
  npcRoutinePhase: 'ROAM',
  npcEnergy: 90,
  npcSocial: 58,
  npcBoredom: 32,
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
  npcCount: 3,
  npcChatSpeaker: '',
  npcChatText: '',
  farmHarvestCount: 0,
};

export function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<AnimationGymScene | null>(null);
  const orbitRef = useRef<{ pid: number; x: number; y: number; touch: boolean } | null>(null);
  const [hud, setHud] = useState<GymHudSnapshot>(INITIAL_HUD);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;
    const gym = new AnimationGymScene(el, (snap) => setHud(snap));
    sceneRef.current = gym;
    return () => {
      gym.dispose();
      sceneRef.current = null;
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Drag on right half (or desktop mouse anywhere) to orbit camera
    const isTouch = e.pointerType === 'touch';
    if (isTouch && e.clientX < window.innerWidth * 0.4) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    orbitRef.current = {
      pid: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      touch: isTouch,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const cur = orbitRef.current;
    if (!cur || cur.pid !== e.pointerId) return;
    const dx = e.clientX - cur.x;
    const dy = e.clientY - cur.y;
    cur.x = e.clientX;
    cur.y = e.clientY;
    sceneRef.current?.orbitCamera(dx, dy, cur.touch);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (orbitRef.current?.pid === e.pointerId) {
      orbitRef.current = null;
    }
  };

  return (
    <main
      className="relative h-[100dvh] w-[100vw] overflow-hidden bg-[#cfd8e3] select-none touch-none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={(e) => sceneRef.current?.zoomCamera(e.deltaY)}
    >
      <div ref={mountRef} className="absolute inset-0 h-full w-full" />
      <GymHud
        hud={hud}
        onMove={(x, y) => sceneRef.current?.setVirtualMove(x, y)}
        onSprintToggle={(active) => sceneRef.current?.setVirtualSprint(active)}
        onCrouch={() => sceneRef.current?.triggerCrouchToggle()}
        onJump={(pressed) => sceneRef.current?.triggerJump(pressed)}
        onPunch={() => sceneRef.current?.triggerPunch()}
        onKick={() => sceneRef.current?.triggerKick()}
        onSpinKick={() => sceneRef.current?.triggerSpinKick()}
        onClimb={() => sceneRef.current?.triggerClimb()}
        onLedgeClimbUp={() => sceneRef.current?.triggerLedgeClimbUp()}
        onLedgeDrop={() => sceneRef.current?.triggerLedgeDrop()}
        onNpcTalk={() => sceneRef.current?.triggerNpcTalk()}
        onNpcDialogClose={() => sceneRef.current?.closeNpcDialog()}
        onNpcBehaviorModeChange={(mode) => sceneRef.current?.setNpcBehaviorMode(mode)}
        onReset={() => sceneRef.current?.resetPosition()}
      />
    </main>
  );
}

export default App;
