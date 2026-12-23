/// <reference types="vite/client" />

interface WebViewHost {
  postMessage: (message: unknown) => void;
  postMessageWithAdditionalObjects?: (message: unknown, additionalObjects: unknown) => void;
  addEventListener: (type: 'message', listener: (ev: { data: unknown }) => void) => void;
  removeEventListener: (type: 'message', listener: (ev: { data: unknown }) => void) => void;
}

interface Window {
  chrome?: {
    webview?: WebViewHost;
  };
}

declare module 'lucide-react' {
  import type { ComponentType, SVGProps } from 'react';
  const Icon: ComponentType<SVGProps<SVGSVGElement>>;
  export const ChevronLeft: typeof Icon;
  export const ChevronRight: typeof Icon;
  export const Ellipsis: typeof Icon;
  export const FolderSearch: typeof Icon;
  export const ListX: typeof Icon;
  export const PencilLine: typeof Icon;
  export const Search: typeof Icon;
  export const AlertCircle: typeof Icon;
  export const AlignCenter: typeof Icon;
  export const AlignLeft: typeof Icon;
  export const AlignRight: typeof Icon;
  export const AudioLines: typeof Icon;
  export const Check: typeof Icon;
  export const CheckCircle2: typeof Icon;
  export const ChevronDown: typeof Icon;
  export const Circle: typeof Icon;
  export const Copy: typeof Icon;
  export const Download: typeof Icon;
  export const Eraser: typeof Icon;
  export const ExternalLink: typeof Icon;
  export const Eye: typeof Icon;
  export const EyeOff: typeof Icon;
  export const Film: typeof Icon;
  export const FolderOpen: typeof Icon;
  export const FolderPlus: typeof Icon;
  export const Image: typeof Icon;
  export const Info: typeof Icon;
  export const Keyboard: typeof Icon;
  export const Layers: typeof Icon;
  export const LayoutGrid: typeof Icon;
  export const MapPin: typeof Icon;
  export const Maximize2: typeof Icon;
  export const MessageSquare: typeof Icon;
  export const MessageSquarePlus: typeof Icon;
  export const Music: typeof Icon;
  export const PanelLeft: typeof Icon;
  export const Pause: typeof Icon;
  export const Play: typeof Icon;
  export const Plus: typeof Icon;
  export const Redo2: typeof Icon;
  export const RefreshCw: typeof Icon;
  export const RotateCcw: typeof Icon;
  export const Rows3: typeof Icon;
  export const Scissors: typeof Icon;
  export const Settings2: typeof Icon;
  export const SlidersHorizontal: typeof Icon;
  export const Sparkles: typeof Icon;
  export const Trash2: typeof Icon;
  export const Type: typeof Icon;
  export const Undo2: typeof Icon;
  export const Volume2: typeof Icon;
  export const VolumeX: typeof Icon;
  export const X: typeof Icon;
  export const ZoomIn: typeof Icon;
  export const ZoomOut: typeof Icon;
  export const AppWindow: typeof Icon;
  export const ArrowRight: typeof Icon;
  export const Bot: typeof Icon;
  export const Captions: typeof Icon;
  export const Clapperboard: typeof Icon;
  export const CircleDot: typeof Icon;
  export const CircleStop: typeof Icon;
  export const Clipboard: typeof Icon;
  export const Code2: typeof Icon;
  export const FileText: typeof Icon;
  export const FileVideo: typeof Icon;
  export const Gauge: typeof Icon;
  export const Loader2: typeof Icon;
  export const Mic: typeof Icon;
  export const Monitor: typeof Icon;
  export const MonitorPlay: typeof Icon;
  export const MousePointer2: typeof Icon;
  export const Plug: typeof Icon;
  export const PlugZap: typeof Icon;
  export const Radio: typeof Icon;
  export const Ratio: typeof Icon;
  export const Smartphone: typeof Icon;
  export const Square: typeof Icon;
  export const SquareTerminal: typeof Icon;
  export const Subtitles: typeof Icon;
  export const TriangleAlert: typeof Icon;
  export const Upload: typeof Icon;
  export const Video: typeof Icon;
  export const VolumeOff: typeof Icon;
  export const Wand2: typeof Icon;
  export const Zap: typeof Icon;
}

declare module '@ffmpeg-installer/ffmpeg' {
  const installer: { path: string; version: string; url: string };
  export default installer;
}
