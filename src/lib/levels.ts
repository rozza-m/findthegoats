import type {
  HiddenStudioLevelMetadata,
  LevelSummary,
  LoadedLevel,
} from '../types/level';
import {
  deleteCachedCustomLevel,
  getAllCachedCustomLevels,
  getCachedCustomLevelById,
  saveCachedCustomLevel,
  type StoredCustomLevel,
} from './customLevelStore';
import {
  parseHiddenStudioPngHeader,
  validateAndNormalizeMetadata,
} from './pngLevelParser';

interface ManifestFileEntry {
  url: string;
  fileName: string;
  metadata?: unknown;
  thumbnailUrl?: string | null;
}

export const FULL_LEVEL_CACHE = 'find-the-goats-levels-v3';
const LEGACY_CACHES = [
  'find-the-goats-levels-v1',
  'find-the-goats-levels-v2',
  'find-the-goats-headers-v1',
];
const MIN_BACKGROUND_CACHE_QUOTA_BYTES = 100 * 1024 * 1024;
const MIN_BACKGROUND_CACHE_HEADROOM_BYTES = 50 * 1024 * 1024;
const CUSTOM_HEADER_SLICE_BYTES = 64 * 1024;

const PLACEHOLDER_TITLES = new Set(['untitled level', 'untitled', '']);
const PLACEHOLDER_LABELS = new Set(['object', 'item', 'target', '']);
const PLACEHOLDER_LEVEL_IDS = new Set([
  'untitled_level_v1',
  'untitled_level',
  'level_unknown',
  '',
]);

/**
 * Turns a filename like "Airport_4cc3e89a.png" or "Railway_station_0c433631.png"
 * into a clean readable fallback title ("Airport", "Railway Station").
 */
export function humanizeLevelFileName(fileName: string): string {
  let stem = fileName.replace(/\.png$/i, '');
  stem = stem.replace(/_[0-9a-f]{8}$/i, '');
  stem = stem.replace(/__\d+__$/i, '').replace(/\s*\(\d+\)$/i, '');
  stem = stem.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!stem) return 'Hidden Scene';
  return stem
    .split(' ')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function slugifyFileName(fileName: string): string {
  return (
    fileName
      .replace(/\.png$/i, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'level'
  );
}

export function resolveProgressKey(
  metadata: HiddenStudioLevelMetadata,
  fallbackKey: string,
): string {
  const normalized = metadata.levelId.trim().toLowerCase();
  if (PLACEHOLDER_LEVEL_IDS.has(normalized)) {
    return fallbackKey;
  }
  return metadata.levelId;
}

export function resolveDisplayTitle(
  metadata: HiddenStudioLevelMetadata,
  fallbackTitle?: string,
): string {
  const normalized = metadata.title.trim().toLowerCase();
  if (fallbackTitle && PLACEHOLDER_TITLES.has(normalized)) {
    return fallbackTitle;
  }
  return metadata.title;
}

export function resolveDisplayTargetLabel(
  metadata: HiddenStudioLevelMetadata,
  fallbackTargetLabel?: string,
): string {
  const normalized = metadata.targetLabel.trim().toLowerCase();
  if (fallbackTargetLabel && PLACEHOLDER_LABELS.has(normalized)) {
    return fallbackTargetLabel;
  }
  return metadata.targetLabel;
}

export function pluralizeTargetLabel(label: string, count: number): string {
  const clean = label.trim() || 'goat';
  if (count === 1) return clean;
  if (clean.endsWith('s') || clean.endsWith('x') || clean.endsWith('z')) {
    return `${clean}es`;
  }
  if (clean.endsWith('y') && !/[aeiou]y$/i.test(clean)) {
    return `${clean.slice(0, -1)}ies`;
  }
  return `${clean}s`;
}

function toAbsoluteUrl(url: string): string {
  if (typeof window === 'undefined') return url;
  try {
    return new URL(url, window.location.origin).href;
  } catch {
    return url;
  }
}

async function openLevelCacheSafe(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(FULL_LEVEL_CACHE);
  } catch {
    return null;
  }
}

async function cleanupLegacyCachesOnce(): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    await Promise.all(LEGACY_CACHES.map((name) => caches.delete(name)));
  } catch {
    // Ignore restricted private-mode cache errors
  }
}

