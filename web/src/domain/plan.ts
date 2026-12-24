import { allowedTerms, calendarFor, stage, TERMS } from "./calendar";
import { MoveError } from "./types";
import type { ArrangeWishes, Calendar, Course, ItemRecord, PlanItem, PlanState, Status, Term } from "./types";

export function isLocked(item: PlanItem): boolean {
  return item.status !== "未修读" && item.status !== "计划修读";
}

export function defaultTerm(course: Course, calendar: Calendar): Term | null {
  const allowed = allowedTerms(course.offeredTerm);
  const first = allowed[0];
  return course.nature === "必修" && allowed.length < 8 && first !== undefined && first >= calendar.currentTerm
    ? first : null;
}

/** 已修完的课在过去学期之间移动时保留成绩；跨到本学期或以后时重新确定状态。 */
export function movedTo(item: PlanItem, term: Term | null, currentTerm: Term): PlanItem {
  if (term === null) return { ...item, term, status: "未修读", score: null };
  if (term < currentTerm) {
    if (item.status === "已修读" || item.status === "未通过") return { ...item, term };
    return { ...item, term, status: "已修读", score: null };
  }
  return { ...item, term, status: term === currentTerm && isLocked(item) ? "正在修读" : "计划修读", score: null };
}

export function checkMove(item: PlanItem | undefined, term: Term | null): asserts item is PlanItem {
  if (!item) throw new MoveError("找不到这门课程。");
  if (term !== null && !TERMS.includes(term)) throw new MoveError("学期不对。");
}

export function checkRecord(item: PlanItem | undefined, term: Term | null, status: Status, score: number | null, calendar: Calendar): void {
  checkMove(item, term);
  let allowed: Status[];
  if (term === null) allowed = ["未修读"];
  else if (term < calendar.currentTerm) allowed = ["已修读", "未通过"];
  else if (term === calendar.currentTerm) allowed = ["正在修读", "计划修读"];
  else allowed = ["计划修读"];
  if (!allowed.includes(status)) throw new MoveError(`${term === null ? "待安排" : stage(term)}的课只能是：${allowed.join("、")}。`);
  if (score !== null && (!(score >= 0 && score <= 100) || (status !== "已修读" && status !== "未通过"))) {
    throw new MoveError("成绩要在 0–100 之间，而且只有已经修完的课才有成绩。");
  }
}

export function checkAdd(existing: PlanItem | undefined, course: Course, term: Term): void {
  if (existing && existing.term !== null) throw new MoveError(`「${course.name}」已经安排在${stage(existing.term)}。`);
  if (!TERMS.includes(term)) throw new MoveError("学期不对。");
}

export const COUNT_TO_INTERDISCIPLINARY = "经法管融通";

/** 经法管课按同学选的学分归属填 creditCountTo（复制一份，不改存储里的课程） */
function withCreditTo(course: Course, chosen: ReadonlySet<string>): Course {
  if (course.nature !== "经法管融通") return course;
  const creditCountTo = chosen.has(course.code) ? COUNT_TO_INTERDISCIPLINARY : null;
  return course.creditCountTo === creditCountTo ? course : { ...course, creditCountTo };
}

/** 导入时在修的课，学期过去以后算已修、成绩待确认（和「以前学期课表里有就算已修」一致）。存储里的记录不改，重新导入会换成真实成绩。 */
function settled(record: ItemRecord, currentTerm: Term): ItemRecord {
  return record.status === "正在修读" && record.term !== null && record.term < currentTerm
    ? { ...record, status: "已修读", score: null, scorePending: true } : record;
}

/** 最近一次导入时是第几学期。必修课的默认安排以它为准，学期往前走以后不会掉回待安排。 */
function importedTerm(state: PlanState, calendar: Calendar): Term {
  const { currentTerm } = calendarFor(calendar.enrollmentYear, new Date(state.importedAt));
  return Math.min(currentTerm || calendar.currentTerm, calendar.currentTerm);
}

export function itemsOf(state: PlanState, calendar: Calendar): PlanItem[] {
  const items: PlanItem[] = [];
  const chosen = new Set(Array.isArray(state.interdisciplinary) ? state.interdisciplinary : []);
  const imported = importedTerm(state, calendar);
  for (const program of Object.values(state.program.courses)) {
    const course = withCreditTo(program, chosen);
    const record = state.records[course.code];
    if (record) items.push({ course, ...settled(record, calendar.currentTerm) });
    else {
      const suggested = defaultTerm(course, { ...calendar, currentTerm: imported });
      const term = suggested !== null && suggested > imported ? suggested : null;
      items.push({ course, term, status: term === null ? "未修读" : "计划修读", score: null });
    }
  }
  for (const custom of Object.values(state.custom)) {
    if (Object.hasOwn(state.program.courses, custom.code) || state.removed.includes(custom.code)) continue;
    const course = withCreditTo(custom, chosen);
    const record = state.records[course.code] ?? { term: null, status: "未修读", score: null };
    items.push({ course, ...settled(record, calendar.currentTerm) });
  }
  return items;
}

function findItem(state: PlanState, calendar: Calendar, code: string): PlanItem | undefined {
  return itemsOf(state, calendar).find(item => item.course.code === code);
}

function withRecord(state: PlanState, code: string, { term, status, score, scorePending }: ItemRecord): PlanState {
  const failed = term === null ? [] : state.records[code]?.failed?.filter(attempt => attempt.term < term) ?? [];
  const record: ItemRecord = { term, status, score };
  if (failed.length) record.failed = failed;
  if (scorePending && status === "已修读" && score === null) record.scorePending = true;
  return { ...state, records: { ...state.records, [code]: record } };
}

