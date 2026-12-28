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

export interface LoadedLevel {
  catalogId: string;
  progressKey: string;
  metadata: HiddenStudioLevelMetadata;
  displayTitle: string;
  displayTargetLabel: string;
  imageUrl: string;
  isImported?: boolean;
}

export interface LevelCatalogEntry {
  id: string;
  assetUrl: string;
  fallbackTitle?: string;
  fallbackTargetLabel?: string;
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
