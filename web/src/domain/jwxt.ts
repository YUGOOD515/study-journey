import { allowedTerms, calendarFor, stage, termOfSemester, TERMS } from "./calendar";
import { buildProgram, COURSE_CODE, isPlanOnly, isRow, JwxtImportError, num, rows, text } from "./program";
import type { ProgramIssue } from "./program";
import type { Calendar, Course, FailedAttempt, PlanState, Profile, Program, Term } from "./types";

export { JwxtImportError };
export const SCHEMA_VERSION = 1;

export interface ImportedRecord {
  course: Course;
  term: Term;
  status: "已修读" | "未通过" | "正在修读";
  score: number | null;
  note: string | null;
  failed: FailedAttempt[];
}

export interface UnresolvedCourse {
  code: string;
  name: string;
  attr: string;
  term: Term;
  status: ImportedRecord["status"];
  score: number | null;
  failed: FailedAttempt[];
}

export interface ImportPlan {
  program: Program;
  issues: ProgramIssue[];
  calendar: Calendar;
  term: Term;
  student: Profile;
  records: ImportedRecord[];
  sections: Record<string, string>;
  warnings: string[];
  unresolved: UnresolvedCourse[];
  /** 课序号随手填后实际导入的在修课一起保存。 */
  unresolvedSections?: Record<string, string>;
}

export function scoreOf(value: unknown): [number | null, boolean] {
  const s = text(value, 20);
  const n = num(s);
  if (n !== null) return [n >= 0 && n <= 100 ? n : null, n >= 60];
  return [null, !s.includes("不") && ["优秀", "良好", "中等", "及格", "合格", "通过"].some(word => s.includes(word))];
}

type Row = Record<string, unknown>;
type Result = Omit<ImportedRecord, "course">;
type FindOffered = (code: string) => Course | null;

/** 成绩页按课程号合并：成绩取最高分，通过记第一次通过的学期，否则记最后一次考试。 */
function readGrades(grades: Row[], year: number, info: Map<string, Row>): Map<string, Result> {
  const found = new Map<string, Result>();
  const failures = new Map<string, Map<Term, number | null>>();
  for (const grade of grades) {
    const code = text(grade.code, 12);
    const term = termOfSemester(text(grade.semester, 20), year);
    if (!COURSE_CODE.test(code) || term === null) continue;
    info.set(code, grade);
    const [score, passed] = scoreOf(grade.score);
    if (!passed && TERMS.includes(term)) {
      const attempts = failures.get(code) ?? new Map<Term, number | null>();
      const best = attempts.get(term) ?? null;
      attempts.set(term, score !== null && (best === null || score > best) ? score : best);
      failures.set(code, attempts);
    }

    const previous = found.get(code);
    if (!previous) {
      found.set(code, { term, score, status: passed ? "已修读" : "未通过", note: null, failed: [] });
      continue;
    }
    if (score !== null && (previous.score === null || score > previous.score)) previous.score = score;
    if (passed) {
      previous.term = previous.status === "已修读" ? Math.min(term, previous.term) : term;
      previous.status = "已修读";
    } else if (previous.status === "未通过") previous.term = Math.max(term, previous.term);
  }
  for (const [code, attempts] of failures) {
    const result = found.get(code)!;
    result.failed = [...attempts].filter(([term]) => term < result.term)
      .sort(([a], [b]) => a - b).map(([term, score]) => ({ term, score }));
  }
  return found;
}

function addCourseDetails(info: Map<string, Row>, code: string, row: Row): void {
  const previous = info.get(code);
  info.set(code, {
    ...previous,
    name: text(previous?.name) || row.name,
    attr: text(previous?.attr) || row.attr,
  });
}

