// 出错页：页面渲染出错，或者存着的数据读不懂时显示，不让同学对着白屏。
// 直接从 IndexedDB 取原始数据，不依赖页面状态，所以坏掉的数据也能先存成文件。
import { Component, type ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { clearState, downloadBackup, loadRaw } from "../storage/db";
import { buttonClass } from "../ui/ui";
import { clearHistory } from "./history";

export class ErrorBoundary extends Component<{ children: ComponentChildren }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error(error);
  }
  render() {
    return this.state.failed ? <Recovery /> : this.props.children;
  }
}

export function Recovery() {
  const [note, setNote] = useState("");

  async function save() {
    try {
      const raw = await loadRaw();
      if (raw === undefined) return setNote("这个浏览器里没有存数据。");
      downloadBackup(raw);
      setNote("已下载备份。");
    } catch {
      setNote("数据读不出来，没能下载。");
    }
  }

  async function restart() {
    if (!confirm("会删掉这个浏览器里的规划、修读记录和课表，然后重新导入。建议先下载备份。确定吗？")) return;
    try {
      await clearState();
      clearHistory();
      location.href = "/";
    } catch {
      setNote("没能清除数据。请在浏览器设置里清除这个网站的数据。");
    }
  }

  return (
    <main class="mx-auto mt-16 max-w-[480px] px-6">
      <h1 class="font-serif text-xl font-semibold">页面打不开了</h1>
      <p class="mt-3 text-base text-ink-2">你的数据还在这个浏览器里。先下载备份，再刷新试试；还是不行，就清除数据重新导入。</p>
      <div class="mt-6 flex flex-wrap gap-2">
        <button type="button" class={buttonClass("primary")} onClick={() => void save()}>下载备份</button>
        <button type="button" class={buttonClass("secondary")} onClick={() => location.reload()}>刷新</button>
        <button type="button" class={buttonClass("danger")} onClick={() => void restart()}>清除数据，重新导入</button>
      </div>
      <p role="status" class="mt-3 text-sm text-ink-2 empty:hidden">{note}</p>
    </main>
  );
}
