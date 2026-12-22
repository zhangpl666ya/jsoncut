import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SceneTemplate } from '../../server/scenes.ts';
import type { SceneRenderState } from '../types.ts';

/** 代码镜头渲染状态：面板、时间线、预览共用一份，避免各自拉取 */
export interface SceneSnapshot {
  states: Record<string, SceneRenderState>;
  /** 每次渲染完成 +1，用来让媒体地址失效重新加载 */
  revs: Record<string, number>;
}

export const SCENE_STATE_EVENT = 'jsoncut:scene-state';

let snapshot: SceneSnapshot = { states: {}, revs: {} };
const listeners = new Set<() => void>();

function emit(next: SceneSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function apply(scene: SceneRenderState) {
  const prev = snapshot.states[scene.assetId];
  const finished = scene.status === 'done' && prev?.status !== 'done';
  emit({
    states: { ...snapshot.states, [scene.assetId]: scene },
    revs: finished
      ? { ...snapshot.revs, [scene.assetId]: (snapshot.revs[scene.assetId] ?? 0) + 1 }
      : snapshot.revs,
  });
}

const onSceneEvent = (e: Event) => {
  const detail = (e as CustomEvent<SceneRenderState>).detail;
  if (detail?.assetId) apply(detail);
};

export async function refreshSceneStates(): Promise<void> {
  try {
    const res = await fetch('/api/scenes/state');
    if (!res.ok) return;
    const data = (await res.json()) as { scenes?: SceneRenderState[] };
    const states: Record<string, SceneRenderState> = {};
    for (const s of data.scenes ?? []) states[s.assetId] = s;
    emit({ states, revs: snapshot.revs });
  } catch {
    // 服务端暂时不可达时保留现有状态，下一条推送会纠正
  }
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    window.addEventListener(SCENE_STATE_EVENT, onSceneEvent);
    void refreshSceneStates();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener(SCENE_STATE_EVENT, onSceneEvent);
  };
}

const getSnapshot = () => snapshot;

export function useSceneStates(): SceneSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot);
}

export function isSceneBusy(state: SceneRenderState | undefined): boolean {
  return state?.status === 'queued' || state?.status === 'rendering';
}

let templateCache: Promise<SceneTemplate[]> | null = null;

function loadTemplates(): Promise<SceneTemplate[]> {
  templateCache ??= fetch('/api/scenes/templates')
    .then(async (r) => {
      if (!r.ok) throw new Error(String(r.status));
      return ((await r.json()) as { templates: SceneTemplate[] }).templates;
    })
    .catch((err) => {
      templateCache = null; // 下次挂载再试
      throw err;
    });
  return templateCache;
}

export function useSceneTemplates(): { templates: SceneTemplate[] | null; failed: boolean } {
  const [state, setState] = useState<{ templates: SceneTemplate[] | null; failed: boolean }>({
    templates: null,
    failed: false,
  });
  useEffect(() => {
    let alive = true;
    loadTemplates()
      .then((templates) => alive && setState({ templates, failed: false }))
      .catch(() => alive && setState({ templates: null, failed: true }));
    return () => {
      alive = false;
    };
  }, []);
  return state;
}
