// 四年规划的拖拽：指针事件实现，鼠标、触屏都能用（触屏长按 200ms 开始拖，轻扫照常滚动页面）。
// 拖动时浮起一个副本跟着指针；指针到了哪个学期，页面就先按「放在那里」显示（over 回调），松手才真正保存。
// 副本的落点是页面里这门课的新位置，所以松手后先由页面渲染，副本再用弹簧收进去。
//   <x data-zone data-term="5">  学期列；data-term="0" 是选课区
//   <x data-drag data-code="…">  可拖的课
//   <x data-slot="…">  课表上的一个上课时间，比学期列更细的落点
//   <x data-land data-code="…">  同一门课在页面上不止一处时，副本收进这一处
export type DragTarget = number | null | undefined; // 学期 / 选课区 / 不在任何可以放的地方

export interface DragHandlers {
  start(code: string): void;
  over(target: DragTarget): void;
  /** slot：松手时指着课表上哪个上课时间 */
  drop(commit: boolean, slot: string | null): void;
  /** 副本收进落点以后 */
  landed(code: string): void;
}

const LONG_PRESS = 200;
const TURN_EDGE = 36;

interface Drag {
  code: string; el: HTMLElement; pointer: number; touch: boolean; on: boolean;
  x0: number; y0: number; x: number; y: number; t: number; vx: number; vy: number; tilt: number;
  rect: DOMRect; gx: number; gy: number; zone: HTMLElement | null; slot: HTMLElement | null; turnAt: number;
  target: EventTarget | null; timer?: number; frame?: number; ghost?: HTMLElement;
}

const blockScroll = (e: Event) => { if (e.cancelable) e.preventDefault(); };

