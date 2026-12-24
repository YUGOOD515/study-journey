// 四年规划：上面看学分和八个学期，下面选课。课随时能拖、能点开换学期，每一步都能撤销，不分「查看 / 编辑」。
// 数据都在本地：改动直接算出新的 PlanState 存回 IndexedDB。拖动时先按「放在那里」算一遍给同学看（preview），松手才保存。
// 改动记录存在 sessionStorage（关掉标签页就清空）；右边显示学分还是成绩存在 localStorage。
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { allowedTerms, moduleVersion as moduleVersionOf, stage, stageRange } from "../domain/calendar";
import { buildChoices, choiceGroups, groupForCategory, groupsOf, OTHER_GROUP, type Choice } from "../domain/choose";
import { COUNT_TO_INTERDISCIPLINARY, itemsOf, placeCourse, recordCourse, removeCourse, restoreSnapshot, setInterdisciplinary, snapshotCourse, type CourseSnapshot } from "../domain/plan";
import { computeProgress } from "../domain/progress";
import { buildTimeline } from "../domain/timeline";
import { MoveError, type CategoryCode, type Course, type PlanItem, type PlanState, type Status, type Term } from "../domain/types";
import { publishedOfferings, semesterOf, upcomingTerm, useOfferings } from "../app/offerings";
import { readHistory, writeHistory, type HistoryEntry } from "../app/history";
import { useStore } from "../app/store";
import { installDrag, type DragHandlers } from "../ui/drag";
import { useFlip } from "../ui/motion";
import { Board } from "./plan/Board";
import { CoursePanel, type PanelTarget } from "./plan/CoursePanel";
import { Overview } from "./plan/Overview";
import { Picker, type PickerSize, type PickerState } from "./plan/Picker";

const PREFS = "sj-card-prefs";
const narrow = () => matchMedia("(max-width: 1159px)").matches;

function readShowScore(): boolean {
  try { return (JSON.parse(localStorage.getItem(PREFS) ?? "{}") as { score?: boolean }).score === true; } catch { return false; }
}

/** 一次「放到哪里」：预览和真正保存用的是同一份 */
interface Placement { course: Course; term: Term | null; interdisciplinary: boolean | undefined }

export function PlanPage() {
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
  const terms = useMemo(() => (calendar ? [...Array(9 - calendar.currentTerm).keys()].map((i) => calendar.currentTerm + i) : []), [calendar]);
  const { version } = useOfferings(calendar, terms);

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
  const semester = semesters[season] ?? semesters[0] ?? null;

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
  const change = useCallback(async (entry: Omit<HistoryEntry, "before">, fn: (s: PlanState) => PlanState) => {
    let before: CourseSnapshot | undefined;
    capture();
    try {
      await update((s) => {
        before = snapshotCourse(s, entry.code);
        return fn(s);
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
    await update((s) => restoreSnapshot(s, last.code, last.before));
    setHistory(rest);
    setToast(null);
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
      setDragging(course);
      if (from !== null) {
        if (size === "tall") setSize("normal");
      } else if (narrow()) {
        setSize("min");
        root.current?.querySelector(".timeline")?.scrollIntoView({ block: "start", behavior: "smooth" });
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
    drop(ok) {
      const d = drag.current;
      drag.current = null;
      if (!d) return;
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
      if (e.key === "Escape" && !target && !drag.current) setPicked(null);
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey && !target
        && !(e.target as Element).closest?.("input, textarea")) {
        e.preventDefault();
        void undo();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  // 点菜单外面关掉菜单
  useEffect(() => {
    const close = (e: MouseEvent) => document.querySelectorAll<HTMLDetailsElement>("details.menu[open]").forEach((m) => {
      if (!m.contains(e.target as Node)) m.open = false;
    });
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, []);

  if (!state || !calendar || !view) return null;
  const setShowScore = (on: boolean) => {
    setShowScoreState(on);
    try { localStorage.setItem(PREFS, JSON.stringify({ score: on })); } catch { /* 无痕模式等 */ }
  };
  const pick = (category: CategoryCode) => {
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
  const closeThen = (fn: () => void) => { setTarget(null); fn(); };

  return (
    <div ref={root} class="plan">
      <Overview progress={view.progress} picked={picked} onPick={pick} history={history} onUndo={() => void undo()}
        showScore={showScore} setShowScore={setShowScore} />
      <Board columns={view.columns} dragging={dragging?.code ?? null} dragCourseTerm={dragging ? dragging.offeredTerm : undefined}
        lit={lit} showScore={showScore} onOpen={openItem} />
      <Picker groups={view.groups} choices={view.choices} state={picker} setState={setPicker} size={size} setSize={setSize}
        semesters={semesters} season={Math.min(season, Math.max(semesters.length - 1, 0))} setSeason={setSeason}
        dragging={dragging?.code ?? null} first={picked} onOpen={openChoice}
        note={`开课数据来自学校公开发布的开课表；培养方案来自你自己的教务系统，导入于 ${new Date(state.importedAt).toLocaleDateString("zh-CN")}。`} />
      <div class="toast" role="status" data-on={toast ? "" : undefined}>
        <span>{toast}</span><button type="button" tabIndex={toast ? 0 : -1} onClick={() => void undo()}>撤销</button>
      </div>
      <CoursePanel target={target} calendar={calendar} moduleVersion={moduleVersionOf(state.profile.enrollmentYear)} onClose={() => setTarget(null)}
        onPlace={(term) => closeThen(() => target && void commit(
          { course: target.course, term, interdisciplinary: creditOf(target.course, target.item?.term ?? null) }, target.item?.term ?? null))}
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
