export type PlayerFaction = 'CIVILIAN' | 'MARINE' | 'PIRATE' | 'REVOLUTIONARY';
export type RecruitmentStatus = 'NONE' | 'IN_TRIAL' | 'PASSED' | 'FAILED';

export interface PlayerStats {
  strength: number;
  stamina: number;
  resistance: number;
  agility: number;
}

export interface PlayerProfile {
  schemaVersion: number;
  faction: PlayerFaction;
  /** null mientras no pertenezca a la Marina; 1..MAX_MARINE_RANK cuando faction === 'MARINE' */
  marineRank: number | null;
  recruitmentStatus: RecruitmentStatus;
  merits: number;
  /** Moneda independiente para estadísticas físicas / entrenamiento */
  statPoints: number;
  /** Moneda independiente para técnicas / habilidades futuras */
  skillPoints: number;
  stats: PlayerStats;
}

export const PLAYER_PROFILE_SCHEMA_VERSION = 2;
export const PLAYER_PROFILE_STORAGE_KEY = 'animation_gym_player_profile_v1';

/** Catálogo oficial de rangos de la Marina (aplica únicamente cuando faction === 'MARINE') */
export const MARINE_RANKS: Readonly<Record<number, string>> = {
  1: 'Grumete / Recluta',
  2: 'Marinero',
  3: 'Marinero de Primera',
  4: 'Cabo',
  5: 'Sargento',
  6: 'Suboficial',
  7: 'Alférez',
  8: 'Teniente',
  9: 'Capitán de Corbeta',
  10: 'Capitán',
  11: 'Comodoro',
  12: 'Contralmirante',
  13: 'Vicealmirante',
  14: 'Almirante',
  15: 'Almirante de Flota',
} as const;

export const MIN_MARINE_RANK = 1;
export const MAX_MARINE_RANK = 15;

const VALID_FACTIONS: readonly PlayerFaction[] = [
  'CIVILIAN',
  'MARINE',
  'PIRATE',
  'REVOLUTIONARY',
];

const VALID_RECRUITMENT_STATUSES: readonly RecruitmentStatus[] = [
  'NONE',
  'IN_TRIAL',
  'PASSED',
  'FAILED',
];

function clampNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

function clampStatInt(value: unknown, fallback = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.floor(value));
}

export function clampMarineRank(rank: unknown): number | null {
  if (rank === null || rank === undefined) return null;
  if (typeof rank !== 'number' || !Number.isFinite(rank)) return null;
  return Math.max(MIN_MARINE_RANK, Math.min(MAX_MARINE_RANK, Math.floor(rank)));
}

export function getMarineRankName(rank: number | null): string | null {
  const safe = clampMarineRank(rank);
  if (safe === null) return null;
  return MARINE_RANKS[safe] ?? null;
}

const FACTION_LABELS: Readonly<Record<PlayerFaction, string>> = {
  CIVILIAN: 'Civil',
  MARINE: 'Marina',
  PIRATE: 'Pirata',
  REVOLUTIONARY: 'Revolucionario',
};

export function getFactionDisplayName(faction: PlayerFaction): string {
  return FACTION_LABELS[faction] ?? 'Civil';
}

export function createDefaultPlayerProfile(): PlayerProfile {
  return {
    schemaVersion: PLAYER_PROFILE_SCHEMA_VERSION,
    faction: 'CIVILIAN',
    marineRank: null,
    recruitmentStatus: 'NONE',
    merits: 0,
    statPoints: 0,
    skillPoints: 0,
    stats: {
      strength: 1,
      stamina: 1,
      resistance: 1,
      agility: 1,
    },
  };
}

/**
 * Computes base maxHp from profile stats without changing default balance:
 * at base resistance=1 this returns exactly baseMaxHp (100).
 */
export function computeProfileMaxHp(profile: PlayerProfile, baseMaxHp = 100): number {
  const extraLevels = Math.max(0, Math.floor(profile.stats.resistance) - 1);
  return baseMaxHp + extraLevels * 10;
}

/**
 * Computes base maxStamina from profile stats without changing default balance:
 * at base stamina=1 this returns exactly baseMaxStamina (100).
 */
export function computeProfileMaxStamina(
  profile: PlayerProfile,
  baseMaxStamina = 100
): number {
  const extraLevels = Math.max(0, Math.floor(profile.stats.stamina) - 1);
  return baseMaxStamina + extraLevels * 10;
}

export function setPlayerFaction(
  profile: PlayerProfile,
  faction: PlayerFaction
): PlayerProfile {
  if (!VALID_FACTIONS.includes(faction)) return profile;
  return {
    ...profile,
    faction,
    marineRank:
      faction === 'MARINE'
        ? (profile.marineRank ?? MIN_MARINE_RANK)
        : null,
    stats: { ...profile.stats },
  };
}

