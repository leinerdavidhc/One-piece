import { GYM_PROPS } from './gymKinematics';

export type NpcRole = 'GUARD' | 'CITIZEN' | 'FARMER';

export type NpcRoutinePhase =
  | 'WORK'
  | 'ROAM'
  | 'REST_BENCH'
  | 'FRESH_AIR'
  | 'SOCIALIZE';

export interface NpcNeeds {
  /** 0..100 — 100 rested, 0 exhausted */
  energy: number;
  /** 0..100 — 100 socially fulfilled, 0 lonely */
  social: number;
  /** 0..100 — 0 engaged, 100 bored */
  boredom: number;
}

export interface RoutineStation {
  id: string;
  x: number;
  z: number;
  yaw: number;
  label: string;
  bedIndex?: number;
}

export interface FarmBedState {
  id: string;
  growth: number; // 0.2 (sprout) .. 1.0 (ripe)
  watered: number; // 0 .. 1
}

export interface FarmZoneState {
  beds: [FarmBedState, FarmBedState];
  harvestCount: number;
}

export const FARM_STORAGE_KEY = 'animation_gym_farm_v1';

export const ROLE_LABELS: Record<NpcRole, string> = {
  GUARD: 'GUARD',
  CITIZEN: 'CITIZEN',
  FARMER: 'FARMER',
};

export const FARM_WORK_STATIONS: readonly RoutineStation[] = [
  {
    id: 'farm_tend_0',
    x: -6.2,
    z: 3.15,
    yaw: -Math.PI / 2,
    label: 'Cantero Oeste',
    bedIndex: 0,
  },
  {
    id: 'farm_tend_1',
    x: -6.2,
    z: 3.15,
    yaw: Math.PI / 2,
    label: 'Cantero Este',
    bedIndex: 1,
  },
  {
    id: 'farm_crate_drop',
    x: -6.2,
    z: 2.38,
    yaw: Math.PI,
    label: 'Caja Cosecha',
  },
];

export const GUARD_PATROL_STATIONS: readonly RoutineStation[] = [
  { id: 'guard_dummy', x: -1.85, z: -2.15, yaw: -2.4, label: 'Saco' },
  { id: 'guard_platform', x: 2.7, z: -1.15, yaw: Math.PI, label: 'Plataforma' },
  { id: 'guard_front', x: -2.2, z: 2.0, yaw: 0.4, label: 'Centro' },
];

export const FRESH_AIR_SPOTS: readonly RoutineStation[] = [
  { id: 'air_farm', x: GYM_PROPS.farm.restSpot.x, z: GYM_PROPS.farm.restSpot.z, yaw: 0.2, label: 'Mirador Granja' },
  { id: 'air_south', x: 0.2, z: 5.2, yaw: Math.PI, label: 'Zona Despejada' },
  { id: 'air_east', x: 4.8, z: 4.3, yaw: -0.6, label: 'Borde Este' },
];

export const INSPECT_POIS: readonly RoutineStation[] = [
  { id: 'poi_dummy', x: -1.9, z: -1.95, yaw: -2.35, label: 'Saco' },
  { id: 'poi_block', x: 1.0, z: 0.95, yaw: Math.PI, label: 'Bloque Medio' },
  { id: 'poi_platform', x: 2.9, z: -1.05, yaw: Math.PI, label: 'Plataforma' },
  { id: 'poi_farm', x: -4.15, z: 3.1, yaw: -Math.PI / 2, label: 'Huerto' },
];

export const FARMER_CHAT_LINES: readonly [string, string, string] = [
  'La cosecha de hoy va creciendo muy bien con este clima.',
  'Qué bueno ver el huerto junto al gimnasio, le da vida.',
  'Si siguen entrenando así, ¡se ganarán unas verduras frescas!',
];

export const GENERAL_CHAT_LINES: readonly [string, string, string] = [
  '¿Cómo vas con el entrenamiento hoy?',
  'Bien, descansando un momento en la banca.',
  'Excelente, seguimos practicando luego.',
];

export function createDefaultNeeds(role: NpcRole): NpcNeeds {
  if (role === 'FARMER') {
    return { energy: 84, social: 66, boredom: 20 };
  }
  if (role === 'GUARD') {
    return { energy: 90, social: 58, boredom: 32 };
  }
  return { energy: 78, social: 64, boredom: 42 };
}

export function createDefaultFarmState(): FarmZoneState {
  return {
    beds: [
      { id: 'farm_bed_0', growth: 0.52, watered: 0.65 },
      { id: 'farm_bed_1', growth: 0.78, watered: 0.45 },
    ],
    harvestCount: 0,
  };
}

function clamp100(v: number): number {
  return v < 0 ? 0 : v > 100 ? 100 : v;
}

