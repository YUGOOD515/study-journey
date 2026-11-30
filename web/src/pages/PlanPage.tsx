// 四年规划（移植自 timeline.html + _workspace.html + timeline.js）：学分摘要、课程库、八个学期、课程详情。
// 数据都在本地：改动直接算出新的 PlanState 存回 IndexedDB，界面立刻更新，不再等服务器。
// 编辑模式、改动记录存在 sessionStorage（关掉标签页就清空）；卡片显示偏好存在 localStorage。
// 编辑状态和显示偏好同时挂在 <html> 上（data-editing、hide-credits / hide-score），样式表靠它们切换。
import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import { moduleVersion as moduleVersionOf, stage } from "../domain/calendar";
import { addCourse, itemsOf, moveCourse, recordCourse, removeCourse, restoreCourse, setInterdisciplinary } from "../domain/plan";
import { computeProgress } from "../domain/progress";
import { buildLibrary, buildTimeline } from "../domain/timeline";
import { MoveError, type Course, type PlanItem, type PlanState, type Status, type Term } from "../domain/types";
import { publishedOfferings, semesterOf, useOfferings } from "../app/offerings";
import { useStore } from "../app/store";
import { installDrag, type DropDetail } from "../ui/drag";
import { Board, type HistoryEntry } from "./plan/Board";
import { CourseDialog, type DialogTarget } from "./plan/CourseDialog";
import { Library } from "./plan/Library";
import { Summary } from "./plan/Summary";

interface Snapshot { term: Term | null; status: Status; score: number | null }
type Entry = HistoryEntry & { before?: Snapshot; at: number };

const session = {
  get<T>(key: string, fallback: T): T {
    try { return (JSON.parse(sessionStorage.getItem(key) ?? "null") as T) ?? fallback; } catch { return fallback; }
  },
  set(key: string, value: unknown) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* 无痕模式等 */ }
  },
};
const PREF_DEFAULTS = { credits: true, score: false }; // 成绩默认不显示

function readPrefs(): typeof PREF_DEFAULTS {
  try { return { ...PREF_DEFAULTS, ...JSON.parse(localStorage.getItem("sj-card-prefs") ?? "{}") }; } catch { return { ...PREF_DEFAULTS }; }
}

