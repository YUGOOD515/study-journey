// 八个学期：一条线贯通四年，走过的深色、本学期蓝色、往后浅色。宽屏八列并排；窄屏一屏一个学年，左右滑动或点年级切换。
// 课程一行一门：左边名称，右边学分（或成绩）。没通过的课不特别标出来，和别的课一样；重修前的那一次不能拖、不能点。
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { allowedTerms } from "../../domain/calendar";
import { formatCredits } from "../../domain/format";
import type { Card, TermColumn } from "../../domain/timeline";
import type { PlanItem } from "../../domain/types";
import { Roll } from "../../ui/motion";
import { Icon } from "../../ui/ui";

const YEARS = ["大一", "大二", "大三", "大四"];

/** 「高等数学(1)」「证券投资分析(实验)」：地方不够时省略号加在前半截，括号留着，不然几门分不清 */
export function CourseName({ name }: { name: string }) {
  const tail = /[(（]([0-9一二三四]{1,2}|实验)[)）]$/.exec(name)?.[0] ?? "";
  return <span class="course-name"><span>{name.slice(0, name.length - tail.length)}</span>{tail && <i>{tail}</i>}</span>;
}

export function Board({ columns, dragging, dragCourseTerm, lit, showScore, onOpen, onTerm, saved }: {
  columns: TermColumn[];
  /** 正在拖的课程号：它的位置留空，由浮起的副本代替 */
  dragging: string | null;
  /** 正在拖的课在培养方案里的建议学期；这几列标上「建议」 */
  dragCourseTerm: string | null | undefined;
  /** 只亮这些课（点了某一类学分，或在搜索）；null = 全部正常显示 */
  lit: ((item: PlanItem) => boolean) | null;
  showScore: boolean;
  onOpen(item: PlanItem, anchor: HTMLElement): void;
  /** 打开这个学期的课表 */
  onTerm(term: number): void;
  /** 过去的学期存过选的班，课表才有得看 */
  saved(term: number): boolean;
}) {
  const board = useRef<HTMLDivElement>(null);
  const current = columns.findIndex((c) => c.isCurrent);
  const [year, setYear] = useState(Math.floor(Math.max(current, 0) / 2));
  const [perPage, setPerPage] = useState(1); // 窄屏一屏放得下几个学年
  const suggested = dragCourseTerm === undefined ? [] : allowedTerms(dragCourseTerm);
  const rows = Math.max(...columns.map((c) => c.cards.length + (c.isPast ? 0 : 1)), 12) + 0.5;

  const show = (index: number, behavior: ScrollBehavior) => {
    const b = board.current, el = b?.children[index] as HTMLElement | undefined;
    if (b && el) b.scrollBy({ left: el.getBoundingClientRect().left - b.getBoundingClientRect().left - parseFloat(getComputedStyle(b).paddingLeft), behavior });
  };
  const measure = () => {
    const b = board.current, first = b?.children[0];
    if (b && first) setPerPage(Math.max(1, Math.round(b.clientWidth / first.getBoundingClientRect().width)));
  };
  // 窄屏打开时停在本学年
  useLayoutEffect(() => { show(year, "instant"); measure(); }, []);
  useEffect(() => {
    const onResize = () => { show(year, "instant"); measure(); };
    addEventListener("resize", onResize);
    return () => removeEventListener("resize", onResize);
  }, [year]);
  const onScroll = () => {
    const b = board.current;
    if (!b || b.scrollWidth <= b.clientWidth + 4) return;
    const left = b.getBoundingClientRect().left;
    const at = [...b.children].findIndex((el) => el.getBoundingClientRect().right > left + 40);
    if (at >= 0) setYear(at);
  };

  return (
    <section aria-label="八个学期" class="timeline" style={{ "--rows": rows }}>
      <div class="year-tabs" role="group" aria-label="看哪个学年">
        {YEARS.map((name, i) => (
          <button key={name} type="button" aria-pressed={i >= year && i < year + perPage}
            onClick={() => show(i, matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth")}>{name}</button>
        ))}
      </div>
      <div class="board" ref={board} data-board data-dim={lit ? "" : undefined} onScroll={onScroll}>
        {YEARS.map((name, i) => {
          const cols = columns.slice(i * 2, i * 2 + 2);
          return (
            <div key={name} class="year">
              <h2>{name}</h2>
              {cols.map((col) => {
                const opens = !col.isPast || saved(col.term);
                const open = (e: MouseEvent) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  onTerm(col.term);
                };
                const head = (
                  <>
                    <b>{col.isCurrent ? "本学期" : col.term % 2 ? "上学期" : "下学期"}</b>
                    {dragging && suggested.length < 8 && suggested.includes(col.term) && <span class="col-hint">建议</span>}
                    <span class="col-sum"><Roll value={col.credits} />{showScore && " 学分"}</span>
                  </>
                );
                return (
                <section key={col.term} class={`col ${col.isPast ? "is-past" : col.isCurrent ? "is-now" : "is-next"}${opens ? " can-open" : ""}${columns[current + 1] === col ? " is-soon" : ""}`}
                  data-zone data-term={col.term} aria-label={`${col.stage}，${formatCredits(col.credits)} 学分`}
                  onClick={(e) => { if (opens && !(e.target as Element).closest("button, a, .row")) open(e); }}>
                  <h3 title={col.label}>
                    {opens ? <a href={`/?term=${col.term}`} class="col-head" onClick={open} aria-label={`${col.stage}，排课表`}>{head}</a> : <span class="col-head">{head}</span>}
                  </h3>
                  <div class="col-list">
                    {col.cards.map((c) => (
                      <Row key={c.item.course.code + (c.attempt ? `-${c.attempt.term}` : "")} card={c} showScore={showScore}
                        slot={dragging === c.item.course.code && !c.attempt} lit={lit?.(c.item) ?? false} onOpen={onOpen} />
                    ))}
                    {!col.cards.length && <p class="col-empty">还没排课</p>}
                    {!col.isPast && <a href={`/?term=${col.term}`} class="col-link" onClick={open}>排课表</a>}
                  </div>
                </section>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Row({ card: { item, warning, attempt }, showScore, slot, lit, onOpen }: {
  card: Card; showScore: boolean; slot: boolean; lit: boolean; onOpen(item: PlanItem, anchor: HTMLElement): void;
}) {
  const { course } = item;
  const score = item.score !== null ? formatCredits(Math.round(item.score * 10) / 10)
    : item.status === "未通过" ? "未通过" : item.scorePending ? "待确认" : "";
  const body = (
    <>
      <CourseName name={course.name} />
      {warning && <span class="row-warn" title={warning}><Icon name="triangle-alert" size={12} /></span>}
      <span class="row-num num">{showScore ? score : formatCredits(course.credits)}</span>
    </>
  );
  const label = [course.name, `${formatCredits(course.credits)} 学分`, item.status === "未通过" ? "" : item.status.replace("已修读", "已修"),
    score && `成绩 ${score}`, warning && "需留意"].filter(Boolean).join("，");
  const cls = `row${lit ? " is-lit" : ""}`;
  if (attempt) return <div class={`${cls} is-attempt`} data-flip={`${course.code}@${attempt.term}`} title={course.name} aria-label={label}>{body}</div>;
  return (
    <button type="button" class={`${cls}${slot ? " is-slot" : ""}`} data-drag data-code={course.code} data-flip={course.code}
      title={course.name} aria-label={label} onClick={(e) => onOpen(item, e.currentTarget)}>{body}</button>
  );
}
