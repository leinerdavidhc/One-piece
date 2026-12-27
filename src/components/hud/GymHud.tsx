import React, { useRef, useState } from 'react';
import { MessageSquare, RotateCcw, Smartphone, X } from 'lucide-react';
import type { GymHudSnapshot } from '../../game/engine/AnimationGymScene';
import type { NpcBehaviorMode } from '../../game/systems/npcBrain';

interface GymHudProps {
  hud: GymHudSnapshot;
  onMove: (x: number, y: number) => void;
  onSprintToggle: (active: boolean) => void;
  onCrouch: () => void;
  onJump: (pressed: boolean) => void;
  onPunch: () => void;
  onKick: () => void;
  onSpinKick: () => void;
  onClimb: () => void;
  onLedgeClimbUp: () => void;
  onLedgeDrop: () => void;
  onNpcTalk: () => void;
  onNpcDialogClose: () => void;
  onNpcBehaviorModeChange: (mode: NpcBehaviorMode) => void;
  onReset: () => void;
}

const JOY_MAX = 42;

export const GymHud: React.FC<GymHudProps> = ({
  hud,
  onMove,
  onSprintToggle,
  onCrouch,
  onJump,
  onPunch,
  onKick,
  onSpinKick,
  onClimb,
  onLedgeClimbUp,
  onLedgeDrop,
  onNpcTalk,
  onNpcDialogClose,
  onNpcBehaviorModeChange,
  onReset,
}) => {
  const baseRef = useRef<HTMLDivElement | null>(null);
  const joyPid = useRef<number | null>(null);
  const [knob, setKnob] = useState({ x: 0, y: 0 });

  const updateStick = (clientX: number, clientY: number) => {
    const el = baseRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > JOY_MAX) {
      dx = (dx / dist) * JOY_MAX;
      dy = (dy / dist) * JOY_MAX;
    }
    setKnob({ x: dx, y: dy });
    onMove(dx / JOY_MAX, -dy / JOY_MAX);
  };

  const endStick = (e: React.PointerEvent) => {
    if (joyPid.current !== e.pointerId) return;
    joyPid.current = null;
    setKnob({ x: 0, y: 0 });
    onMove(0, 0);
  };

  const showClimb =
    (hud.nearLadder || hud.onLadder) &&
    !hud.ladderExiting &&
    hud.state !== 'CLIMB_EXIT';
  const showNpcTalk =
    hud.npcNear && !hud.dead && !hud.npcKnockedOut && !hud.npcDialogOpen;

  const npcDominantEmotion =
    hud.npcAiState === 'KNOCKED_OUT'
      ? 'KO'
      : hud.npcFear >= hud.npcAnger && hud.npcFear >= 10
        ? `Miedo ${hud.npcFear}`
        : hud.npcAnger >= 10
          ? `Enojo ${hud.npcAnger}`
          : `Conf. ${hud.npcTrust}`;

  const npcStateLabel =
    hud.npcAiState === 'FIGHT'
      ? hud.npcCombatPhase === 'NPC_ATTACK'
        ? `FIGHT (${hud.npcAttackType})`
        : hud.npcCombatPhase === 'TELEGRAPH'
          ? 'FIGHT (TELEGRAPH)'
          : hud.npcCombatPhase === 'COOLDOWN'
            ? 'FIGHT (GUARD)'
            : 'FIGHT'
      : hud.npcAiState === 'FLEE' && hud.npcJumping
        ? 'FLEE (JUMP)'
        : hud.npcAiState;

  const npcStateColor =
    hud.npcAiState === 'KNOCKED_OUT'
      ? 'text-red-400'
      : hud.npcAiState === 'FIGHT'
        ? 'text-red-300'
        : hud.npcAiState === 'CORNERED'
          ? 'text-rose-300'
          : hud.npcAiState === 'FLEE'
            ? 'text-amber-300'
            : hud.npcAiState === 'WARN'
              ? 'text-orange-300'
              : hud.npcAiState === 'SITTING' ||
                  hud.npcAiState === 'SIT_DOWN' ||
                  hud.npcAiState === 'STAND_UP' ||
                  hud.npcAiState === 'GO_TO_BENCH'
                ? 'text-sky-300'
                : hud.npcAiState === 'WORK_TEND' || hud.npcAiState === 'WORK_HARVEST'
                  ? 'text-lime-300'
                  : hud.npcAiState === 'TAKE_BREATHER' || hud.npcAiState === 'INSPECT_POI'
                    ? 'text-indigo-200'
                    : hud.npcAiState === 'NPC_CHAT' ||
                        hud.npcAiState === 'TALK' ||
                        hud.npcAiState === 'GREET'
                      ? 'text-teal-300'
                      : 'text-slate-200';

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex h-[100dvh] w-[100vw] flex-col justify-between p-2.5 sm:p-3 [padding-top:max(0.6rem,env(safe-area-inset-top))] [padding-right:max(0.75rem,env(safe-area-inset-right))] [padding-bottom:max(0.65rem,env(safe-area-inset-bottom))] [padding-left:max(0.75rem,env(safe-area-inset-left))]">
      {/* TOP BAR: Single compact landscape row (Estado | Steps L/R | HP | Reiniciar | NPC chip | AUTO/HUIDA/PELEA) */}
      <div className="flex flex-wrap items-center justify-between gap-1 [@media(orientation:landscape)]:flex-nowrap">
        <div className="flex flex-wrap items-center gap-1 [@media(orientation:landscape)]:flex-nowrap">
          <div
            className="pointer-events-none flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 font-mono text-[9.5px] font-bold tracking-tight text-slate-100 whitespace-nowrap"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.78)' }}
            data-testid="state-debug"
          >
          <span
            className={
              hud.state === 'DEAD' || hud.state === 'FALL_DEATH'
                ? 'text-red-400'
                : hud.state === 'LAND_HEAVY_DAMAGE'
                  ? 'text-amber-300'
                  : hud.state === 'LAND_ABSORB'
                    ? 'text-sky-300'
                    : hud.state === 'SPRINT_TURN'
                      ? 'text-cyan-300'
                      : hud.state === 'JOG_TURN'
                        ? 'text-emerald-300'
                        : ''
            }
          >
            Estado:{' '}
            {hud.state === 'CROUCH_WALK' ? hud.crouchDirLabel : hud.state}
            {hud.state === 'JUMP' ? ` · ${hud.jumpVariant}` : ''}
            {hud.state === 'PUNCH' ? ` (${hud.punchMove})` : ''}
            {hud.state === 'KICK' ? ` (${hud.kickMove.replace('KICK_', '')})` : ''}
          </span>
          <span className="text-slate-400">|</span>
          <span className="text-teal-300" data-testid="steps-debug">
            Steps:{' '}
            {hud.leftStepIndex === 0 && hud.rightStepIndex === 0
              ? 'Floor'
              : `${hud.leftStepIndex}/${hud.rightStepIndex}`}
          </span>
          <span className="text-slate-400">|</span>
          <span className="flex items-center gap-1" data-testid="hp-debug">
            <span className="inline-block h-1.5 w-8 overflow-hidden rounded-full bg-slate-700/90">
              <span
                className={`block h-full transition-all duration-150 ${
                  hud.hp <= 30
                    ? 'bg-red-500'
                    : hud.hp <= 65
                      ? 'bg-amber-400'
                      : 'bg-emerald-400'
                }`}
                style={{ width: `${Math.max(0, Math.min(100, (hud.hp / Math.max(1, hud.maxHp)) * 100))}%` }}
              />
            </span>
            <span className={hud.dead ? 'text-red-400' : 'text-slate-100'}>
              {hud.hp}/{hud.maxHp}
            </span>
          </span>
          {hud.lastFallDistance >= 2.0 && (
            <>
              <span className="text-slate-400">|</span>
              <span className="text-amber-200" data-testid="fall-debug">
                {hud.lastFallDistance.toFixed(1)}m {hud.lastFallDamage > 0 ? `-${hud.lastFallDamage}` : '0'}
              </span>
            </>
          )}
        </div>
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onReset}
          aria-label="Reiniciar posición"
          data-testid="btn-reset"
          className={`pointer-events-auto flex h-6 shrink-0 items-center gap-1 rounded-lg px-2 text-[9.5px] font-semibold transition active:scale-95 ${
            hud.dead
              ? 'border border-red-300/90 text-white shadow-md'
              : 'text-slate-100'
          }`}
          style={{
            backgroundColor: hud.dead
              ? 'rgba(185, 28, 28, 0.92)'
              : 'rgba(15, 23, 42, 0.72)',
          }}
        >
          <RotateCcw className="h-3 w-3" />
          <span>Reiniciar</span>
        </button>
        </div>

        <div className="flex flex-wrap items-center gap-1 [@media(orientation:landscape)]:flex-nowrap">
          {/* Compact reactive NPC state/emotion chip */}
          <div
            className="pointer-events-none flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 font-mono text-[9.5px] font-bold tracking-tight text-slate-100 whitespace-nowrap"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.74)' }}
            data-testid="npc-chip"
          >
            <span className={npcStateColor}>
              {hud.npcName}
              <span className="ml-0.5 text-slate-400">[{hud.npcRole}]</span>:{' '}
              {npcStateLabel}
            </span>
            <span className="text-slate-500">|</span>
            <span className="text-amber-200/90" data-testid="npc-phase">
              {hud.npcRoutinePhase}
            </span>
            {hud.lockedNpcId && (
              <>
                <span className="text-slate-500">|</span>
                <span className="text-cyan-300" data-testid="lock-badge">
                  ◎ {hud.lockedNpcDistance.toFixed(1)}m
                </span>
              </>
            )}
            <span className="text-slate-500">|</span>
            <span className="text-slate-200">{npcDominantEmotion}</span>
            <span className="text-slate-500">|</span>
            <span className={hud.npcKnockedOut ? 'text-red-400' : 'text-emerald-300'}>
              {hud.npcHp}/{hud.npcMaxHp}
            </span>
          </div>

          {/* Compact mobile-first NPC behavior selector (persisted in localStorage) */}
          <div
            className="pointer-events-auto flex shrink-0 items-center gap-0.5 rounded-lg p-0.5 font-mono text-[9.5px] font-bold tracking-tight"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.78)' }}
            role="group"
            aria-label="Modo NPC"
            data-testid="npc-mode-group"
          >
            <span className="px-1 text-slate-400">NPC:</span>
            {(['AUTO', 'HUIDA', 'PELEA'] as const).map((mode) => {
              const active = hud.npcBehaviorMode === mode;
              const activeCls =
                mode === 'PELEA'
                  ? 'bg-red-600/90 text-white'
                  : mode === 'HUIDA'
                    ? 'bg-amber-500/90 text-slate-950'
                    : 'bg-teal-500/90 text-slate-950';
              const testId =
                mode === 'AUTO'
                  ? 'npc-mode-auto'
                  : mode === 'HUIDA'
                    ? 'npc-mode-flee'
                    : 'npc-mode-fight';
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  data-testid={testId}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onNpcBehaviorModeChange(mode)}
                  className={`h-6 touch-none rounded px-2 transition active:scale-95 ${
                    active ? activeCls : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {mode}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Non-blocking portrait orientation hint (only visible when viewport is portrait) */}
      <div
        data-testid="portrait-hint"
        className="pointer-events-none mt-1.5 hidden w-full justify-center px-2 [@media(orientation:portrait)]:flex"
      >
        <div
          className="flex items-center gap-1.5 rounded-lg border border-amber-300/45 px-2.5 py-1 text-[11px] font-semibold text-amber-100 shadow"
          style={{ backgroundColor: 'rgba(15, 23, 42, 0.84)' }}
        >
          <Smartphone className="h-3.5 w-3.5 rotate-90 text-amber-300" />
          <span>Gira tu dispositivo a horizontal para mejor vista</span>
        </div>
      </div>

      {/* Non-blocking NPC-to-NPC social chat bubble right below top bar */}
      {!hud.npcDialogOpen && hud.npcChatText && (
        <div className="pointer-events-none mt-1.5 flex w-full justify-center px-2">
          <div
            data-testid="npc-chat-toast"
            className="rounded-lg border border-sky-300/35 px-3 py-1 text-center text-xs font-medium text-slate-100 shadow"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.80)' }}
          >
            <span className="mr-1.5 font-mono text-[11px] font-bold text-sky-300">
              {hud.npcChatSpeaker}:
            </span>
            {hud.npcChatText}
          </div>
        </div>
      )}

      {/* Non-blocking NPC reaction toast right below top bar (never covers characters) */}
      {!hud.npcDialogOpen && !hud.npcChatText && hud.npcLineToast && (
        <div className="pointer-events-none mt-1.5 flex w-full justify-center px-2">
          <div
            data-testid="npc-toast"
            className="rounded-lg border border-white/15 px-3 py-1 text-center text-xs font-medium text-slate-100 shadow"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.78)' }}
          >
            <span className="mr-1.5 font-mono text-[11px] font-bold text-teal-300">
              {hud.npcName}:
            </span>
            {hud.npcLineToast}
          </div>
        </div>
      )}

      {/* Compact mobile-first offline dialog card anchored low-center between controls */}
      {hud.npcDialogOpen && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-36 [padding-bottom:env(safe-area-inset-bottom)]">
          <div
            data-testid="npc-dialog"
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto flex w-full max-w-xs flex-col gap-1.5 rounded-xl border border-teal-300/45 px-3 py-2 text-slate-100 shadow-lg"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.90)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-[11px] font-bold">
                <span className="text-teal-300">{hud.npcName}</span>
                <span className="text-slate-500">·</span>
                <span className={npcStateColor}>{npcStateLabel}</span>
              </div>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onNpcDialogClose}
                aria-label="Cerrar diálogo"
                data-testid="btn-npc-dialog-close"
                className="flex h-6 items-center gap-1 rounded-md bg-slate-700/80 px-2 text-[11px] font-semibold text-slate-100 transition active:scale-95"
              >
                <X className="h-3 w-3" />
                <span>Cerrar</span>
              </button>
            </div>
            <p className="text-xs leading-snug text-slate-100">{hud.npcDialogText}</p>
          </div>
        </div>
      )}

      {/* Spacer keeps top row at top and controls at bottom */}
      <div className="flex-1" />

      {/* BOTTOM CONTROLS: Left joystick | Right simple touch buttons */}
      <div
        className={`flex items-end justify-between transition-opacity ${
          hud.dead ? 'pointer-events-none opacity-30' : ''
        }`}
      >
        {/* Left thumb: contextual Hablar button above translucent joystick (AUTO_LOCK needs no button) */}
        <div className="flex flex-col items-start gap-2">
          {showNpcTalk && (
            <button
              type="button"
              aria-label={`Hablar con ${hud.npcName}`}
              data-testid="btn-npc-talk"
              onPointerDown={(e) => {
                e.stopPropagation();
                onNpcTalk();
              }}
              className="pointer-events-auto flex h-10 touch-none items-center gap-1.5 rounded-full border-2 border-teal-300/90 px-3.5 text-xs font-extrabold tracking-wide text-slate-950 shadow-md transition active:scale-95"
              style={{ backgroundColor: 'rgba(94, 234, 212, 0.92)' }}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>Hablar</span>
            </button>
          )}
          <div
            ref={baseRef}
            aria-label="Joystick"
            aria-disabled={hud.dead}
            className={`relative flex h-28 w-28 touch-none items-center justify-center rounded-full border-2 border-white/45 ${
              hud.dead ? 'pointer-events-none' : 'pointer-events-auto'
            }`}
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.28)' }}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              joyPid.current = e.pointerId;
              updateStick(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (joyPid.current !== e.pointerId) return;
              e.stopPropagation();
              updateStick(e.clientX, e.clientY);
            }}
            onPointerUp={endStick}
            onPointerCancel={endStick}
          >
            <div
              className="h-12 w-12 rounded-full border-2 border-sky-300/90"
              style={{
                backgroundColor: 'rgba(56, 189, 248, 0.42)',
                transform: `translate(${knob.x}px, ${knob.y}px)`,
              }}
            />
          </div>
        </div>

        {/* Right thumb simple action buttons */}
        <div className="pointer-events-auto flex items-end gap-2.5">
          {hud.onLedge && (
            <>
              <button
                type="button"
                aria-label="Soltar del borde"
                data-testid="btn-ledge-drop"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onLedgeDrop();
                }}
                className="flex h-14 w-14 touch-none items-center justify-center rounded-full border-2 border-white/55 text-[10px] font-extrabold tracking-wide text-slate-100 transition active:scale-95"
                style={{ backgroundColor: 'rgba(15, 23, 42, 0.78)' }}
              >
                SOLTAR
              </button>
              <button
                type="button"
                aria-label="Subir al borde"
                data-testid="btn-ledge-subir"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onLedgeClimbUp();
                }}
                className="flex h-20 w-20 touch-none items-center justify-center rounded-full border-2 border-amber-200 text-xs font-black tracking-wide text-slate-950 shadow-lg transition active:scale-95"
                style={{ backgroundColor: 'rgba(245, 158, 11, 0.96)' }}
              >
                SUBIR
              </button>
            </>
          )}

          {showClimb && !hud.onLedge && (
            <button
              type="button"
              onPointerDown={(e) => {
                e.stopPropagation();
                onClimb();
              }}
              className="flex h-16 w-16 touch-none flex-col items-center justify-center rounded-full border-2 border-amber-300 text-[11px] font-extrabold tracking-wide text-slate-950 transition active:scale-95"
              style={{
                backgroundColor: hud.onLadder
                  ? 'rgba(251, 191, 36, 0.96)'
                  : 'rgba(245, 158, 11, 0.88)',
              }}
            >
              {hud.onLadder ? 'SOLTAR' : 'ESCALAR'}
            </button>
          )}

          <div className="flex flex-col items-end gap-2">
            <button
              type="button"
              disabled={hud.dead || hud.staggered}
              aria-label={hud.sprinting || hud.sliding ? 'Deslizarse' : 'Agacharse'}
              aria-pressed={hud.crouching || hud.sliding}
              data-testid="btn-crouch"
              onPointerDown={(e) => {
                e.stopPropagation();
                onCrouch();
              }}
              className={`flex h-14 w-14 touch-none items-center justify-center rounded-full border-2 text-[9px] font-extrabold tracking-wide text-white transition active:scale-95 disabled:opacity-45 ${
                hud.sliding
                  ? 'border-amber-200'
                  : hud.crouching
                    ? 'border-emerald-300'
                    : 'border-white/40'
              }`}
              style={{
                backgroundColor: hud.sliding
                  ? 'rgba(217, 119, 6, 0.92)'
                  : hud.crouching
                    ? 'rgba(16, 185, 129, 0.86)'
                    : 'rgba(15, 23, 42, 0.56)',
              }}
            >
              {hud.sprinting || hud.sliding ? 'SLIDE' : 'AGACHAR'}
            </button>

            <button
              type="button"
              disabled={hud.dead || hud.staggered}
              aria-pressed={hud.sprinting}
              onPointerDown={(e) => {
                e.stopPropagation();
                onSprintToggle(!hud.sprinting);
              }}
              className={`flex h-14 w-14 touch-none items-center justify-center rounded-full border-2 text-[10px] font-extrabold tracking-wide text-white transition active:scale-95 disabled:opacity-45 ${
                hud.sprinting ? 'border-sky-300' : 'border-white/40'
              }`}
              style={{
                backgroundColor: hud.sprinting
                  ? 'rgba(14, 165, 233, 0.86)'
                  : 'rgba(15, 23, 42, 0.56)',
              }}
            >
              CORRER
            </button>
          </div>

          <div className="flex flex-col items-end gap-2">
            <div className="flex items-end gap-2">
              <button
                type="button"
                disabled={hud.dead || hud.staggered}
                aria-label="Patada giratoria"
                data-testid="btn-spin-kick"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onSpinKick();
                }}
                className="flex h-14 w-14 touch-none items-center justify-center rounded-full border-2 border-amber-200/90 text-[10px] font-black tracking-wide text-slate-950 transition active:scale-95 disabled:opacity-45"
                style={{ backgroundColor: 'rgba(245, 158, 11, 0.90)' }}
              >
                GIRO
              </button>

              <button
                type="button"
                disabled={hud.dead || hud.staggered}
                aria-label="Combo de patadas"
                data-testid="btn-kick"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onKick();
                }}
                className="flex h-16 w-16 touch-none items-center justify-center rounded-full border-2 border-teal-200/90 text-[10px] font-black tracking-wide text-white transition active:scale-95 disabled:opacity-45"
                style={{ backgroundColor: 'rgba(13, 148, 136, 0.88)' }}
              >
                PATADA
              </button>
            </div>

            <div className="flex items-end gap-2.5">
              <button
                type="button"
                disabled={hud.dead || hud.staggered}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onJump(true);
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  onJump(false);
                }}
                onPointerCancel={() => onJump(false)}
                className="flex h-16 w-16 touch-none items-center justify-center rounded-full border-2 border-white/50 text-[11px] font-extrabold tracking-wide text-white transition active:scale-95 disabled:opacity-45"
                style={{ backgroundColor: 'rgba(30, 41, 59, 0.72)' }}
              >
                SALTAR
              </button>

              <button
                type="button"
                disabled={hud.dead || hud.staggered}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onPunch();
                }}
                className="flex h-20 w-20 touch-none items-center justify-center rounded-full border-2 border-red-200/80 text-xs font-black tracking-wide text-white transition active:scale-95 disabled:opacity-45"
                style={{ backgroundColor: 'rgba(185, 28, 28, 0.84)' }}
              >
                GOLPE
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
