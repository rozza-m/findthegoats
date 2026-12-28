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
  hasCompletePreIdatHeader,
  parseHiddenStudioPngHeader,
  PngHeaderTruncatedError,
} from './pngLevelParser';

interface DiscoveredFileEntry {
  url: string;
  fileName: string;
}

const FULL_LEVEL_CACHE = 'find-the-goats-levels-v1';
const HEADER_PREVIEW_CACHE = 'find-the-goats-headers-v1';
const INITIAL_HEADER_RANGE_BYTES = 32 * 1024;
const MAX_HEADER_RANGE_BYTES = 256 * 1024;

// Deduplicates concurrent full-level downloads (e.g. background preloader + user tap)
const inFlightDownloads = new Map<string, Promise<Blob>>();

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

async function openCacheSafe(name: string): Promise<Cache | null> {
  if (typeof caches === 'undefined') return null;
  try {
    return await caches.open(name);
  } catch {
    return null;
  }
}

/**
 * Fetches ONLY the pre-IDAT bytes of a PNG via HTTP Range (with streaming
 * early-abort fallback when a server returns 200 OK instead of 206).
 */
async function fetchRangeOrStreamHeader(
  url: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const res = await fetch(url, {
    cache: 'no-store',
    headers: {Range: `bytes=0-${maxBytes - 1}`},
    signal,
  });

  if (!res.ok && res.status !== 206) {
    throw new Error(`HTTP ${res.status}`);
  }

  // Server honored byte range (e.g. GitHub Pages 206 Partial Content)
  if (res.status === 206 || !res.body) {
    return await res.arrayBuffer();
  }

  // Server returned full 200 stream: stop reading the instant pre-IDAT header finishes
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const {done, value} = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;

      const combined = concatUint8Arrays(chunks, total);
      if (hasCompletePreIdatHeader(combined)) {
        await reader.cancel().catch(() => {});
        return combined.buffer as ArrayBuffer;
      }
    }
    await reader.cancel().catch(() => {});
  } finally {
    reader.releaseLock();
  }

  return concatUint8Arrays(chunks, total).buffer as ArrayBuffer;
}

