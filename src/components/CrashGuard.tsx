import { Component, type ReactNode } from 'react';

const readProject = () =>
  fetch('/api/project')
    .then((r) => r.text())
    .catch(() => null);

/** 界面出错时给出原因，而不是整个白屏；工程文件改好后自动恢复 */
export class CrashGuard extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  timer = 0;

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  async componentDidCatch() {
    const broken = await readProject();
    window.clearInterval(this.timer);
    this.timer = window.setInterval(async () => {
      const now = await readProject();
      if (now !== null && now !== broken) this.retry();
    }, 1500);
  }

  componentWillUnmount() {
    window.clearInterval(this.timer);
  }

  retry = () => {
    window.clearInterval(this.timer);
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <main className="h-screen flex items-center justify-center bg-gray-50 p-8">
        <div className="max-w-md space-y-3 text-sm text-gray-700">
          <h1 className="text-lg font-semibold text-gray-900">界面显示不出来</h1>
          <p>多半是工程文件里有写错的地方。让你的 AI 运行 jsoncut check 找出来，改好后这里会自动恢复。</p>
          <p className="font-mono text-xs text-gray-600 break-all">{error.message}</p>
          <button onClick={this.retry} className="px-4 py-2 rounded-lg bg-gray-900 text-white font-medium cursor-pointer hover:bg-gray-700">
            重试
          </button>
        </div>
      </main>
    );
  }
}
