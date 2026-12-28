import {
  HelpCircle,
  Layers,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {pluralizeTargetLabel} from '../lib/levels';
import {PWAInstallButton} from './PWAInstallButton';

interface TopHudProps {
  title: string;
  targetLabel: string;
  foundCount: number;
  totalCount: number;
  helpEnabled: boolean;
  helpNudgeGlow: boolean;
  muted: boolean;
  onToggleHelp: () => void;
  onResetProgress: () => void;
  onToggleMute: () => void;
  onOpenLevels: () => void;
}

export function TopHud({
  title,
  targetLabel,
  foundCount,
  totalCount,
  helpEnabled,
  helpNudgeGlow,
  muted,
  onToggleHelp,
  onResetProgress,
  onToggleMute,
  onOpenLevels,
}: TopHudProps) {
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const resetWrapRef = useRef<HTMLDivElement | null>(null);

  const isComplete = totalCount > 0 && foundCount >= totalCount;
  const pct = totalCount > 0 ? Math.min(100, (foundCount / totalCount) * 100) : 0;
  const pluralLabel = pluralizeTargetLabel(targetLabel, totalCount);

  useEffect(() => {
    if (!confirmResetOpen) return;
    const handleOutside = (e: PointerEvent) => {
      if (
        resetWrapRef.current &&
        !resetWrapRef.current.contains(e.target as Node)
      ) {
        setConfirmResetOpen(false);
      }
    };
    window.addEventListener('pointerdown', handleOutside);
    return () => window.removeEventListener('pointerdown', handleOutside);
  }, [confirmResetOpen]);

  // Close reset confirmation automatically if progress becomes 0
  useEffect(() => {
    if (foundCount === 0 && confirmResetOpen) {
      setConfirmResetOpen(false);
    }
  }, [foundCount, confirmResetOpen]);

  return (
    <header className="pointer-events-none fixed top-0 right-0 left-0 z-30 flex items-center justify-between gap-2 px-3 pt-3 sm:gap-4 sm:px-4">
      {/* Level Title & Progress Counter */}
      <div className="neo-surface pointer-events-auto flex min-h-[44px] min-w-0 max-w-[54vw] sm:max-w-xs items-center gap-3 rounded-2xl bg-white px-3.5 py-1.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <h1 className="truncate text-sm font-bold tracking-tight text-[#1E1B18] sm:text-base">
              {title}
            </h1>
            <span className="shrink-0 text-xs font-semibold text-[#1E1B18]/75 tabular-nums whitespace-nowrap">
              {foundCount}/{totalCount}{' '}
              <span className="hidden xs:inline sm:inline">{pluralLabel}</span>
            </span>
          </div>
          <div
            className="mt-1 h-2 w-full overflow-hidden rounded-full border border-[#1E1B18] bg-[#FFFBF2]"
            role="progressbar"
            aria-valuenow={foundCount}
            aria-valuemin={0}
            aria-valuemax={totalCount}
            aria-label={`Found ${foundCount} of ${totalCount} ${pluralLabel}`}
          >
            <div
              className="h-full origin-left bg-[#B8F2D6] transition-transform duration-200 ease-out"
              style={{transform: `scaleX(${pct / 100})`}}
            />
          </div>
        </div>
      </div>

      {/* Action Controls */}
      <div className="pointer-events-auto flex items-center gap-2 shrink-0">
        {/* Help Toggle (wobbly merged circles) */}
        <button
          type="button"
          onClick={onToggleHelp}
          disabled={isComplete}
          aria-pressed={helpEnabled}
          aria-label={helpEnabled ? 'Hide hint circles' : 'Show hint circles'}
          className={`neo-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl px-3.5 py-2 text-xs font-semibold text-[#1E1B18] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18] ${
            helpEnabled
              ? 'neo-btn-pressed bg-[#FFE89E]'
              : helpNudgeGlow && !isComplete
                ? 'animate-help-glow bg-white'
                : 'bg-white'
          }`}
        >
          <HelpCircle className="h-4 w-4 shrink-0" strokeWidth={2.4} />
          <span>Help</span>
        </button>

        {/* Clear Progress with inline neo-brutalist confirmation */}
        <div ref={resetWrapRef} className="relative">
          <button
            type="button"
            onClick={() => setConfirmResetOpen((open) => !open)}
            disabled={foundCount === 0}
            aria-expanded={confirmResetOpen}
            aria-label="Clear progress"
            title="Clear progress"
            className={`neo-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl px-3 py-2 text-xs font-semibold text-[#1E1B18] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18] ${
              confirmResetOpen ? 'neo-btn-pressed bg-[#FFADAD]' : 'bg-white'
            }`}
          >
            <RotateCcw className="h-4 w-4 shrink-0" strokeWidth={2.4} />
            <span className="hidden md:inline">Clear</span>
          </button>

          {confirmResetOpen && (
            <div
              role="dialog"
              aria-label="Confirm clear progress"
              className="neo-surface-lg absolute right-0 mt-2.5 w-60 rounded-2xl bg-[#FFFBF2] p-3.5"
            >
              <p className="text-xs font-semibold leading-snug text-[#1E1B18]">
                Clear all {foundCount} found{' '}
                {pluralizeTargetLabel(targetLabel, foundCount)} for this level?
              </p>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onResetProgress();
                    setConfirmResetOpen(false);
                  }}
                  className="neo-btn min-h-[40px] flex-1 rounded-xl bg-[#FFADAD] px-3 py-1.5 text-xs font-bold text-[#1E1B18] whitespace-nowrap cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResetOpen(false)}
                  className="neo-btn min-h-[40px] flex-1 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-[#1E1B18] whitespace-nowrap cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Sound Mute Toggle */}
        <button
          type="button"
          onClick={onToggleMute}
          aria-pressed={muted}
          aria-label={muted ? 'Unmute sound effects' : 'Mute sound effects'}
          title={muted ? 'Unmute sounds' : 'Mute sounds'}
          className="neo-btn hidden sm:inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-2xl bg-white text-[#1E1B18] shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18]"
        >
          {muted ? (
            <VolumeX className="h-4 w-4" strokeWidth={2.4} />
          ) : (
            <Volume2 className="h-4 w-4" strokeWidth={2.4} />
          )}
        </button>

        {/* Back to Level Select Button */}
        <button
          type="button"
          onClick={onOpenLevels}
          aria-label="Back to level select"
          className="neo-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl bg-[#BEE9F7] px-3.5 py-2 text-xs font-semibold text-[#1E1B18] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18]"
        >
          <Layers className="h-4 w-4 shrink-0" strokeWidth={2.4} />
          <span className="hidden sm:inline">Levels</span>
        </button>

        {/* Contextual PWA Install Button */}
        <PWAInstallButton />
      </div>
    </header>
  );
}
