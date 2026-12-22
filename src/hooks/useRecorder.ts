import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectData, RecorderSupport, RecordingState } from '../types.ts';

export interface RecordOptions {
  fps: 30 | 60;
  cursor: boolean;
  insertAt: 'playhead' | 'end';
  systemAudio: boolean;
  mic: boolean;
  /** 录制时显示悬浮球（仅 Windows 窗口录制） */
  ball: boolean;
}

export type RecordTarget = { screen: true } | { windowId: string; title: string };

export interface ActiveRecording {
  /** saving = 已停止，正在封装 / 上传 */
  phase: 'recording' | 'saving';
  title: string;
  native: boolean;
  paused: boolean;
  canPause: boolean;
  /** 在 since（本机毫秒时刻）那一刻已经录了多少秒；没暂停时界面接着往上走 */
  elapsedSec: number;
  since: number;
}

const OPTIONS_KEY = 'jsoncut.recordOptions';
const DEFAULT_OPTIONS: RecordOptions = {
  fps: 30,
  cursor: true,
  insertAt: 'playhead',
  systemAudio: true,
  mic: false,
  ball: true,
};

function loadOptions(): RecordOptions {
  try {
    return { ...DEFAULT_OPTIONS, ...JSON.parse(localStorage.getItem(OPTIONS_KEY) || '{}') };
  } catch {
    return DEFAULT_OPTIONS;
  }
}

function clipsEnd(project: ProjectData | null): number {
  let end = 0;
  for (const track of project?.tracks ?? []) {
    for (const clip of track.clips) end = Math.max(end, clip.start + clip.duration);
  }
  return Number(end.toFixed(2));
}

function findClipByFile(project: ProjectData, outputPath: string): string | null {
  const fileName = outputPath.split(/[\\/]/).pop();
  if (!fileName) return null;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const src = clip.assetId ? project.assets[clip.assetId]?.src : undefined;
      if (src?.split(/[\\/]/).pop() === fileName) return clip.id;
    }
  }
  return null;
}

let minimizedByRecorder = false;

function minimizeDesktopWindow() {
  if (!window.chrome?.webview) return;
  window.chrome.webview.postMessage({ type: 'window-minimize' });
  minimizedByRecorder = true;
}

/** 只恢复录屏时自己收起的窗口；命令行发起的录制不抢焦点 */
function restoreDesktopWindow() {
  if (!minimizedByRecorder) return;
  minimizedByRecorder = false;
  void fetch('/api/app/focus', { method: 'POST' }).catch(() => {});
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { res, data };
}

interface UseRecorderDeps {
  project: ProjectData | null;
  serverState: RecordingState;
  setServerState: (state: RecordingState) => void;
  getPlayhead: () => number;
  flushSave: () => Promise<void>;
  showToast: (msg: string, duration?: number) => void;
  onImported: (clipId: string) => void;
}