export function PlanPage() {
  const { state, calendar, update, setFlash } = useStore();
  const [editing, setEditingState] = useState<boolean>(() => session.get("sj-editing", false));
  const [prefs, setPrefs] = useState(readPrefs);
  const [history, setHistory] = useState<Entry[]>(() => session.get("sj-history", []));
  const [target, setTarget] = useState<DialogTarget | null>(null);
  const terms = useMemo(() => (calendar ? [...Array(9 - calendar.currentTerm).keys()].map((i) => calendar.currentTerm + i) : []), [calendar]);
  const { version } = useOfferings(calendar, terms);

  useEffect(() => installDrag(), []);
  useEffect(() => {
    document.documentElement.dataset.editing = String(editing);
    session.set("sj-editing", editing);
  }, [editing]);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("hide-credits", !prefs.credits);
    root.classList.toggle("hide-score", !prefs.score);
  }, [prefs]);

  const view = useMemo(() => {
    if (!state || !calendar) return null;
    const items = itemsOf(state, calendar);
    const progress = computeProgress(items, state.program);
    const columns = buildTimeline(items, calendar, state.program, publishedOfferings(calendar));
    const library = buildLibrary(progress, state.program);
    const pendingTotal = library.reduce((s, sec) => s + sec.groups.reduce((g, gr) => g + gr.pending.length, 0), 0);
    return { items, progress, columns, library, pendingTotal, taken: new Set(items.map((i) => i.course.code)) };
    // version：开课数据下载好以后重算「开课表里没有找到」的提醒
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, calendar, version]);

  /** 执行一次改动；不合规则时提示，改动记录只记成功的。 */
  const change = useCallback(
    async (entry: Omit<Entry, "at">, fn: (s: PlanState) => PlanState) => {
      try {
        await update(fn);
      } catch (err) {
        if (err instanceof MoveError) return setFlash({ message: err.message, tone: "error" });
        throw err;
      }
      setFlash(null);
      setHistory((h) => {
        const next = [...h, { ...entry, at: Date.now() }].slice(-50);
        session.set("sj-history", next);
        return next;
      });
    },
    [update, setFlash],
  );

  const snap = (item: PlanItem): Snapshot => ({ term: item.term, status: item.status, score: item.score });
  const where = (term: Term | null) => (term ? stage(term) : "待安排");

  const move = useCallback((item: PlanItem, term: Term | null) => {
    if (!calendar || item.term === term) return;
    void change({ kind: "move", code: item.course.code, name: item.course.name, before: snap(item), after: `${where(item.term)} → ${where(term)}` },
      (s) => moveCourse(s, calendar, item.course.code, term));
  }, [calendar, change]);
  const add = useCallback((course: Course, term: Term) => {
    if (!calendar) return;
    void change({ kind: "add", code: course.code, name: course.name, after: `加入${where(term)}` }, (s) => addCourse(s, calendar, course, term));
  }, [calendar, change]);
  const remove = useCallback((item: PlanItem) => {
    if (!calendar) return;
    void change({ kind: "remove", code: item.course.code, name: item.course.name, before: snap(item), after: item.course.inProgram ? "移回课程库" : "删除" },
      (s) => removeCourse(s, calendar, item.course.code));
  }, [calendar, change]);
  const record = useCallback((item: PlanItem, status: Status, score: number | null) => {
    if (!calendar) return;
    void change({ kind: "record", code: item.course.code, name: item.course.name, before: snap(item), after: `${status}${score === null ? "" : `，成绩 ${score}`}` },
      (s) => recordCourse(s, calendar, item.course.code, item.term, status, score));
  }, [calendar, change]);

  async function undo() {
    const last = history[history.length - 1];
    if (!last || !calendar) return;
    try {
      await update((s) => {
        if (last.kind === "add") return removeCourse(s, calendar, last.code);
        const b = last.before!;
        if (last.kind === "remove") return restoreCourse(s, calendar, last.code, b.term, b.status, b.score);
        return recordCourse(s, calendar, last.code, b.term, b.status, b.score);
      });
    } catch (err) {
      setFlash({ message: err instanceof Error ? err.message : "撤销失败。", tone: "error" });
    }
    const next = history.slice(0, -1);
    setHistory(next);
    session.set("sj-history", next);
  }

  // 拖拽放下：拖回课程库 = 待安排
  useEffect(() => {
    const onDrop = (e: Event) => {
      const { code, term } = (e as CustomEvent<DropDetail>).detail;
      const item = view?.items.find((i) => i.course.code === code);
      if (item) move(item, term === "pending" ? null : Number(term));
    };
    document.addEventListener("plan:drop", onDrop);
    return () => document.removeEventListener("plan:drop", onDrop);
  }, [view, move]);

  // 编辑模式里 Ctrl / ⌘ + Z 撤销（输入框里、弹窗打开时不拦截）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey && editing && !target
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
  const mv = moduleVersionOf(state.profile.enrollmentYear);
  const [searchSemester, searchIsReference] = semesterOf(calendar, calendar.currentTerm);
  const warningOf = (item: PlanItem) => view.columns.find((c) => c.term === item.term)?.cards.find((c) => c.item.course.code === item.course.code)?.warning ?? null;
  const open = (item: PlanItem) => setTarget({ kind: "item", item, warning: warningOf(item) });
  const closeThen = (fn: () => void) => { setTarget(null); fn(); };

  return (
    <>
      <Summary progress={view.progress} />
      <div class="mt-8 grid items-start gap-8 lg:grid-cols-[320px_minmax(0,1fr)] xl:grid-cols-[340px_minmax(0,1fr)]">
        <Library sections={view.library} pendingTotal={view.pendingTotal} searchSemester={searchSemester} searchIsReference={searchIsReference}
          takenCodes={view.taken} moduleVersion={mv} onOpen={open} onAddOffer={(course) => setTarget({ kind: "add", course })} />
        <Board columns={view.columns} editing={editing} setEditing={setEditingState} prefs={prefs}
          setPref={(key, on) => {
            const next = { ...prefs, [key]: on };
            setPrefs(next);
            try { localStorage.setItem("sj-card-prefs", JSON.stringify(next)); } catch { /* ignore */ }
          }}
          history={history} onUndo={() => void undo()} onOpen={open} onRemove={remove} />
      </div>
      <CourseDialog target={target} calendar={calendar} editing={editing} moduleVersion={mv} onClose={() => setTarget(null)}
        onMove={(item, term) => closeThen(() => move(item, term))}
        onAdd={(course, term) => closeThen(() => add(course, term))}
        onRecord={(item, status, score) => closeThen(() => record(item, status, score))}
        onRemove={(item) => closeThen(() => remove(item))}
        onEnterEdit={() => setEditingState(true)}
        onCreditTo={(item, on) => void update((s) => setInterdisciplinary(s, item.course.code, on))} />
      <p class="mt-16 border-t border-line pt-4 text-xs text-ink-2">
        开课数据来自学校公开发布的开课表；你的培养方案来自你自己的教务系统（{state.program.name}，导入于 {new Date(state.importedAt).toLocaleDateString("zh-CN")}）。
      </p>
    </>
  );
}