export function moveCourse(state: PlanState, calendar: Calendar, code: string, term: Term | null): PlanState {
  const item = findItem(state, calendar, code);
  checkMove(item, term);
  return withRecord(state, code, movedTo(item, term, calendar.currentTerm));
}

export function recordCourse(state: PlanState, calendar: Calendar, code: string, term: Term | null, status: Status, score: number | null): PlanState {
  checkRecord(findItem(state, calendar, code), term, status, score, calendar);
  return withRecord(state, code, { term, status, score });
}

function unremove(state: PlanState, code: string): PlanState {
  return { ...state, removed: state.removed.filter(c => c !== code) };
}

export function addCourse(state: PlanState, calendar: Calendar, course: Course, term: Term): PlanState {
  const next = unremove(state, course.code);
  const existing = findItem(next, calendar, course.code);
  checkAdd(existing, course, term);
  if (!existing) next.custom = { ...next.custom, [course.code]: { ...course, inProgram: false } };
  return moveCourse(next, calendar, course.code, term);
}

export function removeCourse(state: PlanState, calendar: Calendar, code: string): PlanState {
  const item = findItem(state, calendar, code);
  checkMove(item, null);
  if (item.course.inProgram) return moveCourse(state, calendar, code, null);
  const records = { ...state.records };
  delete records[code];
  const sections = { ...state.sections };
  for (const [term, choices] of Object.entries(sections)) {
    if (Object.hasOwn(choices, code)) {
      sections[term] = { ...choices };
      delete sections[term][code];
    }
  }
  return { ...state, records, sections, removed: [...state.removed, code] };
}

/** 一门课在存储里的全部内容，撤销改动用。只记这一门，撤销时不会动到别的课。 */
export interface CourseSnapshot {
  record: ItemRecord | null;
  custom: Course | null;
  removed: boolean;
  /** 学期 → 选定的课序号 */
  sections: Record<string, string>;
  /** 学分归属选了「经法管融通」；旧的改动记录没有这一项 */
  interdisciplinary?: boolean;
}

export function snapshotCourse(state: PlanState, code: string): CourseSnapshot {
  return {
    record: state.records[code] ?? null,
    custom: state.custom[code] ?? null,
    removed: state.removed.includes(code),
    sections: Object.fromEntries(Object.entries(state.sections).flatMap(([term, choices]) => {
      const seq = choices[code];
      return seq === undefined ? [] : [[term, seq]];
    })),
    interdisciplinary: state.interdisciplinary?.includes(code) ?? false,
  };
}

/** 把一门课原样放回快照时的样子（包括之前没通过的几次、选好的教学班）。 */
export function restoreSnapshot(state: PlanState, code: string, before: CourseSnapshot): PlanState {
  const { [code]: _record, ...records } = state.records;
  const { [code]: _custom, ...custom } = state.custom;
  if (before.record) records[code] = before.record;
  if (before.custom) custom[code] = before.custom;
  const sections: PlanState["sections"] = {};
  for (const [term, choices] of Object.entries(state.sections)) {
    const { [code]: _seq, ...rest } = choices;
    sections[term] = rest;
  }
  for (const [term, seq] of Object.entries(before.sections)) sections[term] = { ...sections[term], [code]: seq };
  const others = state.removed.filter(c => c !== code);
  const next = { ...state, records, custom, sections, removed: before.removed ? [...others, code] : others };
  const credited = state.interdisciplinary?.includes(code) ?? false;
  return before.interdisciplinary === undefined || before.interdisciplinary === credited
    ? next : setInterdisciplinary(next, code, before.interdisciplinary);
}

/** 把一门课放到某个学期（null = 移出，回到选课区）。规划里没有的课先加进来；
 *  经法管课从哪一组挑的，学分就归哪一组（interdisciplinary 不给 = 不改归属）。 */
export function placeCourse(state: PlanState, calendar: Calendar, course: Course, term: Term | null, interdisciplinary?: boolean): PlanState {
  const known = findItem(state, calendar, course.code);
  if (!known && term === null) return state;
  const next = known ? moveCourse(state, calendar, course.code, term) : addCourse(state, calendar, course, term!);
  return interdisciplinary === undefined || course.nature !== "经法管融通"
    ? next : setInterdisciplinary(next, course.code, interdisciplinary);
}

/** 设置一门经法管课的学分归属：true = 经法管融通，false = 大类平台选修（默认） */
export function setInterdisciplinary(state: PlanState, code: string, on: boolean): PlanState {
  const rest = (state.interdisciplinary ?? []).filter(c => c !== code);
  return { ...state, interdisciplinary: on ? [...rest, code] : rest };
}

export function sectionChoices(state: PlanState, term: Term): Record<string, string> | null {
  const choices = state.sections[String(term)];
  return choices ? { ...choices } : null;
}

export function chooseSections(state: PlanState, term: Term, picks: Record<string, string | null>): PlanState {
  const choices = sectionChoices(state, term) ?? {};
  for (const [code, seq] of Object.entries(picks)) {
    if (seq === null) delete choices[code];
    else choices[code] = seq;
  }
  return { ...state, sections: { ...state.sections, [term]: choices } };
}

export function setWishes(state: PlanState, wishes: ArrangeWishes): PlanState {
  return { ...state, wishes };
}

export function clearSections(state: PlanState, term: Term): PlanState {
  return { ...state, sections: { ...state.sections, [term]: {} } };
}
