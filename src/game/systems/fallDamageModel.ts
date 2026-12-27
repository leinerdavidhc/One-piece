/**
 * Pure decoupled progressive fall damage & landing severity model.
 * Zero Three.js dependencies so all math is deterministically testable via node:test.
 */

export type FallTier = 'NONE' | 'ABSORB' | 'STAGGER' | 'DEAD';

export interface FallModelConfig {
  defaultMaxHp: number;
  safeFallHeight: number; // m -> drops below this stay normal jump landings (0 fall damage)
  softDamageStartHeight: number; // m -> heights above this ramp progressive HP damage
  lethalFallHeight: number; // m -> reference lethal drop height (kills default 100 HP unmitigated)
  superLethalFallHeight: number; // m -> instant FALL_DEATH regardless of HP/mitigation
  absorbTriggerSpeed: number; // m/s fallback trigger when dropping briskly
  lethalFallSpeed: number; // m/s fallback lethal speed
  superLethalFallSpeed: number; // m/s instant FALL_DEATH speed fallback
  baseLethalDamage: number; // raw HP damage at lethalFallHeight (before armorOrReduction)
  damageCurvePower: number; // >1 gives gentle low falls and steeper dangerous heights
  actionLockDamageRatio: number; // lock GOLPE/PATADA/SLIDE/SALTAR only when damageRatio >= threshold
  absorbMinDuration: number; // s at severity ≈ 0
  absorbMaxDuration: number; // s at severity ≈ 1 (non-lethal)
  staggerExtraDuration: number; // s extra recovery scaling smoothly with damageRatio above lock threshold
  deathDuration: number; // s monotonic damped collapse (zero spring bounce)
  teleportCooldown: number; // s anti-loop cooldown on base platform teleporters
}

export const FALL_MODEL_CONFIG: FallModelConfig = {
  defaultMaxHp: 100,
  safeFallHeight: 2.0,
  softDamageStartHeight: 3.1,
  lethalFallHeight: 7.0,
  superLethalFallHeight: 11.0,
  absorbTriggerSpeed: 9.4,
  lethalFallSpeed: 17.5,
  superLethalFallSpeed: 22.0,
  baseLethalDamage: 100,
  damageCurvePower: 1.15,
  actionLockDamageRatio: 0.2,
  absorbMinDuration: 0.24,
  absorbMaxDuration: 0.92,
  staggerExtraDuration: 0.22,
  deathDuration: 0.72,
  teleportCooldown: 0.8,
};

export interface FallDamageInput {
  fallDistance: number;
  impactSpeed: number;
  hp: number;
  maxHp: number;
  armorOrReduction?: number; // optional future mitigation fraction in [0, 1]
}

export interface FallDamageResult {
  tier: FallTier;
  fallDamage: number;
  rawDamage: number;
  damageRatio: number; // fallDamage / Math.max(1, maxHp)
  heightRatio: number; // clamp01((fallDistance - safe) / (lethal - safe))
  severity: number; // clamp01(Math.max(heightRatio * 0.75, damageRatio * 1.15))
  duration: number; // continuous landing absorption/recovery duration (s)
  locksActions: boolean; // true only when non-lethal and damageRatio >= actionLockDamageRatio
  isLethal: boolean;
}

export function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

export function smoothStep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/**
 * Evaluates progressive fall damage, severity ratios, recovery duration,
 * action-lock gating, and lethal FALL_DEATH outcome.
 */
export function evaluateFallDamage(
  input: FallDamageInput,
  cfg: FallModelConfig = FALL_MODEL_CONFIG
): FallDamageResult {
  const d = Math.max(0, input.fallDistance);
  const v = Math.max(0, input.impactSpeed);
  const safeMaxHp = Math.max(1, input.maxHp);
  const safeHp = Math.max(0, input.hp);
  const reduction = clamp01(input.armorOrReduction ?? 0);

  const triggered = d >= cfg.safeFallHeight || v >= cfg.absorbTriggerSpeed;
  if (!triggered) {
    return {
      tier: 'NONE',
      fallDamage: 0,
      rawDamage: 0,
      damageRatio: 0,
      heightRatio: 0,
      severity: 0,
      duration: 0,
      locksActions: false,
      isLethal: false,
    };
  }

  // Height ratio maps [safeFallHeight .. lethalFallHeight] -> [0 .. 1]
  const heightSpan = Math.max(0.5, cfg.lethalFallHeight - cfg.safeFallHeight);
  const heightRatio = clamp01((d - cfg.safeFallHeight) / heightSpan);

  // Progressive raw damage: 0 below softDamageStartHeight, escalating smoothly up & past lethalFallHeight
  let rawDamage = 0;
  if (d >= cfg.softDamageStartHeight) {
    const dmgSpan = Math.max(0.5, cfg.lethalFallHeight - cfg.softDamageStartHeight);
    const dmgT = Math.max(0, (d - cfg.softDamageStartHeight) / dmgSpan);
    if (dmgT < 1) {
      // Starts gently around ~18 HP at 3.1m, climbs smoothly toward 86 HP just below 7.0m
      rawDamage = 18 + 68 * Math.pow(dmgT, cfg.damageCurvePower);
    } else {
      // Lethal band: reaches 100 HP at 7.0m and continues scaling (so 8.4m hits ~117 raw HP)
      rawDamage = cfg.baseLethalDamage + (dmgT - 1) * 48;
    }
  } else if (v >= cfg.lethalFallSpeed) {
    rawDamage = cfg.baseLethalDamage;
  }

  const fallDamage = rawDamage > 0 ? Math.max(0, Math.round(rawDamage * (1 - reduction))) : 0;
  const damageRatio = fallDamage / safeMaxHp;
  const severity = clamp01(Math.max(heightRatio * 0.75, damageRatio * 1.15));

  const isSuperLethal =
    d >= cfg.superLethalFallHeight || v >= cfg.superLethalFallSpeed;
  const isLethal = isSuperLethal || (fallDamage > 0 && safeHp - fallDamage <= 0);

  if (isLethal) {
    return {
      tier: 'DEAD',
      fallDamage: Math.max(0, Math.min(safeHp, fallDamage > 0 ? fallDamage : safeHp)),
      rawDamage: Math.round(rawDamage),
      damageRatio: clamp01(damageRatio),
      heightRatio,
      severity: 1,
      duration: cfg.deathDuration,
      locksActions: true,
      isLethal: true,
    };
  }

  const locksActions = damageRatio >= cfg.actionLockDamageRatio;
  const sevEase = smoothStep01(severity);
  const lockExcess = locksActions
    ? clamp01((damageRatio - cfg.actionLockDamageRatio) / Math.max(0.1, 1 - cfg.actionLockDamageRatio))
    : 0;
  const duration =
    cfg.absorbMinDuration +
    (cfg.absorbMaxDuration - cfg.absorbMinDuration) * sevEase +
    (locksActions ? cfg.staggerExtraDuration * (0.35 + 0.65 * lockExcess) : 0);

  return {
    tier: locksActions ? 'STAGGER' : 'ABSORB',
    fallDamage,
    rawDamage: Math.round(rawDamage),
    damageRatio,
    heightRatio,
    severity,
    duration,
    locksActions,
    isLethal: false,
  };
}
