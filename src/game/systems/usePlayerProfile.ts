import { useCallback, useState } from 'react';
import {
  PLAYER_PROFILE_STORAGE_KEY,
  addMerits as addMeritsPure,
  addSkillPoints as addSkillPointsPure,
  addStatPoints as addStatPointsPure,
  enlistAsMarine as enlistAsMarinePure,
  loadPlayerProfile,
  resetPlayerProfile,
  savePlayerProfile,
  setMarineRank as setMarineRankPure,
  setPlayerFaction as setPlayerFactionPure,
  setRecruitmentStatus as setRecruitmentStatusPure,
  type PlayerFaction,
  type PlayerProfile,
  type RecruitmentStatus,
} from './playerProfile';

export function usePlayerProfile(storageKey = PLAYER_PROFILE_STORAGE_KEY) {
  const [profile, setProfile] = useState<PlayerProfile>(() =>
    loadPlayerProfile(storageKey)
  );

  const updateProfile = useCallback(
    (updater: (prev: PlayerProfile) => PlayerProfile) => {
      setProfile((prev) => {
        const next = updater(prev);
        if (next !== prev) {
          savePlayerProfile(next, storageKey);
        }
        return next;
      });
    },
    [storageKey]
  );

  const enlistAsMarine = useCallback(
    () => updateProfile((prev) => enlistAsMarinePure(prev)),
    [updateProfile]
  );

  const setRecruitmentStatus = useCallback(
    (status: RecruitmentStatus) =>
      updateProfile((prev) => setRecruitmentStatusPure(prev, status)),
    [updateProfile]
  );

  const addMerits = useCallback(
    (amount: number) => updateProfile((prev) => addMeritsPure(prev, amount)),
    [updateProfile]
  );

  const addStatPoints = useCallback(
    (amount: number) => updateProfile((prev) => addStatPointsPure(prev, amount)),
    [updateProfile]
  );

  const addSkillPoints = useCallback(
    (amount: number) => updateProfile((prev) => addSkillPointsPure(prev, amount)),
    [updateProfile]
  );

  const setMarineRank = useCallback(
    (rank: number | null) =>
      updateProfile((prev) => setMarineRankPure(prev, rank)),
    [updateProfile]
  );

  const setFaction = useCallback(
    (faction: PlayerFaction) =>
      updateProfile((prev) => setPlayerFactionPure(prev, faction)),
    [updateProfile]
  );

  const resetProfile = useCallback(() => {
    const fresh = resetPlayerProfile(storageKey);
    setProfile(fresh);
    return fresh;
  }, [storageKey]);

  return {
    profile,
    enlistAsMarine,
    setRecruitmentStatus,
    addMerits,
    addStatPoints,
    addSkillPoints,
    setMarineRank,
    setFaction,
    resetProfile,
  };
}
