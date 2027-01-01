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
  /** 代码镜头：src 指向由 scene.src (HTML) 渲染出来的 MP4；改 HTML 会自动重渲并热更新 */
  scene?: SceneSpec;
}

/** 用 HTML/CSS/JS 写的镜头。渲染时逐帧推进虚拟时钟，因此结果与机器快慢无关。 */
export interface SceneSpec {
  /** HTML 路径（相对 project.json 或绝对路径），或内置模板 "template:<name>" */
  src: string;
  duration: number;
  /** 缺省时取工程 meta.fps / width / height */
  fps?: number;
  width?: number;
  height?: number;
  /** 传给页面的参数，页面内读取 window.JSONCUT.props */
  props?: Record<string, unknown>;
}

export interface SceneRenderState {
  assetId: string;
  status: 'queued' | 'rendering' | 'done' | 'error';
  percent: number;
  error?: string;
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

export type MaskType = 'linear' | 'mirror' | 'circle' | 'rect';

/** 蒙版：坐标以片段画面中心为原点，单位是画面 100% 大小时的工程像素，随画面一起移动缩放 */
export interface ClipMask {
  type: MaskType;
  x?: number;
  y?: number;
  /** 圆形、矩形的宽 */
  width?: number;
  /** 圆形、矩形的高；镜面是两条线的间距 */
  height?: number;
  rotation?: number;
  /** 边缘过渡的宽度，默认 0 */
  feather?: number;
  /** 矩形圆角 */
  radius?: number;
  /** 反过来，只留外面 */
  invert?: boolean;
}

export type KeyframeParam =
  | 'x'
  | 'y'
  | 'scale'
  | 'rotation'
  | 'opacity'
  | 'volume'
  | 'maskX'
  | 'maskY'
  | 'maskWidth'
  | 'maskHeight'
  | 'maskRotation'
  | 'maskFeather';

/** linear 匀速；easeInOut 缓动（默认）；hold 到点直接跳变 */
export type KeyframeEase = 'linear' | 'easeInOut' | 'hold';

export interface Keyframe {
  /** 相对片段起点的秒数 */
  t: number;
  v: number;
  /** 从上一个关键帧到这里怎么变 */
  ease?: KeyframeEase;
}

/** 有关键帧的参数以关键帧为准，transform / motion / volume / mask 里的同名值不再起作用 */
export type ClipKeyframes = Partial<Record<KeyframeParam, Keyframe[]>>;

export type TextAnimationType =
  | 'none'
  | 'fade'
  | 'rise'
  | 'drop'
  | 'slide-left'
  | 'slide-right'
  | 'pop';

/** 字幕入场 / 出场动画（仅 text 片段），预览与导出一致 */
export interface TextAnimation {
  in?: TextAnimationType;
  out?: TextAnimationType;
  /** 单侧时长（秒），默认 0.35 */
  duration?: number;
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
  keyframes?: ClipKeyframes;
  mask?: ClipMask;
  animation?: TextAnimation;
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
  durationSec: number;
  updatedAt: number;
  exists: boolean;
  /** 封面：绝对路径与取帧时刻 */
  cover?: { src: string; t: number };
}

/** 可录制的窗口（id 为 Windows HWND / X11 window id 的十进制字符串） */
export interface RecordableWindow {
  id: string;
  title: string;
  process: string;
  pid?: number;
  width: number;
  height: number;
  minimized: boolean;
}

export interface RecordingState {
  status: 'idle' | 'recording' | 'finishing' | 'done' | 'error';
  recordingId?: string;
  /** 被录窗口标题；录整屏时为「整个屏幕」 */
  targetTitle?: string;
  outputPath?: string;
  startedAt?: number;
  /** 不含暂停的时间 */
  elapsedSec?: number;
  /** status=recording 时有意义：已暂停，画面和声音都不写入 */
  paused?: boolean;
  /** 录到的声音；没有则成片无声 */
  audio?: 'system' | 'mic' | 'system+mic';
  /** 此刻是否在收麦克风（录制中可以在悬浮球上开关） */
  mic?: boolean;
  /** 抓图方式、补帧数和耗时，排查「录出来卡」用 */
  capture?: string;
  /** 开录时焦点切换的经过，排查「录制时点不动」用 */
  focus?: string;
  /** 不影响录制、但要让用户知道的事，例如麦克风打不开 */
  note?: string;
  /** 仅 status=done：成片实际时长 */
  durationSec?: number;
  error?: string;
}

export interface RecorderSupport {
  /** 本机能否直接按窗口录制（无需浏览器弹窗） */
  native: boolean;
  engine: string;
  /** 能录系统声音和麦克风，能暂停，有悬浮球（目前只有 Windows） */
  extras?: boolean;
  /** native=false 时给人看的原因与解决办法 */
  reason?: string;
}

/** 工程体检结果，message/fix 直接给 AI 与用户阅读 */
export interface ProjectIssue {
  level: 'error' | 'warn' | 'info';
  code: string;
  message: string;
  fix?: string;
  clipId?: string;
  trackId?: string;
  time?: number;
}

/** 本机 AI 助手的 JsonCut 接入状态 */
export interface AgentStatus {
  id: string;
  name: string;
  /** 检测到本机装有该 AI */
  detected: boolean;
  /** 已写入 JsonCut 记忆 */
  connected: boolean;
  /** 会写入 / 已写入的文件 */
  files: string[];
}

/** 粗剪组件装好了没有，本机有没有 Claude Code */
export interface RoughSupport {
  ready: boolean;
  claude: boolean;
  installing: boolean;
}

/** 一次粗剪的进度与结果，来自输出目录里的 state.json */
export interface RoughState {
  run: string;
  /** waiting = 等 AI 回答；interrupted = 进程没了，再跑一次会接着做 */
  status: 'running' | 'waiting' | 'done' | 'failed' | 'cancelled' | 'interrupted';
  output: string;
  footage: string;
  started: number;
  elapsedSec: number;
  /** 做完的步骤才有 seconds */
  stages: Array<{ name: string; seconds?: number }>;
  detail: string;
  message: string;
  project?: string;
  report?: string;
  keptSec?: number;
  footageSec?: number;
  warnings: string[];
  questions: Array<{ request: string; answer: string }>;
}
