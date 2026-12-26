import React, { useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { GymHudSnapshot } from '../../game/engine/AnimationGymScene';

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

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-4 [padding-top:max(1rem,env(safe-area-inset-top))] [padding-right:max(1rem,env(safe-area-inset-right))] [padding-bottom:max(1rem,env(safe-area-inset-bottom))] [padding-left:max(1rem,env(safe-area-inset-left))]">
      {/* TOP-LEFT: Minimal live debug text + discreet reset button */}
      <div className="flex items-start justify-start gap-2">
        <div
          className="pointer-events-none flex items-center gap-2 rounded-lg px-3 py-1.5 font-mono text-xs font-bold tracking-wide text-slate-100"
          style={{ backgroundColor: 'rgba(15, 23, 42, 0.78)' }}
          data-testid="state-debug"
        >
          <span>
            Estado:{' '}
            {hud.state === 'CROUCH_WALK' ? hud.crouchDirLabel : hud.state}
            {hud.state === 'JUMP' ? ` · ${hud.jumpVariant}` : ''}
            {hud.state === 'PUNCH' ? ` (${hud.punchMove})` : ''}
            {hud.state === 'KICK' ? ` (${hud.kickMove.replace('KICK_', '')})` : ''}
          </span>
          <span className="text-slate-400">|</span>
          <span className="text-teal-300" data-testid="steps-debug">
            Steps L/R:{' '}
            {hud.leftStepIndex === 0 && hud.rightStepIndex === 0
              ? 'Floor'
              : `${hud.leftStepIndex}/${hud.rightStepIndex}`}
          </span>
        </div>
        <button
          type="button"
          onClick={onReset}
          aria-label="Reiniciar posición"
          className="pointer-events-auto flex h-7 items-center gap-1 rounded-lg px-2.5 text-xs font-semibold text-slate-100 transition active:scale-95"
          style={{ backgroundColor: 'rgba(15, 23, 42, 0.72)' }}
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Reiniciar</span>
        </button>
      </div>

      {/* BOTTOM CONTROLS: Left joystick | Right simple touch buttons */}
      <div className="flex items-end justify-between">
        {/* Left thumb translucent virtual joystick */}
        <div
          ref={baseRef}
          aria-label="Joystick"
          className="pointer-events-auto relative flex h-28 w-28 touch-none items-center justify-center rounded-full border-2 border-white/45"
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
              aria-label={hud.sprinting || hud.sliding ? 'Deslizarse' : 'Agacharse'}
              aria-pressed={hud.crouching || hud.sliding}
              data-testid="btn-crouch"
              onPointerDown={(e) => {
                e.stopPropagation();
                onCrouch();
              }}
              className={`flex h-14 w-14 touch-none items-center justify-center rounded-full border-2 text-[9px] font-extrabold tracking-wide text-white transition active:scale-95 ${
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
              aria-pressed={hud.sprinting}
              onPointerDown={(e) => {
                e.stopPropagation();
                onSprintToggle(!hud.sprinting);
              }}
              className={`flex h-14 w-14 touch-none items-center justify-center rounded-full border-2 text-[10px] font-extrabold tracking-wide text-white transition active:scale-95 ${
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
                aria-label="Patada giratoria"
                data-testid="btn-spin-kick"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onSpinKick();
                }}
                className="flex h-14 w-14 touch-none items-center justify-center rounded-full border-2 border-amber-200/90 text-[10px] font-black tracking-wide text-slate-950 transition active:scale-95"
                style={{ backgroundColor: 'rgba(245, 158, 11, 0.90)' }}
              >
                GIRO
              </button>

              <button
                type="button"
                aria-label="Combo de patadas"
                data-testid="btn-kick"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onKick();
                }}
                className="flex h-16 w-16 touch-none items-center justify-center rounded-full border-2 border-teal-200/90 text-[10px] font-black tracking-wide text-white transition active:scale-95"
                style={{ backgroundColor: 'rgba(13, 148, 136, 0.88)' }}
              >
                PATADA
              </button>
            </div>

            <div className="flex items-end gap-2.5">
              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onJump(true);
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  onJump(false);
                }}
                onPointerCancel={() => onJump(false)}
                className="flex h-16 w-16 touch-none items-center justify-center rounded-full border-2 border-white/50 text-[11px] font-extrabold tracking-wide text-white transition active:scale-95"
                style={{ backgroundColor: 'rgba(30, 41, 59, 0.72)' }}
              >
                SALTAR
              </button>

              <button
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onPunch();
                }}
                className="flex h-20 w-20 touch-none items-center justify-center rounded-full border-2 border-red-200/80 text-xs font-black tracking-wide text-white transition active:scale-95"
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
