// 四年规划：上面看学分和八个学期，下面选课；点某个学期（/?term=6），上面换成那个学期的课表，下面还是选课。
// 课随时能拖、能点开换学期，每一步都能撤销，不分「查看 / 编辑」。
// 数据都在本地：改动直接算出新的 PlanState 存回 IndexedDB。拖动时先按「放在那里」算一遍给同学看（preview），松手才保存。
// 改动记录存在 sessionStorage（关掉标签页就清空）；右边显示学分还是成绩存在 localStorage。
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { allowedTerms, moduleVersion as moduleVersionOf, semesterId, stage, stageRange, termLabel, TERMS } from "../domain/calendar";
import { buildChoices, choiceGroups, filterChoices, groupForCategory, groupsOf, OTHER_GROUP, type Choice } from "../domain/choose";
import { COUNT_TO_INTERDISCIPLINARY, chooseSections, clearSections, isLocked, itemsOf, placeCourse, recordCourse, removeCourse, sectionChoices, setInterdisciplinary, setWishes, snapshotCourse, type CourseSnapshot } from "../domain/plan";
import { computeProgress } from "../domain/progress";
import { DAY_NAMES, type Section } from "../domain/offerings";
import { isSport, sportClass, sportOf } from "../domain/sport";
import { buildTimeline } from "../domain/timeline";
import { arrangeResult, autoArrange, bestOption, build, defaultChoices, fits, NO_WISHES, inClass, sectionsAt, semesterFor, settledChoices } from "../domain/timetable";
import { MoveError, type ArrangeWishes, type CategoryCode, type Course, type PlanItem, type PlanState, type Status, type Term } from "../domain/types";
import { offeringStore, publishedOfferings, semesterOf, upcomingTerm, useOfferings } from "../app/offerings";
import { readHistory, undoEntry, writeHistory, type HistoryEntry } from "../app/history";
import { navigate } from "../app/router";
import { useStore } from "../app/store";
import { installDrag, type DragHandlers } from "../ui/drag";
import { useFlip } from "../ui/motion";
import { Board } from "./plan/Board";
import { CoursePanel, type PanelTarget } from "./plan/CoursePanel";
import { Overview } from "./plan/Overview";
import { Picker, type PickerSize, type PickerState } from "./plan/Picker";
import { findSlot, TermView, type Slot } from "./plan/Term";

const PREFS = "sj-card-prefs";
const narrow = () => matchMedia("(max-width: 1159px)").matches;

function readShowScore(): boolean {
  try { return (JSON.parse(localStorage.getItem(PREFS) ?? "{}") as { score?: boolean }).score === true; } catch { return false; }
}

/** 一次「放到哪里」：预览和真正保存用的是同一份 */
interface Placement { course: Course; term: Term | null; interdisciplinary: boolean | undefined }

