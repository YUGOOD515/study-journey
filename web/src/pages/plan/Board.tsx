// 八个学期（移植自 templates/_workspace.html 右侧 + timeline.js 的横向滚动）：一行横向排开，可以左右滑到已完成的学期；打开时停在本学期。
// 工具栏：左边翻看学期，右边操作。编辑时整条变成淡蓝底的编辑栏，只留编辑相关的按钮，「完成」是唯一的主按钮。
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { formatCredits } from "../../domain/format";
import type { TermColumn } from "../../domain/timeline";
import type { PlanItem } from "../../domain/types";
import { onLinkClick } from "../../app/router";
import { buttonClass, Icon } from "../../ui/ui";
import { CourseCard } from "./CourseCard";

export interface HistoryEntry { kind: "move" | "record" | "add" | "remove"; code: string; name: string; after: string }

export function Board({ columns, editing, setEditing, prefs, setPref, history, onUndo, onOpen, onRemove }: {
  columns: TermColumn[];
  editing: boolean;
  setEditing(on: boolean): void;
  prefs: { credits: boolean; score: boolean };
  setPref(key: "credits" | "score", on: boolean): void;
  history: HistoryEntry[];
  onUndo(): void;
  onOpen(item: PlanItem): void;
  onRemove(item: PlanItem): void;
}) {
  const board = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  const updateEdges = () => {
    const b = board.current;
    if (!b) return;
    setEdges({ start: b.scrollLeft <= 4, end: b.scrollLeft + b.clientWidth >= b.scrollWidth - 4 });
  };
  // 打开时停在本学期
  useLayoutEffect(() => {
    const b = board.current;
    const cur = b?.querySelector<HTMLElement>("[data-current]");
    if (b && cur) b.scrollLeft += cur.getBoundingClientRect().left - b.getBoundingClientRect().left - parseFloat(getComputedStyle(b).paddingLeft || "0");
    updateEdges();
  }, []);
  useEffect(() => {
    addEventListener("resize", updateEdges);
    return () => removeEventListener("resize", updateEdges);
  }, []);

  const scrollBy = (dir: number) => {
    const b = board.current;
    const col = b?.querySelector("[data-column]");
    const width = col ? col.getBoundingClientRect().width + 16 : 240;
    b?.scrollBy({ left: dir * width * 2, behavior: reduced ? "instant" : "smooth" });
  };

  return (
    <section class="order-1 min-w-0 lg:order-2" aria-labelledby="board-title">
      <h2 id="board-title" class="sr-only">八个学期</h2>
      <div class="toolbar flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-md px-1 py-1.5">
        <div class="btn-group flex items-center" role="group" aria-label="翻看学期">
          <button type="button" class="btn-group-item w-8" aria-label="往前看" disabled={edges.start} onClick={() => scrollBy(-1)}><Icon name="chevron-left" /></button>
          <button type="button" class="btn-group-item w-8" aria-label="往后看" disabled={edges.end} onClick={() => scrollBy(1)}><Icon name="chevron-right" /></button>
        </div>
        {!editing ? (
          <div class="flex items-center gap-2">
            <details class="menu relative">
              <summary class={`${buttonClass("ghost")} list-none`}>卡片显示<Icon name="chevron-down" size={14} /></summary>
              <div class="menu-panel right-0 w-44 py-1.5">
                <label class="flex items-center gap-2 px-3 py-1.5 text-sm text-ink-2"><input type="checkbox" checked disabled class="accent-[var(--blue)]" />课程名称</label>
                <label class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-fill">
                  <input type="checkbox" class="accent-[var(--blue)]" checked={prefs.credits} onChange={(e) => setPref("credits", e.currentTarget.checked)} />学分
                </label>
                <label class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm hover:bg-fill">
                  <input type="checkbox" class="accent-[var(--blue)]" checked={prefs.score} onChange={(e) => setPref("score", e.currentTarget.checked)} />成绩
                </label>
              </div>
            </details>
            <button type="button" class={buttonClass("secondary")} onClick={() => setEditing(true)}><Icon name="pencil" size={14} />编辑</button>
          </div>
        ) : (
          <div class="flex min-w-0 items-center gap-1">
            <span class="mr-2 hidden min-w-0 truncate text-xs text-blue md:inline">拖动课程换学期，已完成的学期也能改</span>
            <button type="button" class={buttonClass("ghost")} disabled={!history.length} onClick={onUndo}><Icon name="undo-2" size={14} />撤销</button>
            <details class="menu relative">
              <summary class={`${buttonClass("ghost")} list-none`}>改动 <span class="num">{history.length}</span><Icon name="chevron-down" size={14} /></summary>
              <div class="menu-panel right-0 w-72">
                <p class="px-3 pb-2 pt-3 text-xs text-ink-2">这次打开以来的改动</p>
                <ol class="max-h-72 overflow-y-auto pb-2">
                  {history.length ? [...history].reverse().map((h, i) => (
                    <li key={i} class="flex items-baseline gap-2 px-3 py-1.5 text-xs">
                      <span class="min-w-0 flex-1 truncate text-ink">{h.name}</span>
                      <span class="shrink-0 text-ink-2">{h.after}</span>
                    </li>
                  )) : <li class="px-3 py-1.5 text-xs text-ink-2">还没有改动。</li>}
                </ol>
              </div>
            </details>
            <button type="button" class={`${buttonClass("primary")} ml-1`} onClick={() => setEditing(false)}>完成</button>
          </div>
        )}
      </div>
      <div class="board" ref={board} tabIndex={0} aria-label="八个学期，可以横向滚动" onScroll={updateEdges}
        data-board data-start={String(edges.start)} data-end={String(edges.end)}>
        {columns.map((col) => (
          <div key={col.term} class="column flex min-w-0 flex-col" data-column data-term={col.term}
            data-current={col.isCurrent ? "" : undefined} data-past={col.isPast ? "" : undefined}
            data-dropzone data-accept="true" data-drop-label={`松开，排进${col.stage}`}>
            <div class={`border-t-2 ${col.isCurrent ? "border-blue" : "border-line"} pt-3`}>
              <div class="flex items-baseline justify-between gap-2">
                <h3 class={`font-serif text-lg font-semibold ${col.isPast ? "text-ink-2" : ""}`}>{col.stage}</h3>
                <span class="num text-xs text-ink-2" data-meta="credits">{formatCredits(col.credits)} 学分</span>
              </div>
              <div class="mt-1 flex h-5 items-center justify-between gap-2 text-xs text-ink-2">
                <span class="num flex items-center gap-1">{col.label}
                  {col.isCurrent ? <span class="font-medium text-blue">· 本学期</span> : col.isPast ? <span>· 已完成</span> : null}
                </span>
                {!col.isPast && (
                  <a href={`/timetable?term=${col.term}`} onClick={onLinkClick}
                    class="column-link flex items-center gap-1 whitespace-nowrap font-medium text-blue underline-offset-4 hover:underline">
                    排课表<Icon name="arrow-right" size={12} />
                  </a>
                )}
              </div>
            </div>
            <div class="drop-area mt-3 flex flex-1 flex-col gap-2 rounded-md">
              {col.cards.map((c) => (
                <CourseCard key={c.item.course.code + (c.attempt ? "-failed" : "")} item={c.item} warning={c.warning}
                  where="board" attempt={Boolean(c.attempt)} onOpen={onOpen} onRemove={onRemove} />
              ))}
              {!col.cards.length && (
                <p class="rounded-md border border-dashed border-line px-3 py-8 text-center text-xs text-ink-2">
                  <span class="when-viewing">还没有安排课程</span><span class="when-editing">把课程拖到这里</span>
                </p>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