/** 课程号以 codes 为准，课表的名称和属性只补空值。 */
function readHistory(raw: unknown, year: number, current: Term, info: Map<string, Row>): Map<string, Term[]> | null {
  if (!Array.isArray(raw)) return null;
  const terms = new Map<string, Term[]>();
  const entries = rows(raw).map(entry => ({ entry, term: termOfSemester(text(entry.semester, 20), year) }));
  entries.sort((a, b) => (b.term ?? 0) - (a.term ?? 0));
  for (const { entry, term } of entries) {
    if (term === null || term < 1 || term >= current || !Array.isArray(entry.codes)) continue;
    const codes = new Set(entry.codes.map(value => text(value, 12)).filter(code => COURSE_CODE.test(code)));
    for (const code of codes) {
      const seen = terms.get(code);
      if (!seen) terms.set(code, [term]);
      else if (seen.at(-1) !== term) seen.push(term);
    }
    if (entry.courses !== undefined) {
      for (const course of rows(entry.courses)) {
        const code = text(course.code, 12);
        if (codes.has(code)) addCourseDetails(info, code, course);
      }
    }
  }
  for (const seen of terms.values()) seen.reverse();
  return terms;
}

function inProgress(term: Term, previous?: Result, note: string | null = null): Result {
  const failed = previous?.status === "未通过"
    ? [...previous.failed, { term: previous.term, score: previous.score }].filter(a => TERMS.includes(a.term) && a.term < term)
    : [];
  return { term, status: "正在修读", score: null, note, failed };
}

export const NOTE_PENDING = "成绩页没读到这门课，按课表记为已修，成绩待确认";
export const NOTE_EXEMPT = "成绩单和每学期课表里都没有这门课（可能是免修或学分认定），学期按培养方案估的";

export function makeCustomCourse(code: string, name: string, attr: string, credits: number, interdisciplinary = false): Course {
  return {
    code, name, category: interdisciplinary ? "major_platform" : "general_education",
    nature: interdisciplinary ? "经法管融通" : attr === "通选" ? "选修" : "跨专业",
    credits, offeredTerm: null, subcategory: null, prerequisiteCode: null, creditCountTo: null, inProgram: false,
  };
}

function customCourse(code: string, info?: Row, findOffered?: FindOffered): Course | null {
  const offered = findOffered?.(code);
  if (offered) return offered;
  const credits = num(info?.credits);
  if (!credits) return null;
  const interdisciplinary = text(info?.type, 40).includes("经法管融通");
  return makeCustomCourse(code, text(info?.name) || code, text(info?.attr, 10), credits, interdisciplinary);
}

