/**
 * 发起会让服务端改写工程的请求。
 * 先广播 jsoncut:local-action，免得随后的工程热更新被当成 AI 改动；
 * 并等界面上未落盘的编辑存好再发，否则会被服务端的改动盖掉。
 * commits: false 用于不改工程的请求（如重新渲染）。
 */
export async function postProjectAction<T>(
  url: string,
  body: unknown,
  { commits = true }: { commits?: boolean } = {}
): Promise<T> {
  const waits: Promise<unknown>[] = [];
  if (commits) {
    window.dispatchEvent(
      new CustomEvent('jsoncut:local-action', { detail: { waitUntil: (p: Promise<unknown>) => waits.push(p) } })
    );
  }
  try {
    await Promise.all(waits);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(data?.error || `请求失败（${res.status}），请确认本地服务在运行后重试`);
    }
    return data as T;
  } catch (err) {
    if (commits) window.dispatchEvent(new Event('jsoncut:local-action-failed'));
    throw err;
  }
}
