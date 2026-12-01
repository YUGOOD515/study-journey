import { allowedTerms, stage, TERMS } from "./calendar";
import { MoveError } from "./types";
import type { Calendar, Course, ItemRecord, PlanItem, PlanState, Status, Term } from "./types";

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

export function checkAdd(existing: PlanItem | undefined, course: Course, term: Term, calendar: Calendar): void {
  if (existing && existing.term !== null) throw new MoveError(`「${course.name}」已经安排在${stage(existing.term)}。`);
  if (!TERMS.includes(term) || term < calendar.currentTerm) throw new MoveError(`新加的课只能安排到${stage(calendar.currentTerm)}及以后。`);
}

export const COUNT_TO_INTERDISCIPLINARY = "经法管融通";

/** 经法管课按同学选的学分归属填 creditCountTo（复制一份，不改存储里的课程） */
function withCreditTo(course: Course, chosen: ReadonlySet<string>): Course {
  if (course.nature !== "经法管融通") return course;
  const creditCountTo = chosen.has(course.code) ? COUNT_TO_INTERDISCIPLINARY : null;
  return course.creditCountTo === creditCountTo ? course : { ...course, creditCountTo };
}

export function itemsOf(state: PlanState, calendar: Calendar): PlanItem[] {
  const items: PlanItem[] = [];
  const chosen = new Set(Array.isArray(state.interdisciplinary) ? state.interdisciplinary : []);
  for (const program of Object.values(state.program.courses)) {
    const course = withCreditTo(program, chosen);
    const record = state.records[course.code];
    if (record) items.push({ course, ...record });
    else {
      const suggested = defaultTerm(course, calendar);
      const term = suggested !== null && suggested > calendar.currentTerm ? suggested : null;
      items.push({ course, term, status: term === null ? "未修读" : "计划修读", score: null });
    }
  }
  for (const custom of Object.values(state.custom)) {
    if (Object.hasOwn(state.program.courses, custom.code) || state.removed.includes(custom.code)) continue;
    const course = withCreditTo(custom, chosen);
    const record = state.records[course.code] ?? { term: null, status: "未修读", score: null };
    items.push({ course, ...record });
  }
  return items;
}

function findItem(state: PlanState, calendar: Calendar, code: string): PlanItem | undefined {
  return itemsOf(state, calendar).find(item => item.course.code === code);
}

function withRecord(state: PlanState, code: string, { term, status, score }: ItemRecord): PlanState {
  const failed = term === null ? [] : state.records[code]?.failed?.filter(attempt => attempt.term < term) ?? [];
  const record = failed.length ? { term, status, score, failed } : { term, status, score };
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
  checkAdd(existing, course, term, calendar);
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

export function restoreCourse(state: PlanState, calendar: Calendar, code: string, term: Term | null, status: Status, score: number | null): PlanState {
  return recordCourse(unremove(state, code), calendar, code, term, status, score);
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

export function clearSections(state: PlanState, term: Term): PlanState {
  return { ...state, sections: { ...state.sections, [term]: {} } };
}
