// 课程详情弹窗（移植自 templates/timeline.html 的 #course-dialog、_sections.html 和 timeline.js 的 fill()）：
// 平时只看；编辑模式里可以换学期、改过去学期的修读记录、移出 / 删除；从开课表加课时选加到哪个学期。
// 经法管课随时可以选学分归属（大类平台选修 / 经法管融通），不用进编辑模式。
// 下面列出这门课在那个学期（待安排的课看本学期）的开课情况，数据来自本地已下载的开课表。
import { useEffect, useRef, useState } from "preact/hooks";
import { allowedTerms, stage, stageRange, termLabel, TERMS } from "../../domain/calendar";
import { formatCredits } from "../../domain/format";
import { COUNT_TO_INTERDISCIPLINARY } from "../../domain/plan";
import { isPlanOnly } from "../../domain/program";
import type { Calendar, Course, PlanItem, Status, Term } from "../../domain/types";
import { semesterOf } from "../../app/offerings";
import { buttonClass, Icon, iconButtonClass } from "../../ui/ui";

export type DialogTarget = { kind: "item"; item: PlanItem; warning: string | null } | { kind: "add"; course: Course };

export function CourseDialog({ target, calendar, editing, moduleVersion, onClose, onMove, onAdd, onRecord, onRemove, onEnterEdit, onCreditTo }: {
  target: DialogTarget | null;
  calendar: Calendar;
  editing: boolean;
  moduleVersion: string;
  onClose(): void;
  onMove(item: PlanItem, term: Term | null): void;
  onAdd(course: Course, term: Term): void;
  onRecord(item: PlanItem, status: Status, score: number | null): void;
  onRemove(item: PlanItem): void;
  onEnterEdit(): void;
  /** 经法管课的学分归属：true = 经法管融通，false = 大类平台选修 */
  onCreditTo(item: PlanItem, interdisciplinary: boolean): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [recordStatus, setRecordStatus] = useState<Status>("已修读");
  const [scoreText, setScoreText] = useState("");
  const [scoreInvalid, setScoreInvalid] = useState(false);
  const [creditTo, setCreditTo] = useState(false); // 弹窗开着时改了归属，立刻反映在按钮上

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (target && !d.open) d.showModal();
    if (!target && d.open) d.close();
    if (target?.kind === "item") {
      setRecordStatus(target.item.status === "未通过" ? "未通过" : "已修读");
      setScoreText(target.item.score === null ? "" : String(target.item.score));
      setScoreInvalid(false);
      setCreditTo(target.item.course.creditCountTo === COUNT_TO_INTERDISCIPLINARY);
    }
  }, [target]);

  const item = target?.kind === "item" ? target.item : null;
  const course = target ? (target.kind === "item" ? target.item.course : target.course) : null;
  const adding = target?.kind === "add";
  const t = item?.term ?? null;
  const past = t !== null && t < calendar.currentTerm;
  const canMove = editing || adding;
  const canRemove = editing && !!item && (t !== null || !item.course.inProgram);

  function saveRecord() {
    if (!item) return;
    const raw = scoreText.trim();
    const score = raw === "" ? null : Number(raw);
    if (score !== null && (Number.isNaN(score) || score < 0 || score > 100)) {
      setScoreInvalid(true);
      return;
    }
    onRecord(item, recordStatus, score);
  }

  const termButtons = () => {
    if (!course) return null;
    const buttons = TERMS.filter((term) => !(adding && term < calendar.currentTerm)).map((term) => {
      const active = !adding && t === term;
      const sub = term < calendar.currentTerm ? "已完成" : term === calendar.currentTerm ? "本学期" : "";
      return (
        <button key={term} type="button" disabled={active}
          class={`flex h-11 flex-col items-center justify-center rounded-md border text-xs leading-4 transition-colors duration-150 ${active ? "border-blue bg-blue/10 font-medium text-blue" : "border-line hover:border-ink-2"}`}
          onClick={() => (adding ? onAdd(course, term) : item && onMove(item, term))}>
          <span>{stage(term)}</span>{sub && <span class="font-normal text-ink-2">{sub}</span>}
        </button>
      );
    });
    if (!adding && item) {
      buttons.push(
        <button key="pending" type="button" disabled={t === null}
          class={`flex h-11 flex-col items-center justify-center rounded-md border text-xs leading-4 transition-colors duration-150 ${t === null ? "border-blue bg-blue/10 font-medium text-blue" : "border-line hover:border-ink-2"}`}
          onClick={() => onMove(item, null)}>
          <span>待安排</span>
        </button>,
      );
    }
    return buttons;
  };

  const sectionsTerm = t ?? calendar.currentTerm;
  return (
    <dialog ref={dialog} onClose={onClose} onClick={(e) => e.target === dialog.current && onClose()}
      class="sheet m-auto max-h-[calc(100dvh-48px)] w-[min(480px,calc(100vw-32px))] rounded-lg bg-surface p-0 text-ink shadow-xl">
      {course && (
        <div class="p-6">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
              <h2 class="font-serif text-lg font-semibold">{course.name}</h2>
              <p class="num mt-1 text-xs text-ink-2">
                {formatCredits(course.credits)} 学分 · {course.nature}{course.subcategory && !course.inProgram ? ` · ${course.subcategory}` : ""} · {item ? item.status : "未加入规划"}
              </p>
            </div>
            <button type="button" class={`${iconButtonClass} -mr-2 -mt-1`} aria-label="关闭" onClick={onClose}><Icon name="x" /></button>
          </div>
          {target?.kind === "item" && target.warning && (
            <p class="mt-4 flex items-start gap-2 rounded-md bg-gold/10 px-3 py-2 text-xs text-gold"><Icon name="triangle-alert" size={14} class="mt-0.5" /><span>{target.warning}</span></p>
          )}
          {item && item.course.nature === "经法管融通" && (
            <fieldset class="mt-6">
              <legend class="text-xs text-ink-2">学分归属</legend>
              <div class="mt-2 flex gap-1 rounded-md bg-fill p-1" role="radiogroup" aria-label="学分归属">
                {([[false, "大类平台选修"], [true, "经法管融通"]] as const).map(([on, label]) => (
                  <label key={label} class="seg-label flex-1 text-center">
                    <input type="radio" name="credit-to" class="sr-only" checked={creditTo === on}
                      onChange={() => { setCreditTo(on); onCreditTo(item, on); }} />
                    {label}{on ? "" : "（默认）"}
                  </label>
                ))}
              </div>
              <p class="mt-2 text-xs text-ink-2">经法管课属于大类平台选修。一门课只计一处：大类平台选修至少修 10 学分，经法管融通至少修 6 学分，以你的培养方案为准。</p>
            </fieldset>
          )}
          {canMove && (
            <div class="mt-6">
              <p class="text-xs text-ink-2">{adding ? "加入规划，安排到" : "换到"}</p>
              <div class="mt-2 grid grid-cols-4 gap-2">{termButtons()}</div>
              {canRemove && item && (
                <button type="button" class={`${buttonClass("danger", "sm")} -ml-2 mt-3`} onClick={() => onRemove(item)}>
                  <Icon name="trash-2" size={14} />{item.course.inProgram ? "移出学期，放回课程库" : "删除这门自选课"}
                </button>
              )}
            </div>
          )}
          {editing && past && item && (
            <fieldset class="mt-6 border-t border-line pt-4">
              <legend class="sr-only">修读记录</legend>
              <p class="text-xs text-ink-2">修读记录</p>
              <div class="mt-2 flex flex-wrap items-center gap-3">
                <div class="flex gap-1 rounded-md bg-fill p-1" role="radiogroup" aria-label="修读结果">
                  {(["已修读", "未通过"] as const).map((s) => (
                    <label key={s} class="seg-label"><input type="radio" name="record-status" class="sr-only" checked={recordStatus === s} onChange={() => setRecordStatus(s)} />{s}</label>
                  ))}
                </div>
                <label class="flex items-center gap-2 text-sm">成绩
                  <input type="number" min={0} max={100} step={0.1} inputMode="decimal" placeholder="—" value={scoreText}
                    onInput={(e) => { setScoreText(e.currentTarget.value); setScoreInvalid(false); }}
                    class={`num h-8 w-20 rounded-md border bg-surface px-2 text-sm focus:border-blue focus:outline-none ${scoreInvalid ? "border-danger" : "border-line"}`} />
                </label>
                <button type="button" class={`${buttonClass("primary")} ml-auto`} onClick={saveRecord}>保存</button>
              </div>
              {scoreInvalid && <p class="mt-2 text-xs text-danger">成绩要填 0–100 的数字。</p>}
            </fieldset>
          )}
          {!canMove && (
            <div class="mt-6 flex items-center justify-between gap-3 rounded-md bg-fill px-3 py-2 text-xs text-ink-2">
              <span>进入编辑模式后，可以调整学期和修读记录。</span>
              <button type="button" class={buttonClass("secondary", "sm")} onClick={onEnterEdit}><Icon name="pencil" size={14} />编辑</button>
            </div>
          )}
          <dl class="mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 border-t border-line pt-4 text-sm">
            <dt class="text-ink-2">所在学期</dt><dd>{t ? `${stage(t)}（${termLabel(calendar, t)}）` : "待安排"}</dd>
            <dt class="text-ink-2">建议学期</dt><dd>{stageRange(allowedTerms(course.offeredTerm))}</dd>
            {item?.scorePending && <><dt class="text-ink-2">成绩</dt><dd>待确认，重新导入教务数据后更新</dd></>}
            {item?.score != null && !editing && <><dt class="text-ink-2">成绩</dt><dd class="num">{formatCredits(item.score)}</dd></>}
          </dl>
          <Sections calendar={calendar} term={sectionsTerm} course={course} moduleVersion={moduleVersion} />
        </div>
      )}
    </dialog>
  );
}

