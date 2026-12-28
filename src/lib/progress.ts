import type {ProgressMap} from '../types/level';

const STORAGE_KEY = 'find_the_goats_progress_v1';

export function loadProgressMap(): ProgressMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};

    const clean: ProgressMap = {};
    for (const [levelId, entry] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        const foundIds = Array.isArray(rec.foundIds)
          ? rec.foundIds.filter((id): id is string => typeof id === 'string')
          : [];
        clean[levelId] = {
          foundIds: Array.from(new Set(foundIds)),
          completedAt:
            typeof rec.completedAt === 'string' ? rec.completedAt : undefined,
        };
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function persistProgressMap(map: ProgressMap): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors gracefully
  }
}

export function loadSoundMuted(): boolean {
  try {
    return window.localStorage.getItem('find_the_goats_muted_v1') === 'true';
  } catch {
    return false;
  }
}

export function persistSoundMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(
      'find_the_goats_muted_v1',
      muted ? 'true' : 'false',
    );
  } catch {
    // Ignore
  }
}
