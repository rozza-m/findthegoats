import type {
  HiddenStudioLevelMetadata,
  HitTestResult,
  LevelTarget,
  ParsedPngHeader,
} from '../types/level';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ACCEPTED_KEYWORDS = new Set(['HiddenStudioLevel', 'HiddenCatsLevel']);
const ACCEPTED_SCHEMAS = new Set([
  'hidden-studio-level/v1',
  'hidden-cats-level/v1',
]);

export const DEFAULT_HIT_PADDING = 0.012;

export class PngLevelParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PngLevelParseError';
  }
}

export class PngHeaderTruncatedError extends Error {
  readonly neededBytes: number;

  constructor(neededBytes: number) {
    super(`PNG header requires at least ${neededBytes} bytes.`);
    this.name = 'PngHeaderTruncatedError';
    this.neededBytes = neededBytes;
  }
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

function findZeroByte(bytes: Uint8Array, start: number, end: number): number {
  for (let i = start; i < end; i++) {
    if (bytes[i] === 0) return i;
  }
  return -1;
}

async function inflateBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new PngLevelParseError(
      'Compressed iTXt chunk is not supported in this browser.',
    );
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy])
    .stream()
    .pipeThrough(new DecompressionStream('deflate'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

export function validateAndNormalizeMetadata(
  raw: unknown,
  ihdrWidth: number = 0,
  ihdrHeight: number = 0,
): HiddenStudioLevelMetadata {
  if (!raw || typeof raw !== 'object') {
    throw new PngLevelParseError('Embedded level metadata is not a JSON object.');
  }

  const obj = raw as Record<string, unknown>;
  const schemaVersion = obj.schemaVersion;
  if (typeof schemaVersion !== 'string' || !ACCEPTED_SCHEMAS.has(schemaVersion)) {
    throw new PngLevelParseError(
      `Unsupported level schema version: ${String(schemaVersion ?? 'missing')}.`,
    );
  }

  const levelId =
    typeof obj.levelId === 'string' && obj.levelId.trim().length > 0
      ? obj.levelId.trim()
      : 'level_unknown';

  const title =
    typeof obj.title === 'string' && obj.title.trim().length > 0
      ? obj.title.trim()
      : 'Untitled Level';

  const targetLabel =
    typeof obj.targetLabel === 'string' && obj.targetLabel.trim().length > 0
      ? obj.targetLabel.trim()
      : 'object';

  const rawDims = (obj.dimensions ?? {}) as Record<string, unknown>;
  const width =
    typeof rawDims.width === 'number' && rawDims.width > 0
      ? rawDims.width
      : ihdrWidth;
  const height =
    typeof rawDims.height === 'number' && rawDims.height > 0
      ? rawDims.height
      : ihdrHeight;

  if (width <= 0 || height <= 0) {
    throw new PngLevelParseError('Invalid level image dimensions.');
  }

  const rawGameplay = (obj.gameplay ?? {}) as Record<string, unknown>;
  const recommendedHitPadding =
    typeof rawGameplay.recommendedHitPadding === 'number' &&
    rawGameplay.recommendedHitPadding >= 0 &&
    rawGameplay.recommendedHitPadding <= 0.2
      ? rawGameplay.recommendedHitPadding
      : DEFAULT_HIT_PADDING;

  if (!Array.isArray(obj.targets) || obj.targets.length === 0) {
    throw new PngLevelParseError('Level metadata does not contain any targets.');
  }

  const targets: LevelTarget[] = obj.targets.map((entry, idx) => {
    const t = (entry ?? {}) as Record<string, unknown>;
    const rawBBox = (t.bbox ?? {}) as Record<string, unknown>;
    const x = Number(rawBBox.x);
    const y = Number(rawBBox.y);
    const w = Number(rawBBox.w);
    const h = Number(rawBBox.h);

    if (![x, y, w, h].every((n) => Number.isFinite(n))) {
      throw new PngLevelParseError(
        `Target at index ${idx} has invalid bounding box coordinates.`,
      );
    }

    const rawCenter = (t.center ?? {}) as Record<string, unknown>;
    const cx = Number.isFinite(Number(rawCenter.x))
      ? Number(rawCenter.x)
      : x + w / 2;
    const cy = Number.isFinite(Number(rawCenter.y))
      ? Number(rawCenter.y)
      : y + h / 2;

    const status =
      t.status === 'confirmed' || t.status === 'partial' || t.status === 'manual'
        ? t.status
        : 'confirmed';

    const source = t.source === 'manual' ? 'manual' : 'diff';
    const confidence = Number.isFinite(Number(t.confidence))
      ? Math.max(0, Math.min(100, Math.round(Number(t.confidence))))
      : 100;

    return {
      id:
        typeof t.id === 'string' && t.id.trim().length > 0
          ? t.id.trim()
          : `target_${String(idx + 1).padStart(2, '0')}`,
      bbox: {x, y, w, h},
      center: {x: cx, y: cy},
      status,
      confidence,
      source,
    };
  });

  return {
    schemaVersion: schemaVersion as HiddenStudioLevelMetadata['schemaVersion'],
    levelId,
    title,
    targetLabel,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : undefined,
    dimensions: {
      width,
      height,
      aspectRatio:
        typeof rawDims.aspectRatio === 'string' ? rawDims.aspectRatio : undefined,
    },
    gameplay: {
      recommendedHitPadding,
    },
    targets,
  };
}

/**
 * Checks whether a partial PNG buffer already contains all chunks prior to
 * the first IDAT chunk (used when streaming or fetching byte ranges).
 */
export function hasCompletePreIdatHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 20) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;

  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    const type = readAscii(bytes, offset + 4, 4);
    if (type === 'IDAT' || type === 'IEND') {
      return true;
    }
    const nextOffset = offset + 12 + length;
    if (nextOffset > bytes.byteLength) {
      return false;
    }
    offset = nextOffset;
  }

  return false;
}

