export type WorldViewMode = 'GLOBE' | 'SEA';

export type SeaId = 'EAST_BLUE' | 'WEST_BLUE' | 'NORTH_BLUE' | 'SOUTH_BLUE';

export interface SeaIsland {
  id: string;
  name: string;
  shortLabel: string;
  subtitle: string;
  description: string;
  seaId: SeaId;
  unlocked: boolean;
  /** World-space position in SeaView local coordinates (y = 0 is sea level) */
  position: { x: number; z: number };
}

export interface SeaRegion {
  id: SeaId;
  name: string;
  unlocked: boolean;
  /** Spherical coordinate on unit globe (degrees): lat in [-90, 90], lon in [-180, 180] */
  latDeg: number;
  lonDeg: number;
  accentHex: string;
  lockedMessage: string;
}

/**
 * Red Line spans the meridian ring at lon = 0° and lon = 180° (pole-to-pole).
 * Grand Line spans the equatorial band around lat = 0° (perpendicular to Red Line),
 * flanked on both sides by the Calm Belt (darker, tranquil bands).
 */
export const WORLD_BAND_ANGLES = {
  redLineHalfWidthDeg: 5.5,
  grandLineHalfLatDeg: 9.0,
  calmBeltOuterLatDeg: 16.5,
} as const;

export const SEA_REGIONS: readonly SeaRegion[] = [
  {
    id: 'EAST_BLUE',
    name: 'East Blue',
    unlocked: true,
    latDeg: 38,
    lonDeg: 90,
    accentHex: '#38bdf8',
    lockedMessage: '',
  },
  {
    id: 'NORTH_BLUE',
    name: 'North Blue',
    unlocked: false,
    latDeg: 38,
    lonDeg: -90,
    accentHex: '#818cf8',
    lockedMessage: 'North Blue aún no está disponible.',
  },
  {
    id: 'SOUTH_BLUE',
    name: 'South Blue',
    unlocked: false,
    latDeg: -38,
    lonDeg: -90,
    accentHex: '#2dd4bf',
    lockedMessage: 'South Blue aún no está disponible.',
  },
  {
    id: 'WEST_BLUE',
    name: 'West Blue',
    unlocked: false,
    latDeg: -38,
    lonDeg: 90,
    accentHex: '#60a5fa',
    lockedMessage: 'West Blue aún no está disponible.',
  },
] as const;

export const EAST_BLUE_ISLANDS: readonly SeaIsland[] = [
  {
    id: 'island_1_marine_base',
    name: 'Isla 1 — Base de la Marina',
    shortLabel: 'Isla 1',
    subtitle: 'Base de la Marina',
    description:
      'Puesto costero de reclutamiento y entrenamiento físico. Lista para conectar la escena jugable en el Paso 4B.',
    seaId: 'EAST_BLUE',
    unlocked: true,
    position: { x: 0, z: 0 },
  },
] as const;

export function getSeaById(id: SeaId): SeaRegion {
  return SEA_REGIONS.find((s) => s.id === id) ?? SEA_REGIONS[0];
}

export function getIslandsForSea(seaId: SeaId): readonly SeaIsland[] {
  return seaId === 'EAST_BLUE' ? EAST_BLUE_ISLANDS : [];
}

/**
 * Converts spherical (latDeg, lonDeg) to right-handed Three.js Cartesian coordinates.
 * Equator (lat = 0) lies on XZ plane (Grand Line).
 * Prime meridian (lon = 0 / 180) lies on YZ plane (Red Line, x = 0).
 */
export function latLonToCartesian(
  latDeg: number,
  lonDeg: number,
  radius = 1
): { x: number; y: number; z: number } {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const cosLat = Math.cos(lat);
  return {
    x: radius * cosLat * Math.sin(lon),
    y: radius * Math.sin(lat),
    z: radius * cosLat * Math.cos(lon),
  };
}
