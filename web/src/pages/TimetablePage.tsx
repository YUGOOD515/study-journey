// 学期课表（移植自 _timetable.html、_pick.html、_pick_cards.html、_finder*.html 和 timetable.js）。
// 左边侧栏（窄屏是底部抽屉）列出这学期的课 / 找课；右边周课表。选中一门课后，课表用虚线框标出它所有可选的时间，
// 点虚线框弹出那个时间的教学班卡片。全部在本地算：开课数据是下载好的静态文件，选的班存在 PlanState.sections。
// 页面状态都在地址栏里（term、week、pick、slot、find、q），刷新和前进后退都能还原。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { moduleVersion as moduleVersionOf, stage, termLabel, TERMS } from "../domain/calendar";
import { formatCredits } from "../domain/format";
import { DAY_NAMES, type Section } from "../domain/offerings";
import { addCourse, chooseSections, clearSections, isLocked, itemsOf, moveCourse, removeCourse, sectionChoices, setWishes } from "../domain/plan";
import {
  autoArrange, build, defaultChoices, findCourses, PERIOD_GROUPS, PERIODS, semesterFor, timetableCandidates,
  type SectionGroup, type SectionOption, type Timetable,
} from "../domain/timetable";
import { MoveError, type Course, type PlanState } from "../domain/types";
import { offeringStore, useOfferings } from "../app/offerings";
import { navigate, useLocation } from "../app/router";
import { poolName } from "../app/look";
import { useStore } from "../app/store";
import { Badge, buttonClass, Icon } from "../ui/ui";
import { semesterId } from "../domain/calendar";
import { isPlanOnly } from "../domain/program";
import { WishPanel } from "./timetable/WishPanel";

const anchors = new Map<string, HTMLElement>(); // 虚线块 id → 按钮元素（定位卡片用）
const y = (p: number) => (p - 1) * 40 + (p > 5 ? 8 : 0) + (p > 9 ? 8 : 0);
const COURSE_LIMIT = 30;
const SECTION_LIMIT = 3;

