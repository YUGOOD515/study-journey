// 某个学期的排课：左边是这学期的课，右边是一周的课表。从四年时间轴点学期进来，底部还是同一个选课区。
// 点一门课（或把课拖起来），课表上用虚线标出它能上的时间：点一下选上（有几位老师时先挑），或者直接拖过去。
// 点空白的格子，选课区只列那个时间能上的课。
import { useEffect, useState } from "preact/hooks";
import { stage } from "../../domain/calendar";
import { formatCredits } from "../../domain/format";
import { DAY_NAMES } from "../../domain/offerings";
import { isLocked } from "../../domain/plan";
import { isPlanOnly } from "../../domain/program";
import { isSport, sportsIn } from "../../domain/sport";
import { PERIOD_GROUPS, PERIODS, type Block, type CourseRow, type Timetable } from "../../domain/timetable";
import type { ArrangeWishes, Term } from "../../domain/types";
import { buttonClass, Icon } from "../../ui/ui";
import { CourseName } from "./Board";
import { SectionPop } from "./SectionPop";
import { ArrangeDialog } from "./ArrangeDialog";

/** 课表上点中的空格 */
export interface Slot { day: number; period: number }
/** 同一天同样节次的候选班合成一块，用这个 id 对上拖拽的落点 */
export const slotId = (day: number, b: Block) => `${day}-${b.start}-${b.end}`;
export function findSlot(table: Timetable, id: string): Block | null {
  for (const [day, blocks] of table.blocks) for (const b of blocks) if (b.ghost && slotId(day, b) === id) return b;
  return null;
}
export const UNTIMED = "untimed";
const TODO = "还没选班";

const NARROW = "(max-width: 1159px)";
function useNarrow(): boolean {
  const [on, setOn] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const q = matchMedia(NARROW), change = () => setOn(q.matches);
    q.addEventListener("change", change);
    return () => q.removeEventListener("change", change);
  }, []);
  return on;
}