/** Smoothly updates energy, social, and boredom needs according to current NPC action. */
export function stepNpcNeeds(
  needs: NpcNeeds,
  aiState: string,
  dt: number
): void {
  const safeDt = Math.max(0, Math.min(0.25, dt));
  if (aiState === 'KNOCKED_OUT') return;

  if (aiState === 'SITTING') {
    needs.energy = clamp100(needs.energy + 9.0 * safeDt);
    needs.boredom = clamp100(needs.boredom - 1.8 * safeDt);
    needs.social = clamp100(needs.social - 0.8 * safeDt);
  } else if (aiState === 'TAKE_BREATHER') {
    needs.energy = clamp100(needs.energy + 5.0 * safeDt);
    needs.boredom = clamp100(needs.boredom - 4.2 * safeDt);
    needs.social = clamp100(needs.social - 0.7 * safeDt);
  } else if (aiState === 'WORK_TEND' || aiState === 'WORK_HARVEST') {
    needs.energy = clamp100(needs.energy - 3.6 * safeDt);
    needs.boredom = clamp100(needs.boredom - 6.5 * safeDt);
    needs.social = clamp100(needs.social - 1.4 * safeDt);
  } else if (aiState === 'NPC_CHAT' || aiState === 'TALK') {
    needs.social = clamp100(needs.social + 15.0 * safeDt);
    needs.boredom = clamp100(needs.boredom - 5.5 * safeDt);
    needs.energy = clamp100(needs.energy - 0.4 * safeDt);
  } else if (aiState === 'INSPECT_POI') {
    needs.boredom = clamp100(needs.boredom - 5.0 * safeDt);
    needs.energy = clamp100(needs.energy - 0.9 * safeDt);
    needs.social = clamp100(needs.social - 1.1 * safeDt);
  } else if (aiState === 'FLEE' || aiState === 'FIGHT') {
    needs.energy = clamp100(needs.energy - 4.2 * safeDt);
    needs.boredom = clamp100(needs.boredom - 8.0 * safeDt);
  } else {
    needs.energy = clamp100(needs.energy - 0.9 * safeDt);
    needs.social = clamp100(needs.social - 1.5 * safeDt);
    needs.boredom = clamp100(needs.boredom + 2.6 * safeDt);
  }
}

/** Deterministic role-weighted schedule selector driven by needs. */
export function chooseNextRoutinePhase(
  role: NpcRole,
  needs: NpcNeeds,
  hasFreeBench: boolean,
  cycleSeed: number
): NpcRoutinePhase {
  if (needs.energy <= 36) {
    return hasFreeBench ? 'REST_BENCH' : 'FRESH_AIR';
  }
  if (needs.social <= 38) {
    return 'SOCIALIZE';
  }
  if (needs.boredom >= 66) {
    return cycleSeed % 2 === 0 ? 'FRESH_AIR' : 'ROAM';
  }
  if (role === 'FARMER') {
    const pick = Math.abs(Math.floor(cycleSeed)) % 5;
    if (pick <= 2) return 'WORK';
    if (pick === 3) return 'FRESH_AIR';
    return hasFreeBench ? 'REST_BENCH' : 'ROAM';
  }
  if (role === 'GUARD') {
    const pick = Math.abs(Math.floor(cycleSeed)) % 5;
    if (pick <= 1) return 'WORK';
    if (pick === 2) return 'ROAM';
    if (pick === 3) return 'FRESH_AIR';
    return hasFreeBench ? 'REST_BENCH' : 'ROAM';
  }
  // CITIZEN
  const pick = Math.abs(Math.floor(cycleSeed)) % 5;
  if (pick <= 1 && hasFreeBench) return 'REST_BENCH';
  if (pick === 2) return 'FRESH_AIR';
  return 'ROAM';
}

/** Passive crop growth & watering evaporation inside the compact farm zone. */
export function stepFarmState(farm: FarmZoneState, dt: number): void {
  const safeDt = Math.max(0, Math.min(0.25, dt));
  for (let i = 0; i < farm.beds.length; i++) {
    const bed = farm.beds[i];
    bed.watered = Math.max(0, bed.watered - 0.008 * safeDt);
    const rate = bed.watered > 0.2 ? 0.012 : 0.003;
    bed.growth = Math.min(1, bed.growth + rate * safeDt);
  }
}

export function applyFarmerWorkToBed(
  farm: FarmZoneState,
  bedIndex: number,
  mode: 'TEND' | 'HARVEST'
): void {
  const bed = farm.beds[bedIndex];
  if (!bed) return;
  if (mode === 'HARVEST') {
    bed.growth = 0.24;
    bed.watered = Math.min(1, bed.watered + 0.35);
    farm.harvestCount += 1;
  } else {
    bed.watered = 1.0;
    bed.growth = Math.min(1.0, bed.growth + 0.26);
  }
}

export function saveFarmState(farm: FarmZoneState): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(FARM_STORAGE_KEY, JSON.stringify(farm));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadFarmState(): FarmZoneState {
  const fallback = createDefaultFarmState();
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  try {
    const raw = window.localStorage.getItem(FARM_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<FarmZoneState>;
    if (!Array.isArray(parsed.beds) || parsed.beds.length < 2) return fallback;
    return {
      beds: [
        {
          id: 'farm_bed_0',
          growth: Math.max(0.2, Math.min(1, Number(parsed.beds[0]?.growth ?? 0.52))),
          watered: Math.max(0, Math.min(1, Number(parsed.beds[0]?.watered ?? 0.65))),
        },
        {
          id: 'farm_bed_1',
          growth: Math.max(0.2, Math.min(1, Number(parsed.beds[1]?.growth ?? 0.78))),
          watered: Math.max(0, Math.min(1, Number(parsed.beds[1]?.watered ?? 0.45))),
        },
      ],
      harvestCount: Math.max(0, Math.floor(Number(parsed.harvestCount ?? 0))),
    };
  } catch {
    return fallback;
  }
}
