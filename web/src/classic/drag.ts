// 拖拽排课：指针事件实现，鼠标、触屏都能用（触屏长按 200ms 开始拖，轻扫照常滚动页面）。
// 编辑模式（<html data-editing="true">）里什么卡都能拖、哪一列都能放；不在编辑模式时，只有四年规划页（页面上有 [data-board]）
// 课程库里还没安排的课可以直接拖，而且只能放进本学期和以后的学期列（放进已完成的学期会记成已修读，那是编辑模式才做的事）。
// 拖动时只移动一个浮起的副本，页面布局不变；松手时指针正下方是可以放的区域才算数，
// 否则副本飞回原处。放下后发出 plan:drop 事件（detail: {code, term, cat}），由页面改数据、重新渲染（数据在本地，没有等待）。
//   <x data-dropzone data-term="5" data-accept="true">  放置区（学期列、课程库 data-term="pending"）
//   <x data-drag data-code="…" data-term="…" data-cat="…">  可拖的课程卡
export interface DropDetail { code: string; term: string; cat: string }

const MOVE_THRESHOLD = 5;
const LONG_PRESS = 200;
const EDGE = 56;

interface Drag {
  card: HTMLElement; from: HTMLElement; x0: number; y0: number; x: number; y: number;
  started: boolean; touch: boolean; zone: HTMLElement | null;
  /** 不在编辑模式、从课程库直接拖 */
  quick: boolean;
  timer?: number; frame?: number; ghost?: HTMLElement;
}

/** 装上拖拽，返回卸载函数：换到新版后不能留着，两套拖拽会抢同一张卡片。 */
export function installDrag(): () => void {
  const off = new AbortController();
  const { signal } = off;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let drag: Drag | null = null;
  let suppressClick = false;

  const zoneAt = (x: number, y: number, d: Drag) => {
    const zone = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-dropzone]");
    if (!zone || zone.dataset.accept !== "true") return null;
    if (d.quick && (!zone.hasAttribute("data-column") || zone.hasAttribute("data-past"))) return null;
    return zone.dataset.term === (d.from.dataset.term ?? "") ? null : zone;
  };

  function start(d: Drag) {
    const r = d.card.getBoundingClientRect();
    const ghost = d.card.cloneNode(true) as HTMLElement;
    ghost.removeAttribute("style");
    ghost.classList.add("classic-ghost");
    Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    document.body.append(ghost);
    d.started = true;
    d.ghost = ghost;
    d.card.classList.add("is-drag-source");
    document.body.classList.add("is-dragging");
    if (d.quick) document.body.classList.add("is-quick-drag");
    navigator.vibrate?.(10);
    loop();
  }

  function autoscroll(d: Drag) {
    const el = document.elementFromPoint(d.x, d.y);
    const strip = el?.closest<HTMLElement>("[data-board]");
    if (strip) {
      const r = strip.getBoundingClientRect();
      if (d.x < r.left + EDGE) strip.scrollLeft -= Math.ceil((r.left + EDGE - d.x) / 4);
      else if (d.x > r.right - EDGE) strip.scrollLeft += Math.ceil((d.x - r.right + EDGE) / 4);
    }
    const pane = el?.closest<HTMLElement>("#library");
    const scroller = pane && pane.scrollHeight > pane.clientHeight ? pane : null;
    const top = scroller ? scroller.getBoundingClientRect().top : 0;
    const bottom = scroller ? scroller.getBoundingClientRect().bottom : innerHeight;
    const dy = d.y < top + EDGE ? -Math.ceil((top + EDGE - d.y) / 4) : d.y > bottom - EDGE ? Math.ceil((d.y - bottom + EDGE) / 4) : 0;
    if (dy) (scroller ?? window).scrollBy(0, dy);
  }

  function loop() {
    const d = drag;
    if (!d?.started || !d.ghost) return;
    d.ghost.style.transform = `translate(${d.x - d.x0}px, ${d.y - d.y0}px) scale(1.03)`;
    autoscroll(d);
    const zone = zoneAt(d.x, d.y, d);
    if (zone !== d.zone) {
      d.zone?.classList.remove("is-target");
      zone?.classList.add("is-target");
      d.zone = zone;
    }
    d.frame = requestAnimationFrame(loop);
  }

  function flyBack(d: Drag, done: () => void) {
    const ghost = d.ghost!;
    if (reduced.matches) return done();
    const rect = d.card.getBoundingClientRect();
    ghost.style.transition = "transform 180ms cubic-bezier(.2, .8, .2, 1), box-shadow 180ms";
    ghost.style.transform = `translate(${rect.left - parseFloat(ghost.style.left)}px, ${rect.top - parseFloat(ghost.style.top)}px)`;
    ghost.classList.add("is-landing");
    setTimeout(done, 200);
  }

  function end(commit: boolean) {
    const d = drag;
    drag = null;
    if (!d) return;
    clearTimeout(d.timer);
    if (!d.started) return;
    cancelAnimationFrame(d.frame ?? 0);
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
    document.body.classList.remove("is-dragging", "is-quick-drag");
    d.zone?.classList.remove("is-target");
    const zone = commit ? zoneAt(d.x, d.y, d) : null;
    const cleanup = () => {
      d.ghost?.remove();
      d.card.classList.remove("is-drag-source");
    };
    if (!zone) return flyBack(d, cleanup);
    cleanup();
    const detail: DropDetail = { code: d.card.dataset.code ?? "", term: zone.dataset.term ?? "pending", cat: d.card.dataset.cat ?? "" };
    document.dispatchEvent(new CustomEvent<DropDetail>("plan:drop", { detail }));
  }

  document.addEventListener("pointerdown", (e) => {
    const card = (e.target as Element).closest?.<HTMLElement>("[data-drag]");
    if (!card || e.button !== 0 || drag) return;
    const quick = document.documentElement.dataset.editing !== "true";
    if (quick && !canQuickDrag(card)) return;
    if ((e.target as Element).closest("[data-remove-card]")) return;
    const from = card.closest<HTMLElement>("[data-dropzone]");
    if (!from) return;
    const touch = e.pointerType !== "mouse";
    const d: Drag = { card, from, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, started: false, touch, zone: null, quick };
    drag = d;
    if (touch) d.timer = window.setTimeout(() => drag === d && !d.started && start(d), LONG_PRESS);
  }, { signal });
  document.addEventListener("pointermove", (e) => {
    const d = drag;
    if (!d) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (d.started) return;
    const moved = Math.hypot(e.clientX - d.x0, e.clientY - d.y0);
    if (d.touch) {
      if (moved > 8) {
        clearTimeout(d.timer);
        drag = null;
      }
    } else if (moved > MOVE_THRESHOLD) start(d);
  }, { signal });
  document.addEventListener("touchmove", (e) => { if (drag?.started) e.preventDefault(); }, { passive: false, signal });
  document.addEventListener("contextmenu", (e) => { if (drag) e.preventDefault(); }, { signal });
  document.addEventListener("pointerup", () => end(true), { signal });
  document.addEventListener("pointercancel", () => end(false), { signal });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && drag) end(false); }, { signal });
  // 拖完松手时浏览器还会补发一次 click，不要因此打开课程详情
  document.addEventListener("click", (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, { capture: true, signal });
  return () => {
    end(false);
    off.abort();
  };
}

/** 不在编辑模式时能不能直接拖：只有四年规划页课程库里还没安排学期的课 */
export function canQuickDrag(card: HTMLElement): boolean {
  return card.dataset.term === "" && card.closest("#library") !== null && document.querySelector("[data-board]") !== null;
}
