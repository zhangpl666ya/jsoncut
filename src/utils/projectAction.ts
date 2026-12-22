/**
 * 发起会让服务端改写工程的请求。
 * 先广播 jsoncut:local-action，免得随后的工程热更新被当成 AI 改动。
 */
export async function postProjectAction<T>(url: string, body: unknown): Promise<T> {
  window.dispatchEvent(new Event('jsoncut:local-action'));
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
}
