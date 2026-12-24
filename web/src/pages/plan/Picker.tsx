// 选课区：固定在页面底部。上面一排是还要选的几组（必修没排的、各类选修），下面是这一组能挑的课，拖到学期里或点开选学期。
// 已经排好的课也列出来，写明在哪个学期；这一组修满了就放在最前面。
// 通识选修按板块翻；搜索不分组，名称、课程号、老师都能搜。整块也是「移出」的放置区。
import { useEffect, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { stage, stageRange, allowedTerms } from "../../domain/calendar";
import { CROSS_MODULE, filterChoices, filterPlaced, modulesOf, OTHER_GROUP, REQUIRED_GROUP, type Choice, type ChoiceGroup } from "../../domain/choose";
import { formatCredits } from "../../domain/format";
import type { Semester } from "../../domain/offerings";
import type { CategoryCode, PlanItem, Status } from "../../domain/types";
import { Icon } from "../../ui/ui";
import { CourseName } from "./Board";

const LIMIT = 60;
const PLACED: Record<Status, string> = { 未修读: "计划", 计划修读: "计划", 正在修读: "在修", 已修读: "已修", 未通过: "未通过" };
export type PickerSize = "min" | "normal" | "tall";
export interface PickerState { group: string; module: string; query: string }

/** 「2026 秋」→「2026 年秋季」 */
const seasonName = (label: string) => label.replace(/^(\d+) (.)$/, "$1 年$2季");

export function Picker({ groups, choices, state, setState, size, setSize, semesters, season, setSeason, offered, dragging, first, note, when, onClearWhen, clashes, onOpen, onOpenItem }: {
  groups: ChoiceGroup[];
  choices: Choice[];
  state: PickerState;
  setState(next: PickerState): void;
  size: PickerSize;
  setSize(size: PickerSize): void;
  /** 可以翻的开课表（秋季、春季各一份） */
  semesters: Semester[];
  season: number;
  setSeason(index: number): void;
  /** 有没有可以查的开课表 */
  offered: boolean;
  dragging: string | null;
  /** 点了哪一类学分：这一类的课排在最前 */
  first: CategoryCode | null;
  note: string;
  /** 只看课表上这个时间能上的课，如「周三第 3 节」 */
  when: string | null;
  onClearWhen(): void;
  /** 排某个学期的课表时：这门课的每个班都和已选的撞时间 */
  clashes: ((c: Choice) => boolean) | null;
  onOpen(choice: Choice, anchor: HTMLElement): void;
  onOpenItem(item: PlanItem, anchor: HTMLElement): void;
}) {
  const pool = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const group = groups.find((g) => g.id === state.group) ?? groups[0]!;
  const { module, query } = state;
  const list = useMemo(() => {
    const found = filterChoices(choices, group.id, module, query);
    return first && !query ? found.sort((a, b) => Number(b.course.category === first) - Number(a.course.category === first)) : found;
  }, [choices, group.id, module, query, first]);
  const modules = useMemo(() => modulesOf(choices, group), [choices, group]);
  const shown = list.slice(0, LIMIT);
  // 挑某个时间的课时，已经排好的不用看
  const placed = useMemo(() => (when ? [] : filterPlaced(groups, group, module, query)), [groups, group, module, query, when]);
  // 点开这一组时修满了就先看排好的。只在翻组时定，免得刚拖满一门整页跳位置
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const placedFirst = useMemo(() => group.missing <= 1e-9, [group.id]) && !query;

  // 每一组各记各的滚动位置：拖课时临时翻到别的组，翻回来还在原处
  const scrolled = useRef(new Map<string, number>());
  const page = `${group.id}/${module}/${query}/${season}/${when}`;
  useLayoutEffect(() => { pool.current?.scrollTo(0, scrolled.current.get(page) ?? 0); }, [page]);
  // 标签放不下时，选中的那个滚到看得见的地方
  useEffect(() => {
    const strip = tabs.current, on = strip?.querySelector<HTMLElement>("[aria-selected=true]");
    if (strip && on) strip.scrollTo({ left: on.offsetLeft, behavior: "smooth" });
  }, [group.id]);

  const meta = (c: Choice) => {
    // 不属于眼前这一组的，前面写上它是哪一类
    const cross = c.course.nature === CROSS_MODULE;
    const other = c.groups[0] !== group.id || (cross && module !== CROSS_MODULE);
    const kind = cross ? CROSS_MODULE : groups.find((g) => g.id === c.groups[0])?.name;
    const own = `${other && kind ? `${kind}，` : ""}${clashes?.(c) ? "撞时间，" : ""}`;
    if (c.course.inProgram && !(clashes && c.sections.length)) { // 排课表时更想知道什么时候上
      const terms = allowedTerms(c.course.offeredTerm);
      return own + (terms.length < 8 ? `建议${stageRange(terms)}` : "学期不限");
    }
    const [s] = c.sections;
    if (!s) return `${own}这学期没有开课`;
    const time = s.meetings.length ? `${s.meetings.slice(0, 2).map((m) => m.short).join("、")} 节` : "线上或时间待定";
    return own + (c.sections.length > 1 ? `${c.sections.length} 个班，${time}等` : `${time}，${s.teacherLabel}`);
  };
  const empty = when ? `${when}没有这一类的课，换一类看看。` : query ? (placed.length ? "" : "没有找到，换个词试试。") : group.id === REQUIRED_GROUP ? (group.missing ? "没通过的必修还没排重修，点开课程选学期。" : "必修都排好了。")
    : offered ? "这一类没有别的课可选了。" : "开课表还没下载好，连上网后刷新一下。";

  const placedList = placed.length > 0 && (
    <>
      <h3 class="pool-title">已经排好的 <span class="num">{placed.length}</span> 门</h3>
      {placed.map((i) => (
        <button key={`placed-${i.course.code}`} type="button" class="pick-card is-placed" title={i.course.name} onClick={(e) => onOpenItem(i, e.currentTarget)}>
          <CourseName name={i.course.name} />
          <span class="row-num num">{formatCredits(i.course.credits)}</span>
          <span class="pick-meta">{stage(i.term!)}，{PLACED[i.status]}</span>
        </button>
      ))}
    </>
  );

  return (
    <section class={`dock is-${size}`} data-zone data-term="0" aria-label="选课">
      <div class="dock-inner">
        <div class="dock-head">
          <div class="dock-tabs" role="tablist" aria-label="还要选的课" ref={tabs}>
            {groups.map((g) => {
              const need = g.missing > 1e-9;
              return (
                <button key={g.id} type="button" role="tab" aria-selected={!query && g === group} class={`dock-tab${need ? " is-need" : ""}`}
                  onClick={() => { setState({ group: g.id, module: "", query: "" }); if (size === "min") setSize("normal"); }}>
                  {g.name}<b class="num">{g.id === REQUIRED_GROUP ? (need ? `${g.missing} 门没排` : "已够") : g.id === OTHER_GROUP ? `${g.pending.length} 门` : need ? `还差 ${formatCredits(g.missing)} 学分` : "已够"}</b>
                </button>
              );
            })}
          </div>
          <div class="dock-size">
            {size !== "tall" && <button type="button" onClick={() => setSize(size === "min" ? "normal" : "tall")}>展开</button>}
            {size !== "min" && <button type="button" onClick={() => setSize(size === "tall" ? "normal" : "min")}>收起</button>}
          </div>
        </div>
        <div class="dock-body" inert={size === "min"}>
          <div class="dock-tools">
            {when && <button type="button" class="dock-when" onClick={onClearWhen} aria-label={`只看${when}能上的课，点一下取消`}>{when}<Icon name="x" size={12} /></button>}
            {semesters.length > 0 && (
              <label class="dock-season">
                <span class="sr-only">看哪个学期的开课表</span>
                <select value={String(season)} onChange={(e) => setSeason(Number(e.currentTarget.value))}>
                  {semesters.map((s, i) => <option key={s.id} value={String(i)}>{seasonName(s.label)}开课表</option>)}
                </select>
              </label>
            )}
            {modules.length > 0 && !query && (
              <div class="dock-modules">
                {["", ...modules].map((m) => {
                  const credits = group.modules.get(m) ?? 0;
                  return (
                    <button key={m} type="button" aria-pressed={module === m} onClick={() => setState({ ...state, module: m })}
                      title={m && credits ? `已经排了 ${formatCredits(credits)} 学分` : undefined}>
                      {m || "全部"}{m && credits > 0 && <span class="num"> {formatCredits(credits)}</span>}
                    </button>
                  );
                })}
              </div>
            )}
            <input type="search" class="dock-search" placeholder="搜课名、老师或课程号" aria-label="搜课名、老师或课程号" autocomplete="off"
              value={query} onInput={(e) => setState({ ...state, query: e.currentTarget.value, module: "" })} />
          </div>
          <div class="pool" ref={pool} onScroll={(e) => scrolled.current.set(page, e.currentTarget.scrollTop)}>
            {placedFirst && placedList}
            {placed.length > 0 && shown.length > 0 && <h3 class="pool-title">还可以选的</h3>}
            {shown.map((c) => (
              <button key={c.course.code} type="button" class={`pick-card${dragging === c.course.code ? " is-slot" : ""}`}
                data-drag data-code={c.course.code} data-flip={c.course.code} title={c.course.name} onClick={(e) => onOpen(c, e.currentTarget)}>
                <CourseName name={c.course.name} />
                <span class="row-num num">{formatCredits(c.course.credits)}</span>
                <span class="pick-meta">{meta(c)}</span>
              </button>
            ))}
            <p class="pool-note">
              {!list.length ? (placedFirst && placed.length ? "" : empty) : list.length > shown.length ? `还有 ${list.length - shown.length} 门，${modules.length && !module ? "选一个板块或" : ""}搜课名就能找到。` : ""}
            </p>
            {!placedFirst && placedList}
            <p class="pool-note">{note}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
