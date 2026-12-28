export type QuestStatus = 'AVAILABLE' | 'ACTIVE' | 'READY_TO_TURN_IN' | 'COMPLETED';

export type QuestObjectiveType = 'HIT_DUMMY' | 'USE_TELEPORTER' | 'DEFEAT_NPC';

export interface QuestReward {
  healAmount: number;
  maxHpBonus: number;
  label: string;
}

export interface QuestDefinition {
  id: string;
  title: string;
  description: string;
  objectiveType: QuestObjectiveType;
  targetCount: number;
  reward: QuestReward;
}

export interface QuestProgressRecord {
  id: string;
  status: QuestStatus;
  progress: number;
  rewardClaimed: boolean;
}

export interface QuestSystemState {
  quests: Record<string, QuestProgressRecord>;
}

export interface QuestViewItem {
  id: string;
  title: string;
  description: string;
  status: QuestStatus;
  progress: number;
  targetCount: number;
  rewardLabel: string;
}

export const QUEST_STORAGE_KEY = 'animation_gym_quests_v1';

export const GYM_QUEST_DEFINITIONS: readonly QuestDefinition[] = [
  {
    id: 'q_bag_training',
    title: 'Calentamiento en el saco',
    description: 'Golpea el saco de boxeo 3 veces.',
    objectiveType: 'HIT_DUMMY',
    targetCount: 3,
    reward: {
      healAmount: 25,
      maxHpBonus: 10,
      label: '+10 HP máx · +25 HP',
    },
  },
  {
    id: 'q_teleport_jump',
    title: 'Salto de plataforma',
    description: 'Usa un portal de altura 1 vez.',
    objectiveType: 'USE_TELEPORTER',
    targetCount: 1,
    reward: {
      healAmount: 30,
      maxHpBonus: 15,
      label: '+15 HP máx · +30 HP',
    },
  },
  {
    id: 'q_combat_trial',
    title: 'Prueba de combate',
    description: 'Derrota a un NPC del gimnasio 1 vez.',
    objectiveType: 'DEFEAT_NPC',
    targetCount: 1,
    reward: {
      healAmount: 100,
      maxHpBonus: 20,
      label: '+20 HP máx · Cura total',
    },
  },
] as const;

export function getQuestDefinition(questId: string): QuestDefinition | undefined {
  return GYM_QUEST_DEFINITIONS.find((q) => q.id === questId);
}

export function createDefaultQuestState(): QuestSystemState {
  const quests: Record<string, QuestProgressRecord> = {};
  for (let i = 0; i < GYM_QUEST_DEFINITIONS.length; i++) {
    const def = GYM_QUEST_DEFINITIONS[i];
    quests[def.id] = {
      id: def.id,
      status: 'AVAILABLE',
      progress: 0,
      rewardClaimed: false,
    };
  }
  return { quests };
}

export function acceptQuest(state: QuestSystemState, questId: string): boolean {
  const rec = state.quests[questId];
  const def = getQuestDefinition(questId);
  if (!rec || !def || rec.status !== 'AVAILABLE') return false;
  rec.status = 'ACTIVE';
  rec.progress = Math.min(def.targetCount, Math.max(0, rec.progress));
  return true;
}

export function recordQuestEvent(
  state: QuestSystemState,
  objectiveType: QuestObjectiveType,
  amount = 1
): { changed: boolean; newlyReadyIds: string[] } {
  const step = Math.max(1, Math.floor(amount));
  let changed = false;
  const newlyReadyIds: string[] = [];

  for (let i = 0; i < GYM_QUEST_DEFINITIONS.length; i++) {
    const def = GYM_QUEST_DEFINITIONS[i];
    if (def.objectiveType !== objectiveType) continue;
    const rec = state.quests[def.id];
    if (!rec || rec.status !== 'ACTIVE') continue;
    const nextProgress = Math.min(def.targetCount, rec.progress + step);
    if (nextProgress !== rec.progress) {
      rec.progress = nextProgress;
      changed = true;
    }
    if (rec.progress >= def.targetCount) {
      rec.status = 'READY_TO_TURN_IN';
      newlyReadyIds.push(def.id);
      changed = true;
    }
  }

  return { changed, newlyReadyIds };
}

