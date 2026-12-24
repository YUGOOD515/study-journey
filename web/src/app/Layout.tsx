// 页面骨架：一条顶栏（品牌、专业信息、「我的数据」菜单、新旧界面切换、反馈）、提示消息、问卷弹窗。
// 还没导入时只有品牌，页面本身就是导入引导。
import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";
import { stage } from "../domain/calendar";
import { FeedbackDialog, FeedbackEntry } from "../feedback/Feedback";
import { undoImport } from "../domain/jwxt";
import { downloadBackup } from "../storage/db";
import { buttonClass, Icon } from "../ui/ui";
import { navigate, onLinkClick } from "./router";
import type { LookControl } from "./look";
import { useStore } from "./store";

export function Layout({ looks, children }: { looks: LookControl; children: ComponentChildren }) {
  const { state, calendar, flash, setFlash, replace } = useStore();
  const switchLabel = looks.look === "classic" ? "换到新版" : "换回旧版";

  // 点菜单外面、或点了菜单里的一项，关掉菜单
  useEffect(() => {
    const close = (e: MouseEvent) => document.querySelectorAll<HTMLDetailsElement>("details.menu[open]").forEach((m) => {
      if (!m.contains(e.target as Node) || (e.target as Element).closest?.("[data-close]")) m.open = false;
    });
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);

  async function clearAll() {
    if (!confirm("清除后，这个浏览器里的培养方案、修读记录、成绩和课表都会删掉，需要重新导入。建议先下载备份。确定清除吗？")) return;
    await replace(null);
    setFlash(null);
    navigate("/", true);
  }

  async function undo() {
    if (!state) return;
    await replace(undoImport(state));
    setFlash({ message: "已撤销导入，恢复到导入之前。" });
  }

  return (
    <div onClick={onLinkClick}>
      <header class="topbar">
        <div class="mx-auto flex h-full max-w-(--page) items-center gap-4 whitespace-nowrap px-4 sm:px-6 lg:px-12">
          <a href="/" class="font-serif text-base font-semibold">学旅</a>
          {state && calendar && <p class="min-w-0 truncate text-xs text-ink-2 max-md:hidden">{state.program.name}，现在是{stage(calendar.currentTerm)}</p>}
          <div class="ml-auto flex items-center gap-1">
            {state && (
              <>
                <details class="menu relative">
                  <summary class={`${buttonClass("ghost", "sm")} list-none`}>我的数据</summary>
                  <div class="menu-panel topbar-menu">
                    <p>数据只保存在这个浏览器里，学旅的服务器拿不到。换浏览器或换电脑前，记得下载备份。</p>
                    <a href="/import" data-close>重新导入教务数据</a>
                    <button type="button" data-close onClick={() => downloadBackup(state)}>下载备份</button>
                    <button type="button" data-close class="text-danger" onClick={clearAll}>清除我的数据</button>
                  </div>
                </details>
                <button type="button" class={buttonClass("ghost", "sm")} onClick={looks.toggle}>{switchLabel}</button>
              </>
            )}
            <FeedbackEntry />
          </div>
        </div>
      </header>
      <main class="mx-auto max-w-(--page) px-4 pb-24 sm:px-6 lg:px-12">
        {flash && (
          <div role="status" class={`mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border bg-surface px-4 py-3 text-sm ${flash.tone === "error" ? "border-danger/30 text-danger" : "border-line text-ink"}`}>
            <p class="min-w-0 flex-1">{flash.message}</p>
            {flash.undoImport && (
              <button type="button" class="text-xs font-medium text-blue underline-offset-4 hover:underline" onClick={undo}>撤销导入</button>
            )}
            <button type="button" class="text-ink-2 hover:text-ink" aria-label="关闭提示" onClick={() => setFlash(null)}><Icon name="x" size={14} /></button>
          </div>
        )}
        {children}
      </main>
      <FeedbackDialog nudge={!!state} />
    </div>
  );
}
