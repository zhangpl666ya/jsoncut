import { spawn } from 'node:child_process';
import path from 'node:path';
import type { RouteHandler } from './context.ts';
import {
  RoughError,
  cancelRough,
  cancelSetup,
  defaultOutput,
  forgetLastRough,
  getRoughSupport,
  lastRough,
  readRoughState,
  setupRough,
  startRough,
} from '../rough.ts';
import type { RoughAi } from '../rough.ts';

/** 安装进度只有窗口要看，放内存里就够 */
let setup: { detail: string; error: string } = { detail: '', error: '' };

/** 系统的选文件夹窗口；取消或不支持时返回空 */
function pickFolder(): Promise<string> {
  // PowerShell 自带的选文件夹窗口只有一棵目录树。借用打开文件的窗口，能看到里面的视频，也能粘贴路径
  const script = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; StartPosition = 'CenterScreen' }
$owner.Show(); $owner.Activate()
$d = New-Object Windows.Forms.OpenFileDialog -Property @{ Title = '进入素材文件夹，然后点「打开」'; FileName = '选这个文件夹'; CheckFileExists = $false; ValidateNames = $false; Filter = '视频|*.mp4;*.mov;*.m4v;*.mkv;*.avi;*.mts;*.m2ts;*.webm;*.insv;*.3gp' }
if ($d.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write([IO.Path]::GetDirectoryName($d.FileName)) }
$owner.Close()`;
  const [cmd, args] =
    process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]]
      : ['osascript', ['-e', 'POSIX path of (choose folder with prompt "选素材文件夹")']];
  return new Promise((resolve) => {
    const child = spawn(cmd as string, args as string[], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const out: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.on('error', () => resolve(''));
    child.on('close', () => resolve(Buffer.concat(out).toString('utf-8').trim()));
  });
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export const handleRoughRoutes: RouteHandler = async (req, res, url, ctx) => {
  if (!url.pathname.startsWith('/api/rough/')) return false;
  const route = `${req.method} ${url.pathname.slice('/api/rough/'.length)}`;
  const snapshot = () => {
    const output = lastRough()?.output;
    return { support: getRoughSupport(), setup, state: output ? readRoughState(output) : null, canPick: process.platform !== 'linux' };
  };
  try {
    if (route === 'GET state') {
      // 直接返回快照
    } else if (route === 'POST setup') {
      setup = { detail: '准备中', error: '' };
      void setupRough((detail) => (setup = { detail, error: '' })).then(
        () => (setup = { detail: '', error: '' }),
        (err) => (setup = { detail: '', error: [err.message, err.hint].filter(Boolean).join('\n') })
      );
    } else if (route === 'POST pick') {
      ctx.sendJson(res, 200, { folder: await pickFolder() });
      return true;
    } else if (route === 'POST start') {
      const body = await ctx.readJson(req);
      const folder = text(body.folder)?.replace(/^"|"$/g, '');
      if (!folder || !path.isAbsolute(folder)) throw new RoughError('要选一个素材文件夹');
      const ai = text(body.ai) ?? 'off';
      if (!['claude', 'files', 'off'].includes(ai)) throw new RoughError(`没有这种 AI 方式：${ai}`);
      const output = defaultOutput(folder);
      if (readRoughState(output)?.status !== 'running') {
        await startRough({ folder, output, story: text(body.story), names: text(body.names), ai: ai as RoughAi, captionCheck: true, preview: body.preview === true });
      }
    } else if (route === 'POST resume') {
      const last = lastRough();
      if (!last) throw new RoughError('没有可以继续的粗剪');
      if (readRoughState(last.output)?.status !== 'running') await startRough(last);
    } else if (route === 'POST cancel') {
      const output = lastRough()?.output;
      if (getRoughSupport().installing) cancelSetup();
      else if (output) await cancelRough(output);
    } else if (route === 'POST forget') {
      forgetLastRough();
    } else {
      ctx.sendJson(res, 404, { error: `没有接口 ${route}` });
      return true;
    }
    ctx.sendJson(res, 200, snapshot());
  } catch (err) {
    if (!(err instanceof RoughError)) throw err;
    ctx.sendJson(res, 400, { error: [err.message, err.hint].filter(Boolean).join('\n') });
  }
  return true;
};
