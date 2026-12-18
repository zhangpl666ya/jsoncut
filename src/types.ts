export interface ProjectMeta {
  title: string;
  width: number;
  height: number;
  fps: number;
  background: string;
}

export interface Asset {
  type: 'video' | 'audio' | 'image';
  src: string;
  duration?: number;
  width?: number;
  height?: number;
  sheetSrc?: string;
  scoreSrc?: string;
}

export interface Transform {
  x: number;
  y: number;
  scale: number;
  rotation?: number;
  opacity?: number;
}

export interface TextStyle {
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string | number;
  color?: string;
  backgroundColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  padding?: number;
  borderRadius?: number;
  align?: 'left' | 'center' | 'right';
}

export type ExportPreset = 'draft' | 'standard' | 'high';

export type ExportStage =
  | 'preparing'
  | 'rendering'
  | 'finalizing'
  | 'done'
  | 'cancelled'
  | 'error';

export interface ExportJobState {
  jobId: string;
  status: 'running' | 'done' | 'cancelled' | 'error';
  stage: ExportStage;
  stageLabel: string;
  percent: number;
  outputPath?: string;
  preset?: ExportPreset;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  error?: string;
}

export type TransitionType = 'none' | 'dissolve' | 'flash' | 'fadeblack';

export interface ClipTransition {
  type: TransitionType;
  duration: number;
}

export interface MotionPoint {
  scale?: number;
  x?: number;
  y?: number;
}

export interface ClipMotion {
  from?: MotionPoint;
  to?: MotionPoint;
  easing?: 'linear' | 'easeInOut';
}

export interface Clip {
  id: string;
  name?: string;
  assetId?: string;
  text?: string;
  start: number;
  duration: number;
  trimStart?: number;
  speed?: number;
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
  transform?: Transform;
  style?: TextStyle;
  ffmpegFilter?: string;
  transitionIn?: ClipTransition;
  motion?: ClipMotion;
}

export interface Track {
  id: string;
  type: 'video' | 'audio' | 'text';
  name: string;
  muted?: boolean;
  hidden?: boolean;
  locked?: boolean;
  clips: Clip[];
}

export interface Annotation {
  id: string;
  time: number;
  endTime?: number;
  clipId?: string;
  x?: number;
  y?: number;
  text: string;
  resolved?: boolean;
}

export interface AiDiffSummary {
  timestamp: number;
  addedClips: string[];
  removedClips: string[];
  modifiedClips: Array<{ id: string; name: string; fields: string[] }>;
  resolvedNotes: number;
  addedNotes: number;
  updatedNotes?: number;
}

export interface TimelineMarker {
  time: number;
  label?: string;
  strength?: number;
  source?: string;
  kind?: 'beat' | 'downbeat' | 'section' | 'hit';
}

export interface ProjectData {
  version: string;
  meta: ProjectMeta;
  assets: Record<string, Asset>;
  tracks: Track[];
  annotations: Annotation[];
  markers?: TimelineMarker[];
}

export interface JsonSoundItem {
  kind: '听音' | '编曲';
  name: string;
  sourcePath: string;
  audioPath: string | null;
  sheetPath: string | null;
  summary: string;
  timestamp: number;
  exists: boolean;
  hasMarkers: boolean;
}

export interface RecentProjectItem {
  path: string;
  title: string;
  width: number;
  height: number;
  fps: number;
  clipCount: number;
  updatedAt: number;
  exists: boolean;
}