export function installDrag(handlers: () => DragHandlers): () => void {
  const off = new AbortController();
  const on = <K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void, options: AddEventListenerOptions = {}) =>
    document.addEventListener(type, fn, { ...options, signal: off.signal });
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let drag: Drag | null = null;
  let finishLanding: (() => void) | null = null;
  let suppressClick = false;

  const cardOf = (code: string) => {
    const at = `[data-code="${CSS.escape(code)}"]`;
    return document.querySelector<HTMLElement>(`[data-land]${at}`) ?? document.querySelector<HTMLElement>(`[data-drag]${at}`);
  };

  /** 选课区盖在页面上，先看它；其余按横坐标找学期列，列下面的空白也算这一列 */
  function zoneAt(x: number, y: number): HTMLElement | null {
    const zones = [...document.querySelectorAll<HTMLElement>("[data-zone]")];
    const dock = zones.find((z) => z.dataset.term === "0");
    if (dock && y > dock.getBoundingClientRect().top) return dock;
    return zones.find((z) => {
      if (z === dock) return false;
      const r = z.getBoundingClientRect();
      return x >= r.left - 20 && x <= r.right + 20;
    }) ?? null;
  }

  function start(d: Drag) {
    finishLanding?.();
    const r = d.el.getBoundingClientRect();
    const ghost = document.createElement("div");
    ghost.className = "drag-ghost";
    ghost.append(d.el.cloneNode(true));
    Object.assign(ghost.style, { width: `${r.width}px`, height: `${r.height}px`, transform: `translate(${r.left}px, ${r.top}px)` });
    document.body.append(ghost);
    Object.assign(d, { on: true, ghost, rect: r, gx: r.left, gy: r.top });
    void ghost.offsetWidth; // 先按原样画一帧，浮起来才有过渡
    ghost.classList.add("is-up");
    document.body.classList.add("is-dragging");
    // 卡片会随预览换位置、被移出页面，移出后触摸事件只发给它自己，所以要在它身上拦住滚动
    d.target?.addEventListener("touchmove", blockScroll, { passive: false });
    if (d.touch) navigator.vibrate?.(8);
    handlers().start(d.code);
    loop();
  }

  /** 一屏只放得下一两个学年时，拖到左右边缘停一下就翻过去 */
  function turnPage(d: Drag, now: number) {
    const board = document.querySelector<HTMLElement>("[data-board]");
    if (!board || board.scrollWidth <= board.clientWidth + 4 || d.zone?.dataset.term === "0") return;
    const dir = d.x < TURN_EDGE ? -1 : d.x > innerWidth - TURN_EDGE ? 1 : 0;
    if (!dir) d.turnAt = 0;
    else if (!d.turnAt) d.turnAt = now + 400;
    else if (now > d.turnAt) {
      board.scrollBy({ left: dir * board.clientWidth, behavior: reduced.matches ? "instant" : "smooth" });
      d.turnAt = now + 900;
    }
  }

  function loop() {
    const d = drag;
    if (!d?.on || !d.ghost) return;
    const now = performance.now();
    d.gx = d.rect.left + d.x - d.x0;
    d.gy = d.rect.top + d.y - d.y0;
    if (now - d.t > 60) d.vx *= 0.8;
    if (!reduced.matches) d.tilt += (Math.max(-4, Math.min(4, d.vx * 2.2)) - d.tilt) * 0.16;
    d.ghost.style.transform = `translate(${d.gx}px, ${d.gy}px)`;
    d.ghost.style.setProperty("--tilt", `${d.tilt.toFixed(2)}deg`);
    const zone = zoneAt(d.x, d.y);
    if (zone?.dataset.term !== d.zone?.dataset.term) handlers().over(zone ? Number(zone.dataset.term) || null : undefined);
    if (zone !== d.zone) {
      d.zone?.classList.remove("is-over");
      zone?.classList.add("is-over");
      d.zone = zone;
    }
    const slot = zone?.dataset.term === "0" ? null : document.elementFromPoint(d.x, d.y)?.closest<HTMLElement>("[data-slot]") ?? null;
    if (slot !== d.slot) {
      d.slot?.classList.remove("is-over");
      slot?.classList.add("is-over");
      d.slot = slot;
      d.ghost.classList.toggle("is-snapped", Boolean(slot));
    }
    turnPage(d, now);
    if (d.y < 48) scrollBy(0, -(48 - d.y) / 5);
    d.frame = requestAnimationFrame(loop);
  }

  /** 副本带着松手时的速度，用弹簧收到这门课现在的位置 */
  function land(d: Drag) {
    const ghost = d.ghost!;
    let raf = 0;
    const done = () => {
      cancelAnimationFrame(raf);
      ghost.remove();
      finishLanding = null;
      handlers().landed(d.code);
    };
    finishLanding = done;
    let { gx: x, gy: y } = d;
    // 甩得再快也封顶，不然副本会冲过头再弹回来
    const cap = (v: number) => Math.max(-1.6, Math.min(1.6, v)) * 1000;
    let vx = cap(d.vx), vy = cap(d.vy), w = d.rect.width, h = d.rect.height;
    const t0 = performance.now();
    let last = t0, dressed = false;
    raf = requestAnimationFrame(function step(t) {
      const el = cardOf(d.code);
      if (!el || reduced.matches) {
        // 落点不在当前这一页：原地淡出
        if (reduced.matches) return done();
        ghost.classList.add("is-fading");
        raf = 0;
        setTimeout(() => finishLanding === done && done(), 160);
        return;
      }
      if (!dressed) {
        dressed = true;
        const copy = el.cloneNode(true) as HTMLElement;
        copy.classList.remove("is-slot");
        ghost.replaceChildren(copy);
        ghost.classList.remove("is-up", "is-snapped");
      }
      const dt = Math.min(0.032, Math.max(0, (t - last) / 1000)) / 4;
      last = t;
      const r = el.getBoundingClientRect();
      for (let i = 0; i < 4; i++) {
        vx += (-420 * (x - r.left) - 38 * vx) * dt;
        vy += (-420 * (y - r.top) - 38 * vy) * dt;
        x += vx * dt;
        y += vy * dt;
      }
      w += (r.width - w) * 0.24;
      h += (r.height - h) * 0.24;
      Object.assign(ghost.style, { transform: `translate(${x}px, ${y}px)`, width: `${w}px`, height: `${h}px` });
      if ((Math.hypot(x - r.left, y - r.top) < 0.6 && Math.hypot(vx, vy) < 20) || t - t0 > 700) return done();
      raf = requestAnimationFrame(step);
    });
  }

  function end(commit: boolean) {
    const d = drag;
    drag = null;
    if (!d) return;
    clearTimeout(d.timer);
    if (!d.on) return;
    cancelAnimationFrame(d.frame ?? 0);
    d.target?.removeEventListener("touchmove", blockScroll);
    suppressClick = true; // 拖完松手时浏览器还会补发一次 click，不要因此打开课程详情
    setTimeout(() => (suppressClick = false), 0);
    document.body.classList.remove("is-dragging");
    d.zone?.classList.remove("is-over");
    d.slot?.classList.remove("is-over");
    handlers().drop(commit, d.slot?.dataset.slot ?? null);
    land(d);
  }

  on("pointerdown", (e) => {
    const el = (e.target as Element).closest?.<HTMLElement>("[data-drag]");
    if (!el || e.button !== 0 || drag) return;
    const touch = e.pointerType !== "mouse";
    const d: Drag = {
      code: el.dataset.code ?? "", el, pointer: e.pointerId, touch, on: false, target: e.target,
      x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, t: performance.now(), vx: 0, vy: 0, tilt: 0,
      rect: el.getBoundingClientRect(), gx: 0, gy: 0, zone: null, slot: null, turnAt: 0,
    };
    drag = d;
    if (touch) d.timer = window.setTimeout(() => drag === d && !d.on && start(d), LONG_PRESS);
  });
  on("pointermove", (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.pointer) return;
    const now = performance.now(), dt = Math.max(1, now - d.t);
    d.vx = d.vx * 0.6 + ((e.clientX - d.x) / dt) * 0.4;
    d.vy = d.vy * 0.6 + ((e.clientY - d.y) / dt) * 0.4;
    Object.assign(d, { t: now, x: e.clientX, y: e.clientY });
    if (d.on) return;
    const moved = Math.hypot(d.x - d.x0, d.y - d.y0);
    if (d.touch) {
      if (moved > 8) {
        clearTimeout(d.timer);
        drag = null;
      }
    } else if (moved > 4) start(d);
  });
  on("touchmove", (e) => { if (drag?.on) blockScroll(e); }, { passive: false });
  on("contextmenu", (e) => { if (drag?.touch) e.preventDefault(); });
  on("pointerup", (e) => { if (e.pointerId === drag?.pointer) end(true); });
  on("pointercancel", (e) => { if (e.pointerId === drag?.pointer) end(false); });
  on("keydown", (e) => { if (e.key === "Escape" && drag) end(false); });
  on("click", (e) => { if (suppressClick) { e.stopPropagation(); e.preventDefault(); } }, { capture: true });

  return () => {
    end(false);
    finishLanding?.();
    off.abort();
  };
}