export function TimetablePage() {
  const { state, calendar, update, setFlash } = useStore();
  const url = useLocation();
  const p = url.searchParams;
  const term = Math.min(Math.max(Number(p.get("term")) || calendar?.currentTerm || 1, 1), 8);
  const week = /^\d+$/.test(p.get("week") ?? "") ? Number(p.get("week")) : null;
  const slotRaw = /^([1-7])-(\d{1,2})$/.exec(p.get("slot") ?? "");
  const slot = slotRaw ? ([Number(slotRaw[1]), Number(slotRaw[2])] as const) : null;
  const q = p.get("q") ?? "";
  const finding = Boolean(slot || p.has("find") || q);
  const pickCode = finding ? null : p.get("pick");
  const { version, ready } = useOfferings(calendar, [term]);
  const [sheetOpen, setSheetOpen] = useState(finding);
  const [popId, setPopId] = useState<string | null>(null);
  const [wishOpen, setWishOpen] = useState(false);
  /** 按偏好重排之前选的班，用来换回去 */
  const [before, setBefore] = useState<{ term: number; choices: Record<string, string> } | null>(null);

  const go = (params: Record<string, string | number | null | undefined>) => {
    const next = new URLSearchParams({ term: String(term) });
    if (week) next.set("week", String(week));
    for (const [k, v] of Object.entries(params)) {
      if (v === null || v === undefined || v === "") next.delete(k);
      else next.set(k, String(v));
    }
    setPopId(null);
    navigate(`/timetable?${next}`);
  };

  const view = useMemo(() => {
    if (!state || !calendar) return null;
    const items = itemsOf(state, calendar);
    const [semester, isReference, cls] = semesterFor(offeringStore, semesterId(calendar, term), state.profile.className);
    const inTerm = items.filter((i) => i.term === term);
    const choices = sectionChoices(state, term) ?? defaultChoices(inTerm, semester, cls);
    const table = build(term, termLabel(calendar, term), items, semester, isReference, choices, cls, state.program.categoryOrder, week, pickCode);
    const mv = moduleVersionOf(state.profile.enrollmentYear);
    const finder = finding && semester
      ? findCourses(semester, timetableCandidates(items, term, semester, new Set(Object.keys(state.program.courses)), (t) => termLabel(calendar, t), mv),
          table.chosen, slot?.[0] ?? null, slot?.[1] ?? null, q)
      : null;
    return { items, table, finder, semester };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, calendar, term, week, pickCode, finding, slot?.[0], slot?.[1], q, version]);

  if (!state || !calendar || !view) return null;
  const { table, finder } = view;
  const canEdit = term >= calendar.currentTerm;
  const canFind = canEdit && Boolean(table.semester);
  const pick = table.pick;
  const conflicted = table.rows.filter((r) => r.conflicts.length);
  const termCredits = (t: number) => view.items.filter((i) => i.term === t).reduce((s, i) => s + i.course.credits, 0);

  /** 当前生效的选择（包括还没保存过的默认选择），改动在它的基础上进行。 */
  const currentChoices = (t: Timetable) => Object.fromEntries(t.rows.filter((r) => r.chosen).map((r) => [r.item.course.code, r.chosen!.seq]));
  async function act(fn: (s: PlanState) => PlanState) {
    try {
      await update(fn);
      setFlash(null);
    } catch (err) {
      if (err instanceof MoveError) setFlash({ message: err.message, tone: "error" });
      else throw err;
    }
  }
  const saveChoice = (code: string, seq: string | null) =>
    act((s) => chooseSections(clearSections(s, term), term, { ...currentChoices(table), [code]: seq }));
  /** 可以按偏好重选的课：还没开始修，而且开课表里有班 */
  const movable = table.rows.filter((r) => r.sections.length && !isLocked(r.item));
  /** redo = 连已经选好的也重新选 */
  const auto = (redo = false) => act((s) => {
    const free = redo ? movable : table.unplaced;
    const fixed = new Map(table.rows.filter((r) => r.chosen && !free.includes(r)).map((r) => [r.item.course.code, r.chosen!] as [string, Section]));
    const cands = new Map(free.map((r) => [r.item.course.code, r.sections] as [string, readonly Section[]]));
    const picks = autoArrange(cands, fixed, table.myClass, s.wishes);
    const all: Record<string, string> = {};
    for (const [k, sec] of fixed) all[k] = sec.seq;
    for (const [k, sec] of picks) all[k] = sec.seq;
    return chooseSections(clearSections(s, term), term, all);
  });
  const arrangeByWishes = () => {
    setBefore({ term, choices: currentChoices(table) });
    go({ pick: null });
    void auto(true);
  };
  const addFromFinder = (course: Course, seq: string) => act((s) => {
    const exists = itemsOf(s, calendar).some((i) => i.course.code === course.code);
    const next = exists ? moveCourse(s, calendar, course.code, term) : addCourse(s, calendar, course, term);
    return chooseSections(clearSections(next, term), term, { ...currentChoices(table), [course.code]: seq });
  });
  const removeFromTerm = (code: string) => {
    void act((s) => removeCourse(s, calendar, code));
    go({ pick: null });
  };

  return (
    <div class="relative" data-mode={pick ? "pick" : finder ? "find" : ""}>
      <section class="mt-8 flex flex-wrap items-end justify-between gap-6 [&>*]:min-w-0">
        <div>
          <h1 class="font-serif text-xl font-semibold">{stage(term)}课表 <span class="num text-base font-normal text-ink-2">{table.label}{term === calendar.currentTerm ? " · 本学期" : ""}</span></h1>
          <p class="mt-1 text-sm text-ink-2">
            <span class="num text-ink">{table.rows.length}</span> 门课，<span class="num text-ink">{formatCredits(table.credits)}</span> 学分{table.myClass ? `。按 ${table.myClass} 优先选本班的教学班` : ""}
          </p>
        </div>
        <nav class="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0" aria-label="选择学期">
          <ol class="flex gap-1 rounded-md bg-fill p-1 text-xs">
            {TERMS.map((t) => (
              <li key={t}>
                <a href={`/timetable?term=${t}`} aria-current={t === term ? "page" : undefined} aria-selected={t === term ? "true" : undefined}
                  title={`${termCredits(t) ? `${formatCredits(termCredits(t))} 学分` : ""}${t === calendar.currentTerm ? "（本学期）" : ""}`}
                  class={`seg block whitespace-nowrap rounded-sm px-3 py-1.5 transition-colors duration-150 hover:text-ink ${t === calendar.currentTerm ? "font-medium text-blue" : "text-ink-2"}`}>
                  {stage(t)}
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </section>

      {!ready ? (
        <p class="mt-6 flex items-center gap-2 rounded-md border border-line bg-surface px-4 py-3 text-sm text-ink-2" aria-live="polite">
          <Icon name="refresh-cw" class="animate-spin" />正在读取开课数据…（第一次打开要下载约 1MB，之后会用浏览器缓存）
        </p>
      ) : !table.semester ? (
        <p class="mt-6 rounded-md border border-line bg-surface px-4 py-3 text-sm text-ink-2">还没有{table.label}及往年同季学期的开课数据，暂时排不了课表。</p>
      ) : table.isReference ? (
        <p class="mt-6 rounded-md border border-line bg-surface px-4 py-3 text-sm text-ink-2">{table.label}的开课表还没发布，下面按 {table.semester.label} 的开课情况试排，仅供参考。</p>
      ) : null}

      <div class="mt-8 grid items-start gap-8 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[340px_minmax(0,1fr)]">
        <aside id="tt-side" class="tt-side lg:sticky lg:top-6 lg:max-h-[calc(100dvh-48px)] lg:overflow-y-auto lg:overscroll-contain lg:pr-2" data-open={String(sheetOpen)}>
          <button type="button" aria-expanded={sheetOpen} onClick={() => setSheetOpen(!sheetOpen)}
            class="tt-sheet-handle relative flex h-14 w-full shrink-0 items-center gap-2 px-4 pt-2 text-left sm:px-6 text-sm lg:hidden">
            <span class="absolute left-1/2 top-2 h-1 w-9 -translate-x-1/2 rounded-full bg-line" aria-hidden="true" />
            {pick ? (
              <><span class="min-w-0 truncate font-semibold text-ink">{pick.row.item.course.name}</span><span class="min-w-0 flex-1 truncate text-xs text-ink-2">点课表上的虚线框挑班</span></>
            ) : (
              <><span class="font-semibold text-ink">这学期的课</span>
                <span class="num min-w-0 flex-1 truncate text-xs text-ink-2">{table.rows.length} 门{table.unplaced.length ? ` · ${table.unplaced.length} 未选` : ""}{conflicted.length ? <> · <span class="text-gold">{conflicted.length} 冲突</span></> : null}</span></>
            )}
            <Icon name="chevron-up" size={18} class="tt-sheet-caret text-ink-2" />
          </button>
          <div class="tt-side-body">
            <div class="flex h-8 items-center justify-between gap-4 max-lg:hidden">
              <h2 class="text-base font-semibold">这学期的课</h2>
              <span class="num text-xs text-ink-2">{table.rows.length} 门 · {formatCredits(table.credits)} 学分</span>
            </div>
            {canFind && (
              <div class="mt-3 flex gap-1 rounded-md bg-fill p-1 max-lg:mt-0" role="tablist" aria-label="侧栏内容">
                <button type="button" role="tab" aria-selected={!finder} onClick={() => go({ find: null, slot: null, q: null })}
                  class="seg flex h-7 flex-1 items-center justify-center rounded-sm px-3 text-xs text-ink-2 transition-colors duration-150 hover:text-ink">课程</button>
                <button type="button" role="tab" aria-selected={Boolean(finder)} onClick={() => { setSheetOpen(true); go({ find: 1, pick: null }); }}
                  class="seg flex h-7 flex-1 items-center justify-center rounded-sm px-3 text-xs text-ink-2 transition-colors duration-150 hover:text-ink">找课</button>
              </div>
            )}
            {finder ? (
              <FinderPanel finder={finder} q={q} onQuery={(text) => go({ q: text || null, find: slot ? null : 1 })} onClearSlot={() => go({ slot: null, find: 1 })}
                onAdd={(course, seq) => void addFromFinder(course, seq)} />
            ) : (
              <>
                {(table.unplaced.length > 0 || table.chosen.size > 0) && canEdit && (
                  <div class="mt-3 flex flex-wrap items-center gap-2">
                    {table.unplaced.length > 0 && !wishOpen && (
                      <>
                        <button type="button" class={buttonClass("primary")} onClick={() => void auto()} title="只给还没选的课挑教学班：先避开冲突，再尽量选本班的">自动排课</button>
                        <span class="num text-xs text-ink-2">{table.unplaced.length} 门还没选</span>
                      </>
                    )}
                    {movable.length > 0 && (
                      <button type="button" class={`${buttonClass("ghost")} ${wishOpen || !table.unplaced.length ? "-ml-3" : ""}`} aria-expanded={wishOpen} aria-controls="wish-panel" onClick={() => setWishOpen(!wishOpen)}>
                        排课偏好<Icon name={wishOpen ? "chevron-up" : "chevron-down"} size={14} />
                      </button>
                    )}
                    {table.chosen.size > 0 && (
                      <button type="button" class={`${buttonClass("ghost")} -mr-2 ml-auto`} title="清空这个学期已选的教学班" onClick={() => void act((s) => clearSections(s, term))}>清空已选</button>
                    )}
                  </div>
                )}
                {wishOpen && canEdit && movable.length > 0 && (
                  <WishPanel rows={movable} wishes={state.wishes} onChange={(wishes) => void act((s) => setWishes(s, wishes))} onArrange={arrangeByWishes}
                    onRestore={before?.term === term ? () => { void act((s) => chooseSections(clearSections(s, term), term, before.choices)); setBefore(null); } : null} />
                )}
                {table.conflicts.length > 0 && (
                  <div role="alert" class="mt-3 rounded-md border border-gold/40 bg-gold/5 px-3 py-2 text-xs">
                    <p class="flex items-center gap-1.5 font-medium text-gold"><Icon name="triangle-alert" size={14} />{table.conflicts.length} 处时间冲突{table.week ? `（第 ${table.week} 周）` : ""}</p>
                    <ul class="mt-1 space-y-0.5 text-ink-2">
                      {table.conflicts.slice(0, 4).map((c, i) => <li key={i}>「{table.names.get(c.first)}」和「{table.names.get(c.second)}」：<span class="num">{c.when}</span></li>)}
                      {table.conflicts.length > 4 && <li>还有 {table.conflicts.length - 4} 处……</li>}
                    </ul>
                  </div>
                )}
                {!table.rows.length && (
                  <p class="mt-4 text-sm text-ink-2">这个学期还没有安排课程。{canFind ? "点「找课」或课表上的空格找能上的课，或者" : ""}到<a class="text-blue underline-offset-4 hover:underline" href="/">四年规划</a>里把课排进来。</p>
                )}
                <ul class="mt-3 flex flex-col gap-1.5" aria-label="课程">
                  {table.rows.map((r) => {
                    const c = r.item.course;
                    const st = !r.sections.length ? "none" : r.conflicts.length ? "conflict" : r.chosen ? "done" : "todo";
                    const active = pick?.row.item.course.code === c.code;
                    const times = r.chosen ? r.chosen.meetings.map((m) => m.short).join("；") : "";
                    return (
                      <li key={c.code} data-cat={c.category} data-state={st} class={`tt-course rounded-md border transition-[border-color,background-color,box-shadow] duration-150${active ? " is-open" : ""}`}>
                        <button type="button" class="flex w-full items-start rounded-md px-3 py-2 text-left" aria-current={active}
                          title={active ? "再点一次取消选中" : "在课表上看它能选的时间"}
                          onClick={() => { if (!active) setSheetOpen(false); go({ pick: active ? null : c.code }); }}>
                          <span class="min-w-0 flex-1">
                            <span class="flex items-baseline gap-2">
                              <span class={`min-w-0 flex-1 truncate font-medium ${st === "none" ? "text-ink-2" : "text-ink"}`}>{c.name}</span>
                              <Badge tone={({ none: "neutral", conflict: "gold", done: "green", todo: "blue" } as const)[st]}>{({ none: "无开课", conflict: "冲突", done: "已选", todo: "未选" })[st]}</Badge>
                            </span>
                            <span class={`num mt-0.5 flex gap-2 text-xs ${st === "conflict" ? "text-gold" : "text-ink-2"}`}>
                              <span class="min-w-0 flex-1 truncate">
                                {st === "none" ? (isPlanOnly(c) ? "不在选课系统里" : `开课表里没有${c.category === "practice_education" ? "（实践类）" : ""}`)
                                  : st === "conflict" ? `和「${r.conflicts.join("」「")}」冲突`
                                  : st === "done" ? `${r.chosen!.teacherLabel} · ${times || r.chosen!.platform || "不排时间"}`
                                  : `${r.sections.length} 个教学班可选${r.mine.length ? "，有本班" : ""}`}
                              </span>
                              <span class="shrink-0 text-ink-2">{formatCredits(c.credits)} 学分</span>
                            </span>
                          </span>
                        </button>
                        {active && pick && (
                          <div class="tt-pick mx-2.5 border-t border-line py-2 text-xs text-ink-2">
                            {!r.sections.length ? (
                              <p>{isPlanOnly(c) ? "培养方案只规定了这项的学分，没有课程号，不在选课系统里。"
                                : `${table.semester?.label ?? ""}的开课表里没有这门课${c.category === "practice_education" ? "（实践类课程不在选课系统里）" : ""}。`}</p>
                            ) : (
                              <>
                                <p class="num">{pick.groups.length} 种上课时间 · {pick.count} 个班{pick.groups.some((g) => g.conflicts.length) ? <> · <span class="text-gold">{pick.groups.filter((g) => g.conflicts.length).length} 种会冲突</span></> : null}</p>
                                {pick.groups.some((g) => g.meetings.length) && <p class="mt-0.5 text-ink">点课表上的虚线框，看这个时间有哪些班。</p>}
                                {pick.groups.some((g) => !g.meetings.length) && (
                                  <button type="button" class="mt-1 text-blue underline-offset-4 hover:underline" onClick={() => setPopId("untimed")}>
                                    {pick.groups.filter((g) => !g.meetings.length).reduce((s, g) => s + g.options.length, 0)} 个不排时间的班（线上 / 时间待定）
                                  </button>
                                )}
                              </>
                            )}
                            {canEdit && !isLocked(r.item) && (
                              <div class="mt-2 flex items-center gap-2">
                                <button type="button" class={`${buttonClass("danger", "sm")} -ml-2`} onClick={() => removeFromTerm(c.code)}>移出本学期</button>
                                <span>{c.inProgram ? `回到四年规划的${poolName()}` : "自选课程会从规划里删掉"}</span>
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        </aside>

        <WeekGrid table={table} canFind={canFind} slot={slot} go={go} popId={popId} setPopId={setPopId} onChoose={(code, seq) => void saveChoice(code, seq)} />
      </div>
    </div>
  );
}

function WeekGrid({ table, canFind, slot, go, popId, setPopId, onChoose }: {
  table: Timetable; canFind: boolean; slot: readonly [number, number] | null;
  go(params: Record<string, string | number | null>): void;
  popId: string | null; setPopId(id: string | null): void;
  onChoose(code: string, seq: string | null): void;
}) {
  const pick = table.pick;
  const cols = table.days.map((d) => (d < 6 || (table.blocks.get(d)?.length ?? 0) ? "minmax(0, 1fr)" : "minmax(0, .6fr)"));
  const counts = new Map<string, number>();
  const maxWeek = table.maxWeek;
  const section = useRef<HTMLElement>(null);
  // 打开的虚线块：在网格外面渲染卡片（网格横向滚动会裁掉它），位置贴着虚线块
  const openGhost = (() => {
    if (!pick || !popId || popId === "untimed") return null;
    for (const d of table.days) for (const b of table.blocks.get(d) ?? []) {
      if (b.ghost && `${d}-${b.start}-${b.end}` === popId) return b;
    }
    return null;
  })();
  return (
    <section ref={section} class="relative min-w-0" aria-labelledby="grid-title">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="grid-title" class="text-base font-semibold">{table.week ? `第 ${table.week} 周` : "全部周次"}</h2>
        <div class="btn-group flex items-center text-xs" role="group" aria-label="周次">
          <button type="button" class="btn-group-item w-8" aria-label="上一周" disabled={!table.week || table.week <= 1} onClick={() => go({ week: table.week! - 1 })}><Icon name="chevron-left" /></button>
          <label class="sr-only" for="week-select">周次</label>
          <select id="week-select" class="btn-group-item num h-full cursor-pointer bg-transparent px-2 text-ink" value={table.week ?? ""}
            onChange={(e) => go({ week: e.currentTarget.value || null })}>
            <option value="">全部周次</option>
            {Array.from({ length: maxWeek }, (_, i) => i + 1).map((w) => <option key={w} value={w}>第 {w} 周</option>)}
          </select>
          <button type="button" class="btn-group-item w-8" aria-label="下一周" disabled={Boolean(table.week && table.week >= maxWeek)}
            onClick={() => go({ week: table.week ? table.week + 1 : 1 })}><Icon name="chevron-right" /></button>
        </div>
      </div>
      <p class="mt-1 text-xs text-ink-2">
        {pick && pick.groups.length ? `虚线框是「${pick.row.item.course.name}」可选的上课时间，点一下看这个时间有哪些班；金色虚线会和已选的课冲突。点空白处取消选中。`
          : canFind ? "点课块调整教学班；点空白的格子，看看那个时间还能上什么课。" : "点课块调整教学班。"}
      </p>
      <div class="tt-scroll -mx-4 mt-4 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:px-6 lg:mx-0 lg:px-0">
        <div class="tt-grid grid min-w-[560px] gap-x-1" style={{ gridTemplateColumns: `36px ${cols.join(" ")}` }}>
          <div />
          {table.days.map((d) => <div key={d} class={`pb-2 text-center text-xs ${d < 6 ? "text-ink-2" : "text-ink-2/70"}`}>周{DAY_NAMES[d - 1]}</div>)}
          <div class="relative" style={{ height: `${y(13)}px` }}>
            {PERIODS.map((p) => <div key={p} class="num absolute inset-x-0 flex items-start justify-end pr-2 pt-1 text-xs text-ink-2" style={{ top: `${y(p)}px`, height: "40px" }}>{p}</div>)}
            {PERIOD_GROUPS.map(([name, start]) => <div key={name} class="absolute left-0 text-xs leading-none text-ink-2/70 [writing-mode:vertical-rl]" style={{ top: `${y(start) + 4}px` }}>{name}</div>)}
          </div>
          {table.days.map((d) => (
            <div key={d} class={`relative rounded-md ${d >= 6 ? "tt-weekend" : ""}`} style={{ height: `${y(13)}px` }}>
              {PERIODS.map((p) => {
                const activeSlot = slot?.[0] === d && slot?.[1] === p;
                return (
                  <div key={p}>
                    <div class="absolute inset-x-0 border-t border-line" style={{ top: `${y(p)}px` }} />
                    {canFind && (
                      <button type="button" tabIndex={pick ? -1 : 0}
                        class={`tt-cell absolute inset-x-0 rounded-sm${pick ? " tt-cell-plain" : ""}${activeSlot ? " is-active" : ""}`}
                        style={{ top: `${y(p) + 1}px`, height: "38px" }}
                        aria-label={pick ? `取消选中「${pick.row.item.course.name}」` : `周${DAY_NAMES[d - 1]}第 ${p} 节：找这个时间能上的课`}
                        onClick={() => (pick ? go({ pick: null }) : go(activeSlot ? { slot: null, find: null } : { slot: `${d}-${p}`, pick: null, find: null, q: null }))}>
                        {activeSlot && <span class="flex h-full items-center justify-center text-blue"><Icon name="search" size={14} /></span>}
                      </button>
                    )}
                  </div>
                );
              })}
              {(table.blocks.get(d) ?? []).map((b) => {
                const top = y(b.start);
                let h = y(b.end + 1) - top - 4;
                if (b.end === 5 || b.end === 9) h -= 8;
                const box = { top: `${top + 2}px`, height: `${h}px`, left: `calc(${b.lane} / ${b.lanes} * 100% + 1px)`, width: `calc(100% / ${b.lanes} - 2px)` };
                if (b.ghost) {
                  const id = `${d}-${b.start}-${b.end}`;
                  const opts = b.options;
                  const chosen = b.groups.some((g) => g.chosen);
                  return (
                    <div key={id}>
                      <button type="button" data-cat={b.category} style={box} aria-haspopup="dialog" aria-expanded={popId === id}
                        class={`tt-ghost absolute z-10 overflow-hidden rounded-sm px-2 py-1 text-left text-xs${b.conflict ? " tt-ghost-conflict" : ""}${chosen ? " tt-ghost-current" : ""}${popId === id ? " is-active" : ""}`}
                        title={`${b.name}｜${b.groups.map((g) => g.label).join("、")}｜${opts.length > 1 ? `${opts.length} 个班` : opts[0]?.section.teacherLabel ?? ""}${b.conflict ? "｜会和已选的课冲突" : b.partlyConflicting ? "｜部分班冲突" : ""}｜点击查看教学班`}
                        onClick={(e) => { anchors.set(id, e.currentTarget); setPopId(popId === id ? null : id); }}>
                        <span class="block truncate font-medium">{opts.length > 1 ? `${opts.length} 个班` : opts[0]?.section.teacherLabel}</span>
                        <span class="block truncate">{chosen ? "已选" : b.conflict ? "冲突" : b.partlyConflicting ? "部分冲突" : b.groups.some((g) => g.mine) ? "本班" : ""}</span>
                      </button>
                    </div>
                  );
                }
                const n = (counts.get(b.code) ?? 0) + 1;
                counts.set(b.code, n);
                return (
                  <button key={`${b.code}-${n}`} type="button" data-cat={b.category}
                    class={`tt-block absolute z-10 overflow-hidden rounded-sm px-2 py-1 text-left text-xs${b.conflict ? " tt-conflict" : ""}${pick ? " tt-dim" : ""}`}
                    style={{ ...box, viewTransitionName: `tb-${b.code}-${n}` }}
                    title={`${b.name}｜${b.section.teacherLabel}｜${b.meeting.label}${b.meeting.location ? `｜${b.meeting.location}` : ""}${b.conflict ? "｜时间冲突" : ""}`}
                    onClick={() => go({ pick: b.code, slot: null, find: null, q: null })}>
                    <span class="line-clamp-2 font-medium text-ink">{b.name}</span>
                    <span class="block truncate text-ink-2">{b.meeting.location || b.section.teacherLabel}</span>
                    {!table.week && b.meeting.weeks.length < 16 && <span class="num block truncate text-ink-2">{b.meeting.weeksLabel}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      {openGhost && pick && (
        <OptionStack title={`${openGhost.meeting.short} 节`} groups={openGhost.groups} courseName={pick.row.item.course.name} code={pick.row.item.course.code}
          anchor={anchors.get(popId!) ?? null} container={section.current} onClose={() => setPopId(null)} onChoose={onChoose} />
      )}
      {popId === "untimed" && pick && (
        <OptionStack title="不排时间" groups={pick.groups.filter((g) => !g.meetings.length)} courseName={pick.row.item.course.name} code={pick.row.item.course.code}
          anchor={null} container={section.current} onClose={() => setPopId(null)} onChoose={onChoose} />
      )}
      {!table.rows.length || [...table.blocks.values()].some((list) => list.length) ? null : (
        <p class="mt-4 text-sm text-ink-2">{table.week ? "这一周没有课。" : "还没有选教学班。点侧栏里的课程挑一个，或者点「自动排课」。"}</p>
      )}
    </section>
  );
}

/** 点虚线框弹出的教学班卡片（移植自 _pick_cards.html）：一张张纵向排开，点一张就地展开详情，再决定选不选。 */
function OptionStack({ title, groups, courseName, code, anchor, container, onClose, onChoose }: {
  title: string; groups: readonly SectionGroup[]; courseName: string; code: string;
  anchor: HTMLElement | null; container: HTMLElement | null; onClose(): void; onChoose(code: string, seq: string | null): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // 宽屏：优先放在虚线块右边，放不下放左边，尽量整个露在视口里（窄屏由 CSS 固定在底部）
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !container || matchMedia("(max-width: 1023px)").matches) return;
    const box = container.getBoundingClientRect();
    const a = anchor?.getBoundingClientRect() ?? { left: box.left, right: box.left + 40, top: box.top + 40 };
    const w = el.offsetWidth, h = el.offsetHeight, gap = 8;
    let left = a.right + gap;
    if (left + w > box.right && a.left - gap - w >= box.left) left = a.left - gap - w;
    left = Math.max(box.left, Math.min(left, box.right - w));
    const top = Math.max(Math.min(a.top, innerHeight - 16 - h), 16);
    el.style.left = `${left - box.left}px`;
    el.style.top = `${top - box.top}px`;
  });
  const [openSeq, setOpenSeq] = useState<string | null>(null);
  const [teacher, setTeacher] = useState("");
  const opts: [SectionOption, SectionGroup][] = groups.flatMap((g) => g.options.map((o) => [o, g] as [SectionOption, SectionGroup]));
  const multi = groups.length > 1;
  const shown = opts.filter(([o]) => !teacher || o.section.teachers.join(" ").includes(teacher.trim()));
  useLayoutEffect(() => ref.current?.querySelector<HTMLElement>("button")?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <>
      <div class="tt-pop-backdrop" onClick={onClose} />
      <div ref={ref} class="tt-pop" role="dialog" aria-label={`「${courseName}」${title}的教学班`}>
        <div class="tt-pop-head flex items-start gap-2 px-3 py-2">
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-semibold text-ink">{courseName}</p>
            <p class="num mt-0.5 text-xs text-ink-2">{title} · {opts.length} 个班{multi ? " · 周次不同" : ""}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭"
            class="-mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-ink-2 transition-colors hover:bg-fill hover:text-ink"><Icon name="x" size={14} /></button>
        </div>
        {opts.length > 6 && (
          <label class="tt-pop-head relative block"><span class="sr-only">搜老师</span>
            <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-ink-2"><Icon name="search" size={14} /></span>
            <input type="search" value={teacher} onInput={(e) => setTeacher(e.currentTarget.value)} placeholder="搜老师" autocomplete="off"
              class="h-9 w-full rounded-md bg-transparent pl-9 pr-3 text-sm placeholder:text-ink-2 focus:outline-none" />
          </label>
        )}
        {shown.map(([o, g]) => {
          const s = o.section;
          const open = openSeq === s.seq;
          const bits = [multi && g.label, s.meetings[0]?.location, s.classes.length && `${s.classes.slice(0, 2).join("、")}${s.classes.length > 2 ? ` 等 ${s.classes.length} 个班` : ""}`, s.platform].filter(Boolean);
          return (
            <article key={s.seq} class={`tt-opt${o.chosen ? " is-chosen" : ""}`} data-open={String(open)}>
              <button type="button" class="tt-opt-head" aria-expanded={open} onClick={() => setOpenSeq(open ? null : s.seq)}>
                <span class="flex items-center gap-2">
                  <span class="min-w-0 flex-1 truncate text-sm font-medium text-ink">{s.teacherLabel}</span>
                  {o.chosen && <Badge tone="green">已选</Badge>}
                  {o.mine && <Badge tone="blue">本班</Badge>}
                  {o.conflicts.length > 0 && <Badge tone="gold">冲突</Badge>}
                  {s.closed && <Badge>已关闭</Badge>}
                </span>
                <span class="num mt-0.5 block truncate text-xs text-ink-2">{bits.join(" · ") || `课序号 ${s.seq}`}</span>
              </button>
              <div class="tt-opt-more" inert={!open}>
                <div>
                  <dl class="tt-opt-dl num mx-3 border-t border-line pt-2 text-xs">
                    <dt>上课</dt>
                    <dd>{s.meetings.length ? s.meetings.map((m, i) => <span key={i} class="block">{m.label}{m.location ? ` · ${m.location}` : ""}</span>) : "线上课程或时间待定"}</dd>
                    <dt>班级</dt><dd>{s.classes.join("、") || "不限"}</dd>
                    <dt>课序号</dt><dd>{s.seq}{s.source === "adddrop" ? " · 补退选新增" : ""}</dd>
                    {s.campus && <><dt>校区</dt><dd>{s.campus}</dd></>}
                    {s.platform && <><dt>平台</dt><dd>{s.platform}</dd></>}
                    {s.gender && <><dt>限制</dt><dd>限{s.gender}生</dd></>}
                    {s.group && <><dt>分组</dt><dd>{s.group}</dd></>}
                    {[s.note, s.remark].filter(Boolean).map((note) => <><dt>备注</dt><dd>{note}</dd></>)}
                  </dl>
                  {o.conflicts.length > 0 && <p class="mx-3 mt-2 text-xs text-gold">会和「{o.conflicts.join("」「")}」时间冲突</p>}
                  {s.closed && <p class="mx-3 mt-2 text-xs text-ink-2">这个班在选课系统里已经关闭。</p>}
                  <div class="mx-3 mb-3 mt-3 flex items-center justify-end gap-2">
                    {o.chosen ? (
                      <><span class="mr-auto text-xs text-green">已经选了这个班</span>
                        <button type="button" class={`${buttonClass("ghost", "sm")} -mr-2`} onClick={() => { onChoose(code, null); onClose(); }}>取消选择</button></>
                    ) : (
                      <button type="button" class={buttonClass("primary", "sm")} onClick={() => { onChoose(code, s.seq); onClose(); }}>选这个班</button>
                    )}
                  </div>
                </div>
              </div>
            </article>
          );
        })}
        {!shown.length && <p class="tt-pop-head px-3 py-2 text-xs text-ink-2">没有这位老师的班。</p>}
      </div>
    </>
  );
}

/** 找课（移植自 _finder_panel.html + _finder.html）。 */
function FinderPanel({ finder, q, onQuery, onClearSlot, onAdd }: {
  finder: ReturnType<typeof findCourses>; q: string; onQuery(q: string): void; onClearSlot(): void; onAdd(course: Course, seq: string): void;
}) {
  const [text, setText] = useState(q);
  const timer = useRef(0);
  return (
    <div class="mt-3">
      {finder.day !== null && (
        <p class="flex items-center gap-2 rounded-md border border-blue/40 bg-blue/5 py-1 pl-2.5 pr-1 text-xs">
          <span class="min-w-0 flex-1 font-medium text-ink">{finder.title}</span>
          <button type="button" aria-label="不限时间" onClick={onClearSlot}
            class="inline-flex size-6 items-center justify-center rounded-sm text-ink-2 transition-colors hover:bg-fill hover:text-ink"><Icon name="x" size={14} /></button>
        </p>
      )}
      <p class="mt-2 text-xs text-ink-2">{finder.day !== null ? "只列出这个时间上课、而且和已选教学班不冲突的班。" : "搜课程名，列出和已选教学班不冲突的班；也可以直接点课表上的空格。"}</p>
      <label class="relative mt-2 block"><span class="sr-only">搜课程名</span>
        <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-ink-2"><Icon name="search" /></span>
        <input type="search" value={text} placeholder="搜课程名或课程号" autocomplete="off"
          onInput={(e) => { const v = e.currentTarget.value; setText(v); clearTimeout(timer.current); timer.current = window.setTimeout(() => onQuery(v.trim()), 250); }}
          class="h-9 w-full rounded-md border border-line bg-surface pl-9 pr-3 text-sm transition-colors placeholder:text-ink-2 focus:border-blue focus:outline-none" />
      </label>
      <div aria-live="polite">
        {finder.day === null && !finder.q ? (
          <p class="mt-6 text-center text-xs text-ink-2">输入课程名开始搜索，<br />或者点课表上的空格看那个时间能上的课。</p>
        ) : !finder.groups.length ? (
          <p class="mt-6 text-center text-xs text-ink-2">{finder.q ? `没有找到「${finder.q}」里和已选课程不冲突的班。` : "这个时间没有和已选课程不冲突的课。"}</p>
        ) : finder.groups.map(([kind, courses]) => (
          <details key={kind} class="disclosure mt-4" open={kind === "培养方案" || Boolean(finder.q) || finder.groups.length === 1}>
            <summary class="flex cursor-pointer list-none items-center justify-between gap-2 rounded-sm border-b border-line px-1 pb-1 text-xs transition-colors hover:text-ink">
              <span class="flex items-center gap-1 font-medium text-ink"><Icon name="chevron-right" size={14} class="caret text-ink-2" />{kind}</span>
              <span class="num text-ink-2">{courses.length} 门</span>
            </summary>
            <ul>
              {courses.slice(0, COURSE_LIMIT).map((fc) => {
                const c = fc.course;
                return (
                  <li key={c.code} class="tt-course my-1.5 rounded-md border px-3 py-2" data-cat={c.category}>
                    <p class="flex items-start gap-2">
                      <span class="min-w-0 flex-1 text-sm">{c.name}</span>
                      <span class="num shrink-0 text-xs text-ink-2">{formatCredits(c.credits)} 学分</span>
                    </p>
                    <p class="text-xs text-ink-2">{!c.inProgram && c.subcategory ? c.subcategory : c.nature}{fc.note ? ` · ${fc.note === "待安排" ? "还没排学期" : fc.note}` : ""}</p>
                    <ul class="mt-1">
                      {fc.sections.slice(0, SECTION_LIMIT).map((s) => (
                        <li key={s.seq} class="flex items-center gap-2 py-0.5">
                          <span class="num min-w-0 flex-1 truncate text-xs" title={s.optionLabel}>{s.teacherLabel} · {s.meetings.map((m) => m.short).join("；")}</span>
                          <button type="button" class={`${buttonClass("secondary", "sm")} h-6 px-2`} title={`把「${c.name}」（${s.teacherLabel}）加入本学期`} onClick={() => onAdd(c, s.seq)}>加入</button>
                        </li>
                      ))}
                      {fc.sections.length > SECTION_LIMIT && <li class="text-xs text-ink-2">还有 {fc.sections.length - SECTION_LIMIT} 个班，加入后可以再换</li>}
                    </ul>
                  </li>
                );
              })}
            </ul>
            {courses.length > COURSE_LIMIT && <p class="py-2 text-xs text-ink-2">还有 {courses.length - COURSE_LIMIT} 门，搜课程名缩小范围。</p>}
          </details>
        ))}
      </div>
    </div>
  );
}