/** 开课情况（移植自 _sections.html）。 */
function Sections({ calendar, term, course, moduleVersion }: { calendar: Calendar; term: Term; course: Course; moduleVersion: string }) {
  const [semester, isReference] = semesterOf(calendar, term);
  const wanted = termLabel(calendar, term);
  const sections = semester?.sections.get(course.code) ?? [];
  const module = semester?.courses.get(course.code)?.module(moduleVersion) ?? null;
  if (isPlanOnly(course)) {
    return <p class="mt-6 border-t border-line pt-4 text-xs leading-[1.7] text-ink-2">培养方案只规定了这项的学分，没有课程号，不在选课系统里。排到哪个学期都可以，修完后把状态改成「已修读」。</p>;
  }
  return (
    <section class="mt-6" aria-labelledby="sections-title">
      <div class="flex items-baseline justify-between gap-4 border-t border-line pt-4">
        <h3 id="sections-title" class="text-sm font-medium">{wanted}开课情况</h3>
        {sections.length > 0 && <span class="num text-xs text-ink-2">{sections.length} 个教学班</span>}
      </div>
      {!semester ? (
        <p class="mt-2 text-xs leading-[1.7] text-ink-2">还没有{wanted}及往年同季学期的开课数据。</p>
      ) : (
        <>
          {isReference && <p class="mt-2 text-xs leading-[1.7] text-ink-2">{wanted}的开课表还没发布，下面是{semester.label}的情况，仅供参考。</p>}
          {module && <p class="mt-2 text-xs text-ink-2">所属模块：<span class="text-ink">{module}</span></p>}
          {!sections.length ? (
            <p class="mt-2 text-xs leading-[1.7] text-ink-2">
              {semester.label}的开课表里{isReference ? "也" : ""}没有找到这门课{course.category === "practice_education" ? "（实践类课程一般不在选课表里）" : ""}。
            </p>
          ) : (
            <ol class="mt-3 max-h-[min(320px,40vh)] divide-y divide-line overflow-y-auto overscroll-contain rounded-md border border-line">
              {sections.map((s) => {
                const tags = [
                  s.closed && "选课关闭", s.source === "adddrop" && "补退选新增", s.gender && `限${s.gender}生`, s.group,
                  s.platform && s.teachers.length && s.platform, s.note && s.source !== "adddrop" && s.note,
                ].filter(Boolean) as string[];
                return (
                  <li key={s.seq} class={`px-3 py-2 text-xs ${s.closed ? "text-ink-2" : ""}`}>
                    <div class="flex items-baseline gap-2">
                      <span class="num w-8 flex-none text-ink-2">{s.seq}</span>
                      <span class={`min-w-0 flex-1 truncate text-sm ${s.closed ? "text-ink-2" : "text-ink"}`}>{s.teachers.join("、") || s.platform || "教师待定"}</span>
                      {s.campus && <span class="flex-none text-ink-2">{s.campus.replace("校区", "")}</span>}
                    </div>
                    <div class="ml-10 mt-1 space-y-0.5 text-ink-2">
                      {s.meetings.length ? s.meetings.map((m, i) => <p key={i} class="num">{m.label}{m.location ? ` · ${m.location}` : ""}</p>) : <p>上课时间待定</p>}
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
