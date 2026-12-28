import {WifiOff} from 'lucide-react';
import {useOnlineStatus} from '../hooks/useOnlineStatus';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="neo-surface fixed bottom-4 left-4 z-30 flex items-center gap-2 rounded-2xl bg-[#FFE89E] px-3.5 py-2 text-xs font-semibold text-[#1E1B18]"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} />
      <span>Offline ready</span>
    </div>
  );
}