function concatUint8Arrays(chunks: Uint8Array[], totalLength: number): Uint8Array {
  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function loadHeaderAndThumbnailForUrl(
  url: string,
  signal?: AbortSignal,
): Promise<{
  metadata: HiddenStudioLevelMetadata;
  thumbnailBlob: Blob | null;
  isCachedOffline: boolean;
}> {
  const fullCache = await openCacheSafe(FULL_LEVEL_CACHE);
  const cachedFull = fullCache ? await fullCache.match(url) : undefined;

  if (cachedFull) {
    const fullBlob = await cachedFull.blob();
    const sliceLen = Math.min(fullBlob.size, INITIAL_HEADER_RANGE_BYTES * 2);
    try {
      const parsed = await parseHiddenStudioPngHeader(
        await fullBlob.slice(0, sliceLen).arrayBuffer(),
        {isPartial: true},
      );
      return {...parsed, isCachedOffline: true};
    } catch (err) {
      if (err instanceof PngHeaderTruncatedError) {
        const larger = await fullBlob
          .slice(0, Math.min(fullBlob.size, err.neededBytes))
          .arrayBuffer();
        const parsed = await parseHiddenStudioPngHeader(larger, {
          isPartial: true,
        });
        return {...parsed, isCachedOffline: true};
      }
      // Fallback: full parse if metadata sat after IDAT
      const parsed = await parseHiddenStudioPngHeader(
        await fullBlob.arrayBuffer(),
        {isPartial: false},
      );
      return {...parsed, isCachedOffline: true};
    }
  }

  const headerCache = await openCacheSafe(HEADER_PREVIEW_CACHE);
  const cachedHeader = headerCache ? await headerCache.match(url) : undefined;
  if (cachedHeader) {
    try {
      const parsed = await parseHiddenStudioPngHeader(
        await cachedHeader.arrayBuffer(),
        {isPartial: true},
      );
      return {...parsed, isCachedOffline: false};
    } catch {
      // Stale/invalid header cache entry — refetch cleanly below
    }
  }

  let rangeBytes = INITIAL_HEADER_RANGE_BYTES;
  while (rangeBytes <= MAX_HEADER_RANGE_BYTES) {
    const buffer = await fetchRangeOrStreamHeader(url, rangeBytes, signal);
    try {
      const parsed = await parseHiddenStudioPngHeader(buffer, {
        isPartial: true,
      });
      if (headerCache) {
        await headerCache
          .put(
            url,
            new Response(buffer, {
              headers: {'Content-Type': 'application/octet-stream'},
            }),
          )
          .catch(() => {});
      }
      return {...parsed, isCachedOffline: false};
    } catch (err) {
      if (
        err instanceof PngHeaderTruncatedError &&
        err.neededBytes <= MAX_HEADER_RANGE_BYTES &&
        err.neededBytes > rangeBytes
      ) {
        rangeBytes = err.neededBytes;
        continue;
      }
      throw err;
    }
  }

  throw new Error('PNG header exceeded maximum preview range.');
}

/**
 * Discovers all compatible PNGs in the level directories by fetching ONLY each
 * file's ~12 KB header + 128px hsTb thumbnail (without downloading/decoding full PNGs).
 */
export async function discoverDirectoryLevelSummaries(
  signal?: AbortSignal,
): Promise<LevelSummary[]> {
  const baseUrl = import.meta.env.BASE_URL;
  const manifestRes = await fetch(`${baseUrl}levels-manifest.json`, {signal});
  if (!manifestRes.ok) {
    throw new Error(`Could not read level directory (${manifestRes.status}).`);
  }

  const manifest = (await manifestRes.json()) as {
    files?: DiscoveredFileEntry[];
  };
  const files = Array.isArray(manifest.files) ? manifest.files : [];

  const results = await Promise.all(
    files.map(async (entry): Promise<LevelSummary | null> => {
      try {
        const resolvedUrl = entry.url.startsWith('/')
          ? entry.url
          : `${baseUrl}${entry.url}`;

        const {metadata, thumbnailBlob, isCachedOffline} =
          await loadHeaderAndThumbnailForUrl(resolvedUrl, signal);

        const catalogId = `dir_${slugifyFileName(entry.fileName)}`;
        const fallbackTitle = humanizeLevelFileName(entry.fileName);

        return {
          catalogId,
          progressKey: resolveProgressKey(metadata, catalogId),
          metadata,
          displayTitle: resolveDisplayTitle(metadata, fallbackTitle),
          displayTargetLabel: resolveDisplayTargetLabel(metadata, 'goat'),
          thumbnailUrl: thumbnailBlob
            ? URL.createObjectURL(thumbnailBlob)
            : null,
          sourceUrl: resolvedUrl,
          isImported: false,
          isCachedOffline,
        };
      } catch {
        // Incompatible PNG or unavailable offline before cached: skip cleanly
        return null;
      }
    }),
  );

  return results.filter((lvl): lvl is LevelSummary => lvl !== null);
}

function waitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Downloads a single full level PNG into Cache Storage (deduplicated per URL).
 * Returns the downloaded Blob cleanly without tee'ing/cloning an unconsumed
 * stream, and decouples caller abort signals from the shared in-flight fetch.
 */
export async function downloadFullLevelToCache(
  url: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const fullCache = await openCacheSafe(FULL_LEVEL_CACHE);
  if (fullCache) {
    const existing = await fullCache.match(url);
    if (existing) {
      return await existing.blob();
    }
  }

  let sharedPromise = inFlightDownloads.get(url);
  if (!sharedPromise) {
    sharedPromise = (async () => {
      let res = await fetch(url);
      // Guard against browsers/CDNs returning a cached 206 from an earlier Range fetch
      if (res.status === 206) {
        res = await fetch(url, {cache: 'reload'});
      }
      if (!res.ok) {
        throw new Error(`Could not download level (${res.status}).`);
      }

      const blob = await res.blob();
      if (fullCache) {
        await fullCache
          .put(
            url,
            new Response(blob, {
              status: 200,
              headers: {'Content-Type': 'image/png'},
            }),
          )
          .catch(() => {});
      }
      return blob;
    })().finally(() => {
      inFlightDownloads.delete(url);
    });

    inFlightDownloads.set(url, sharedPromise);
  }

  return waitWithAbort(sharedPromise, signal);
}

/**
 * Loads the full playable lossless PNG for a selected level on demand
 * (from Cache Storage, IndexedDB, or network if not yet background-cached).
 */
export async function loadPlayableLevel(
  summary: LevelSummary,
  signal?: AbortSignal,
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

  const blob = await downloadFullLevelToCache(summary.sourceUrl, signal);
  const fullCache = await openCacheSafe(FULL_LEVEL_CACHE);
  const isNowCached = Boolean(
    fullCache && (await fullCache.match(summary.sourceUrl)),
  );

  return {
    ...summary,
    imageUrl: URL.createObjectURL(blob),
    isCachedOffline: isNowCached,
  };
}

async function hydrateStoredCustomSummary(
  record: StoredCustomLevel,
): Promise<LevelSummary | null> {
  try {
    const sliceLen = Math.min(record.blob.size, INITIAL_HEADER_RANGE_BYTES * 2);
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