export function claimQuestReward(
  state: QuestSystemState,
  questId: string
): { claimed: boolean; reward: QuestReward | null } {
  const rec = state.quests[questId];
  const def = getQuestDefinition(questId);
  if (!rec || !def || rec.status !== 'READY_TO_TURN_IN' || rec.rewardClaimed) {
    return { claimed: false, reward: null };
  }
  rec.status = 'COMPLETED';
  rec.rewardClaimed = true;
  rec.progress = def.targetCount;
  return { claimed: true, reward: def.reward };
}

export function computeClaimedMaxHpBonus(state: QuestSystemState): number {
  let bonus = 0;
  for (let i = 0; i < GYM_QUEST_DEFINITIONS.length; i++) {
    const def = GYM_QUEST_DEFINITIONS[i];
    const rec = state.quests[def.id];
    if (rec && rec.status === 'COMPLETED' && rec.rewardClaimed) {
      bonus += def.reward.maxHpBonus;
    }
  }
  return bonus;
}

export function buildQuestViewList(state: QuestSystemState): QuestViewItem[] {
  return GYM_QUEST_DEFINITIONS.map((def) => {
    const rec = state.quests[def.id] ?? {
      id: def.id,
      status: 'AVAILABLE' as QuestStatus,
      progress: 0,
      rewardClaimed: false,
    };
    return {
      id: def.id,
      title: def.title,
      description: def.description,
      status: rec.status,
      progress: rec.progress,
      targetCount: def.targetCount,
      rewardLabel: def.reward.label,
    };
  });
}

export function hasQuestStatus(state: QuestSystemState, status: QuestStatus): boolean {
  for (let i = 0; i < GYM_QUEST_DEFINITIONS.length; i++) {
    const rec = state.quests[GYM_QUEST_DEFINITIONS[i].id];
    if (rec && rec.status === status) return true;
  }
  return false;
}

export function saveQuestState(state: QuestSystemState, storageKey = QUEST_STORAGE_KEY): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Offline-safe
  }
}

export function loadQuestState(storageKey = QUEST_STORAGE_KEY): QuestSystemState {
  const fresh = createDefaultQuestState();
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fresh;
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fresh;
    const parsed = JSON.parse(raw) as Partial<QuestSystemState>;
    if (!parsed || typeof parsed !== 'object' || !parsed.quests) return fresh;

    const validStatuses: QuestStatus[] = [
      'AVAILABLE',
      'ACTIVE',
      'READY_TO_TURN_IN',
      'COMPLETED',
    ];
    for (let i = 0; i < GYM_QUEST_DEFINITIONS.length; i++) {
      const def = GYM_QUEST_DEFINITIONS[i];
      const p = parsed.quests[def.id];
      if (!p || typeof p !== 'object') continue;
      const status = validStatuses.includes(p.status as QuestStatus)
        ? (p.status as QuestStatus)
        : 'AVAILABLE';
      const progress = Number.isFinite(p.progress)
        ? Math.max(0, Math.min(def.targetCount, Math.floor(Number(p.progress))))
        : 0;
      const rewardClaimed = status === 'COMPLETED' && Boolean(p.rewardClaimed);
      fresh.quests[def.id] = {
        id: def.id,
        status,
        progress: status === 'COMPLETED' ? def.targetCount : progress,
        rewardClaimed,
      };
    }
    return fresh;
  } catch {
    return fresh;
  }
}

export function clearQuestState(storageKey = QUEST_STORAGE_KEY): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(storageKey);
  } catch {
    // Offline-safe
  }
}
