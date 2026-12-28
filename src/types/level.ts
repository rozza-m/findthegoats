export interface NormalizedBBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NormalizedPoint {
  x: number;
  y: number;
}

export type TargetStatus = 'confirmed' | 'partial' | 'manual';
export type TargetSource = 'diff' | 'manual';

export interface LevelTarget {
  id: string;
  bbox: NormalizedBBox;
  center: NormalizedPoint;
  status: TargetStatus;
  confidence: number;
  source: TargetSource;
}

export interface LevelDimensions {
  width: number;
  height: number;
  aspectRatio?: string;
}

export interface LevelGameplayConfig {
  recommendedHitPadding: number;
}

export interface HiddenStudioLevelMetadata {
  schemaVersion: 'hidden-studio-level/v1' | 'hidden-cats-level/v1';
  levelId: string;
  title: string;
  targetLabel: string;
  createdAt?: string;
  dimensions: LevelDimensions;
  gameplay: LevelGameplayConfig;
  targets: LevelTarget[];
}

export interface ParsedPngHeader {
  metadata: HiddenStudioLevelMetadata;
  thumbnailBlob: Blob | null;
}

/**
 * Lightweight level entry for Level Select — populated solely from the PNG
 * header (~12 KB) + embedded 128px hsTb preview without decoding the full PNG.
 */
export interface LevelSummary {
  catalogId: string;
  progressKey: string;
  metadata: HiddenStudioLevelMetadata;
  displayTitle: string;
  displayTargetLabel: string;
  thumbnailUrl: string | null;
  sourceUrl: string | null;
  isImported: boolean;
  isCachedOffline: boolean;
}

/**
 * Fully loaded playable level with an active Object URL for the full PNG.
 */
export interface LoadedLevel extends LevelSummary {
  imageUrl: string;
}

export interface LevelProgressRecord {
  foundIds: string[];
  completedAt?: string;
}

export type ProgressMap = Record<string, LevelProgressRecord>;

export type HitTestResult =
  | {kind: 'hit'; target: LevelTarget}
  | {kind: 'already_found'; target: LevelTarget}
  | {kind: 'miss'};