/**
 * Checks whether persistent CacheStorage is available and has comfortable
 * storage headroom for gentle background offline caching (skips Firefox Private
 * and tight-quota incognito sessions).
 */
export async function canUseBackgroundOfflineCache(): Promise<boolean> {
  const cache = await openLevelCacheSafe();
  if (!cache) return false;

  if (
    typeof navigator !== 'undefined' &&
    navigator.storage &&
    typeof navigator.storage.estimate === 'function'
  ) {
    try {
      const estimate = await navigator.storage.estimate();
      const quota = estimate.quota ?? 0;
      const usage = estimate.usage ?? 0;
      if (
        quota > 0 &&
        (quota < MIN_BACKGROUND_CACHE_QUOTA_BYTES ||
          quota - usage < MIN_BACKGROUND_CACHE_HEADROOM_BYTES)
      ) {
        return false;
      }
    } catch {
      // Proceed cautiously if estimate() is unavailable
    }
  }

  return true;
}

export async function isDirectoryLevelCached(url: string): Promise<boolean> {
  const cache = await openLevelCacheSafe();
  if (!cache) return false;
  try {
    const match = await cache.match(toAbsoluteUrl(url));
    return Boolean(match && match.status === 200);
  } catch {
    return false;
  }
}

/**
 * Discovers all bundled PNG levels from the build/dev-generated levels-manifest.json
 * (pre-extracted metadata + 128px thumbnails — zero runtime Range requests).
 */
export async function discoverDirectoryLevelSummaries(
  signal?: AbortSignal,
): Promise<LevelSummary[]> {
  void cleanupLegacyCachesOnce();

  const baseUrl = import.meta.env.BASE_URL;
  const manifestRes = await fetch(`${baseUrl}levels-manifest.json`, {signal});
  if (!manifestRes.ok) {
    throw new Error(`Could not read level directory (${manifestRes.status}).`);
  }

  const manifest = (await manifestRes.json()) as {
    files?: ManifestFileEntry[];
  };
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  const cache = await openLevelCacheSafe();

  const results = await Promise.all(
    files.map(async (entry): Promise<LevelSummary | null> => {
      try {
        if (!entry.metadata) return null;
        const metadata = validateAndNormalizeMetadata(entry.metadata);

        const resolvedUrl = entry.url.startsWith('/')
          ? entry.url
          : `${baseUrl}${entry.url}`;

        const resolvedThumbUrl = entry.thumbnailUrl
          ? entry.thumbnailUrl.startsWith('/')
            ? entry.thumbnailUrl
            : `${baseUrl}${entry.thumbnailUrl}`
          : null;

        let isCachedOffline = false;
        if (cache) {
          try {
            const match = await cache.match(toAbsoluteUrl(resolvedUrl));
            isCachedOffline = Boolean(match && match.status === 200);
          } catch {
            isCachedOffline = false;
          }
        }

        const catalogId = `dir_${slugifyFileName(entry.fileName)}`;
        const fallbackTitle = humanizeLevelFileName(entry.fileName);

        return {
          catalogId,
          progressKey: resolveProgressKey(metadata, catalogId),
          metadata,
          displayTitle: resolveDisplayTitle(metadata, fallbackTitle),
          displayTargetLabel: resolveDisplayTargetLabel(metadata, 'goat'),
          thumbnailUrl: resolvedThumbUrl,
          sourceUrl: resolvedUrl,
          isImported: false,
          isCachedOffline,
        };
      } catch {
        return null;
      }
    }),
  );

  return results.filter((lvl): lvl is LevelSummary => lvl !== null);
}

/**
 * Gently caches a single bundled level PNG into the shared Workbox CacheFirst
 * store. Directly aborts the network request when `signal` aborts so opening a
 * level immediately gets full bandwidth. Returns `true` only if genuinely cached.
 */
export async function cacheDirectoryLevelInBackground(
  url: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const cache = await openLevelCacheSafe();
  if (!cache) return false;

  const absUrl = toAbsoluteUrl(url);
  try {
    const existing = await cache.match(absUrl);
    if (existing && existing.status === 200) {
      return true;
    }
  } catch {
    return false;
  }

  const res = await fetch(absUrl, {signal});
  if (!res.ok || res.status !== 200) {
    return false;
  }

  try {
    await cache.put(absUrl, res);
    return true;
  } catch {
    // QuotaExceededError or restricted storage — stop background caching cleanly
    return false;
  }
}

