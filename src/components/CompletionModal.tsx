import {ArrowRight, Check, RotateCcw, X} from 'lucide-react';
import {useRef} from 'react';
import {pluralizeTargetLabel} from '../lib/levels';

interface CompletionModalProps {
  open: boolean;
  title: string;
  targetLabel: string;
  totalCount: number;
  nextLevelTitle?: string;
  onNextLevel?: () => void;
  onPlayAgain: () => void;
  onClose: () => void;
}

export function CompletionModal({
  open,
  title,
  targetLabel,
  totalCount,
  nextLevelTitle,
  onNextLevel,
  onPlayAgain,
  onClose,
}: CompletionModalProps) {
  const backdropPointerDownRef = useRef(false);

  if (!open) return null;

  const plural = pluralizeTargetLabel(targetLabel, totalCount);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1E1B18]/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="completion-title"
      onPointerDown={(e) => {
        backdropPointerDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropPointerDownRef.current && e.target === e.currentTarget) {
          onClose();
        }
        backdropPointerDownRef.current = false;
      }}
    >
      <div
        className="neo-surface-lg w-full max-w-sm rounded-3xl bg-[#FFFBF2] p-6 text-center"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border-2 border-[#1E1B18] bg-[#B8F2D6] shadow-[3px_3px_0_#1E1B18]">
          <Check className="h-7 w-7 text-[#1E1B18]" strokeWidth={2.8} />
        </div>

        <h2
          id="completion-title"
          className="mt-4 text-xl font-bold tracking-tight text-[#1E1B18] text-balance"
        >
          All {totalCount} {plural} found!
        </h2>
        <p className="mt-1.5 text-sm text-[#1E1B18]/75">
          You cleared {title}.
        </p>

        <div className="mt-6 space-y-2.5">
          {nextLevelTitle && onNextLevel && (
            <button
              type="button"
              onClick={onNextLevel}
              className="neo-btn inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-[#FFE89E] px-4 py-2.5 text-sm font-bold text-[#1E1B18] whitespace-nowrap cursor-pointer"
            >
              <span className="truncate">Next: {nextLevelTitle}</span>
              <ArrowRight className="h-4 w-4 shrink-0" strokeWidth={2.5} />
            </button>
          )}

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onPlayAgain}
              className={`neo-btn inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-bold text-[#1E1B18] whitespace-nowrap cursor-pointer ${
                nextLevelTitle ? 'bg-white' : 'bg-[#FFE89E]'
              }`}
            >
              <RotateCcw className="h-4 w-4 shrink-0" strokeWidth={2.4} />
              <span>Play Again</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="neo-btn inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-2xl bg-white px-4 py-2.5 text-sm font-semibold text-[#1E1B18] whitespace-nowrap cursor-pointer"
            >
              <X className="h-4 w-4 shrink-0" strokeWidth={2.4} />
              <span>View</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