/**
 * Parses a full or partial PNG ArrayBuffer (pre-IDAT header bytes) to extract:
 * - Embedded HiddenStudioLevel (or legacy HiddenCatsLevel) iTXt/tEXt metadata
 * - Embedded hsTb thumbnail chunk (`mimeType\0` + binary image bytes) if present
 */
export async function parseHiddenStudioPngHeader(
  buffer: ArrayBuffer,
  options?: {isPartial?: boolean},
): Promise<ParsedPngHeader> {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 33) {
    throw new PngLevelParseError('File is too small to be a valid PNG.');
  }

  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new PngLevelParseError(
        'Invalid PNG signature. Please select a lossless PNG level file.',
      );
    }
  }

  const view = new DataView(buffer);
  const utf8Decoder = new TextDecoder('utf-8', {fatal: false});

  let offset = 8;
  let ihdrWidth = 0;
  let ihdrHeight = 0;
  let iTxtPayload: string | null = null;
  let tExtFallbackPayload: string | null = null;
  let thumbnailBlob: Blob | null = null;

  while (offset + 12 <= bytes.byteLength) {
    const length = view.getUint32(offset, false);
    const type = readAscii(bytes, offset + 4, 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;

    // For partial header buffers, stop immediately once we hit IDAT
    if (type === 'IDAT' && options?.isPartial) {
      break;
    }

    if (dataEnd + 4 > bytes.byteLength) {
      if (options?.isPartial && type !== 'IDAT') {
        throw new PngHeaderTruncatedError(dataEnd + 4 + 4096);
      }
      break;
    }

    if (type === 'IHDR' && length >= 8) {
      ihdrWidth = view.getUint32(dataStart, false);
      ihdrHeight = view.getUint32(dataStart + 4, false);
    } else if (type === 'iTXt' && iTxtPayload === null) {
      const z1 = findZeroByte(bytes, dataStart, dataEnd);
      if (z1 !== -1) {
        const keyword = readAscii(bytes, dataStart, z1 - dataStart);
        if (ACCEPTED_KEYWORDS.has(keyword) && z1 + 3 <= dataEnd) {
          const compressionFlag = bytes[z1 + 1];
          const compressionMethod = bytes[z1 + 2];
          const z2 = findZeroByte(bytes, z1 + 3, dataEnd);
          const z3 = z2 !== -1 ? findZeroByte(bytes, z2 + 1, dataEnd) : -1;

          if (z3 !== -1) {
            const payloadSlice = bytes.subarray(z3 + 1, dataEnd);
            if (compressionFlag === 0) {
              iTxtPayload = utf8Decoder.decode(payloadSlice);
            } else if (compressionFlag === 1 && compressionMethod === 0) {
              const inflated = await inflateBytes(payloadSlice);
              iTxtPayload = utf8Decoder.decode(inflated);
            } else {
              throw new PngLevelParseError(
                'Unsupported iTXt compression method in PNG metadata.',
              );
            }
          }
        }
      }
    } else if (type === 'tEXt' && tExtFallbackPayload === null) {
      const z1 = findZeroByte(bytes, dataStart, dataEnd);
      if (z1 !== -1) {
        const keyword = readAscii(bytes, dataStart, z1 - dataStart);
        if (ACCEPTED_KEYWORDS.has(keyword)) {
          tExtFallbackPayload = utf8Decoder.decode(
            bytes.subarray(z1 + 1, dataEnd),
          );
        }
      }
    } else if (type === 'hsTb' && thumbnailBlob === null && length > 4) {
      const z1 = findZeroByte(bytes, dataStart, dataEnd);
      if (z1 !== -1 && z1 + 1 < dataEnd) {
        const mime =
          readAscii(bytes, dataStart, z1 - dataStart).trim() || 'image/webp';
        const thumbCopy = new Uint8Array(dataEnd - (z1 + 1));
        thumbCopy.set(bytes.subarray(z1 + 1, dataEnd));
        thumbnailBlob = new Blob([thumbCopy], {type: mime});
      }
    } else if (type === 'IEND') {
      break;
    }

    offset = dataEnd + 4;
  }

  const rawJson = iTxtPayload ?? tExtFallbackPayload;
  if (!rawJson) {
    if (options?.isPartial) {
      throw new PngHeaderTruncatedError(bytes.byteLength * 2);
    }
    throw new PngLevelParseError(
      'No HiddenStudioLevel metadata chunk was found inside this PNG.',
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new PngLevelParseError(
      'Embedded HiddenStudioLevel metadata could not be parsed as JSON.',
    );
  }

  return {
    metadata: validateAndNormalizeMetadata(parsed, ihdrWidth, ihdrHeight),
    thumbnailBlob,
  };
}

/**
 * Convenience wrapper for parsing a complete PNG ArrayBuffer.
 */
export async function parseHiddenStudioPng(
  buffer: ArrayBuffer,
): Promise<HiddenStudioLevelMetadata> {
  const {metadata} = await parseHiddenStudioPngHeader(buffer, {
    isPartial: false,
  });
  return metadata;
}

/**
 * Hit-tests a normalized (nx, ny) tap coordinate against level targets.
 * Prioritizes unfound targets whose padded bbox contains (nx, ny), picking
 * the one with the nearest center when boxes overlap.
 */
export function hitTestTargets(
  nx: number,
  ny: number,
  targets: LevelTarget[],
  foundIds: ReadonlySet<string>,
  hitPadding: number = DEFAULT_HIT_PADDING,
): HitTestResult {
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) {
    return {kind: 'miss'};
  }

  const pad = Math.max(0, hitPadding);
  let bestUnfound: LevelTarget | null = null;
  let bestUnfoundDistSq = Infinity;

  let bestFound: LevelTarget | null = null;
  let bestFoundDistSq = Infinity;

  for (const target of targets) {
    const {x, y, w, h} = target.bbox;
    if (nx >= x - pad && nx <= x + w + pad && ny >= y - pad && ny <= y + h + pad) {
      const dx = nx - target.center.x;
      const dy = ny - target.center.y;
      const distSq = dx * dx + dy * dy;

      if (!foundIds.has(target.id)) {
        if (distSq < bestUnfoundDistSq) {
          bestUnfoundDistSq = distSq;
          bestUnfound = target;
        }
      } else if (distSq < bestFoundDistSq) {
        bestFoundDistSq = distSq;
        bestFound = target;
      }
    }
  }

  if (bestUnfound) {
    return {kind: 'hit', target: bestUnfound};
  }
  if (bestFound) {
    return {kind: 'already_found', target: bestFound};
  }
  return {kind: 'miss'};
}
