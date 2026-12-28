import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {CompletionModal} from './components/CompletionModal';
import {
  GameViewport,
  type GameViewportHandle,
  type MissPulse,
} from './components/GameViewport';
import {LevelSelect} from './components/LevelSelect';
import {OfflineIndicator} from './components/OfflineIndicator';
import {TopHud} from './components/TopHud';
import {
  discoverDirectoryLevels,
  importAndCachePngFile,
  loadCachedCustomLevels,
  removeCachedCustomLevel,
} from './lib/levels';
import {hitTestTargets} from './lib/pngLevelParser';
import {
  loadProgressMap,
  loadSoundMuted,
  persistProgressMap,
  persistSoundMuted,
} from './lib/progress';
import {playCompleteSound, playFoundSound, playMissSound} from './lib/sound';
import type {LoadedLevel, ProgressMap} from './types/level';

const HELP_NUDGE_THRESHOLD_MS = 40_000;
const ACTIVE_SEARCH_WINDOW_MS = 6_000;

export default function App() {
  const viewportRef = useRef<GameViewportHandle | null>(null);
  const missIdCounterRef = useRef(1);
  const missTimeoutsRef = useRef<Map<number, number>>(new Map());
  const nudgeTimeoutRef = useRef<number | null>(null);
  const searchTrackerRef = useRef<{
    activeMs: number;
    lastInteractionAt: number | null;
    pendingTimer: number | null;
  }>({
    activeMs: 0,
    lastInteractionAt: null,
    pendingTimer: null,
  });

  const [directoryLevels, setDirectoryLevels] = useState<LoadedLevel[]>([]);
  const [customLevels, setCustomLevels] = useState<LoadedLevel[]>([]);
  const [activeCatalogId, setActiveCatalogId] = useState<string | null>(null);
  const [loadingLevels, setLoadingLevels] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const [progressMap, setProgressMap] = useState<ProgressMap>(() =>
    loadProgressMap(),
  );
  const [muted, setMuted] = useState<boolean>(() => loadSoundMuted());
  const [helpEnabled, setHelpEnabled] = useState<boolean>(false);
  const [helpNudgeGlow, setHelpNudgeGlow] = useState<boolean>(false);
  const [showCompletionModal, setShowCompletionModal] =
    useState<boolean>(false);

  const [missPulses, setMissPulses] = useState<MissPulse[]>([]);
  const [nudgedFoundId, setNudgedFoundId] = useState<string | null>(null);

  const allLevels = useMemo(
    () => [...directoryLevels, ...customLevels],
    [directoryLevels, customLevels],
  );

  const activeLevel: LoadedLevel | null = useMemo(
    () =>
      activeCatalogId
        ? (allLevels.find((l) => l.catalogId === activeCatalogId) ?? null)
        : null,
    [allLevels, activeCatalogId],
  );

  const resetSearchTracker = useCallback(() => {
    const tracker = searchTrackerRef.current;
    if (tracker.pendingTimer !== null) {
      window.clearTimeout(tracker.pendingTimer);
      tracker.pendingTimer = null;
    }
    tracker.activeMs = 0;
    tracker.lastInteractionAt = null;
    setHelpNudgeGlow(false);
  }, []);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      for (const timer of missTimeoutsRef.current.values()) {
        window.clearTimeout(timer);
      }
      missTimeoutsRef.current.clear();
      if (nudgeTimeoutRef.current !== null) {
        window.clearTimeout(nudgeTimeoutRef.current);
      }
      if (searchTrackerRef.current.pendingTimer !== null) {
        window.clearTimeout(searchTrackerRef.current.pendingTimer);
      }
    };
  }, []);

  // Discover compatible PNGs from level directory & hydrate cached uploads from IndexedDB
  const loadAllAvailableLevels = useCallback(async (signal?: AbortSignal) => {
    setLoadingLevels(true);
    setLoadError(null);

    try {
      const [dirResult, customResult] = await Promise.allSettled([
        discoverDirectoryLevels(signal),
        loadCachedCustomLevels(),
      ]);

      if (signal?.aborted) return;

      if (dirResult.status === 'fulfilled') {
        setDirectoryLevels((prev) => {
          prev.forEach((l) => URL.revokeObjectURL(l.imageUrl));
          return dirResult.value;
        });
      } else {
        setLoadError(
          dirResult.reason instanceof Error
            ? dirResult.reason.message
            : 'Unable to scan level directory.',
        );
      }

      if (customResult.status === 'fulfilled') {
        setCustomLevels((prev) => {
          prev.forEach((l) => URL.revokeObjectURL(l.imageUrl));
          return customResult.value;
        });
      }

      setLoadingLevels(false);
    } catch (err) {
      if (signal?.aborted) return;
      setLoadError(
        err instanceof Error ? err.message : 'Unable to load levels.',
      );
      setLoadingLevels(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadAllAvailableLevels(controller.signal);
    return () => controller.abort();
  }, [loadAllAvailableLevels]);

  const activeProgressKey = activeLevel?.progressKey ?? '';
  const totalTargets = activeLevel?.metadata.targets.length ?? 0;

  const foundIds = useMemo(() => {
    if (!activeLevel) return new Set<string>();
    const validIds = new Set(activeLevel.metadata.targets.map((t) => t.id));
    const saved = progressMap[activeLevel.progressKey]?.foundIds ?? [];
    return new Set(saved.filter((id) => validIds.has(id)));
  }, [activeLevel, progressMap]);

  // Determine the next level to offer when the current level is completed
  const nextLevel = useMemo(() => {
    if (!activeLevel || allLevels.length <= 1) return null;
    const currentIdx = allLevels.findIndex(
      (l) => l.catalogId === activeLevel.catalogId,
    );
    if (currentIdx === -1) return null;

    // Prefer the next uncompleted level in cyclic order
    for (let offset = 1; offset < allLevels.length; offset++) {
      const candidate = allLevels[(currentIdx + offset) % allLevels.length];
      const validIds = new Set(candidate.metadata.targets.map((t) => t.id));
      const foundCount = (
        progressMap[candidate.progressKey]?.foundIds ?? []
      ).filter((id) => validIds.has(id)).length;
      if (foundCount < candidate.metadata.targets.length) {
        return candidate;
      }
    }

    // Otherwise simply advance to the next level in the list
    return allLevels[(currentIdx + 1) % allLevels.length];
  }, [activeLevel, allLevels, progressMap]);

  const clearMissPulses = useCallback(() => {
    for (const timer of missTimeoutsRef.current.values()) {
      window.clearTimeout(timer);
    }
    missTimeoutsRef.current.clear();
    setMissPulses([]);
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      persistSoundMuted(next);
      return next;
    });
  }, []);

  const handleUserInteraction = useCallback(() => {
    if (
      !activeLevel ||
      helpEnabled ||
      showCompletionModal ||
      foundIds.size >= totalTargets
    ) {
      return;
    }

    const tracker = searchTrackerRef.current;
    const now = performance.now();

    if (tracker.lastInteractionAt !== null) {
      const delta = now - tracker.lastInteractionAt;
      if (delta > 0 && delta <= ACTIVE_SEARCH_WINDOW_MS) {
        tracker.activeMs += delta;
      }
    }
    tracker.lastInteractionAt = now;

    if (tracker.pendingTimer !== null) {
      window.clearTimeout(tracker.pendingTimer);
      tracker.pendingTimer = null;
    }

    if (tracker.activeMs >= HELP_NUDGE_THRESHOLD_MS) {
      setHelpNudgeGlow(true);
      return;
    }

    const remainingMs = HELP_NUDGE_THRESHOLD_MS - tracker.activeMs;
    const waitMs = Math.min(ACTIVE_SEARCH_WINDOW_MS, remainingMs);
    const scheduledAt = now;

    tracker.pendingTimer = window.setTimeout(() => {
      tracker.pendingTimer = null;
      const elapsed = performance.now() - scheduledAt;
      tracker.activeMs += Math.min(ACTIVE_SEARCH_WINDOW_MS, elapsed);
      tracker.lastInteractionAt = null;
      if (tracker.activeMs >= HELP_NUDGE_THRESHOLD_MS) {
        setHelpNudgeGlow(true);
      }
    }, waitMs);
  }, [activeLevel, helpEnabled, showCompletionModal, foundIds.size, totalTargets]);

  const handleToggleHelp = useCallback(() => {
    setHelpEnabled((prev) => {
      const next = !prev;
      resetSearchTracker();
      return next;
    });
  }, [resetSearchTracker]);

  const handleSelectLevel = useCallback(
    (level: LoadedLevel) => {
      setActiveCatalogId(level.catalogId);
      setHelpEnabled(false);
      setShowCompletionModal(false);
      setImportError(null);
      clearMissPulses();
      resetSearchTracker();
    },
    [clearMissPulses, resetSearchTracker],
  );

  const handleReturnToLevelSelect = useCallback(() => {
    setActiveCatalogId(null);
    setHelpEnabled(false);
    setShowCompletionModal(false);
    clearMissPulses();
    resetSearchTracker();
  }, [clearMissPulses, resetSearchTracker]);

  const handleResetProgress = useCallback(() => {
    if (!activeProgressKey) return;
    setProgressMap((prev) => {
      const next = {...prev};
      delete next[activeProgressKey];
      persistProgressMap(next);
      return next;
    });
    setHelpEnabled(false);
    setShowCompletionModal(false);
    clearMissPulses();
    resetSearchTracker();
    viewportRef.current?.resetView();
  }, [activeProgressKey, clearMissPulses, resetSearchTracker]);

  const handleCanvasTap = useCallback(
    (nx: number, ny: number, currentScale: number) => {
      if (!activeLevel) return;

      const result = hitTestTargets(
        nx,
        ny,
        activeLevel.metadata.targets,
        foundIds,
        activeLevel.metadata.gameplay.recommendedHitPadding,
      );

      if (result.kind === 'hit') {
        const nextFound = [...foundIds, result.target.id];
        const completedNow =
          nextFound.length >= activeLevel.metadata.targets.length;

        resetSearchTracker();

        setProgressMap((prev) => {
          const next: ProgressMap = {
            ...prev,
            [activeLevel.progressKey]: {
              foundIds: nextFound,
              completedAt: completedNow
                ? new Date().toISOString()
                : prev[activeLevel.progressKey]?.completedAt,
            },
          };
          persistProgressMap(next);
          return next;
        });

        if (completedNow) {
          setHelpEnabled(false);
          playCompleteSound(muted);
          setShowCompletionModal(true);
        } else {
          playFoundSound(muted);
        }
        return;
      }

      if (result.kind === 'already_found') {
        setNudgedFoundId(result.target.id);
        if (nudgeTimeoutRef.current !== null) {
          window.clearTimeout(nudgeTimeoutRef.current);
        }
        nudgeTimeoutRef.current = window.setTimeout(() => {
          setNudgedFoundId(null);
          nudgeTimeoutRef.current = null;
        }, 240);
        return;
      }

      // Clear "not here" feedback — never counted or persisted
      const pulseId = missIdCounterRef.current++;
      const svgRadius = Math.max(
        14,
        Math.min(72, 18 / Math.max(currentScale, 0.2)),
      );
      setMissPulses((prev) => [
        ...prev.slice(-4),
        {id: pulseId, nx, ny, svgRadius},
      ]);

      playMissSound(muted);
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        try {
          navigator.vibrate(12);
        } catch {
          // Ignore unsupported vibration errors
        }
      }

      const timeoutId = window.setTimeout(() => {
        setMissPulses((prev) => prev.filter((p) => p.id !== pulseId));
        missTimeoutsRef.current.delete(pulseId);
      }, 480);
      missTimeoutsRef.current.set(pulseId, timeoutId);
    },
    [activeLevel, foundIds, muted, resetSearchTracker],
  );

  const handleImportPng = useCallback(
    async (file: File) => {
      setImportError(null);
      try {
        const loaded = await importAndCachePngFile(file);
        setCustomLevels((prev) => [loaded, ...prev]);
        setActiveCatalogId(loaded.catalogId);
        setHelpEnabled(false);
        setShowCompletionModal(false);
        clearMissPulses();
        resetSearchTracker();
      } catch (err) {
        setImportError(
          err instanceof Error
            ? err.message
            : 'Could not read HiddenStudioLevel metadata from this PNG.',
        );
      }
    },
    [clearMissPulses, resetSearchTracker],
  );

  const handleDeleteCustomLevel = useCallback(async (level: LoadedLevel) => {
    try {
      await removeCachedCustomLevel(level.catalogId);
    } catch {
      // Proceed with state cleanup even if IndexedDB deletion threw
    }
    URL.revokeObjectURL(level.imageUrl);
    setCustomLevels((prev) =>
      prev.filter((item) => item.catalogId !== level.catalogId),
    );
    setProgressMap((prev) => {
      const next = {...prev};
      delete next[level.progressKey];
      persistProgressMap(next);
      return next;
    });
    setActiveCatalogId((curr) => (curr === level.catalogId ? null : curr));
  }, []);

  // Desktop keyboard shortcuts while playing
  useEffect(() => {
    if (!activeLevel) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.key === 'Escape') {
        if (showCompletionModal) {
          setShowCompletionModal(false);
        } else {
          handleReturnToLevelSelect();
        }
      } else if (
        (e.key === 'h' || e.key === 'H') &&
        !showCompletionModal &&
        foundIds.size < totalTargets
      ) {
        handleToggleHelp();
      } else if (e.key === '+' || e.key === '=') {
        viewportRef.current?.zoomIn();
      } else if (e.key === '-') {
        viewportRef.current?.zoomOut();
      } else if (e.key === '0') {
        viewportRef.current?.resetView();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeLevel,
    showCompletionModal,
    foundIds.size,
    totalTargets,
    handleReturnToLevelSelect,
    handleToggleHelp,
  ]);

  return (
    <main className="relative h-dvh w-screen overflow-hidden bg-[#FFFBF2] text-[#1E1B18]">
      {activeLevel ? (
        <>
          <TopHud
            title={activeLevel.displayTitle}
            targetLabel={activeLevel.displayTargetLabel}
            foundCount={foundIds.size}
            totalCount={totalTargets}
            helpEnabled={helpEnabled}
            helpNudgeGlow={helpNudgeGlow}
            muted={muted}
            onToggleHelp={handleToggleHelp}
            onResetProgress={handleResetProgress}
            onToggleMute={handleToggleMute}
            onOpenLevels={handleReturnToLevelSelect}
          />

          <GameViewport
            ref={viewportRef}
            level={activeLevel}
            foundIds={foundIds}
            helpEnabled={helpEnabled}
            nudgedFoundId={nudgedFoundId}
            missPulses={missPulses}
            onCanvasTap={handleCanvasTap}
            onUserInteraction={handleUserInteraction}
          />

          <CompletionModal
            open={showCompletionModal}
            title={activeLevel.displayTitle}
            targetLabel={activeLevel.displayTargetLabel}
            totalCount={totalTargets}
            nextLevelTitle={nextLevel?.displayTitle}
            onNextLevel={
              nextLevel ? () => handleSelectLevel(nextLevel) : undefined
            }
            onPlayAgain={handleResetProgress}
            onClose={() => setShowCompletionModal(false)}
          />
        </>
      ) : (
        <LevelSelect
          levels={allLevels}
          loading={loadingLevels}
          loadError={loadError}
          importError={importError}
          progressMap={progressMap}
          muted={muted}
          onSelectLevel={handleSelectLevel}
          onImportPng={handleImportPng}
          onDeleteCustomLevel={handleDeleteCustomLevel}
          onToggleMute={handleToggleMute}
          onRetryLoad={() => void loadAllAvailableLevels()}
        />
      )}

      <OfflineIndicator />
    </main>
  );
}
