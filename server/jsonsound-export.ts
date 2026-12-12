import fs from 'node:fs';
import path from 'node:path';
import type { ProjectData } from './types.ts';
import { exportProjectToMp4 } from './ffmpeg.ts';

interface ActionPoint {
  秒: number;
  轻重: '重' | '中';
  说明: string;
}

function registerInJsonSoundRecent(arrangementJsonPath: string, summary: string) {
  const localAppData = process.env.LOCALAPPDATA || '';
  const dataDir = path.join(localAppData, '听音改片');
  const recentFile = path.join(dataDir, '编曲.最近.json');
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    let list: Array<Record<string, unknown>> = [];
    if (fs.existsSync(recentFile)) {
      const parsed = JSON.parse(fs.readFileSync(recentFile, 'utf-8'));
      if (Array.isArray(parsed)) list = parsed;
    }
    const abs = path.resolve(arrangementJsonPath);
    list = list.filter(
      (item) => String(item['路径'] || '').toLowerCase() !== abs.toLowerCase()
    );
    list.unshift({
      路径: abs,
      时: Date.now(),
      说: summary,
      图: null,
      认: null,
    });
    const lines = list.slice(0, 60).map((item) => JSON.stringify(item));
    fs.writeFileSync(recentFile, `[\n${lines.join(',\n')}\n]`, 'utf-8');
  } catch {
    // non-fatal
  }
}

export async function exportScorePackageToJsonSound(
  project: ProjectData,
  projectDir: string
): Promise<{
  scoreDir: string;
  videoPath: string;
  actionsPath: string;
  arrangementPath: string;
  actionCount: number;
}> {
  const safeTitle =
    (project.meta.title || 'JsonCut').replace(/[\\/:*?"<>|]/g, '_').trim() || 'JsonCut';
  const scoreDir = path.join(projectDir, 'jsonsound_score', safeTitle);
  fs.mkdirSync(scoreDir, { recursive: true });

  const videoPath = path.join(scoreDir, '画面_无声.mp4');
  const actionsPath = path.join(scoreDir, '动作点.json');
  const arrangementPath = path.join(scoreDir, '编曲.json');

  // 1. Render a fast muted 720p reference video for JsonSound scoring
  const mutedProject: ProjectData = {
    ...project,
    tracks: project.tracks.map((t) =>
      t.type === 'audio' ? { ...t, muted: true } : { ...t, muted: true }
    ),
  };
  await exportProjectToMp4(mutedProject, projectDir, videoPath, undefined, 'draft');

  // 2. Collect video cut points & key subtitle entrances as JsonSound action points
  const points: ActionPoint[] = [];
  let totalDuration = 0;

  for (const track of project.tracks) {
    if (track.hidden) continue;
    for (const clip of track.clips) {
      totalDuration = Math.max(totalDuration, clip.start + clip.duration);
      if (track.type === 'video' && clip.start > 0.05) {
        points.push({
          秒: Number(clip.start.toFixed(2)),
          轻重: '重',
          说明: `镜头切换：${clip.name || clip.id}`,
        });
      } else if (track.type === 'text' && clip.start > 0.05) {
        points.push({
          秒: Number(clip.start.toFixed(2)),
          轻重: '中',
          说明: `字幕出现：${(clip.text || clip.name || clip.id).slice(0, 18)}`,
        });
      }
    }
  }

  // Deduplicate close points (keep heavier weight if within 0.15s)
  points.sort((a, b) => a.秒 - b.秒);
  const deduped: ActionPoint[] = [];
  for (const p of points) {
    const last = deduped[deduped.length - 1];
    if (last && Math.abs(last.秒 - p.秒) < 0.15) {
      if (p.轻重 === '重' && last.轻重 !== '重') {
        deduped[deduped.length - 1] = p;
      }
    } else {
      deduped.push(p);
    }
  }
  fs.writeFileSync(actionsPath, JSON.stringify(deduped, null, 2) + '\n', 'utf-8');

  // 3. Create or update starter 编曲.json linked to 画面_无声.mp4 & 动作点.json
  const bpm = 120;
  const barSec = (60 / bpm) * 4;
  const totalBars = Math.max(4, Math.ceil(Math.max(4, totalDuration) / barSec));

  if (fs.existsSync(arrangementPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(arrangementPath, 'utf-8'));
      existing['画面'] = '画面_无声.mp4';
      existing['对点'] = '动作点.json';
      fs.writeFileSync(arrangementPath, JSON.stringify(existing, null, 2) + '\n', 'utf-8');
    } catch {
      // keep existing untouched if malformed
    }
  } else {
    const starter = {
      速度: bpm,
      每小节拍: 4,
      每拍格: 4,
      开头空: 0,
      画面: '画面_无声.mp4',
      对点: '动作点.json',
      层: [
        {
          名: '鼓',
          乐器: { 底鼓: '底鼓', 拍手: '拍手', 踩镲: '踩镲' },
          型: {
            A: {
              底鼓: 'x... ..x. x... ....',
              拍手: '.... x... .... x...',
              踩镲: 'x.x. x.x. x.x. x.x.',
            },
          },
        },
        {
          名: '和弦',
          乐器: '钢琴和弦',
          音区: 60,
          和弦: { A: 'C | G | Am | F' },
          型: { A: 'x... .... x... ....' },
        },
      ],
      循环: { 小节: 4, 用: { 鼓: 'A', 和弦: 'A' } },
      段落: [{ 名: '全片草稿', 小节: totalBars, 用: { 鼓: 'A', 和弦: 'A' } }],
      响度: -14,
      尾巴秒: 1.0,
    };
    fs.writeFileSync(arrangementPath, JSON.stringify(starter, null, 2) + '\n', 'utf-8');
  }

  registerInJsonSoundRecent(arrangementPath, `来自 JsonCut · ${deduped.length} 个画面卡点`);

  return {
    scoreDir,
    videoPath,
    actionsPath,
    arrangementPath,
    actionCount: deduped.length,
  };
}
