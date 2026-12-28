import {Check, Image as ImageIcon, Trash2, Upload, Volume2, VolumeX} from 'lucide-react';
import {useRef, useState} from 'react';
import {pluralizeTargetLabel} from '../lib/levels';
import type {LevelSummary, ProgressMap} from '../types/level';
import {PWAInstallButton} from './PWAInstallButton';

interface LevelSelectProps {
  levels: LevelSummary[];
  loading: boolean;
  loadError: string | null;
  importError: string | null;
  progressMap: ProgressMap;
  muted: boolean;
  cachedDirectoryCount: number;
  totalDirectoryCount: number;
  isBackgroundCaching: boolean;
  canBackgroundCache: boolean;
  onSelectLevel: (level: LevelSummary) => void;
  onImportPng: (file: File) => void;
  onDeleteCustomLevel: (level: LevelSummary) => void;
  onToggleMute: () => void;
  onRetryLoad: () => void;
}

export function LevelSelect({
  levels,
  loading,
  loadError,
  importError,
  progressMap,
  muted,
  cachedDirectoryCount,
  totalDirectoryCount,
  isBackgroundCaching,
  canBackgroundCache,
  onSelectLevel,
  onImportPng,
  onDeleteCustomLevel,
  onToggleMute,
  onRetryLoad,
}: LevelSelectProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImportPng(file);
    }
    e.target.value = '';
  };

  const completedCount = levels.reduce((acc, lvl) => {
    const total = lvl.metadata.targets.length;
    const validIds = new Set(lvl.metadata.targets.map((t) => t.id));
    const found = (progressMap[lvl.progressKey]?.foundIds ?? []).filter((id) =>
      validIds.has(id),
    ).length;
    return acc + (total > 0 && found >= total ? 1 : 0);
  }, 0);

  const showOfflineSyncBar =
    !loading &&
    canBackgroundCache &&
    totalDirectoryCount > 0 &&
    cachedDirectoryCount < totalDirectoryCount;
  const offlineSyncPct =
    totalDirectoryCount > 0
      ? Math.min(100, (cachedDirectoryCount / totalDirectoryCount) * 100)
      : 0;

  return (
    <div className="relative flex h-dvh w-screen flex-col overflow-hidden bg-[#FFFBF2] text-[#1E1B18]">
      {/* Subtle matching dot-grid texture */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-35"
        style={{
          backgroundImage: 'radial-gradient(#1E1B18 1px, transparent 1px)',
          backgroundSize: '22px 22px',
        }}
      />

      {/* Top Header */}
      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 pt-4 pb-3 sm:px-6">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-bold tracking-tight text-[#1E1B18] sm:text-2xl">
            Find the Goats
          </h1>
          {!loading && levels.length > 0 && (
            <p className="mt-0.5 text-xs font-semibold text-[#1E1B18]/65 tabular-nums">
              {completedCount} / {levels.length} scenes cleared
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png"
            onChange={handleFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="neo-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl bg-[#BEE9F7] px-3.5 py-2 text-xs font-semibold text-[#1E1B18] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18]"
          >
            <Upload className="h-4 w-4 shrink-0" strokeWidth={2.4} />
            <span>Upload PNG</span>
          </button>

          <button
            type="button"
            onClick={onToggleMute}
            aria-pressed={muted}
            aria-label={muted ? 'Unmute sound effects' : 'Mute sound effects'}
            title={muted ? 'Unmute sounds' : 'Mute sounds'}
            className="neo-btn inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-2xl bg-white text-[#1E1B18] shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18]"
          >
            {muted ? (
              <VolumeX className="h-4 w-4" strokeWidth={2.4} />
            ) : (
              <Volume2 className="h-4 w-4" strokeWidth={2.4} />
            )}
          </button>

          <PWAInstallButton />
        </div>
      </header>

      {/* Main Scrollable Level Grid */}
      <div className="relative z-10 flex-1 overflow-y-auto px-4 pb-10 pt-1 sm:px-6">
        <div className="mx-auto w-full max-w-6xl">
          {/* Subtle background offline-caching progress bar */}
          {showOfflineSyncBar && (
            <div
              className="mb-4 rounded-2xl border border-[#1E1B18]/20 bg-white/75 px-3.5 py-2"
              role="status"
              aria-live="polite"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#1E1B18]/70">
                <span>
                  {isBackgroundCaching
                    ? 'Saving scenes for offline play'
                    : 'Offline cache paused'}
                </span>
                <span className="tabular-nums">
                  {cachedDirectoryCount} / {totalDirectoryCount}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#1E1B18]/10">
                <div
                  className="h-full origin-left rounded-full bg-[#BEE9F7] transition-transform duration-300 ease-out"
                  style={{transform: `scaleX(${offlineSyncPct / 100})`}}
                />
              </div>
            </div>
          )}

          {importError && (
            <div
              role="alert"
              className="neo-surface mb-5 rounded-2xl bg-[#FFADAD] px-4 py-3 text-xs font-semibold text-[#1E1B18]"
            >
              {importError}
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="neo-surface flex items-center gap-3.5 rounded-3xl bg-white p-3"
                >
                  <div className="h-24 w-24 shrink-0 rounded-2xl border-2 border-[#1E1B18]/20 bg-[#FFE89E]/35 sm:h-28 sm:w-28" />
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div className="h-4 w-2/3 rounded-lg bg-[#1E1B18]/10" />
                    <div className="h-3 w-1/2 rounded-lg bg-[#1E1B18]/10" />
                    <div className="h-2.5 w-full rounded-full bg-[#1E1B18]/10" />
                  </div>
                </div>
              ))}
            </div>
          ) : loadError && levels.length === 0 ? (
            <div className="mx-auto mt-12 max-w-sm">
              <div className="neo-surface-lg rounded-3xl bg-white p-6 text-center">
                <h2 className="text-lg font-bold text-[#1E1B18]">
                  Could not scan levels
                </h2>
                <p className="mt-2 text-sm text-[#1E1B18]/75">{loadError}</p>
                <button
                  type="button"
                  onClick={onRetryLoad}
                  className="neo-btn mt-5 min-h-[44px] rounded-2xl bg-[#FFE89E] px-5 py-2.5 text-sm font-bold text-[#1E1B18] cursor-pointer"
                >
                  Try Again
                </button>
              </div>
            </div>
          ) : levels.length === 0 ? (
            <div className="mx-auto mt-12 max-w-sm">
              <div className="neo-surface-lg rounded-3xl bg-white p-6 text-center">
                <h2 className="text-lg font-bold text-[#1E1B18]">
                  No levels found yet
                </h2>
                <p className="mt-2 text-sm text-[#1E1B18]/75">
                  Upload a compatible Hidden Studio PNG level to get started.
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="neo-btn mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-2xl bg-[#FFE89E] px-5 py-2.5 text-sm font-bold text-[#1E1B18] cursor-pointer"
                >
                  <Upload className="h-4 w-4" strokeWidth={2.5} />
                  <span>Upload PNG</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {levels.map((lvl) => {
                const total = lvl.metadata.targets.length;
                const validIds = new Set(lvl.metadata.targets.map((t) => t.id));
                const found = (
                  progressMap[lvl.progressKey]?.foundIds ?? []
                ).filter((id) => validIds.has(id)).length;
                const pct = total > 0 ? Math.min(100, (found / total) * 100) : 0;
                const isDone = total > 0 && found >= total;
                const plural = pluralizeTargetLabel(
                  lvl.displayTargetLabel,
                  total,
                );
                const isConfirmingDelete = confirmDeleteId === lvl.catalogId;

                return (
                  <article
                    key={lvl.catalogId}
                    className={`neo-surface group relative flex flex-col overflow-hidden rounded-3xl transition-transform duration-150 ${
                      isDone ? 'bg-[#B8F2D6]/45' : 'bg-white'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectLevel(lvl)}
                      className="flex flex-1 items-center gap-3.5 p-3 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-4px] focus-visible:outline-[#1E1B18]"
                    >
                      {/* Native-resolution 128x128 hsTb Preview */}
                      <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl border-2 border-[#1E1B18] bg-[#FFFBF2] sm:h-28 sm:w-28">
                        {lvl.thumbnailUrl ? (
                          <img
                            src={lvl.thumbnailUrl}
                            alt={lvl.displayTitle}
                            width={128}
                            height={128}
                            decoding="async"
                            className="h-full w-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.04]"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-[#FFE89E]/40 text-[#1E1B18]/45">
                            <ImageIcon className="h-7 w-7" strokeWidth={2} />
                          </div>
                        )}
                        {isDone && (
                          <span
                            className="absolute top-1.5 right-1.5 flex h-7 w-7 items-center justify-center rounded-lg border-2 border-[#1E1B18] bg-[#B8F2D6] shadow-[2px_2px_0_#1E1B18]"
                            aria-label="Scene completed"
                          >
                            <Check
                              className="h-4 w-4 text-[#1E1B18]"
                              strokeWidth={2.8}
                            />
                          </span>
                        )}
                      </div>

                      {/* Title & Progress */}
                      <div className="min-w-0 flex-1 py-0.5 pr-1">
                        <h2 className="truncate text-base font-bold tracking-tight text-[#1E1B18]">
                          {lvl.displayTitle}
                        </h2>
                        <div className="mt-1 text-xs font-semibold text-[#1E1B18]/75 tabular-nums">
                          {found}/{total} {plural}
                        </div>

                        <div className="mt-2.5">
                          <div
                            className="h-2.5 w-full overflow-hidden rounded-full border border-[#1E1B18] bg-[#FFFBF2]"
                            role="progressbar"
                            aria-valuenow={found}
                            aria-valuemin={0}
                            aria-valuemax={total}
                            aria-label={`${lvl.displayTitle}: ${found} of ${total} ${plural} found`}
                          >
                            <div
                              className="h-full origin-left bg-[#B8F2D6]"
                              style={{transform: `scaleX(${pct / 100})`}}
                            />
                          </div>
                        </div>

                        {lvl.isImported && (
                          <div className="mt-2 text-[11px] font-medium text-[#1E1B18]/60">
                            Saved offline upload
                          </div>
                        )}
                      </div>
                    </button>

                    {/* Delete button for cached uploaded PNGs */}
                    {lvl.isImported && (
                      <div className="border-t-2 border-[#1E1B18]/10 px-3 py-2">
                        {isConfirmingDelete ? (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[#1E1B18]">
                              Remove from cache?
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  onDeleteCustomLevel(lvl);
                                }}
                                className="neo-btn min-h-[36px] rounded-xl bg-[#FFADAD] px-3 py-1 text-xs font-bold text-[#1E1B18] whitespace-nowrap cursor-pointer"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="neo-btn min-h-[36px] rounded-xl bg-white px-3 py-1 text-xs font-semibold text-[#1E1B18] whitespace-nowrap cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(lvl.catalogId)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-2 py-1 text-xs font-semibold text-[#1E1B18]/75 hover:bg-[#FFADAD]/40 hover:text-[#1E1B18] transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={2.4} />
                            <span>Delete cached upload</span>
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
