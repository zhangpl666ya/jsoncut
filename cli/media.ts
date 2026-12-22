import { spawn } from 'node:child_process';
import path from 'node:path';
import { getFfmpegPath } from '../server/ffmpeg.ts';

export const VIDEO_EXT = ['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v', '.wmv', '.flv', '.ts'];
export const AUDIO_EXT = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.wma'];
export const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];

export function mediaKind(file: string): 'video' | 'audio' | 'image' | null {
  const ext = path.extname(file).toLowerCase();
  if (VIDEO_EXT.includes(ext)) return 'video';
  if (AUDIO_EXT.includes(ext)) return 'audio';
  if (IMAGE_EXT.includes(ext)) return 'image';
  return null;
}

export interface MediaInfo {
  duration: number;
  width?: number;
  height?: number;
  fps?: number;
}

/** 只靠 ffmpeg -i 的输出取信息：安装包里没有 ffprobe */
export function probeMedia(file: string): Promise<MediaInfo> {
  return new Promise((resolve) => {
    const proc = spawn(getFfmpegPath(), ['-hide_banner', '-i', file], { windowsHide: true });
    let err = '';
    proc.stderr.on('data', (c: Buffer) => (err += c.toString()));
    proc.on('error', () => resolve({ duration: 0 }));
    proc.on('close', () => {
      const d = err.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
      const info: MediaInfo = {
        duration: d ? Number((Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])).toFixed(2)) : 0,
      };
      const video = err.split('\n').find((l) => /Stream #.*Video:/.test(l));
      const size = video?.match(/,\s*(\d{2,5})x(\d{2,5})/);
      if (video && size) {
        // 手机竖拍的视频靠旋转标记，画面实际宽高与编码宽高相反
        const rotated = /rotate\s*:\s*-?(90|270)\b|rotation of -?(90|270)/.test(err);
        info.width = Number(rotated ? size[2] : size[1]);
        info.height = Number(rotated ? size[1] : size[2]);
        const rate = Number((video.match(/([\d.]+)\s*fps/) ?? video.match(/([\d.]+)\s*tbr/))?.[1]);
        // 录屏类变帧率文件会报出 1000 之类的时间基，不能当帧率用
        if (rate >= 1 && rate <= 120) info.fps = Math.abs(rate - Math.round(rate)) < 0.02 ? Math.round(rate) : rate;
      }
      resolve(info);
    });
  });
}
