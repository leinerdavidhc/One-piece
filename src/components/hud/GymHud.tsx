import React, { useRef, useState } from 'react';
import {
  Anchor,
  MessageSquare,
  Pause,
  Play,
  RotateCcw,
  ScrollText,
  Smartphone,
  X,
} from 'lucide-react';
import type { GymHudSnapshot } from '../../game/engine/AnimationGymScene';
import type { NpcBehaviorMode } from '../../game/systems/npcBrain';
import {
  getFactionDisplayName,
  getMarineRankName,
} from '../../game/systems/playerProfile';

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
  onQuestOpen: () => void;
  onQuestClose: () => void;
  onQuestAccept: (questId: string) => void;
  onQuestClaim: (questId: string) => void;
  onNpcBehaviorModeChange: (mode: NpcBehaviorMode) => void;
  onRecruiterOpen: () => void;
  onRecruiterClose: () => void;
  onStartMarineTrial: () => void;
  onCancelMarineTrial: () => void;
  onPauseToggle: () => void;
  onResume: () => void;
  onReset: () => void;
  hidePauseButton?: boolean;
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
  onQuestOpen,
  onQuestClose,
  onQuestAccept,
  onQuestClaim,
  onRecruiterOpen,
  onRecruiterClose,
  onStartMarineTrial,
  onCancelMarineTrial,
  onPauseToggle,
  onResume,
  onReset,
  hidePauseButton = false,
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
  const overlayOpen = hud.isPaused || hud.recruiterModalOpen;
  const showRecruiterBtn =
    !overlayOpen &&
    hud.nearRecruiter &&
    !hud.dead &&
    !hud.npcDialogOpen &&
    !hud.questPanelOpen;
  const showNpcTalk =
    !overlayOpen &&
    !showRecruiterBtn &&
    hud.npcNear &&
    !hud.dead &&
    !hud.npcKnockedOut &&
    !hud.npcDialogOpen &&
    !hud.questPanelOpen;
  const showQuestBtn =
    !overlayOpen &&
    hud.nearQuestGiver &&
    !hud.dead &&
    !hud.questPanelOpen;
  const factionLabel = getFactionDisplayName(hud.profile.faction);
  const rankLabel =
    hud.profile.faction === 'MARINE'
      ? (getMarineRankName(hud.profile.marineRank) ?? 'Sin rango')
      : 'Sin rango';
  const recruiterActionLabel =
    hud.profile.faction === 'MARINE' ? 'Hablar' : 'Alistarse';

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex h-[100dvh] w-[100vw] flex-col justify-between p-2.5 sm:p-3 [padding-top:max(0.6rem,env(safe-area-inset-top))] [padding-right:max(0.75rem,env(safe-area-inset-right))] [padding-bottom:max(0.65rem,env(safe-area-inset-bottom))] [padding-left:max(0.75rem,env(safe-area-inset-left))]">
      {/* TOP BAR: Gameplay essentials only (minimal player HP bar + Reiniciar button) */}
      <div className="flex items-center justify-between gap-2">
        <div className="pointer-events-none flex shrink-0 flex-col gap-1">
          <div
            className="flex h-7 shrink-0 items-center gap-2 rounded-full px-2.5 shadow-sm"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.72)' }}
            aria-label="Vida del jugador"
            data-testid="player-hp-bar"
          >
            <span className="inline-block h-2.5 w-24 overflow-hidden rounded-full bg-slate-700/90 sm:w-28">
              <span
                className={`block h-full transition-all duration-150 ${
                  hud.hp <= 30
                    ? 'bg-red-500'
                    : hud.hp <= 65
                      ? 'bg-amber-400'
                      : 'bg-emerald-400'
                }`}
                style={{
                  width: `${Math.max(0, Math.min(100, (hud.hp / Math.max(1, hud.maxHp)) * 100))}%`,
                }}
              />
            </span>
          </div>
          <div
            className="flex h-4 shrink-0 items-center rounded-full px-2 shadow-sm"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.68)' }}
            aria-label="Estamina del jugador"
            data-testid="player-stamina-bar"
          >
            <span className="inline-block h-1.5 w-24 overflow-hidden rounded-full bg-slate-700/90 sm:w-28">
              <span
                className={`block h-full transition-all duration-75 ${
                  hud.staminaExhausted
                    ? 'animate-pulse bg-orange-500'
                    : hud.stamina <= 20
                      ? 'bg-amber-400'
                      : 'bg-sky-400'
                }`}
                style={{
                  width: `${Math.max(
                    0,
                    Math.min(100, (hud.stamina / Math.max(1, hud.maxStamina)) * 100)
                  )}%`,
                }}
              />
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {hud.dead && !hud.isPaused && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onReset}
              aria-label="Reiniciar posición"
              data-testid="btn-reset"
              className="pointer-events-auto flex h-7 shrink-0 items-center gap-1 rounded-full border border-red-300/90 px-3 text-[11px] font-semibold text-white shadow-md transition active:scale-95"
              style={{ backgroundColor: 'rgba(185, 28, 28, 0.94)' }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reiniciar</span>
            </button>
          )}
          {!hidePauseButton && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onPauseToggle}
              aria-label={hud.isPaused ? 'Reanudar juego' : 'Pausar juego'}
              data-testid="btn-pause"
              className="pointer-events-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/15 text-slate-100 shadow-sm transition active:scale-95"
              style={{ backgroundColor: 'rgba(15, 23, 42, 0.76)' }}
            >
              {hud.isPaused ? (
                <Play className="h-4 w-4 fill-current" />
              ) : (
                <Pause className="h-4 w-4 fill-current" />
              )}
            </button>
          )}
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
      {!overlayOpen && !hud.npcDialogOpen && hud.npcChatText && (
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
      {!overlayOpen && !hud.npcDialogOpen && !hud.npcChatText && hud.npcLineToast && (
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
      {!overlayOpen && hud.npcDialogOpen && (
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

      {/* Compact offline quest card centered cleanly without covering touch controls */}
      {!overlayOpen && hud.questPanelOpen && (
        <div className="pointer-events-none absolute inset-x-0 top-12 flex justify-center px-4 sm:px-8">
          <div
            data-testid="quest-panel"
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto flex w-full max-w-sm flex-col gap-2 rounded-xl border border-amber-300/50 p-3 text-slate-100 shadow-xl"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.93)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-extrabold tracking-wide text-amber-300">
                <ScrollText className="h-4 w-4" />
                <span>Misiones · Elena</span>
              </div>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onQuestClose}
                aria-label="Cerrar misiones"
                data-testid="btn-quest-close"
                className="flex h-6 items-center gap-1 rounded-md bg-slate-700/80 px-2 text-[11px] font-semibold text-slate-100 transition active:scale-95"
              >
                <X className="h-3 w-3" />
                <span>Cerrar</span>
              </button>
            </div>
            <div className="flex max-h-52 flex-col gap-1.5 overflow-y-auto pr-0.5">
              {hud.quests.map((q) => (
                <div
                  key={q.id}
                  data-testid={`quest-item-${q.id}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-slate-800/70 px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-bold text-slate-100">
                      {q.title}
                    </div>
                    <div className="text-[11px] leading-tight text-slate-300">
                      {q.description}
                    </div>
                    <div className="mt-0.5 text-[10px] font-semibold text-amber-300/90">
                      {q.rewardLabel}
                    </div>
                  </div>
                  {q.status === 'AVAILABLE' && (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onQuestAccept(q.id)}
                      data-testid={`btn-accept-${q.id}`}
                      className="shrink-0 rounded-full bg-amber-400 px-3 py-1 text-[11px] font-extrabold text-slate-950 transition active:scale-95"
                    >
                      Aceptar
                    </button>
                  )}
                  {q.status === 'ACTIVE' && (
                    <span className="shrink-0 rounded-full bg-slate-700/90 px-2.5 py-1 text-[11px] font-bold text-sky-300">
                      {q.progress}/{q.targetCount}
                    </span>
                  )}
                  {q.status === 'READY_TO_TURN_IN' && (
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onQuestClaim(q.id)}
                      data-testid={`btn-claim-${q.id}`}
                      className="shrink-0 rounded-full bg-emerald-400 px-3 py-1 text-[11px] font-extrabold text-slate-950 transition active:scale-95"
                    >
                      Reclamar
                    </button>
                  )}
                  {q.status === 'COMPLETED' && (
                    <span className="shrink-0 rounded-full bg-emerald-900/70 px-2.5 py-1 text-[10px] font-bold text-emerald-300">
                      Lista
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Clean landscape Pause & Profile modal */}
      {hud.isPaused && (
        <div
          data-testid="pause-overlay"
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto fixed inset-0 z-30 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px]"
        >
          <div
            data-testid="pause-modal"
            className="flex max-h-[94dvh] w-full max-w-lg flex-col gap-2 overflow-y-auto rounded-2xl border border-white/15 p-3 text-slate-100 shadow-2xl sm:gap-2.5 sm:p-4"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.95)' }}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
              <div className="flex items-center gap-2">
                <Pause className="h-4 w-4 text-sky-300" />
                <h2 className="text-sm font-extrabold tracking-wide text-white">
                  Pausa · Perfil
                </h2>
              </div>
              <button
                type="button"
                onClick={onResume}
                aria-label="Cerrar pausa"
                data-testid="btn-pause-close"
                className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-800 text-slate-200 transition active:scale-95"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Identidad */}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-xl border border-white/10 bg-slate-800/70 px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Facción
                </div>
                <div
                  data-testid="profile-faction"
                  className="truncate text-xs font-bold text-white"
                >
                  {factionLabel}
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-slate-800/70 px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Rango
                </div>
                <div
                  data-testid="profile-rank"
                  className="truncate text-xs font-bold text-amber-300"
                >
                  {rankLabel}
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-slate-800/70 px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Méritos
                </div>
                <div
                  data-testid="profile-merits"
                  className="text-xs font-bold text-sky-300"
                >
                  {hud.profile.merits}
                </div>
              </div>
            </div>

            {/* Monedas de progreso (separadas) */}
            <div className="grid grid-cols-2 gap-2">
              <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-400/20 bg-emerald-950/35 px-3 py-1.5">
                <span className="text-[11px] font-semibold leading-tight text-emerald-200">
                  Puntos de Estadística
                </span>
                <span
                  data-testid="profile-stat-points"
                  className="shrink-0 text-sm font-extrabold text-emerald-300"
                >
                  {hud.profile.statPoints}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 rounded-xl border border-violet-400/20 bg-violet-950/35 px-3 py-1.5">
                <span className="text-[11px] font-semibold leading-tight text-violet-200">
                  Puntos de Habilidad
                </span>
                <span
                  data-testid="profile-skill-points"
                  className="shrink-0 text-sm font-extrabold text-violet-300"
                >
                  {hud.profile.skillPoints}
                </span>
              </div>
            </div>

            {/* Estadísticas base */}
            <div className="grid grid-cols-4 gap-1.5">
              <div className="rounded-xl border border-white/10 bg-slate-800/60 px-2 py-1.5 text-center">
                <div className="text-[10px] font-medium text-slate-400">Fuerza</div>
                <div className="text-sm font-extrabold text-white">
                  {hud.profile.stats.strength}
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-slate-800/60 px-2 py-1.5 text-center">
                <div className="text-[10px] font-medium text-slate-400">Estamina</div>
                <div className="text-sm font-extrabold text-white">
                  {hud.profile.stats.stamina}
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-slate-800/60 px-2 py-1.5 text-center">
                <div className="text-[10px] font-medium text-slate-400">Resistencia</div>
                <div className="text-sm font-extrabold text-white">
                  {hud.profile.stats.resistance}
                </div>
              </div>
              <div className="rounded-xl border border-white/10 bg-slate-800/60 px-2 py-1.5 text-center">
                <div className="text-[10px] font-medium text-slate-400">Agilidad</div>
                <div className="text-sm font-extrabold text-white">
                  {hud.profile.stats.agility}
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onReset}
                data-testid="btn-pause-reset"
                className="flex h-9 items-center gap-1.5 rounded-xl border border-white/15 bg-slate-800 px-4 text-xs font-bold text-slate-100 transition active:scale-95"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reiniciar</span>
              </button>
              <button
                type="button"
                onClick={onResume}
                data-testid="btn-pause-resume"
                className="flex h-9 items-center gap-1.5 rounded-xl bg-emerald-400 px-5 text-xs font-extrabold text-slate-950 shadow transition active:scale-95"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Reanudar</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clean landscape Marine Recruiter enlistment modal */}
      {hud.recruiterModalOpen && (
        <div
          data-testid="recruiter-overlay"
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto fixed inset-0 z-30 flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px]"
        >
          <div
            data-testid="recruiter-modal"
            className="flex max-h-[92dvh] w-full max-w-md flex-col gap-2.5 overflow-y-auto rounded-2xl border border-sky-300/30 p-3.5 text-slate-100 shadow-2xl sm:p-4"
            style={{ backgroundColor: 'rgba(15, 23, 42, 0.96)' }}
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
              <div className="flex items-center gap-2">
                <Anchor className="h-4 w-4 text-sky-300" />
                <h2 className="text-sm font-extrabold tracking-wide text-white">
                  Reclutador · {hud.recruiterName}
                </h2>
              </div>
              <button
                type="button"
                onClick={onRecruiterClose}
                aria-label="Cerrar reclutador"
                data-testid="btn-recruiter-close"
                className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-800 text-slate-200 transition active:scale-95"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            {hud.profile.faction === 'MARINE' ? (
              <>
                <p className="text-xs leading-relaxed text-slate-200">
                  ¡Saludos, <span className="font-bold text-amber-300">{rankLabel}</span>!
                  Mantén la disciplina en la base y sigue perfeccionando tu técnica física.
                </p>
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={onRecruiterClose}
                    data-testid="btn-recruiter-ok"
                    className="flex h-9 items-center rounded-xl bg-sky-400 px-5 text-xs font-extrabold text-slate-950 shadow transition active:scale-95"
                  >
                    Cerrar
                  </button>
                </div>
              </>
            ) : hud.profile.recruitmentStatus === 'IN_TRIAL' ? (
              <>
                <p className="text-xs leading-relaxed text-slate-200">
                  Tu inscripción a la prueba física de la Marina está <span className="font-bold text-emerald-300">activa</span>.
                  Prepárate para el circuito de agilidad, resistencia y combate cuerpo a cuerpo.
                </p>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onCancelMarineTrial}
                    data-testid="btn-recruiter-cancel-trial"
                    className="flex h-9 items-center rounded-xl border border-red-300/35 bg-red-950/55 px-4 text-xs font-bold text-red-200 transition active:scale-95"
                  >
                    Cancelar prueba
                  </button>
                  <button
                    type="button"
                    onClick={onRecruiterClose}
                    data-testid="btn-recruiter-continue"
                    className="flex h-9 items-center rounded-xl bg-emerald-400 px-5 text-xs font-extrabold text-slate-950 shadow transition active:scale-95"
                  >
                    Continuar
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-xs leading-relaxed text-slate-200">
                  ¿Listo para servir en la Marina? El examen de ingreso es una prueba física
                  con circuito de agilidad, resistencia y combate base{' '}
                  <span className="font-semibold text-sky-300">(sin armas de fuego)</span>.
                </p>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onRecruiterClose}
                    data-testid="btn-recruiter-later"
                    className="flex h-9 items-center rounded-xl border border-white/15 bg-slate-800 px-4 text-xs font-bold text-slate-100 transition active:scale-95"
                  >
                    Ahora no
                  </button>
                  <button
                    type="button"
                    onClick={onStartMarineTrial}
                    data-testid="btn-recruiter-start-trial"
                    className="flex h-9 items-center rounded-xl bg-sky-400 px-5 text-xs font-extrabold text-slate-950 shadow transition active:scale-95"
                  >
                    Iniciar prueba
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Spacer keeps top row at top and controls at bottom */}
      <div className="flex-1" />

      {/* BOTTOM CONTROLS: Left joystick | Right simple touch buttons */}
      <div
        className={`flex items-end justify-between transition-opacity ${
          hud.dead || overlayOpen ? 'pointer-events-none opacity-25' : ''
        }`}
      >
        {/* Left thumb: contextual Alistarse / Hablar / Misión buttons above translucent joystick */}
        <div className="flex flex-col items-start gap-2">
          <div className="flex items-center gap-2">
            {showRecruiterBtn && (
              <button
                type="button"
                aria-label={`${recruiterActionLabel} con ${hud.recruiterName}`}
                data-testid="btn-recruiter-open"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={onRecruiterOpen}
                className="pointer-events-auto flex h-10 touch-none items-center gap-1.5 rounded-full border-2 border-sky-200/95 px-3.5 text-xs font-extrabold tracking-wide text-white shadow-md transition active:scale-95"
                style={{ backgroundColor: 'rgba(30, 58, 95, 0.95)' }}
              >
                <Anchor className="h-3.5 w-3.5 text-sky-300" />
                <span>{recruiterActionLabel}</span>
              </button>
            )}
            {showQuestBtn && (
              <button
                type="button"
                aria-label="Abrir misiones"
                data-testid="btn-quest-open"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onQuestOpen();
                }}
                className="pointer-events-auto flex h-10 touch-none items-center gap-1.5 rounded-full border-2 px-3.5 text-xs font-extrabold tracking-wide text-slate-950 shadow-md transition active:scale-95"
                style={{
                  borderColor: hud.questHasReady
                    ? 'rgba(110, 231, 183, 0.95)'
                    : 'rgba(252, 211, 77, 0.95)',
                  backgroundColor: hud.questHasReady
                    ? 'rgba(52, 211, 153, 0.94)'
                    : 'rgba(251, 191, 36, 0.94)',
                }}
              >
                <ScrollText className="h-3.5 w-3.5" />
                <span>Misión</span>
              </button>
            )}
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
          </div>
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