export function setMarineRank(
  profile: PlayerProfile,
  rank: number | null
): PlayerProfile {
  if (profile.faction !== 'MARINE') {
    return {
      ...profile,
      marineRank: null,
      stats: { ...profile.stats },
    };
  }
  return {
    ...profile,
    marineRank: clampMarineRank(rank) ?? MIN_MARINE_RANK,
    stats: { ...profile.stats },
  };
}

export function setRecruitmentStatus(
  profile: PlayerProfile,
  recruitmentStatus: RecruitmentStatus
): PlayerProfile {
  if (!VALID_RECRUITMENT_STATUSES.includes(recruitmentStatus)) return profile;
  return {
    ...profile,
    recruitmentStatus,
    stats: { ...profile.stats },
  };
}

/** Asciende a un Civil al rango inicial de la Marina (1: Grumete / Recluta) tras aprobar la prueba */
export function enlistAsMarine(profile: PlayerProfile): PlayerProfile {
  return {
    ...profile,
    faction: 'MARINE',
    marineRank: MIN_MARINE_RANK,
    recruitmentStatus: 'PASSED',
    stats: { ...profile.stats },
  };
}

export function addMerits(profile: PlayerProfile, amount: number): PlayerProfile {
  if (!Number.isFinite(amount)) return profile;
  return {
    ...profile,
    merits: Math.max(0, Math.floor(profile.merits + amount)),
    stats: { ...profile.stats },
  };
}

export function addStatPoints(profile: PlayerProfile, amount: number): PlayerProfile {
  if (!Number.isFinite(amount)) return profile;
  return {
    ...profile,
    statPoints: Math.max(0, Math.floor(profile.statPoints + amount)),
    stats: { ...profile.stats },
  };
}

export function addSkillPoints(profile: PlayerProfile, amount: number): PlayerProfile {
  if (!Number.isFinite(amount)) return profile;
  return {
    ...profile,
    skillPoints: Math.max(0, Math.floor(profile.skillPoints + amount)),
    stats: { ...profile.stats },
  };
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    return null;
  } catch {
    return null;
  }
}

export function savePlayerProfile(
  profile: PlayerProfile,
  storageKey = PLAYER_PROFILE_STORAGE_KEY
): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(storageKey, JSON.stringify(profile));
  } catch {
    // Offline-safe: ignore quota / privacy mode failures
  }
}

export function loadPlayerProfile(
  storageKey = PLAYER_PROFILE_STORAGE_KEY
): PlayerProfile {
  const fallback = createDefaultPlayerProfile();
  const storage = getSafeStorage();
  if (!storage) return fallback;

  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PlayerProfile> | null;
    if (!parsed || typeof parsed !== 'object') return fallback;

    // Reset safely if schemaVersion does not match current version
    if (parsed.schemaVersion !== PLAYER_PROFILE_SCHEMA_VERSION) {
      return fallback;
    }

    const faction = VALID_FACTIONS.includes(parsed.faction as PlayerFaction)
      ? (parsed.faction as PlayerFaction)
      : 'CIVILIAN';

    const marineRank =
      faction === 'MARINE'
        ? (clampMarineRank(parsed.marineRank) ?? MIN_MARINE_RANK)
        : null;

    const recruitmentStatus = VALID_RECRUITMENT_STATUSES.includes(
      parsed.recruitmentStatus as RecruitmentStatus
    )
      ? (parsed.recruitmentStatus as RecruitmentStatus)
      : 'NONE';

    const rawStats =
      parsed.stats && typeof parsed.stats === 'object' ? parsed.stats : undefined;

    return {
      schemaVersion: PLAYER_PROFILE_SCHEMA_VERSION,
      faction,
      marineRank,
      recruitmentStatus,
      merits: clampNonNegativeInt(parsed.merits, 0),
      statPoints: clampNonNegativeInt(parsed.statPoints, 0),
      skillPoints: clampNonNegativeInt(parsed.skillPoints, 0),
      stats: {
        strength: clampStatInt(rawStats?.strength, 1),
        stamina: clampStatInt(rawStats?.stamina, 1),
        resistance: clampStatInt(rawStats?.resistance, 1),
        agility: clampStatInt(rawStats?.agility, 1),
      },
    };
  } catch {
    return fallback;
  }
}

export function resetPlayerProfile(
  storageKey = PLAYER_PROFILE_STORAGE_KEY
): PlayerProfile {
  const fresh = createDefaultPlayerProfile();
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.removeItem(storageKey);
    } catch {
      // Offline-safe
    }
  }
  return fresh;
}
