// 两个小动效：课换位置时滑过去（FLIP），数字变化时滚过去。都尊重 prefers-reduced-motion。
import type { RefObject } from "preact";
import { useCallback, useLayoutEffect, useRef } from "preact/hooks";
import { formatCredits } from "../domain/format";

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 返回 capture：改动前调一次记下各门课的位置（[data-flip]），下一次渲染后从旧位置滑到新位置。
 *  课换了学期会是新的元素，所以按 data-flip 的值对应，不按元素。 */
export function useFlip(root: RefObject<HTMLElement | null>): () => void {
  const before = useRef<Map<string, DOMRect> | null>(null);
  const running = useRef(new Map<string, Animation>());
  const all = () => root.current?.querySelectorAll<HTMLElement>("[data-flip]") ?? [];
  useLayoutEffect(() => {
    const from = before.current;
    before.current = null;
    if (!from) return;
    for (const a of running.current.values()) a.cancel();
    running.current.clear();
    const moves: [HTMLElement, number, number][] = [];
    for (const el of all()) {
      const old = from.get(el.dataset.flip!);
      if (!old || el.classList.contains("is-slot")) continue;
      const now = el.getBoundingClientRect();
      const dx = old.left - now.left, dy = old.top - now.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) moves.push([el, dx, dy]);
    }
    for (const [el, dx, dy] of moves) {
      // 选课区里换行的卡片斜着飞会互相穿过，改成原地淡入
      if (Math.abs(dx) > 4 && Math.abs(dy) > 4 && el.classList.contains("pick-card")) {
        running.current.set(el.dataset.flip!, el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" }));
        continue;
      }
      running.current.set(el.dataset.flip!, el.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
        { duration: 260, easing: "cubic-bezier(.23, 1, .32, 1)" }));
    }
  });
  return useCallback(() => {
    if (reduced()) return;
    before.current = new Map([...all()].map((el) => [el.dataset.flip!, el.getBoundingClientRect()]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

export function Roll({ value, class: cls = "" }: { value: number; class?: string }) {
  const el = useRef<HTMLSpanElement>(null);
  const shown = useRef(NaN);
  useLayoutEffect(() => {
    const span = el.current!;
    const from = shown.current;
    if (Number.isNaN(from) || reduced()) {
      shown.current = value;
      span.textContent = formatCredits(value);
      return;
    }
    const t0 = performance.now();
    let frame = requestAnimationFrame(function step(t) {
      const p = Math.min(1, Math.max(0, (t - t0) / 280));
      shown.current = p < 1 ? from + (value - from) * (1 - (1 - p) ** 3) : value;
      span.textContent = formatCredits(p < 1 ? Math.round(shown.current * 4) / 4 : value);
      if (p < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <span ref={el} class={`num ${cls}`} />;
}