export function buildImportPlan(raw: unknown, options: {
  today?: Date;
  findOffered?: FindOffered;
  prerequisites?: Record<string, string>;
} = {}): ImportPlan {
  if (!isRow(raw) || raw.v !== SCHEMA_VERSION) {
    throw new JwxtImportError("书签版本太旧了：请回到学旅的导入页，重新把「导入教务数据」拖到书签栏。");
  }
  const profile = isRow(raw.student) ? raw.student : {};
  const year = profile.enrollment_year;
  if (typeof year !== "number" || !Number.isInteger(year)) throw new JwxtImportError("没读到你的年级，请确认教务系统已经登录。");
  const student = { enrollmentYear: year, major: text(profile.major, 40), className: text(profile.class, 20) || null };
  const table = isRow(raw.program) ? raw.program : {};
  const courseRows = rows(table.courses);
  const { program, issues } = buildProgram({ groups: table.groups, courses: courseRows, plan: table.plan }, student, options.prerequisites);
  const calendar = calendarFor(year, options.today);
  const current = calendar.currentTerm;
  const warnings: string[] = [];
  const blocked = Array.isArray(raw.blocked) && raw.blocked.length > 0;
  if (blocked) {
    warnings.push("教务系统提示本学期还没评教，成绩页暂时读不到：以前学期课表里的课先按已修计入，成绩待确认。评教后重新导入一次就能补上成绩。");
  }
  const semester = text(raw.semester, 20);
  const schoolTerm = termOfSemester(semester, year);
  if (schoolTerm !== null && schoolTerm !== current) {
    const label = TERMS.includes(schoolTerm) ? stage(schoolTerm) : semester;
    warnings.push(`教务系统的当前学期是${label}，学旅按${stage(current)}处理。`);
  }

  const info = new Map<string, Row>();
  const gradeRows = rows(raw.grades);
  const grades = readGrades(gradeRows, year, info);
  const found = new Map(grades);
  const programResults = new Map<string, { passed: boolean; score: number | null; name: string }>();
  for (const row of courseRows) {
    const code = text(row.code, 12);
    if (!COURSE_CODE.test(code)) continue;
    const match = /^(已修|不及格)(?:\(([\d.]*)\))?$/.exec(String(row.done ?? "").replace(/\s/g, ""));
    if (!match || (match[1] === "已修" && match[2] === undefined)) continue;
    programResults.set(code, { passed: match[1] === "已修", score: num(match[2]), name: text(row.name) || code });
  }
  const done = new Map<string, number | null>();
  for (const [code, result] of programResults) {
    if (result.passed) done.set(code, result.score);
  }
  for (const row of rows(raw.completion)) {
    const code = text(row.code, 12);
    if (!COURSE_CODE.test(code)) continue;
    const previous = info.get(code);
    if (!num(previous?.credits)) info.set(code, { ...previous, credits: row.credits });
    addCourseDetails(info, code, row);
    if (text(row.score, 20).includes("修读中") && found.get(code)?.status !== "正在修读") {
      found.set(code, inProgress(current, found.get(code)));
    }
    const [score, passed] = scoreOf(row.score);
    if (passed && !done.has(code) && !programResults.has(code)) done.set(code, score);
  }

  // 课表中的重修课也算在修；已提前结课的保留成绩提示。
  const sectionRows = rows(raw.sections);
  const scheduled = new Set<string>();
  for (const row of sectionRows) {
    const code = text(row.code, 12);
    if (!COURSE_CODE.test(code)) continue;
    scheduled.add(code);
    addCourseDetails(info, code, row);
    if (found.get(code)?.status === "正在修读") continue;
    const score = done.get(code);
    const note = score === undefined ? null :
      `成绩已出${score === null ? "" : `（${score}）`}，学期结束后会算进已修`;
    found.set(code, inProgress(current, found.get(code), note));
  }

  const history = readHistory(raw.history, year, current, info);
  for (const [code, terms] of history ?? []) {
    const pd = programResults.get(code);
    const previous = found.get(code);
    if (previous) {
      if (previous.status === "正在修读" && !grades.has(code) && pd?.passed === false) {
        previous.failed = terms.map(term => ({ term, score: null }));
      }
      continue;
    }
    const term = terms.at(-1)!;
    if (pd?.passed === false) {
      found.set(code, { term, status: "未通过", score: pd.score, note: null,
        failed: terms.slice(0, -1).map(term => ({ term, score: null })) });
    } else {
      found.set(code, { term, status: "已修读", score: pd?.score ?? null,
        note: pd ? null : NOTE_PENDING, failed: [] });
    }
  }

  // 成绩和课表都没有的已修课（如免修或学分认定），才按培养方案建议学期估。
  let estimated = 0;
  for (const [code, score] of done) {
    if (found.has(code)) continue;
    const course = program.courses[code];
    const allowed = course ? allowedTerms(course.offeredTerm) : [];
    const suggested = allowed.length < 8 ? allowed[0] : undefined;
    const term = Math.min(suggested ?? current - 1, current - 1);
    if (term >= 1) {
      found.set(code, { term, status: "已修读", score, note: NOTE_EXEMPT, failed: [] });
      estimated += 1;
    }
  }
  for (const [code, { passed, name }] of programResults) {
    if (!passed && !grades.has(code) && !history?.has(code) && !scheduled.has(code)) {
      warnings.push(`「${name}」在成绩单和每学期课表里都找不到是哪个学期，没有导入。`);
    }
  }
  if (!blocked && !gradeRows.length && done.size) {
    warnings.push("没从教务系统的成绩页读到任何成绩，已修课程的学期按每学期课表确定。如果你的成绩页明明有成绩，请点顶栏「反馈」告诉我们。");
  }
  if (history === null && estimated) {
    warnings.push(`有 ${estimated} 门课的学期是按培养方案估的。你的书签是旧版：回到导入页重新把「导入教务数据」拖到书签栏，再导入一次，就能按每学期的课表读到真实学期。`);
  }

  const records: ImportedRecord[] = [];
  const unresolved: UnresolvedCourse[] = [];
  for (const [code, result] of found) {
    if (!TERMS.includes(result.term) || result.term > current) {
      warnings.push(`${code} 的学期对不上，跳过了。`);
      continue;
    }
    const details = info.get(code);
    const course = program.courses[code] ?? customCourse(code, details, options.findOffered);
    const { term, note, failed } = result;
    let { status, score } = result;
    if (term === current && status !== "正在修读") {
      if (course) warnings.push(`「${course.name}」本学期成绩已出，先记为正在修读，下学期会自动算进已修。`);
      status = "正在修读";
      score = null;
    }
    if (course) records.push({ course, term, status, score, note, failed });
    else unresolved.push({ code, name: text(details?.name) || code, attr: text(details?.attr), term, status, score, failed });
  }
  unresolved.sort((a, b) => a.term - b.term || a.code.localeCompare(b.code));

  const inCurrent = new Set(records.filter(r => r.term === current).map(r => r.course.code));
  const unresolvedCurrent = new Set(unresolved.filter(r => r.term === current).map(r => r.code));
  const sections: Record<string, string> = {};
  const unresolvedSections: Record<string, string> = {};
  for (const row of sectionRows) {
    const code = text(row.code, 12);
    const seq = text(row.seq, 10);
    if (!seq) continue;
    if (inCurrent.has(code)) sections[code] = seq;
    else if (unresolvedCurrent.has(code)) unresolvedSections[code] = seq;
  }
  return {
    program, issues, calendar, term: current, student, records, sections, warnings, unresolved,
    ...(Object.keys(unresolvedSections).length ? { unresolvedSections } : {}),
  };
}