export function useRecorder({
  project,
  serverState,
  setServerState,
  getPlayhead,
  flushSave,
  showToast,
  onImported,
}: UseRecorderDeps) {
  const [support, setSupport] = useState<RecorderSupport | null>(null);
  const [options, setOptionsState] = useState<RecordOptions>(loadOptions);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [starting, setStarting] = useState(false);
  const [browser, setBrowser] = useState<ActiveRecording | null>(null);
  const [pending, setPending] = useState<{ clipId?: string; outputPath?: string } | null>(null);

  const projectRef = useRef(project);
  projectRef.current = project;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const busyRef = useRef(false);
  const cancelCountdownRef = useRef<(() => void) | null>(null);
  const insertAtRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const stoppingRef = useRef(false);
  const noteRef = useRef('');
  const prevStatusRef = useRef<RecordingState['status'] | null>(null);

  const setOptions = useCallback((patch: Partial<RecordOptions>) => {
    setOptionsState((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(OPTIONS_KEY, JSON.stringify(next));
      } catch {
        // 存不了偏好不影响录制
      }
      return next;
    });
  }, []);

  const loadSupport = useCallback(async () => {
    try {
      const res = await fetch('/api/record/support');
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error);
      setSupport(data as RecorderSupport);
    } catch {
      setSupport({ native: false, engine: 'browser', reason: '连接不到本机录屏服务，改用浏览器录制。' });
    }
  }, []);

  useEffect(() => {
    void loadSupport();
  }, [loadSupport]);

  /** 3-2-1；返回 false 表示用户取消 */
  const runCountdown = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        let left = 3;
        let timer = 0;
        const finish = (ok: boolean) => {
          window.clearInterval(timer);
          cancelCountdownRef.current = null;
          setCountdown(null);
          resolve(ok);
        };
        cancelCountdownRef.current = () => finish(false);
        setCountdown(left);
        timer = window.setInterval(() => {
          left -= 1;
          if (left <= 0) finish(true);
          else setCountdown(left);
        }, 1000);
      }),
    []
  );

  const cancelCountdown = useCallback(() => cancelCountdownRef.current?.(), []);

  const captureInsertPoint = () => {
    insertAtRef.current = optionsRef.current.insertAt === 'playhead' ? Number(getPlayhead().toFixed(2)) : null;
  };
  const insertPoint = () => insertAtRef.current ?? clipsEnd(projectRef.current);

  const startNative = useCallback(
    async (target: RecordTarget) => {
      if (busyRef.current) return;
      busyRef.current = true;
      try {
        captureInsertPoint();
        if (!(await runCountdown())) return;
        setStarting(true);
        const { fps, cursor, systemAudio, mic, ball } = optionsRef.current;
        const isScreen = 'screen' in target;
        // 必须赶在录制器切换前台之前收起自己：最小化会先激活本窗口，放在后面就把焦点从被录窗口抢走了
        if (isScreen || !/jsoncut/i.test(target.title)) {
          minimizeDesktopWindow();
          await new Promise((r) => window.setTimeout(r, 250));
        }
        const { res, data } = await postJson('/api/record/start', {
          ...(isScreen ? { screen: true } : { windowId: target.windowId }),
          fps,
          cursor,
          audio: systemAudio,
          mic,
          ball,
          at: insertPoint(),
        });
        if (!res.ok) {
          if (data?.state) setServerState(data.state);
          restoreDesktopWindow();
          showToast(`录屏启动失败：${data?.error || `HTTP ${res.status}`}`, 5000);
          return;
        }
        setServerState(data as RecordingState);
      } catch (err) {
        restoreDesktopWindow();
        showToast(`录屏启动失败：${(err as Error).message}`, 5000);
      } finally {
        busyRef.current = false;
        setStarting(false);
      }
    },
    [runCountdown, setServerState, showToast, getPlayhead]
  );

  const uploadBrowserRecording = useCallback(
    async (blob: Blob, ext: 'webm' | 'mp4') => {
      try {
        await flushSave();
        const res = await fetch(`/api/record/upload?ext=${ext}&import=1&at=${insertPoint()}`, {
          method: 'POST',
          headers: { 'Content-Type': blob.type || 'video/webm' },
          body: blob,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        setPending({ clipId: data.clipId, outputPath: data.outputPath });
      } catch (err) {
        // 录像只有这一份：保存失败时直接落到下载目录，别让用户白录
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `录屏_${Date.now()}.${ext}`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        showToast(`录屏保存失败：${(err as Error).message}。原始录像已存到下载目录`, 8000);
      } finally {
        setBrowser(null);
        busyRef.current = false;
      }
    },
    [flushSave, showToast]
  );

  const startBrowser = useCallback(async () => {
    if (busyRef.current) return;
    if (!navigator.mediaDevices?.getDisplayMedia) {
      showToast('当前浏览器不支持录屏，请换用 Edge / Chrome 或桌面版 JsonCut', 4500);
      return;
    }
    busyRef.current = true;
    const streams: MediaStream[] = [];
    let audioCtx: AudioContext | null = null;
    const release = () => {
      streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
      void audioCtx?.close();
      audioCtx = null;
    };
    try {
      const { fps, cursor, systemAudio, mic } = optionsRef.current;
      captureInsertPoint();
      // 必须是点击后的第一个异步调用，否则浏览器会拒绝弹出选择器
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: fps, cursor: cursor ? 'always' : 'never' } as MediaTrackConstraints,
        audio: systemAudio,
      });
      streams.push(display);
      if (mic) {
        try {
          streams.push(await navigator.mediaDevices.getUserMedia({ audio: true }));
        } catch {
          showToast('拿不到麦克风权限，本次录制不含麦克风', 4000);
        }
      }

      const videoTrack = display.getVideoTracks()[0];
      videoTrack.addEventListener('ended', () => cancelCountdownRef.current?.());
      if (!(await runCountdown()) || videoTrack.readyState === 'ended') {
        release();
        busyRef.current = false;
        return;
      }

      const withAudio = streams.filter((s) => s.getAudioTracks().length > 0);
      let audioTracks = withAudio.flatMap((s) => s.getAudioTracks());
      if (withAudio.length > 1) {
        audioCtx = new AudioContext();
        const out = audioCtx.createMediaStreamDestination();
        for (const s of withAudio) audioCtx.createMediaStreamSource(s).connect(out);
        audioTracks = out.stream.getAudioTracks();
      }

      const mimeType = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
        'video/mp4',
      ].find((t) => MediaRecorder.isTypeSupported(t));
      const recorder = new MediaRecorder(new MediaStream([videoTrack, ...audioTracks]), {
        mimeType,
        videoBitsPerSecond: 12_000_000,
      });
      const chunks: Blob[] = [];
      // 轨道 label 多半是内部编号，按画面类型给个看得懂的名字
      const surface = (videoTrack.getSettings() as { displaySurface?: string }).displaySurface;
      const label = surface === 'monitor' ? '整个屏幕' : surface === 'browser' ? '浏览器标签页' : '所选窗口';
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        release();
        restoreDesktopWindow();
        mediaRecorderRef.current = null;
        setBrowser((b) => (b ? { ...b, phase: 'saving' } : b));
        const type = recorder.mimeType || 'video/webm';
        void uploadBrowserRecording(new Blob(chunks, { type }), type.includes('mp4') ? 'mp4' : 'webm');
      };
      // 浏览器自带的「停止共享」
      videoTrack.addEventListener('ended', () => {
        if (recorder.state !== 'inactive') recorder.stop();
      });
      recorder.start(1000);
      mediaRecorderRef.current = recorder;
      setBrowser({ phase: 'recording', title: label, native: false, paused: false, canPause: true, elapsedSec: 0, since: Date.now() });
      minimizeDesktopWindow();
    } catch (err) {
      release();
      busyRef.current = false;
      const name = (err as Error).name;
      // 用户在系统选择器里点了取消
      if (name !== 'NotAllowedError' && name !== 'AbortError') {
        showToast(`录屏启动失败：${(err as Error).message}`, 5000);
      }
    }
  }, [runCountdown, uploadBrowserRecording, showToast, getPlayhead]);

  const togglePause = useCallback(async () => {
    const local = mediaRecorderRef.current;
    if (local) {
      if (local.state === 'inactive') return;
      const paused = local.state === 'recording';
      if (paused) local.pause();
      else local.resume();
      setBrowser((b) => {
        if (!b) return b;
        const now = Date.now();
        return { ...b, paused, elapsedSec: b.elapsedSec + (b.paused ? 0 : (now - b.since) / 1000), since: now };
      });
      return;
    }
    const { res, data } = await postJson('/api/record/pause', {}).catch(() => ({ res: null, data: null }));
    if (data?.state || res?.ok) setServerState(data?.state ?? data);
    if (!res?.ok) showToast(`操作失败：${data?.error || '连接不到本机服务'}`, 4000);
  }, [setServerState, showToast]);

  const stop = useCallback(async () => {
    const local = mediaRecorderRef.current;
    if (local) {
      if (local.state !== 'inactive') local.stop();
      return;
    }
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    try {
      await flushSave();
      // 别处（命令行 / AI）发起的录制没有记录插入点，交给服务端按默认位置放
      const at = insertAtRef.current !== null || optionsRef.current.insertAt === 'end' ? insertPoint() : undefined;
      const { res, data } = await postJson('/api/record/stop', { import: true, at });
      if (!res.ok) {
        showToast(`停止录屏失败：${data?.error || `HTTP ${res.status}`}`, 5000);
        return;
      }
      setServerState(data.state);
      if (data.state?.status === 'error') return;
      setPending({ clipId: data.clipId, outputPath: data.state?.outputPath });
    } catch (err) {
      showToast(`停止录屏失败：${(err as Error).message}`, 5000);
    } finally {
      stoppingRef.current = false;
    }
  }, [flushSave, setServerState, showToast]);

  // 热键 / 定时 / 命令行结束的录制，只能靠状态变化得知
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = serverState.status;
    const wasActive = prev === 'recording' || prev === 'finishing';
    if (!wasActive) return;
    if (serverState.status === 'error' || serverState.status === 'done') restoreDesktopWindow();
    if (serverState.status === 'error') {
      showToast(`录屏出错：${serverState.error || '原因未知，请重试'}`, 6000);
    } else if (serverState.status === 'done' && !stoppingRef.current) {
      setPending((p) => p ?? { outputPath: serverState.outputPath });
    }
    // 录制时本窗口是收起来的，麦克风打不开之类的提示留到录完一起说
    noteRef.current = serverState.status === 'done' && serverState.note ? `。${serverState.note}` : '';
  }, [serverState, showToast]);

  // 工程更新可能晚于停止接口返回，等片段真正出现再选中
  useEffect(() => {
    if (!pending || !project) return;
    const exists = (id: string) => project.tracks.some((t) => t.clips.some((c) => c.id === id));
    const found =
      pending.clipId && exists(pending.clipId)
        ? pending.clipId
        : pending.outputPath
          ? findClipByFile(project, pending.outputPath)
          : null;
    if (found) {
      onImported(found);
      showToast(`录屏完成，已加入时间线${noteRef.current}`, noteRef.current ? 9000 : 3000);
      setPending(null);
      insertAtRef.current = null;
      return;
    }
    const timer = window.setTimeout(() => {
      showToast(`录屏完成，文件在工程目录的 recordings 文件夹${noteRef.current}`, noteRef.current ? 9000 : 4500);
      setPending(null);
      insertAtRef.current = null;
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [pending, project, onImported, showToast]);

  // 浏览器录制的内容只在页面内存里，关页面即丢
  useEffect(() => {
    if (!browser) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [browser]);

  const native = useMemo<ActiveRecording | null>(
    () =>
      serverState.status === 'recording' || serverState.status === 'finishing'
        ? {
            phase: serverState.status === 'finishing' ? 'saving' : 'recording',
            title: serverState.targetTitle || '屏幕',
            native: true,
            paused: serverState.paused === true,
            canPause: support?.extras === true,
            elapsedSec: serverState.elapsedSec ?? 0,
            since: Date.now(),
          }
        : null,
    [serverState, support]
  );
  const active = browser ?? native;

  return {
    support,
    options,
    setOptions,
    countdown,
    starting,
    active,
    startNative,
    startBrowser,
    cancelCountdown,
    togglePause,
    stop,
  };
}
