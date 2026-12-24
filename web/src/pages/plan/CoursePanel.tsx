// 课程小窗：点时间轴或选课区的课打开。宽屏贴在那门课旁边，手机从底部滑出。
// 从上到下：换到哪个学期、移出；过去学期的修读结果和成绩；经法管课的学分归属；这门课在那个学期的开课情况。
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { allowedTerms, stage, stageRange, termLabel, TERMS } from "../../domain/calendar";
import { formatCredits } from "../../domain/format";
import { COUNT_TO_INTERDISCIPLINARY } from "../../domain/plan";
import { isPlanOnly } from "../../domain/program";
import type { Calendar, Course, PlanItem, Status, Term } from "../../domain/types";
import { semesterOf } from "../../app/offerings";
import { buttonClass, Icon, iconButtonClass } from "../../ui/ui";

export interface PanelTarget {
  course: Course;
  /** 规划里已有的课；null = 只在开课表里 */
  item: PlanItem | null;
  warning: string | null;
  anchor: DOMRect;
}

const GAP = 12;

export function CoursePanel({ target, calendar, offeredIn, moduleVersion, onClose, onPlace, onRecord, onDelete, onCreditTo }: {
  target: PanelTarget | null;
  calendar: Calendar;
  moduleVersion: string;
  /** 没排学期的课，看哪个学期的开课情况 */
  offeredIn: Term;
  onClose(): void;
  /** null = 移出，回到选课区 */
  onPlace(term: Term | null): void;
  onRecord(item: PlanItem, status: Status, score: number | null): void;
  /** 从规划里删掉培养方案以外的课 */
  onDelete(item: PlanItem): void;
  /** 经法管课的学分归属：true = 经法管融通，false = 大类平台选修 */
  onCreditTo(item: PlanItem, interdisciplinary: boolean): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [recordStatus, setRecordStatus] = useState<Status>("已修读");
  const [scoreText, setScoreText] = useState("");
  const [scoreInvalid, setScoreInvalid] = useState(false);
  const [creditTo, setCreditTo] = useState(false); // 小窗开着时改了归属，立刻反映在按钮上

  useEffect(() => {
    if (!target?.item) return;
    setRecordStatus(target.item.status === "未通过" ? "未通过" : "已修读");
    setScoreText(target.item.score === null ? "" : formatCredits(target.item.score));
    setScoreInvalid(false);
    setCreditTo(target.item.course.creditCountTo === COUNT_TO_INTERDISCIPLINARY);
  }, [target]);

  // 宽屏放在那门课右边，右边放不下就放左边；上下不超出窗口
  useLayoutEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (!target) return void (d.open && d.close());
    if (!d.open) d.showModal();
    d.scrollTop = 0;
    if (matchMedia("(max-width: 639px)").matches) return void d.removeAttribute("style");
    const { anchor } = target;
    const right = anchor.right + GAP + d.offsetWidth < innerWidth - GAP;
    const left = right ? anchor.right + GAP : Math.max(GAP, anchor.left - GAP - d.offsetWidth);
    const top = Math.max(GAP, Math.min(anchor.top - 8, innerHeight - d.offsetHeight - GAP));
    Object.assign(d.style, { left: `${left}px`, top: `${top}px`, transformOrigin: `${right ? 0 : 100}% ${anchor.top - top + 12}px` });
  }, [target]);

  const { course, item } = target ?? { course: null, item: null };
  const term = item?.term ?? null;
  const past = term !== null && term < calendar.currentTerm;

  function saveRecord() {
    if (!item) return;
    const raw = scoreText.trim();
    const score = raw === "" ? null : Number(raw);
    if (score !== null && !(score >= 0 && score <= 100)) return setScoreInvalid(true);
    onRecord(item, recordStatus, score);
  }

  return (
    <dialog ref={dialog} onClose={onClose} onClick={(e) => e.target === dialog.current && onClose()} class="sheet course-panel" aria-labelledby="panel-title">
      {course && (
        <div class="p-4">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <h2 id="panel-title" class="text-base font-bold">{course.name}</h2>
              <p class="mt-0.5 text-xs text-ink-2">
                {[`${formatCredits(course.credits)} 学分`, course.nature, course.subcategory !== course.nature && course.subcategory,
                  course.inProgram && !target?.warning?.includes("建议") && allowedTerms(course.offeredTerm).length < 8 && `建议${stageRange(allowedTerms(course.offeredTerm))}修`,
                  item?.scorePending && "成绩待确认，重新导入教务数据后更新"].filter(Boolean).join("，")}
              </p>
            </div>
            <button type="button" class={`${iconButtonClass} -mr-2 -mt-1.5 shrink-0`} aria-label="关闭" onClick={onClose}><Icon name="x" /></button>
          </div>
          {target?.warning && (
            <p class="mt-3 flex items-start gap-2 text-xs text-gold"><Icon name="triangle-alert" size={14} class="mt-0.5" /><span>{target.warning}</span></p>
          )}
          <div class="term-grid" role="group" aria-label="排到哪个学期">
            {TERMS.map((t) => (
              <button key={t} type="button" disabled={term === t} aria-pressed={term === t} onClick={() => onPlace(t)}
                title={termLabel(calendar, t)}>{stage(t)}</button>
            ))}
          </div>
          {item && (term !== null || !course.inProgram) && (
            <div class="mt-2 flex gap-4 text-xs">
              {term !== null && <button type="button" class="py-1.5 text-ink-2 hover:text-ink" onClick={() => onPlace(null)}>移出，先不排</button>}
              {!course.inProgram && <button type="button" class="py-1.5 text-danger" onClick={() => onDelete(item)}>从规划里删掉</button>}
            </div>
          )}
          {past && item && (
            <fieldset class="mt-3 border-t border-line pt-4">
              <legend class="sr-only">修读结果和成绩</legend>
              <div class="flex items-center gap-2">
                <div class="flex shrink-0 rounded-md bg-fill p-0.5" role="radiogroup" aria-label="修读结果">
                  {(["已修读", "未通过"] as const).map((s) => (
                    <label key={s} class="seg-label"><input type="radio" name="record-status" class="sr-only" checked={recordStatus === s} onChange={() => setRecordStatus(s)} />{s === "已修读" ? "已修" : s}</label>
                  ))}
                </div>
                <input type="number" min={0} max={100} step={0.1} inputMode="decimal" placeholder="成绩" aria-label="成绩" value={scoreText}
                  aria-invalid={scoreInvalid} onKeyDown={(e) => e.key === "Enter" && saveRecord()}
                  onInput={(e) => { setScoreText(e.currentTarget.value); setScoreInvalid(false); }}
                  class={`num h-8 min-w-0 flex-1 rounded-md border bg-surface px-2 text-sm focus:border-blue focus:outline-none ${scoreInvalid ? "border-danger" : "border-line"}`} />
                <button type="button" class={buttonClass("secondary")} onClick={saveRecord}>保存</button>
              </div>
              {scoreInvalid && <p class="mt-2 text-xs text-danger">成绩要填 0–100 的数字。</p>}
            </fieldset>
          )}
          {item && course.nature === "经法管融通" && (
            <fieldset class="mt-3 border-t border-line pt-4">
              <legend class="sr-only">学分归属</legend>
              <p class="text-xs text-ink-2">这门课的学分算进哪一项</p>
              <div class="mt-2 flex rounded-md bg-fill p-0.5" role="radiogroup" aria-label="学分归属">
                {([[true, "经法管融通"], [false, "大类平台选修"]] as const).map(([on, label]) => (
                  <label key={label} class="seg-label flex-1 text-center">
                    <input type="radio" name="credit-to" class="sr-only" checked={creditTo === on} onChange={() => { setCreditTo(on); onCreditTo(item, on); }} />
                    {label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <Sections calendar={calendar} term={term ?? offeredIn} course={course} moduleVersion={moduleVersion} />
        </div>
      )}
    </dialog>
  );
}

/** 开课情况（移植自 _sections.html）。 */
function Sections({ calendar, term, course, moduleVersion }: { calendar: Calendar; term: Term; course: Course; moduleVersion: string }) {
  const [semester, isReference] = semesterOf(calendar, term);
  if (!semester && term < calendar.currentTerm) return null; // 修过的学期没有开课数据，不用提
  const wanted = termLabel(calendar, term);
  const sections = semester?.sections.get(course.code) ?? [];
  const module = semester?.courses.get(course.code)?.module(moduleVersion) ?? null;
  if (isPlanOnly(course)) {
    return <p class="mt-4 border-t border-line pt-4 text-xs leading-[1.7] text-ink-2">培养方案只规定了这项的学分，没有课程号，不在选课系统里。排到哪个学期都可以，修完后移到修完的那个学期。</p>;
  }
  return (
    <section class="mt-4" aria-labelledby="sections-title">
      <div class="flex items-baseline justify-between gap-4 border-t border-line pt-4">
        <h3 id="sections-title" class="text-sm font-medium">{wanted}开课情况</h3>
        {sections.length > 0 && <span class="num text-xs text-ink-2">{sections.length} 个教学班</span>}
      </div>
      {!semester ? (
        <p class="mt-2 text-xs leading-[1.7] text-ink-2">还没有 {wanted}和往年同季的开课数据。</p>
      ) : (
        <>
          {isReference && <p class="mt-2 text-xs leading-[1.7] text-ink-2">{wanted}的还没发布，先看 {semester.label}的。</p>}
          {module && <p class="mt-2 text-xs text-ink-2">所属模块：<span class="text-ink">{module}</span></p>}
          {!sections.length ? (
            <p class="mt-2 text-xs leading-[1.7] text-ink-2">
              {semester.label}的开课表里{isReference ? "也" : ""}没有找到这门课{course.category === "practice_education" ? "（实践类课程一般不在选课表里）" : ""}。
            </p>
          ) : (
            <ol class="mt-3 divide-y divide-line">
              {sections.map((s) => {
                const tags = [
                  s.closed && "选课关闭", s.source === "adddrop" && "补退选新增", s.gender && `限${s.gender}生`, s.group,
                  s.platform && s.teachers.length && s.platform, s.note && s.source !== "adddrop" && s.note,
                ].filter(Boolean) as string[];
                return (
                  <li key={s.seq} class={`py-2 text-xs ${s.closed ? "text-ink-2" : ""}`}>
                    <div class="flex items-baseline gap-2">
                      <span class="num w-8 flex-none text-ink-2">{s.seq}</span>
                      <span class={`min-w-0 flex-1 truncate text-sm ${s.closed ? "text-ink-2" : "text-ink"}`}>{s.teachers.join("、") || s.platform || "教师待定"}</span>
                      {s.campus && <span class="flex-none text-ink-2">{s.campus.replace("校区", "")}</span>}
                    </div>
                    <div class="ml-10 mt-1 space-y-0.5 text-ink-2">
                      {s.meetings.length ? s.meetings.map((m, i) => <p key={i} class="num">{m.label}{m.location ? `，${m.location}` : ""}</p>) : <p>上课时间待定</p>}
                      {s.classes.length > 0 && <p class="truncate" title={s.classes.join("、")}>{s.classes.join("、")}</p>}
                      {tags.length > 0 && <p class="flex flex-wrap gap-1 pt-0.5">{tags.map((tag) => <span key={tag} class="rounded-sm bg-fill px-1.5 text-ink-2">{tag}</span>)}</p>}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