/** term：打开了哪个学期的课表；null = 看四年 */
export function PlanPage({ term: viewTerm }: { term: Term | null }) {
  const { state, calendar, update, setFlash } = useStore();
  const root = useRef<HTMLDivElement>(null);
  const capture = useFlip(root);
  const [showScore, setShowScoreState] = useState(readShowScore);
  const [history, setHistory] = useState<HistoryEntry[]>(readHistory);
  const latest = useRef(history); // 连按撤销时要立刻知道退到了哪一步，等不到下一次渲染
  const [target, setTarget] = useState<PanelTarget | null>(null);
  const [preview, setPreview] = useState<Placement | null>(null);
  const [dragging, setDragging] = useState<Course | null>(null);
  const [picked, setPicked] = useState<CategoryCode | null>(null);
  const [chosen, setPicker] = useState<PickerState | null>(null);
  const [size, setSize] = useState<PickerSize>(() => (narrow() ? "min" : "normal"));
  const [season, setSeason] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  // 学期课表：点中的课、弹出的时间、点中的空格、看第几周
  const [pick, setPick] = useState<string | null>(null);
  const [pop, setPop] = useState<string | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [week, setWeek] = useState<number | null>(null);
  useEffect(() => { setPick(null); setPop(null); setSlot(null); setWeek(null); setTarget(null); }, [viewTerm]);
  // 体育专项要接着上同一个项目：另一个学期选的是哪个班，得查那个学期的开课表才知道是什么项目
  const sportFrom = useMemo(() => (state && viewTerm && state.wishes?.sport === undefined ? sportClass(state, viewTerm) : null), [state, viewTerm]);
  const terms = useMemo(() => (calendar ? TERMS.filter((t) => t >= calendar.currentTerm || t === viewTerm || t === sportFrom?.term) : []), [calendar, viewTerm, sportFrom?.term]);
  const { version, ready } = useOfferings(calendar, terms);

  const place = useCallback((s: PlanState, p: Placement) => placeCourse(s, calendar!, p.course, p.term, p.interdisciplinary), [calendar]);

  // 开课表：两个季节各一份，先看的排前面。下学期的发布了就先看下学期的，没发布就先看本学期的（另一份是往年同季的）
  const semesters = useMemo(() => {
    if (!calendar) return [];
    const now = calendar.currentTerm, first = upcomingTerm(calendar);
    const found = [first, first > now || now === 8 ? first - 1 : now + 1]
      .flatMap((t) => semesterOf(calendar, t)[0] ?? []);
    return found.filter((s, i) => found.findIndex((o) => o.id === s.id) === i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendar, version]);
  const semester = viewTerm && calendar ? semesterOf(calendar, viewTerm)[0] : semesters[season] ?? semesters[0] ?? null;

  const view = useMemo(() => {
    if (!state || !calendar) return null;
    let shown = state;
    if (preview) {
      try { shown = place(state, preview); } catch (err) { if (!(err instanceof MoveError)) throw err; }
    }
    const items = itemsOf(shown, calendar);
    const progress = computeProgress(items, state.program);
    const groups = choiceGroups(progress, items);
    return {
      items, progress, groups,
      columns: buildTimeline(items, calendar, state.program, publishedOfferings(calendar)),
      choices: buildChoices(groups, items, semester, moduleVersionOf(state.profile.enrollmentYear)),
    };
    // version：开课数据下载好以后重算「开课表里没有找到」的提醒
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, calendar, version, preview, semester, place]);

  const sport = useMemo(() => {
    if (!state || !calendar) return null;
    const [offered, isReference] = sportFrom ? semesterOf(calendar, sportFrom.term) : [null, false];
    // 已经上过的学期只认它自己的开课表，往年同季的课序号对不上
    return sportOf(state, sportFrom, isReference && sportFrom!.term <= calendar.currentTerm ? null : offered);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, calendar, sportFrom, version]);

  // 打开的那个学期的课表。拖着一门课时，先按「排进这学期」标出它能上的时间
  const table = useMemo(() => {
    if (!state || !calendar || !view || !viewTerm) return null;
    const [offered, isReference, myClass] = semesterFor(offeringStore, semesterId(calendar, viewTerm), state.profile.className);
    const inTerm = view.items.filter((i) => i.term === viewTerm);
    const guest = dragging && !inTerm.some((i) => i.course.code === dragging.code);
    const items: PlanItem[] = guest
      ? [...view.items.filter((i) => i.course.code !== dragging.code), { course: dragging, term: viewTerm, status: "计划修读", score: null }] : view.items;
    const choices = sectionChoices(state, viewTerm) ?? defaultChoices(inTerm, offered, myClass);
    return build(viewTerm, termLabel(calendar, viewTerm), items, offered, isReference, choices, myClass, state.program.categoryOrder, week, dragging?.code ?? pick, sport);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, calendar, view, viewTerm, week, pick, dragging, version, sport]);
  const listed = table && view ? table.rows.filter((r) => view.items.some((i) => i.term === viewTerm && i.course.code === r.item.course.code)) : [];
  const chosenBut = (code: string): Section[] => [...(table?.chosen ?? [])].flatMap(([c, s]) => (c === code ? [] : s));
  const canArrange = Boolean(calendar && viewTerm && viewTerm >= calendar.currentTerm);

  // 打开时先翻到第一个没排够的组；之后只跟着同学点的走，不会因为排够了自己跳走
  const opening = useRef<string | null>(null);
  if (view) opening.current ??= (view.groups.find((g) => g.missing > 1e-9) ?? view.groups[0]!).id;
  const picker: PickerState = chosen ?? { group: opening.current ?? "", module: "", query: "" };

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast, history]);

  function remember(next: HistoryEntry[]) {
    latest.current = next;
    writeHistory(next);
    setHistory(next);
  }

  /** 执行一次改动；不合规则时提示，改动记录只记成功的。 */
  const change = useCallback(async (entry: Omit<HistoryEntry, "before">, fn: (s: PlanState) => PlanState,
    /** 改之前先把默认选的班写成明确的选择，撤销才退得回来 */
    settle: (s: PlanState) => PlanState = (s) => s) => {
    let before: CourseSnapshot | undefined;
    capture();
    try {
      await update((s) => {
        const settled = settle(s);
        before = snapshotCourse(settled, entry.code);
        return fn(settled);
      });
    } catch (err) {
      if (!(err instanceof MoveError)) throw err;
      setFlash({ message: err.message, tone: "error" });
      return false;
    }
    setFlash(null);
    if (!before) return false;
    const done: HistoryEntry = { ...entry, before };
    remember([...latest.current, done].slice(-50));
    return true;
  }, [update, setFlash, capture]);

  /** 放到某个学期（null = 移出）。先显示，再保存。 */
  const commit = useCallback(async (p: Placement, from: Term | null) => {
    if (p.term === from) return setPreview(null);
    setPreview(p);
    const { course, term } = p;
    const saving = change({
      kind: from === null ? "add" : term === null ? "remove" : "move", code: course.code, name: course.name,
      after: from === null ? `排到${stage(term!)}` : term === null ? "移出" : `${stage(from)} → ${stage(term)}`,
    }, (s) => place(s, p));
    // 存储写不进去时也要收起预览，不能让没存上的样子留在页面上
    const ok = await saving.finally(() => setPreview((now) => (now === p ? null : now)));
    if (!ok) return;
    const allowed = allowedTerms(course.offeredTerm);
    setToast(term === null ? `${course.name}已移出`
      : `${course.name}已排到${stage(term)}${allowed.includes(term) ? "" : `，培养方案建议${stageRange(allowed)}`}`);
  }, [change, place]);

  async function undo() {
    const last = latest.current.at(-1);
    if (!last) return;
    const rest = latest.current.slice(0, -1);
    latest.current = rest;
    writeHistory(rest);
    capture(); // 紧接着的那次渲染就是改动本身，记录和提示条留到后面再更新
    await update((s) => undoEntry(s, last));
    setHistory(rest);
    setToast(null);
  }

  /** 把课表上现在选的班（包括还没存过的本班默认）写进规划。skip：这门课还不在这学期，不算 */
  const settleSections = (skip?: string) => (s: PlanState) => {
    const picks = table && settledChoices(table, skip);
    return picks ? chooseSections(clearSections(s, viewTerm!), viewTerm!, picks) : s;
  };

  /** 换一个班；null = 不选了 */
  function chooseSection(code: string, seq: string | null) {
    const row = table?.rows.find((r) => r.item.course.code === code);
    if (!row || !viewTerm) return;
    const section = row.sections.find((x) => x.seq === seq);
    const { name } = row.item.course, when = section?.meetings.map((m) => m.short).join("、");
    void change({ kind: "record", code, name, after: section ? `选${section.teacherLabel}的班` : "取消选班" },
      (s) => chooseSections(s, viewTerm, { [code]: seq }), settleSections())
      .then((ok) => ok && setToast(section ? `${name}已选${when ? `${when} 节，` : ""}${section.teacherLabel}` : `${name}已取消选班`));
    setPick(null);
  }

  /** 一次改整个学期选的班 */
  async function changeSections(after: string, fn: (s: PlanState) => Record<string, string>, also: (s: PlanState) => PlanState = (s) => s) {
    if (!viewTerm) return;
    let before: Record<string, string> | null = null;
    await update((s) => {
      before = sectionChoices(s, viewTerm);
      return also(chooseSections(clearSections(s, viewTerm), viewTerm, fn(s)));
    });
    remember([...latest.current, { kind: "record" as const, code: "", name: `${stage(viewTerm)}课表`, after,
      before: { record: null, custom: null, removed: false, sections: {} }, sections: { term: viewTerm, before } }].slice(-50));
    setPick(null);
    setToast(`${stage(viewTerm)}${after}`);
  }

  /** 按偏好自动排课，偏好一起存下。redo = 已经选好的也重选；默认只排还没选班的 */
  function autoPick(wishes: ArrangeWishes, redo: boolean) {
    if (!table) return;
    const free = listed.filter((r) => r.sections.length && !isLocked(r.item) && (redo || !r.chosen));
    const fixed = new Map(listed.flatMap((r): [string, Section][] => (r.chosen && !free.includes(r) ? [[r.item.course.code, r.chosen]] : [])));
    const candidates = new Map(free.map((r) => [r.item.course.code, r.sections]));
    const want = wishes.sport ?? sport;
    const sports = new Map(free.flatMap((r): [string, string][] =>
      (want && isSport(r.item.course.name) && r.sections.some((x) => x.group === want) ? [[r.item.course.code, want]] : [])));
    const picks = autoArrange(candidates, fixed, table.myClass, wishes, sports);
    const result = arrangeResult(picks, candidates, fixed, wishes, (code) => table.names.get(code) ?? code, sports);
    void changeSections(`已排好 ${picks.size} 门${result && `，${result}`}`,
      () => Object.fromEntries([...fixed, ...picks].map(([c, sec]) => [c, sec.seq])), (s) => setWishes(s, wishes));
  }

  /** 课放进打开的这个学期。at = 课表上的哪个时间；没指定时有合适的本班就选本班，没有就标出能上的时间让同学挑 */
  function placeInTerm(p: Placement, from: Term | null, at: string | null) {
    if (!table || !viewTerm) return;
    const { code, name } = p.course, moved = from !== viewTerm;
    const block = at ? findSlot(table, at) : null;
    const others = chosenBut(code), sections = semester?.sections.get(code) ?? [];
    const kept = block?.groups.some((g) => g.chosen) && !moved; // 放回原来的时间
    const section = kept ? null : block ? bestOption(block.options)?.section ?? null
      : moved ? defaultSection(sections, others) : null;
    if (!moved && !section) return setPreview(null);
    setPreview(p);
    const when = section?.meetings.map((m) => m.short).join("、");
    void change({ kind: from === null ? "add" : "move", code, name, after: `${moved ? `排到${stage(viewTerm)}` : "改到"}${when ? `${moved ? "，" : ""}${when}` : ""}` }, (s) => {
      const next = moved ? place(s, p) : s;
      return section ? chooseSections(next, viewTerm, { [code]: section.seq }) : next;
    }, settleSections(moved ? code : undefined)).then((ok) => {
      if (!ok) return;
      const many = block && block.options.length > 1;
      setPick(many || (!section && sections.length) ? code : null);
      setPop(many ? at : null);
      setSlot(null);
      setToast(section ? `${name}已排到${when ? `${when} 节` : stage(viewTerm)}，${section.teacherLabel}${many ? "。这个时间还有别的老师" : ""}`
        : `${name}已排到${stage(viewTerm)}${sections.length ? "，还没选时间" : table.semester ? "，开课表里没有这门课" : ""}`);
    }).finally(() => setPreview((now) => (now === p ? null : now)));
  }
  /** 本班里第一个不撞时间的 */
  const defaultSection = (sections: readonly Section[], others: Section[]) =>
    sections.find((s) => inClass(s.classes, table?.myClass ?? null) && fits(s, others)) ?? null;

  /** 换到某个学期的课表，或回到四年 */
  function goTerm(next: Term | null) {
    const move = () => navigate(next ? `/?term=${next}` : "/");
    if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return move();
    document.startViewTransition(async () => { move(); await new Promise((done) => setTimeout(done)); });
  }

  /** 从哪一组挑的经法管课，学分就归哪一组；已经排好的课换学期不改归属 */
  const creditOf = (course: Course, from: Term | null) =>
    course.nature !== "经法管融通" || from !== null ? undefined
      : picker.query ? undefined : picker.group.endsWith("|interdisciplinary") ? true : picker.group === "major_platform|elective" ? false : undefined;

  // 拖拽：事件只装一次，处理函数每次渲染都换成最新的
  const drag = useRef<{ placement: Placement; from: Term | null; picker: PickerState } | null>(null);
  const handlers = useRef<DragHandlers>(null!);
  handlers.current = {
    start(code) {
      const item = view?.items.find((i) => i.course.code === code);
      const course = item?.course ?? view?.choices.find((c) => c.course.code === code)?.course;
      if (!course || !view) return;
      const from = item?.term ?? null;
      drag.current = { from, picker, placement: { course, term: from, interdisciplinary: creditOf(course, from) } };
      setTarget(null);
      setPop(null);
      setDragging(course);
      if (from !== null) {
        if (size === "tall") setSize("normal");
      } else if (narrow()) {
        setSize("min");
        root.current?.querySelector(".timeline, .tt-body")?.scrollIntoView({ block: "start", behavior: "smooth" });
      } else if (size === "tall") setSize("normal");
    },
    over(to) {
      const d = drag.current;
      if (!d) return;
      const term = to === undefined ? d.from : to;
      capture();
      if (d.from !== null && view) {
        // 拖进选课区才翻到这门课所在的那一组，让人看到它回到哪里；又拖出去就翻回原来在看的
        const { course } = d.placement;
        const ids = groupsOf(course, new Set(view.groups.map((g) => g.id)));
        const home = course.nature === "经法管融通" && course.creditCountTo !== COUNT_TO_INTERDISCIPLINARY ? ids.at(-1) : ids[0];
        setPicker(term === null ? { group: home ?? OTHER_GROUP, module: "", query: "" } : d.picker);
      }
      setPreview(term === d.from ? null : { ...d.placement, term });
      d.placement = { ...d.placement, term };
    },
    drop(ok, at) {
      const d = drag.current;
      drag.current = null;
      if (!d) return;
      if (ok && canArrange && d.placement.term === viewTerm) return placeInTerm(d.placement, d.from, at);
      if (ok && d.placement.term === null) { setPick(null); setPop(null); }
      if (ok) return void commit(d.placement, d.from);
      capture();
      setPicker(d.picker);
      setPreview(null);
    },
    landed(code) {
      setDragging((now) => (now?.code === code ? null : now));
    },
  };
  useEffect(() => installDrag(() => handlers.current), []);

  // Ctrl / ⌘ + Z 撤销（输入框里、小窗打开时不拦截）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !target && !drag.current) { setPicked(null); setPick(null); setSlot(null); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey && !target
        && !(e.target as Element).closest?.("input, textarea")) {
        e.preventDefault();
        void undo();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  if (!state || !calendar || !view) return null;
  const setShowScore = (on: boolean) => {
    setShowScoreState(on);
    try { localStorage.setItem(PREFS, JSON.stringify({ score: on })); } catch { /* 无痕模式等 */ }
  };
  const pickCategory = (category: CategoryCode) => {
    const next = picked === category ? null : category;
    setPicked(next);
    if (next) setPicker({ group: groupForCategory(view.groups, next), module: "", query: "" });
  };
  // 搜索时，已经排好的课在时间轴里亮出来；点了某一类学分，只亮这一类
  const query = picker.query.trim().toLowerCase();
  const hit = (i: PlanItem) => i.course.name.toLowerCase().includes(query) || i.course.code.toLowerCase().includes(query);
  const lit = query && view.items.some((i) => i.term !== null && hit(i)) ? hit
    : picked ? (i: PlanItem) => (i.course.nature === "跨专业" ? "general_education" : i.course.category) === picked : null;
  const anchorOf = (el: HTMLElement) => el.getBoundingClientRect();
  const openItem = (item: PlanItem, el: HTMLElement) => setTarget({
    course: item.course, item, anchor: anchorOf(el),
    warning: view.columns.find((c) => c.term === item.term)?.cards.find((c) => c.item.course.code === item.course.code && !c.attempt)?.warning ?? null,
  });
  const openChoice = (c: Choice, el: HTMLElement) => setTarget({ course: c.course, item: c.item, anchor: anchorOf(el), warning: null });
  const when = slot ? `周${DAY_NAMES[slot.day - 1]}第 ${slot.period} 节` : null;
  // 点了课表的空格：只留那个时间能上的课，也只看那个时间的班
  const choicesAt = (at: Slot) => view.choices.flatMap((c) => {
    const sections = sectionsAt(c.sections, at.day, at.period, chosenBut(c.course.code));
    return sections.length ? [{ ...c, sections }] : [];
  });
  const choices = slot ? choicesAt(slot) : view.choices;
  /** 点空格：正在看的那一类这个时间没课，就翻到有课的一类，先翻没排够的 */
  const pickSlot = (at: Slot | null) => {
    setSlot(at);
    if (!at) return;
    const found = choicesAt(at), has = (id: string) => filterChoices(found, id, "", "").length > 0;
    const group = has(picker.group) ? picker.group : [...view.groups].sort((a, b) => Number(b.missing > 1e-9) - Number(a.missing > 1e-9)).find((g) => has(g.id))?.id;
    if (group) setPicker({ group, module: "", query: "" });
    if (size === "min") setSize("normal");
  };
  const closeThen = (fn: () => void) => { setTarget(null); fn(); };

  return (
    <div ref={root} class={table ? "plan is-term" : "plan"}>
      {!table && <Overview progress={view.progress} picked={picked} onPick={pickCategory} history={history} onUndo={() => void undo()}
        showScore={showScore} setShowScore={setShowScore} />}
      {!table && <Board columns={view.columns} dragging={dragging?.code ?? null} dragCourseTerm={dragging ? dragging.offeredTerm : undefined}
        lit={lit} showScore={showScore} onOpen={openItem} onTerm={goTerm} saved={(t) => t in state.sections} />}
      {table && viewTerm && (
        <div data-zone data-term={viewTerm}>
          <TermView table={table} listed={listed} ready={ready} canEdit={canArrange} dragging={dragging?.code ?? null}
            terms={TERMS.filter((t) => t >= calendar.currentTerm || t === viewTerm || t in state.sections)}
            slot={slot} setSlot={pickSlot} setWeek={setWeek} pick={pick} setPick={setPick} pop={pop} setPop={setPop}
            wishes={state.wishes} sport={sport} onSport={(name) => void update((s) => setWishes(s, { ...(s.wishes ?? NO_WISHES), sport: name }))} canUndo={history.length > 0} onUndo={() => void undo()} onGo={goTerm} onChoose={chooseSection}
            onRemove={(row) => { setPick(null); void commit({ course: row.item.course, term: null, interdisciplinary: undefined }, viewTerm); }}
            onAuto={autoPick} onClear={() => void changeSections("选的班已清空", () => ({}))} />
        </div>
      )}
      {(!table || canArrange) && <Picker groups={view.groups} choices={choices} state={picker} setState={setPicker} size={size} setSize={setSize}
        when={when} onClearWhen={() => setSlot(null)}
        clashes={table ? (c) => c.sections.length > 0 && c.sections.every((s) => !fits(s, chosenBut(c.course.code))) : null}
        semesters={table ? [] : semesters} season={Math.min(season, Math.max(semesters.length - 1, 0))} setSeason={setSeason} offered={semester !== null}
        dragging={dragging?.code ?? null} first={picked} onOpen={openChoice} onOpenItem={openItem}
        note={`开课数据来自学校公开发布的开课表；培养方案来自你自己的教务系统，导入于 ${new Date(state.importedAt).toLocaleDateString("zh-CN")}。`} />}
      <div class="toast" role="status" data-on={toast ? "" : undefined}>
        <span>{toast}</span><button type="button" tabIndex={toast ? 0 : -1} onClick={() => void undo()}>撤销</button>
      </div>
      <CoursePanel target={target} calendar={calendar} offeredIn={viewTerm ?? calendar.currentTerm} moduleVersion={moduleVersionOf(state.profile.enrollmentYear)} onClose={() => setTarget(null)}
        onPlace={(term) => closeThen(() => {
          if (!target) return;
          const from = target.item?.term ?? null;
          const p = { course: target.course, term, interdisciplinary: creditOf(target.course, from) };
          if (canArrange && term === viewTerm) placeInTerm(p, from, null);
          else void commit(p, from);
        })}
        onRecord={(item, status: Status, score) => closeThen(() => void change(
          { kind: "record", code: item.course.code, name: item.course.name, after: `${status === "已修读" ? "已修" : status}${score === null ? "" : `，成绩 ${score}`}` },
          (s) => recordCourse(s, calendar, item.course.code, item.term, status, score)))}
        onDelete={(item) => closeThen(() => void change({ kind: "remove", code: item.course.code, name: item.course.name, after: "从规划里删掉" },
          (s) => removeCourse(s, calendar, item.course.code)).then((ok) => ok && setToast(`${item.course.name}已从规划里删掉`)))}
        onCreditTo={(item, on) => void change({ kind: "record", code: item.course.code, name: item.course.name, after: `学分算进${on ? "经法管融通" : "大类平台选修"}` },
          (s) => setInterdisciplinary(s, item.course.code, on))} />
    </div>
  );
}
