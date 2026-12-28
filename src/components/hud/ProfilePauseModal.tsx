import React from 'react';
import { Pause, Play, X } from 'lucide-react';
import {
  getFactionDisplayName,
  getMarineRankName,
  type PlayerProfile,
} from '../../game/systems/playerProfile';

interface ProfilePauseModalProps {
  profile: PlayerProfile;
  onResume: () => void;
}

export const ProfilePauseModal: React.FC<ProfilePauseModalProps> = ({
  profile,
  onResume,
}) => {
  const factionLabel = getFactionDisplayName(profile.faction);
  const rankLabel =
    profile.faction === 'MARINE'
      ? (getMarineRankName(profile.marineRank) ?? 'Sin rango')
      : 'Sin rango';

  return (
    <div
      data-testid="pause-overlay"
      onPointerDown={(e) => e.stopPropagation()}
      className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center p-3"
      style={{ backgroundColor: 'rgba(2, 6, 23, 0.72)' }}
    >
      <div
        data-testid="pause-modal"
        className="flex max-h-[94dvh] w-full max-w-lg flex-col gap-2 overflow-y-auto rounded-2xl border border-white/15 p-3 text-slate-100 shadow-2xl sm:gap-2.5 sm:p-4"
        style={{ backgroundColor: 'rgba(15, 23, 42, 0.96)' }}
      >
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
          <div className="rounded-xl border border-white/10 bg-slate-800/75 px-2.5 py-1.5">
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
          <div className="rounded-xl border border-white/10 bg-slate-800/75 px-2.5 py-1.5">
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
          <div className="rounded-xl border border-white/10 bg-slate-800/75 px-2.5 py-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Méritos
            </div>
            <div
              data-testid="profile-merits"
              className="text-xs font-bold text-sky-300"
            >
              {profile.merits}
            </div>
          </div>
        </div>

        {/* Monedas separadas */}
        <div className="grid grid-cols-2 gap-2">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-400/25 bg-emerald-950/40 px-3 py-1.5">
            <span className="text-[11px] font-semibold leading-tight text-emerald-200">
              Puntos de Estadística
            </span>
            <span
              data-testid="profile-stat-points"
              className="shrink-0 text-sm font-extrabold text-emerald-300"
            >
              {profile.statPoints}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 rounded-xl border border-violet-400/25 bg-violet-950/40 px-3 py-1.5">
            <span className="text-[11px] font-semibold leading-tight text-violet-200">
              Puntos de Habilidad
            </span>
            <span
              data-testid="profile-skill-points"
              className="shrink-0 text-sm font-extrabold text-violet-300"
            >
              {profile.skillPoints}
            </span>
          </div>
        </div>

        {/* Estadísticas base */}
        <div className="grid grid-cols-4 gap-1.5">
          <div className="rounded-xl border border-white/10 bg-slate-800/65 px-2 py-1.5 text-center">
            <div className="text-[10px] font-medium text-slate-400">Fuerza</div>
            <div className="text-sm font-extrabold text-white">
              {profile.stats.strength}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-slate-800/65 px-2 py-1.5 text-center">
            <div className="text-[10px] font-medium text-slate-400">Estamina</div>
            <div className="text-sm font-extrabold text-white">
              {profile.stats.stamina}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-slate-800/65 px-2 py-1.5 text-center">
            <div className="text-[10px] font-medium text-slate-400">Resistencia</div>
            <div className="text-sm font-extrabold text-white">
              {profile.stats.resistance}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-slate-800/65 px-2 py-1.5 text-center">
            <div className="text-[10px] font-medium text-slate-400">Agilidad</div>
            <div className="text-sm font-extrabold text-white">
              {profile.stats.agility}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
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
  );
};
