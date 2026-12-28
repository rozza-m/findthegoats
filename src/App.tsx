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
import {useOnlineStatus} from './hooks/useOnlineStatus';
import {
  cacheDirectoryLevelInBackground,
  canUseBackgroundOfflineCache,
  discoverDirectoryLevelSummaries,
  importAndCachePngFile,
  isDirectoryLevelCached,
  loadCachedCustomLevelSummaries,
  loadPlayableLevel,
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
import type {LevelSummary, LoadedLevel, ProgressMap} from './types/level';

const HELP_NUDGE_THRESHOLD_MS = 40_000;
const ACTIVE_SEARCH_WINDOW_MS = 6_000;

export default function App() {
  const viewportRef = useRef<GameViewportHandle | null>(null);
  const missIdCounterRef = useRef(1);
  const missTimeoutsRef = useRef<Map<number, number>>(new Map());
  const nudgeTimeoutRef = useRef<number | null>(null);
  const openLevelAbortRef = useRef<AbortController | null>(null);
  const searchTrackerRef = useRef<{
    activeMs: number;
    lastInteractionAt: number | null;
    pendingTimer: number | null;
  }>({
    activeMs: 0,
    lastInteractionAt: null,
    pendingTimer: null,
  });

  const isOnline = useOnlineStatus();

  const [directoryLevels, setDirectoryLevels] = useState<LevelSummary[]>([]);
  const [customLevels, setCustomLevels] = useState<LevelSummary[]>([]);
  const [activeLevel, setActiveLevel] = useState<LoadedLevel | null>(null);
  const [openingSummary, setOpeningSummary] = useState<LevelSummary | null>(
    null,
  );
  const [openingError, setOpeningError] = useState<string | null>(null);

  const [loadingLevels, setLoadingLevels] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [canBackgroundCache, setCanBackgroundCache] = useState<boolean>(false);
  const [isBackgroundCaching, setIsBackgroundCaching] =
    useState<boolean>(false);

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

  const totalDirectoryCount = directoryLevels.length;
  const cachedDirectoryCount = useMemo(
    () => directoryLevels.filter((l) => l.isCachedOffline).length,
    [directoryLevels],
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

  // Cleanup timers and active Object URL on unmount
  useEffect(() => {
    return () => {
      openLevelAbortRef.current?.abort();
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

  // Revoke previous custom-upload Object URL whenever activeLevel changes or clears
  useEffect(() => {
    const currentUrl = activeLevel?.imageUrl;
    return () => {
      if (currentUrl && currentUrl.startsWith('blob:')) {
        URL.revokeObjectURL(currentUrl);
      }
    };
  }, [activeLevel?.imageUrl]);

  // Check once whether persistent CacheStorage is available for gentle background caching
  useEffect(() => {
    let active = true;
    void canUseBackgroundOfflineCache().then((supported) => {
      if (active) setCanBackgroundCache(supported);
    });
    return () => {
      active = false;
    };
  }, []);

  // Fast initial load: read ONLY ~12 KB headers + 128px hsTb thumbnails
  const loadAllAvailableLevels = useCallback(async (signal?: AbortSignal) => {
    setLoadingLevels(true);
    setLoadError(null);

    try {
      const [dirResult, customResult] = await Promise.allSettled([
        discoverDirectoryLevelSummaries(signal),
        loadCachedCustomLevelSummaries(),
      ]);

      if (signal?.aborted) return;

      if (dirResult.status === 'fulfilled') {
        setDirectoryLevels((prev) => {
          prev.forEach((l) => {
            if (l.thumbnailUrl?.startsWith('blob:')) {
              URL.revokeObjectURL(l.thumbnailUrl);
            }
          });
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
          prev.forEach((l) => {
            if (l.thumbnailUrl?.startsWith('blob:')) {
              URL.revokeObjectURL(l.thumbnailUrl);
            }
          });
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

  // Gently cache uncached bundled PNGs in the background (1 at a time) ONLY while
  // browsing Level Select with persistent CacheStorage available. Opening a level
  // immediately aborts any in-flight background fetch so the active scene gets full bandwidth.
  const isPlayingOrOpening = activeLevel !== null || openingSummary !== null;
  const nextUncachedLevel = useMemo(
    () => directoryLevels.find((l) => !l.isCachedOffline && l.sourceUrl) ?? null,
    [directoryLevels],
  );

  useEffect(() => {
    if (
      loadingLevels ||
      !isOnline ||
      !canBackgroundCache ||
      isPlayingOrOpening ||
      !nextUncachedLevel?.sourceUrl
    ) {
      setIsBackgroundCaching(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    const {catalogId, sourceUrl} = nextUncachedLevel;

    // Short settle delay so tapping a level right after load never fights a background fetch
    const delayId = window.setTimeout(() => {
      if (cancelled || controller.signal.aborted) return;
      setIsBackgroundCaching(true);

      void cacheDirectoryLevelInBackground(sourceUrl, controller.signal)
        .then((cached) => {
          if (cancelled || controller.signal.aborted) return;
          if (cached) {
            setDirectoryLevels((prev) =>
              prev.map((lvl) =>
                lvl.catalogId === catalogId
                  ? {...lvl, isCachedOffline: true}
                  : lvl,
              ),
            );
          } else {
            // Storage quota / restricted cache — stop background preloading gracefully
            setCanBackgroundCache(false);
            setIsBackgroundCaching(false);
          }
        })
        .catch((err) => {
          if (cancelled || controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          setIsBackgroundCaching(false);
        });
    }, 800);

    return () => {
      cancelled = true;
      window.clearTimeout(delayId);
      controller.abort();
    };
  }, [
    loadingLevels,
    isOnline,
    canBackgroundCache,
    isPlayingOrOpening,
    nextUncachedLevel,
  ]);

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
    async (summary: LevelSummary) => {
      openLevelAbortRef.current?.abort();
      const controller = new AbortController();
      openLevelAbortRef.current = controller;

      setHelpEnabled(false);
      setShowCompletionModal(false);
      setImportError(null);
      setOpeningError(null);
      clearMissPulses();
      resetSearchTracker();

      // Bundled directory levels open immediately using native <img> streaming
      if (!summary.isImported && summary.sourceUrl) {
        setOpeningSummary(null);
        setActiveLevel({
          ...summary,
          imageUrl: summary.sourceUrl,
        });
        return;
      }

      // Uploaded custom PNGs load from IndexedDB into a local Object URL
      setOpeningSummary(summary);
      try {
        const playable = await loadPlayableLevel(summary);
        if (controller.signal.aborted) {
          if (playable.imageUrl.startsWith('blob:')) {
            URL.revokeObjectURL(playable.imageUrl);
          }
          return;
        }
        setActiveLevel(playable);
        setOpeningSummary(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setOpeningError(
          err instanceof Error
            ? err.message
            : 'Could not open this level from local cache.',
        );
      }
    },
    [clearMissPulses, resetSearchTracker],
  );

  // Sync offline status after a bundled level finishes native <img> loading
  const handleActiveImageLoaded = useCallback(() => {
    if (!activeLevel || activeLevel.isImported || !activeLevel.sourceUrl) {
      return;
    }
    const {catalogId, sourceUrl} = activeLevel;
    window.setTimeout(() => {
      void isDirectoryLevelCached(sourceUrl).then((cached) => {
        if (!cached) return;
        setDirectoryLevels((prev) =>
          prev.map((lvl) =>
            lvl.catalogId === catalogId && !lvl.isCachedOffline
              ? {...lvl, isCachedOffline: true}
              : lvl,
          ),
        );
      });
    }, 250);
  }, [activeLevel]);

  const handleReturnToLevelSelect = useCallback(() => {
    openLevelAbortRef.current?.abort();
    openLevelAbortRef.current = null;
    setActiveLevel(null);
    setOpeningSummary(null);
    setOpeningError(null);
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
        const {summary, playable} = await importAndCachePngFile(file);
        setCustomLevels((prev) => [summary, ...prev]);
        setActiveLevel(playable);
        setOpeningSummary(null);
        setOpeningError(null);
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

  const handleDeleteCustomLevel = useCallback(async (level: LevelSummary) => {
    try {
      await removeCachedCustomLevel(level.catalogId);
    } catch {
      // Proceed with state cleanup even if IndexedDB deletion threw
    }
    if (level.thumbnailUrl) {
      URL.revokeObjectURL(level.thumbnailUrl);
    }
    setCustomLevels((prev) =>
      prev.filter((item) => item.catalogId !== level.catalogId),
    );
    setProgressMap((prev) => {
      const next = {...prev};
      delete next[level.progressKey];
      persistProgressMap(next);
      return next;
    });
    setActiveLevel((curr) =>
      curr?.catalogId === level.catalogId ? null : curr,
    );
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
      {openingSummary ? (
        <div className="flex h-full w-full items-center justify-center p-6">
          <div className="neo-surface-lg w-full max-w-xs rounded-3xl bg-white p-6 text-center">
            {openingSummary.thumbnailUrl && (
              <img
                src={openingSummary.thumbnailUrl}
                alt={openingSummary.displayTitle}
                width={96}
                height={96}
                className="mx-auto h-24 w-24 rounded-2xl border-2 border-[#1E1B18] object-cover"
              />
            )}
            <h1 className="mt-4 text-base font-bold text-[#1E1B18]">
              {openingSummary.displayTitle}
            </h1>
            {openingError ? (
              <>
                <p className="mt-2 text-xs font-medium text-[#1E1B18]/75">
                  {openingError}
                </p>
                <div className="mt-5 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSelectLevel(openingSummary)}
                    className="neo-btn min-h-[44px] flex-1 rounded-2xl bg-[#FFE89E] px-4 py-2 text-xs font-bold text-[#1E1B18] cursor-pointer"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={handleReturnToLevelSelect}
                    className="neo-btn min-h-[44px] flex-1 rounded-2xl bg-white px-4 py-2 text-xs font-semibold text-[#1E1B18] cursor-pointer"
                  >
                    Back
                  </button>
                </div>
              </>
            ) : (
              <p className="mt-1.5 text-xs text-[#1E1B18]/65">
                Loading full scene…
              </p>
            )}
          </div>
        </div>
      ) : activeLevel ? (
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
            onImageLoaded={handleActiveImageLoaded}
            onOpenLevels={handleReturnToLevelSelect}
          />

          <CompletionModal
            open={showCompletionModal}
            title={activeLevel.displayTitle}
            targetLabel={activeLevel.displayTargetLabel}
            totalCount={totalTargets}
            nextLevelTitle={nextLevel?.displayTitle}
            onNextLevel={
              nextLevel ? () => void handleSelectLevel(nextLevel) : undefined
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
          cachedDirectoryCount={cachedDirectoryCount}
          totalDirectoryCount={totalDirectoryCount}
          isBackgroundCaching={isBackgroundCaching}
          canBackgroundCache={canBackgroundCache}
          onSelectLevel={(lvl) => void handleSelectLevel(lvl)}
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
