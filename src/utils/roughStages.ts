import type { RoughState } from '../types.ts';

/** 引擎里的步骤名 → 给人看的说法，命令行和窗口共用 */
const LABELS: Record<string, string> = {
  index: '清点素材',
  'small copies': '做小样',
  speech: '听写语音',
  captions: '检查字幕',
  shots: '切镜头',
  tags: '看画面、打标签',
  story: '对上故事',
  plan: '安排短片',
  project: '写工程',
  check: '体检和预览',
  voice: '放入旁白',
};

export const stageLabel = (name: string): string => LABELS[name] ?? name;

export function currentStage(state: RoughState): string {
  const open = state.stages.find((s) => s.seconds === undefined) ?? state.stages.at(-1);
  return open ? stageLabel(open.name) : '启动中';
}