export function countStatus(plan: ImportPlan, status: ImportedRecord["status"]): number {
  return plan.records.filter(r => r.status === status).length;
}

/** 过去和本学期用教务记录覆盖，以后学期保留手动规划；撤销只留最近一份。 */
export function applyImport(prev: PlanState | null, plan: ImportPlan, now: Date, credits?: Record<string, number>): PlanState {
  const records: PlanState["records"] = {};
  const custom: PlanState["custom"] = {};
  let importBackup: PlanState["importBackup"] = null;
  if (prev) {
    const { importBackup: _older, ...backup } = prev;
    importBackup = backup;
    for (const [code, record] of Object.entries(prev.records)) {
      // 过去和本学期以教务为准；课外素质教育这类原文课教务里没有，同学自己排的学期和状态照旧保留
      const keepPast = isPlanOnly({ code }) && Object.hasOwn(plan.program.courses, code);
      if (record.term === null || (record.term <= plan.term && !keepPast)) continue;
      records[code] = record;
      const course = prev.custom[code];
      if (course) custom[code] = course;
    }
  }
  const imported: Omit<ImportedRecord, "note">[] = [...plan.records];
  const importedSections = { ...plan.sections };
  for (const { code, name, attr, term, status, score, failed } of plan.unresolved) {
    const amount = credits?.[code] ?? 0;
    if (!(amount > 0 && Number.isFinite(amount))) continue;
    const course = makeCustomCourse(code, name, attr, amount);
    imported.push({ course, term, status, score, failed });
    const seq = plan.unresolvedSections?.[code];
    if (term === plan.term && seq) importedSections[code] = seq;
  }
  for (const { course, term, status, score, failed } of imported) {
    records[course.code] = failed.length ? { term, status, score, failed: [...failed] } : { term, status, score };
    if (!course.inProgram) custom[course.code] = course;
  }
  const sections = { ...prev?.sections };
  if (Object.keys(importedSections).length) sections[plan.term] = importedSections;
  return {
    schema: 1, profile: { ...plan.student }, program: plan.program, records, custom, sections, removed: [],
    interdisciplinary: [...(prev?.interdisciplinary ?? [])],
    importedAt: now.toISOString(), importBackup,
  };
}

export function undoImport(state: PlanState): PlanState | null {
  return state.importBackup && { ...state.importBackup, importBackup: null };
}