/**
 * Returns a playable level. Bundled directory levels use their direct URL for
 * native <img> streaming & Workbox CacheFirst offline caching; uploaded custom
 * PNGs load from IndexedDB as a local Object URL.
 */
export async function loadPlayableLevel(
  summary: LevelSummary,
): Promise<LoadedLevel> {
  if (summary.isImported) {
    const record = await getCachedCustomLevelById(summary.catalogId);
    if (!record) {
      throw new Error('This uploaded level is no longer in local cache.');
    }
    return {
      ...summary,
      imageUrl: URL.createObjectURL(record.blob),
      isCachedOffline: true,
    };
  }

  if (!summary.sourceUrl) {
    throw new Error('Missing level source URL.');
  }

  return {
    ...summary,
    imageUrl: summary.sourceUrl,
  };
}

async function hydrateStoredCustomSummary(
  record: StoredCustomLevel,
): Promise<LevelSummary | null> {
  try {
    const sliceLen = Math.min(record.blob.size, CUSTOM_HEADER_SLICE_BYTES);
    let parsed;
    try {
      parsed = await parseHiddenStudioPngHeader(
        await record.blob.slice(0, sliceLen).arrayBuffer(),
        {isPartial: true},
      );
    } catch {
      parsed = await parseHiddenStudioPngHeader(
        await record.blob.arrayBuffer(),
        {isPartial: false},
      );
    }

    const fallbackTitle = humanizeLevelFileName(record.fileName);
    const thumbnailUrl = parsed.thumbnailBlob
      ? URL.createObjectURL(parsed.thumbnailBlob)
      : URL.createObjectURL(record.blob);

    return {
      catalogId: record.id,
      progressKey: resolveProgressKey(parsed.metadata, record.id),
      metadata: parsed.metadata,
      displayTitle: resolveDisplayTitle(parsed.metadata, fallbackTitle),
      displayTargetLabel: resolveDisplayTargetLabel(parsed.metadata, 'goat'),
      thumbnailUrl,
      sourceUrl: null,
      isImported: true,
      isCachedOffline: true,
    };
  } catch {
    return null;
  }
}

/**
 * Loads lightweight summaries for all user-uploaded PNGs persisted in IndexedDB.
 */
export async function loadCachedCustomLevelSummaries(): Promise<LevelSummary[]> {
  const records = await getAllCachedCustomLevels();
  const hydrated = await Promise.all(records.map(hydrateStoredCustomSummary));
  return hydrated.filter((lvl): lvl is LevelSummary => lvl !== null);
}

/**
 * Parses a newly uploaded local PNG, persists it in IndexedDB until deleted,
 * and returns both its LevelSummary and an immediately playable LoadedLevel.
 */
export async function importAndCachePngFile(
  file: File,
): Promise<{summary: LevelSummary; playable: LoadedLevel}> {
  const buffer = await file.arrayBuffer();
  const {metadata, thumbnailBlob} = await parseHiddenStudioPngHeader(buffer, {
    isPartial: false,
  });
  const blob = new Blob([buffer], {type: 'image/png'});

  const id = `custom_${slugifyFileName(file.name)}_${Date.now()}`;
  const record: StoredCustomLevel = {
    id,
    fileName: file.name,
    addedAt: new Date().toISOString(),
    blob,
  };
  await saveCachedCustomLevel(record);

  const fallbackTitle = humanizeLevelFileName(file.name);
  const thumbnailUrl = thumbnailBlob
    ? URL.createObjectURL(thumbnailBlob)
    : URL.createObjectURL(blob);

  const summary: LevelSummary = {
    catalogId: id,
    progressKey: resolveProgressKey(metadata, id),
    metadata,
    displayTitle: resolveDisplayTitle(metadata, fallbackTitle),
    displayTargetLabel: resolveDisplayTargetLabel(metadata, 'goat'),
    thumbnailUrl,
    sourceUrl: null,
    isImported: true,
    isCachedOffline: true,
  };

  const playable: LoadedLevel = {
    ...summary,
    imageUrl: URL.createObjectURL(blob),
  };

  return {summary, playable};
}

export async function removeCachedCustomLevel(id: string): Promise<void> {
  await deleteCachedCustomLevel(id);
}