export function TermView({ table, listed, terms, ready, canEdit, dragging, slot, setSlot, setWeek, pick, setPick, pop, setPop,
  wishes, sport, onSport, canUndo, onUndo, onGo, onChoose, onRemove, onAuto, onClear }: {
  table: Timetable;
  /** 列在左边的课。正在从选课区拖、还没放进来的那门不算 */
  listed: CourseRow[];
  /** 能切换的学期 */
  terms: Term[];
  ready: boolean;
  canEdit: boolean;
  dragging: string | null;
  slot: Slot | null;
  setSlot(slot: Slot | null): void;
  setWeek(week: number | null): void;
  pick: string | null;
  setPick(code: string | null): void;
  pop: string | null;
  setPop(id: string | null): void;
  wishes: ArrangeWishes | undefined;
  /** 体育专项上什么项目；null = 不知道或不限 */
  sport: string | null;
  onSport(name: string): void;
  canUndo: boolean;
  onUndo(): void;
  /** null = 回到四年 */
  onGo(term: Term | null): void;
  onChoose(code: string, seq: string | null): void;
  onRemove(row: CourseRow): void;
  /** redo = 选好的也重新选 */
  onAuto(wishes: ArrangeWishes, redo: boolean): void;
  onClear(): void;
}) {
  const { term } = table;
  const [asking, setAsking] = useState(false);
  const movable = listed.filter((r) => r.sections.length && !isLocked(r.item));
  const unplaced = listed.filter((r) => r.sections.length && !r.chosen);
  // 开课表还没到，说不准哪门没开课，先不分组
  const groups: [string, CourseRow[]][] = !table.semester ? [["", listed]] : [
    [TODO, unplaced], ["已选班", listed.filter((r) => r.chosen)], ["课表里没有", listed.filter((r) => !r.sections.length)],
  ];
  const link = (t: Term | null) => (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    onGo(t);
  };
  const note = !ready ? "正在下载开课表…" : !table.semester ? `没拿到 ${table.label}的开课表，暂时排不了时间。可以刷新再试。`
    : table.isReference ? `${table.label}的开课表还没发布，先按${table.semester.label}的试排。` : null;

  return (
    <section class="tt" aria-label={`${stage(term)}的课表`}>
      <div class="tt-bar">
        <a href="/" class="tool tt-back" onClick={link(null)}><Icon name="chevron-left" size={14} />四年规划</a>
        <nav class="tt-terms" aria-label="换学期">
          {terms.map((t) => (
            <a key={t} href={`/?term=${t}`} aria-current={t === term ? "page" : undefined} onClick={link(t)}>{stage(t)}</a>
          ))}
        </nav>
        <div class="tt-tools">
          {canUndo && <button type="button" class="tool tt-undo" onClick={onUndo} title="撤销，Ctrl + Z" aria-label="撤销"><Icon name="undo-2" size={14} /><span>撤销</span></button>}
          {canEdit && table.chosen.size > 0 && <button type="button" class="tool" onClick={onClear}>清空选班</button>}
          <Weeks table={table} setWeek={setWeek} />
          {canEdit && movable.length > 0 && (
            <button type="button" class={buttonClass(unplaced.length ? "primary" : "secondary")} aria-haspopup="dialog" onClick={() => { setPick(null); setPop(null); setAsking(true); }}>开始自动排课</button>
          )}
        </div>
      </div>
      <div class="tt-body">
        <div class="tt-side">
          <h2 class="tt-sum num"><b>{listed.length} 门课</b><b>{formatCredits(listed.reduce((n, r) => n + r.item.course.credits, 0))} 学分</b></h2>
          {note && <p class="tt-note" role="status">{note}</p>}
          <div class="tt-list">
            {groups.map(([name, rows]) => rows.length > 0 && (
              <section key={name} class="tt-group">
                {name && <h3 class={name === TODO ? "is-todo" : undefined}>{name}</h3>}
                <ul>
                  {rows.map((r) => (
                    <li key={r.item.course.code}>
                      <CourseLine row={r} known={Boolean(table.semester)} on={pick === r.item.course.code} slot={dragging === r.item.course.code} canEdit={canEdit}
                        onPick={() => { setPop(null); setSlot(null); setPick(pick === r.item.course.code ? null : r.item.course.code); }}
                        sport={sport} onSport={onSport} clash={pick === r.item.course.code ? table.pick?.groups[0]?.conflicts ?? [] : []}
                        onChoose={(seq) => onChoose(r.item.course.code, seq)} onUntimed={() => setPop(UNTIMED)} onRemove={() => onRemove(r)} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {!listed.length && <p class="tt-empty">{canEdit ? "还没排课。从下面的选课区拖一门进来。" : "这学期没有课。"}</p>}
          </div>
        </div>
        <Grid table={table} canEdit={canEdit} slot={slot} setSlot={setSlot} setPick={setPick} pop={pop} setPop={setPop} onChoose={onChoose} />
      </div>
      {pop && table.pick && !dragging && <SectionPop key={pop + table.pick.row.item.course.code} id={pop} pick={table.pick}
        groups={pop === UNTIMED ? table.pick.groups.filter((g) => !g.meetings.length) : findSlot(table, pop)?.groups ?? []}
        title={pop === UNTIMED ? "不排时间" : `${findSlot(table, pop)?.meeting.short ?? ""} 节`} onClose={() => setPop(null)} onChoose={onChoose} />}
      {asking && <ArrangeDialog rows={movable} wishes={wishes} sport={sport} onClose={() => setAsking(false)}
        onArrange={(w, redo) => { setAsking(false); onAuto(w, redo); }} />}
    </section>
  );
}

function Weeks({ table, setWeek }: { table: Timetable; setWeek(week: number | null): void }) {
  const { week, maxWeek } = table;
  return (
    <div class="tt-weeks" role="group" aria-label="看哪一周">
      <button type="button" aria-label="上一周" disabled={!week || week <= 1} onClick={() => setWeek(week! - 1)}><Icon name="chevron-left" size={14} /></button>
      <select aria-label="看哪一周" value={week ?? ""} onChange={(e) => setWeek(Number(e.currentTarget.value) || null)}>
        <option value="">全部周次</option>
        {Array.from({ length: maxWeek }, (_, i) => i + 1).map((w) => <option key={w} value={w}>第 {w} 周</option>)}
      </select>
      <button type="button" aria-label="下一周" disabled={Boolean(week && week >= maxWeek)} onClick={() => setWeek((week ?? 0) + 1)}><Icon name="chevron-right" size={14} /></button>
    </div>
  );
}

/** 一门课一行，和四年规划里的课块一个样；时间和老师看右边的课表，点开这一行也会写出来 */
function CourseLine({ row, known, on, slot, canEdit, sport, onSport, clash, onPick, onChoose, onUntimed, onRemove }: {
  row: CourseRow;
  /** 这学期的开课表拿到了没有 */
  known: boolean;
  on: boolean; slot: boolean; canEdit: boolean;
  sport: string | null; onSport(name: string): void;
  /** 只有一个班、还没选时：它和哪些已选的课撞时间 */
  clash: readonly string[];
  onPick(): void; onChoose(seq: string): void; onUntimed(): void; onRemove(): void;
}) {
  const { course } = row.item, { chosen, sections, conflicts } = row;
  const times = chosen?.meetings.map((m) => m.short).join("、");
  const sports = isSport(course.name) ? sportsIn(sections) : [];
  const mySport = sport && sports.includes(sport) ? sport : null;
  const noClass = isPlanOnly(course) || course.category === "practice_education";
  const missing = known && !sections.length && !noClass;
  const status = missing ? "这学期的开课表里没有" : !known && !noClass ? "还没有上课时间" : !sections.length ? "不用选班"
    : !chosen ? !canEdit ? "没有选班记录" : `${mySport ? `${mySport}有 ${sections.filter((s) => s.group === mySport).length} 个班` : `${sections.length} 个班可选`}${row.mine.length ? "，有本班" : ""}，点虚线框选时间`
    : conflicts.length ? `和${conflicts.join("、")}撞时间` : `${times ? `${times}，` : ""}${chosen.teacherLabel}`;
  const only = !chosen && canEdit && sections.length === 1 ? sections[0]! : null;
  const shown = chosen ?? only; // 定下来的班，或者只有这一个班：老师、周次、地点直接写出来
  const clashes = chosen ? conflicts : only ? clash : [];
  const untimed = only ? 0 : sections.filter((s) => !s.meetings.length).length;
  return (
    <div class={`tt-course${on ? " is-on" : ""}`}>
      <button type="button" class={`tt-line${slot ? " is-slot" : ""}`} data-drag={canEdit ? "" : undefined} data-code={course.code} data-flip={course.code}
        aria-expanded={on} title={`${course.name}，${status}`} onClick={onPick}>
        <CourseName name={course.name} />
        {(missing || conflicts.length > 0) && <Icon name="triangle-alert" size={14} class="row-warn" />}
        <span class="row-num num">{formatCredits(course.credits)}</span>
      </button>
      {on && (
        <div class="tt-more">
          {shown ? (
            <dl class="num">
              <dt>老师</dt><dd>{shown.teacherLabel}</dd>
              <dt>上课</dt><dd>{shown.meetings.length ? shown.meetings.map((m) => <p key={m.label}>{m.short} 节，{m.where}</p>) : "线上课程或时间待定"}</dd>
            </dl>
          ) : <p>{status}</p>}
          {canEdit && !chosen && sports.length > 1 && (
            <label class="tt-sport">项目
              <select class="fb-input" value={mySport ?? ""} onChange={(e) => onSport(e.currentTarget.value)}>
                <option value="">不限</option>
                {sports.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
          )}
          {clashes.length > 0 && <p class="is-warn">和{clashes.join("、")}撞时间</p>}
          {canEdit && (only || untimed > 0 || !isLocked(row.item)) && (
            <div>
              {only && <button type="button" onClick={() => onChoose(only.seq)}>选这个班</button>}
              {untimed > 0 && <button type="button" onClick={onUntimed}>{untimed} 个不排时间的班</button>}
              {!isLocked(row.item) && <button type="button" onClick={onRemove}>移出这学期</button>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 第 p 节的上沿。上午、下午、晚上之间空一点 */
const top = (p: number) => `calc(var(--p) * ${p - 1} + ${p > 9 ? 12 : p > 5 ? 6 : 0}px)`;
const height = (b: Block) => `calc(var(--p) * ${b.end - b.start + 1} + ${(b.start <= 5 && b.end > 5 ? 6 : 0) + (b.start <= 9 && b.end > 9 ? 6 : 0) - 3}px)`;

function Grid({ table, canEdit, slot, setSlot, setPick, pop, setPop, onChoose }: {
  table: Timetable; canEdit: boolean;
  slot: Slot | null; setSlot(slot: Slot | null): void; setPick(code: string | null): void; pop: string | null; setPop(id: string | null): void;
  onChoose(code: string, seq: string | null): void;
}) {
  const narrow = useNarrow();
  const { pick } = table;
  const busy = (d: number) => (table.blocks.get(d)?.length ?? 0) > 0;
  const days = narrow ? table.days.filter((d) => d < 6 || busy(d)) : table.days; // 手机上周末没课就不占地方
  const seen = new Map<string, number>();
  const tapCell = (day: number, period: number) => {
    if (pick) { setPick(null); setPop(null); }
    else setSlot(slot?.day === day && slot.period === period ? null : { day, period });
  };
  return (
    <div class="tt-grid" style={{ gridTemplateColumns: `24px ${days.map((d) => (d < 6 || busy(d) ? "minmax(0, 1fr)" : "minmax(0, .5fr)")).join(" ")}` }}>
      <div />
      {days.map((d) => <div key={d} class="tt-day">周{DAY_NAMES[d - 1]}</div>)}
      <div class="tt-col tt-periods" aria-hidden="true">
        {PERIODS.map((p) => <span key={p} class="num" style={{ top: top(p) }}>{p}</span>)}
      </div>
      {days.map((d) => (
        <div key={d} class="tt-col">
          {PERIOD_GROUPS.map(([name, first, last]) => <i key={name} class="tt-part" style={{ top: top(first), height: `calc(var(--p) * ${last - first + 1})` }} />)}
          {canEdit && table.semester && PERIODS.map((p) => {
            const on = slot?.day === d && slot.period === p;
            return <button key={p} type="button" class={`tt-cell${on ? " is-on" : ""}`} style={{ top: top(p) }} tabIndex={pick ? -1 : 0} aria-pressed={on}
              aria-label={`周${DAY_NAMES[d - 1]}第 ${p} 节，看这个时间能上的课`} onClick={() => tapCell(d, p)} />;
          })}
          {(table.blocks.get(d) ?? []).map((b) => {
            const box = { top: top(b.start), height: height(b), left: `${(b.lane / b.lanes) * 100}%`, width: `calc(${100 / b.lanes}% - 2px)` };
            if (b.ghost) {
              const id = slotId(d, b), opts = b.options, chosen = b.groups.some((g) => g.chosen);
              // 选中的班，或者这个时间只有一个能选的（体育专项只数同项目的）：直接写老师、周次、地点
              const same = opts.filter((o) => o.sameSport), mainly = same.length ? same : opts;
              const sole = (opts.find((o) => o.chosen) ?? (mainly.length === 1 ? mainly[0] : null))?.section;
              const teacher = sole?.teacherLabel, at = sole?.meetings.find((m) => m.day === d && m.periods.includes(b.start));
              const sporty = Boolean(pick?.groups.some((g) => g.sameSport));
              const hint = chosen ? "已选" : b.conflict ? "撞时间" : b.groups.some((g) => g.mine) ? "本班" : "";
              return (
                <button key={id} type="button" data-slot={id} data-land={chosen ? "" : undefined} data-code={b.code} style={box} aria-haspopup="dialog"
                  class={`tt-ghost${b.conflict ? " is-warn" : ""}${chosen ? " is-chosen" : ""}${sporty && !same.length ? " is-other" : ""}${pop === id ? " is-open" : ""}`}
                  title={`${b.groups.map((g) => g.label).join("；")}${teacher ? `，${teacher}` : ""}${at ? `，${at.where}` : ""}${b.conflict ? "，会和已选的课撞时间" : ""}`} onClick={() => (opts.length === 1 && !chosen ? onChoose(b.code, opts[0]!.section.seq) : setPop(pop === id ? null : id))}>
                  <b class="tt-ghost-name">{b.name}</b><b>{teacher ?? (same.length ? `${same[0]!.section.group} ${same.length} 个班` : `${opts.length} 个班`)}</b>{hint && <span>{hint}</span>}{at && <span class="tt-where">{at.where}</span>}
                </button>
              );
            }
            const n = (seen.get(b.code) ?? 0) + 1;
            seen.set(b.code, n);
            const weeks = !table.week && b.meeting.weeks.length < 16 ? `${b.meeting.weeksLabel}，` : "";
            return (
              <button key={`${b.code}-${n}`} type="button" class={`tt-block${b.conflict ? " is-warn" : ""}${pick ? " is-dim" : ""}`} style={box}
                data-drag={canEdit ? "" : undefined} data-land={n === 1 ? "" : undefined} data-code={b.code}
                title={[b.name, b.section.teacherLabel, b.meeting.label, b.meeting.location, b.conflict && "撞时间"].filter(Boolean).join("，")}
                onClick={() => { setPop(null); setSlot(null); setPick(b.code); }}>
                <b>{b.name}</b><span>{weeks}{b.section.teacherLabel}</span>{b.meeting.location && <span class="tt-room">{b.meeting.location}</span>}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
