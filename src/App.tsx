import React, { useEffect, useState } from 'react';
import {
  loadPlayerProfile,
  type PlayerProfile,
} from './game/systems/playerProfile';
import { WorldGlobeView } from './components/world/WorldGlobeView';
import { ProfilePauseModal } from './components/hud/ProfilePauseModal';

export function App() {
  const [isPaused, setIsPaused] = useState(false);
  const [profile, setProfile] = useState<PlayerProfile>(() => loadPlayerProfile());

  const openPause = () => {
    setProfile(loadPlayerProfile());
    setIsPaused(true);
  };

  const togglePause = () => {
    if (isPaused) {
      setIsPaused(false);
    } else {
      openPause();
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && !e.repeat) {
        if (isPaused) {
          setIsPaused(false);
        } else {
          setProfile(loadPlayerProfile());
          setIsPaused(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPaused]);

  return (
    <main className="relative h-[100dvh] w-[100vw] overflow-hidden bg-[#040916] select-none touch-none">
      <WorldGlobeView
        isPaused={isPaused}
        onPauseToggle={togglePause}
      />

      {isPaused && (
        <ProfilePauseModal
          profile={profile}
          onResume={() => setIsPaused(false)}
        />
      )}
    </main>
  );
}

export default App;
