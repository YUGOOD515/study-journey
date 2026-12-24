// 新旧界面（2026-12 改版）。规划数据、计算两版共用，换的只是界面，随时可以来回切。
//   没选过：以前用过学旅的同学先看到旧版和提示框；第一次来的同学直接用新版，不提示
//   点「开始使用新版本」：换到新版
//   关掉提示框：继续用旧版
// 导入数据以后，每个人的页面顶部都有切换按钮。
import { useEffect, useState } from "preact/hooks";

export type Look = "new" | "classic";

const KEY_LOOK = "sj-look";

/** 选过哪一版；null = 还没选 */
export function readChoice(): Look | null {
  try {
    const look = localStorage.getItem(KEY_LOOK);
    return look === "new" || look === "classic" ? look : null;
  } catch {
    return null;
  }
}

function writeChoice(look: Look): void {
  try { localStorage.setItem(KEY_LOOK, look); } catch { /* 无痕模式等：这次打开期间有效 */ }
}

/** 该显示哪一版，要不要弹提示框。returning = 这个浏览器里已经有规划数据 */
export function resolveLook(choice: Look | null, returning: boolean): { look: Look; ask: boolean } {
  return choice ? { look: choice, ask: false } : { look: returning ? "classic" : "new", ask: returning };
}

/** 还没排学期的课放在哪儿：两版叫法不一样 */
export const poolName = () => (document.documentElement.dataset.look === "classic" ? "课程库" : "选课区");

/** 换界面时整页淡入淡出；不支持的浏览器直接换 */
function crossfade(change: () => void): void {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return change();
  document.startViewTransition(async () => {
    change();
    await new Promise((done) => setTimeout(done)); // 等 Preact 把新界面画出来
    scrollTo(0, 0);
  });
}

export interface LookControl {
  look: Look;
  ask: boolean;
  /** 提示框里点「开始使用新版本」 */
  accept(): void;
  /** 关掉提示框 */
  decline(): void;
  toggle(): void;
}

export function useLook(ready: boolean, returning: boolean): LookControl {
  const [choice, setChoice] = useState(readChoice);
  const { look, ask } = resolveLook(choice, returning);
  const set = (next: Look) => { writeChoice(next); setChoice(next); };

  // 第一次来的同学没见过旧版：记成新版，以后导入了数据也不弹提示
  useEffect(() => {
    if (ready && !returning && !choice) set("new");
  }, [ready, returning, choice]);
  document.documentElement.dataset.look = look; // 渲染时就写上，页面和样式当场跟着换

  return {
    look, ask,
    accept: () => crossfade(() => set("new")),
    decline: () => set("classic"),
    toggle: () => crossfade(() => set(look === "new" ? "classic" : "new")),
  };
}
