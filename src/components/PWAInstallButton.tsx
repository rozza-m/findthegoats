import {Download, Share, X} from 'lucide-react';
import {useState} from 'react';
import {usePWAInstall} from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="neo-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl bg-[#E5D4FF] px-3.5 py-2 text-xs font-semibold text-[#1E1B18] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18]"
        aria-label="Install app for offline play"
      >
        <Download className="h-4 w-4 shrink-0" strokeWidth={2.4} />
        <span className="hidden sm:inline">Install</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="neo-btn inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl bg-[#E5D4FF] px-3.5 py-2 text-xs font-semibold text-[#1E1B18] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1E1B18]"
          aria-label="How to install on iPhone or iPad"
        >
          <Download className="h-4 w-4 shrink-0" strokeWidth={2.4} />
          <span className="hidden sm:inline">Install</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#1E1B18]/45 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              className="neo-surface-lg w-full max-w-sm rounded-3xl bg-[#FFFBF2] p-6"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <h2
                  id="ios-install-title"
                  className="text-lg font-bold tracking-tight text-[#1E1B18]"
                >
                  Install for Offline Play
                </h2>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="neo-btn flex h-10 w-10 items-center justify-center rounded-xl bg-white cursor-pointer"
                  aria-label="Close install instructions"
                >
                  <X className="h-4 w-4" strokeWidth={2.5} />
                </button>
              </div>
              <ol className="mt-4 space-y-2.5 text-sm leading-relaxed text-[#1E1B18]/85">
                <li className="flex items-start gap-2.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border-2 border-[#1E1B18] bg-[#FFE89E] text-xs font-bold">
                    1
                  </span>
                  <span>
                    Tap the{' '}
                    <strong className="inline-flex items-center gap-1 font-semibold text-[#1E1B18]">
                      Share <Share className="inline h-3.5 w-3.5" />
                    </strong>{' '}
                    button in Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border-2 border-[#1E1B18] bg-[#B8F2D6] text-xs font-bold">
                    2
                  </span>
                  <span>
                    Scroll down and tap{' '}
                    <strong className="font-semibold text-[#1E1B18]">
                      Add to Home Screen
                    </strong>
                    .
                  </span>
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="neo-btn mt-5 min-h-[44px] w-full rounded-2xl bg-[#FFE89E] px-4 py-2.5 text-sm font-semibold text-[#1E1B18] cursor-pointer"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
