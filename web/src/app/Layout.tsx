// 页面骨架：顶部提示条（数据只在这个浏览器里 + 问卷链接 + 下载备份 / 清除）、顶栏（品牌 + 两个页面标签 + 专业信息 + 反馈）、提示消息、问卷弹窗。
// 还没导入时只有品牌，页面本身就是导入引导。
import type { ComponentChildren } from "preact";
import { stage } from "../domain/calendar";
import { FeedbackDialog, FeedbackEntry, openFeedback } from "../feedback/Feedback";
import { undoImport } from "../domain/jwxt";
import { downloadBackup } from "../storage/db";
import { buttonClass, Icon } from "../ui/ui";
import { navigate, onLinkClick, useLocation } from "./router";
import type { LookControl } from "./look";
import { useStore } from "./store";

export function Layout({ looks, children }: { looks: LookControl; children: ComponentChildren }) {
  const { state, calendar, flash, setFlash, replace } = useStore();
  const url = useLocation();
  const switchLabel = looks.look === "classic" ? "换到新版" : "换回旧版";
  const tabs = [
    { path: "/", label: "四年规划" },
    { path: "/timetable", label: "学期课表" },
  ];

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
      {state && (
        <div class="bg-fill">
          <div class="mx-auto flex max-w-(--page) flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-1.5 sm:px-6 text-xs text-ink-2 lg:px-12">
            <p>你的数据只保存在这个浏览器里，学旅的服务器拿不到。换浏览器或换电脑前，记得下载备份。用了一阵之后，欢迎<button type="button" class="font-medium text-blue underline underline-offset-4" onClick={openFeedback}>填 1 分钟问卷</button>。</p>
            <div class="flex items-center gap-4">
              {looks.switchable && <button type="button" class="font-medium text-blue underline-offset-4 hover:underline sm:hidden" onClick={looks.toggle}>{switchLabel}</button>}
              <button type="button" class="font-medium text-blue underline-offset-4 hover:underline" onClick={() => downloadBackup(state)}>下载备份</button>
              <button type="button" class="font-medium text-blue underline-offset-4 hover:underline" onClick={clearAll}>清除我的数据</button>
            </div>
          </div>
        </div>
      )}
      <header class="border-b border-line bg-surface">
        <div class="mx-auto flex h-14 max-w-(--page) items-stretch gap-3 whitespace-nowrap px-4 sm:gap-6 sm:px-6 lg:px-12">
          <a href="/" class="flex items-center font-serif text-lg font-semibold tracking-wide">学旅</a>
          {state && (
            <nav class="flex items-stretch gap-0.5 sm:gap-1" aria-label="主要页面">
              {tabs.map((t) => {
                const on = url.pathname === t.path;
                return (
                  <a key={t.path} href={t.path} aria-current={on ? "page" : undefined}
                    class={`nav-tab flex items-center px-2 text-sm sm:px-3 ${on ? "is-current font-medium text-ink" : "text-ink-2 hover:text-ink"}`}>
                    {t.label}
                  </a>
                );
              })}
            </nav>
          )}
          <div class="ml-auto flex items-center gap-3 sm:gap-4">
            {state && calendar && (
              <>
                <p class="hidden text-xs text-ink-2 xl:block">{state.program.name} · 现在是{stage(calendar.currentTerm)}</p>
                <a href="/import" class={`text-xs font-medium ${url.pathname === "/import" ? "text-ink" : "text-blue underline-offset-4 hover:underline"}`}>
                  重新导入<span class="max-sm:hidden">教务数据</span>
                </a>
              </>
            )}
            {state && looks.switchable && <button type="button" class={`${buttonClass("secondary")} max-sm:hidden`} onClick={looks.toggle}>{switchLabel}</button>}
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
