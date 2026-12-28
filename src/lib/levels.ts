import type {HiddenStudioLevelMetadata, LoadedLevel} from '../types/level';
import {
  deleteCachedCustomLevel,
  getAllCachedCustomLevels,
  saveCachedCustomLevel,
  type StoredCustomLevel,
} from './customLevelStore';
import {parseHiddenStudioPng} from './pngLevelParser';

interface DiscoveredFileEntry {
  url: string;
  fileName: string;
}

const PLACEHOLDER_TITLES = new Set(['untitled level', 'untitled', '']);
const PLACEHOLDER_LABELS = new Set(['object', 'item', 'target', '']);
const PLACEHOLDER_LEVEL_IDS = new Set([
  'untitled_level_v1',
  'untitled_level',
  'level_unknown',
  '',
]);

/**
 * Turns a filename like "Airport__1__4548fda8.png" or "Library_bd3be5a8.png"
 * into a clean readable fallback title ("Airport", "Library").
 */
export function humanizeLevelFileName(fileName: string): string {
  let stem = fileName.replace(/\.png$/i, '');
  // Strip trailing 8-char hex upload hash if present
  stem = stem.replace(/_[0-9a-f]{8}$/i, '');
  // Strip duplicate upload markers like "__1__" or " (1)"
  stem = stem.replace(/__\d+__$/i, '').replace(/\s*\(\d+\)$/i, '');
  // Normalize separators into single spaces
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

/**
 * Discovers all PNG files in the level directories via /levels-manifest.json,
 * validates each file at runtime using parseHiddenStudioPng, and returns all
 * compatible levels (silently skipping non-level PNGs).
 */
export async function discoverDirectoryLevels(
  signal?: AbortSignal,
): Promise<LoadedLevel[]> {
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
    files.map(async (entry): Promise<LoadedLevel | null> => {
      try {
        const resolvedUrl = entry.url.startsWith('/')
          ? entry.url
          : `${baseUrl}${entry.url}`;
        const res = await fetch(resolvedUrl, {signal});
        if (!res.ok) return null;
        const buffer = await res.arrayBuffer();
        const metadata = await parseHiddenStudioPng(buffer);
        const blob = new Blob([buffer], {type: 'image/png'});
        const imageUrl = URL.createObjectURL(blob);

        const catalogId = `dir_${slugifyFileName(entry.fileName)}`;
        const fallbackTitle = humanizeLevelFileName(entry.fileName);

        return {
          catalogId,
          progressKey: resolveProgressKey(metadata, catalogId),
          metadata,
          displayTitle: resolveDisplayTitle(metadata, fallbackTitle),
          displayTargetLabel: resolveDisplayTargetLabel(metadata, 'goat'),
          imageUrl,
          isImported: false,
        };
      } catch {
        // Incompatible PNG or missing HiddenStudioLevel metadata: skip cleanly
        return null;
      }
    }),
  );

  return results.filter((lvl): lvl is LoadedLevel => lvl !== null);
}

async function hydrateStoredCustomLevel(
  record: StoredCustomLevel,
): Promise<LoadedLevel | null> {
  try {
    const buffer = await record.blob.arrayBuffer();
    const metadata = await parseHiddenStudioPng(buffer);
    const imageUrl = URL.createObjectURL(record.blob);
    const fallbackTitle = humanizeLevelFileName(record.fileName);

    return {
      catalogId: record.id,
      progressKey: resolveProgressKey(metadata, record.id),
      metadata,
      displayTitle: resolveDisplayTitle(metadata, fallbackTitle),
      displayTargetLabel: resolveDisplayTargetLabel(metadata, 'goat'),
      imageUrl,
      isImported: true,
    };
  } catch {
    return null;
  }
}

/**
 * Loads all user-uploaded PNG levels persisted in IndexedDB.
 */
export async function loadCachedCustomLevels(): Promise<LoadedLevel[]> {
  const records = await getAllCachedCustomLevels();
  const hydrated = await Promise.all(records.map(hydrateStoredCustomLevel));
  return hydrated.filter((lvl): lvl is LoadedLevel => lvl !== null);
}

/**
 * Parses a newly uploaded local PNG file, saves it persistently to IndexedDB
 * so it remains cached offline until deleted, and returns the hydrated level.
 */
export async function importAndCachePngFile(file: File): Promise<LoadedLevel> {
  const buffer = await file.arrayBuffer();
  const metadata = await parseHiddenStudioPng(buffer);
  const blob = new Blob([buffer], {type: 'image/png'});

  const id = `custom_${slugifyFileName(file.name)}_${Date.now()}`;
  const record: StoredCustomLevel = {
    id,
    fileName: file.name,
    addedAt: new Date().toISOString(),
    blob,
  };
  await saveCachedCustomLevel(record);

  const imageUrl = URL.createObjectURL(blob);
  const fallbackTitle = humanizeLevelFileName(file.name);

  return {
    catalogId: id,
    progressKey: resolveProgressKey(metadata, id),
    metadata,
    displayTitle: resolveDisplayTitle(metadata, fallbackTitle),
    displayTargetLabel: resolveDisplayTargetLabel(metadata, 'goat'),
    imageUrl,
    isImported: true,
  };
}

export async function removeCachedCustomLevel(id: string): Promise<void> {
  await deleteCachedCustomLevel(id);
}
