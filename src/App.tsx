import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import {
  loadPlayerProfile,
  type PlayerProfile,
} from './game/systems/playerProfile';
import { WorldGlobeView } from './components/world/WorldGlobeView';
import { DawnIslandScene } from './components/world/DawnIslandScene';
import { ProfilePauseModal } from './components/hud/ProfilePauseModal';

type SceneMode = 'globe' | 'dawn_terrain';

export function App() {
  const [sceneMode, setSceneMode] = useState<SceneMode>('globe');
  const [returnedFromDawn, setReturnedFromDawn] = useState(false);
  const [fading, setFading] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [profile, setProfile] = useState<PlayerProfile>(() => loadPlayerProfile());
  const transitionTimerRef = useRef<number | null>(null);

  const transitionTo = useCallback((next: SceneMode) => {
    if (transitionTimerRef.current !== null) return;
    setFading(true);
    transitionTimerRef.current = window.setTimeout(() => {
      if (next === 'globe') {
        setReturnedFromDawn(true);
      }
      setSceneMode(next);
      window.setTimeout(() => {
        setFading(false);
        transitionTimerRef.current = null;
      }, 60);
    }, 360);
  }, []);

  const handleEnterDawnTerrain = useCallback(() => {
    transitionTo('dawn_terrain');
  }, [transitionTo]);

  const handleExitToGlobe = useCallback(() => {
    transitionTo('globe');
  }, [transitionTo]);

  useEffect(() => {
    return () => {
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
      }
    };
  }, []);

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
      {sceneMode === 'globe' ? (
        <WorldGlobeView
          isPaused={isPaused}
          onPauseToggle={togglePause}
          onEnterDawnTerrain={handleEnterDawnTerrain}
          initialFocusDawn={returnedFromDawn}
          initialAltitude={returnedFromDawn ? 0.65 : undefined}
        />
      ) : (
        <>
          <DawnIslandScene
            isPaused={isPaused}
            onExitToGlobe={handleExitToGlobe}
          />
          <div className="pointer-events-none fixed inset-0 z-20 flex items-start justify-end p-2.5 sm:p-3 [padding-top:max(0.6rem,env(safe-area-inset-top))] [padding-right:max(0.75rem,env(safe-area-inset-right))]">
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={togglePause}
              aria-label={isPaused ? 'Reanudar juego' : 'Pausar juego'}
              data-testid="btn-pause"
              className="pointer-events-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 text-slate-100 shadow-sm transition active:scale-95"
              style={{ backgroundColor: 'rgba(10, 18, 36, 0.72)' }}
            >
              {isPaused ? (
                <Play className="h-4 w-4 fill-current" />
              ) : (
                <Pause className="h-4 w-4 fill-current" />
              )}
            </button>
          </div>
        </>
      )}

      {isPaused && (
        <ProfilePauseModal
          profile={profile}
          onResume={() => setIsPaused(false)}
        />
      )}

      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-40 transition-opacity duration-350"
        style={{
          backgroundColor: sceneMode === 'dawn_terrain' ? '#CBEBFF' : '#050914',
          opacity: fading ? 1 : 0,
        }}
      />
    </main>
  );
}

export default App;
