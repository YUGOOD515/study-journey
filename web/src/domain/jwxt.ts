import { allowedTerms, calendarFor, stage, termOfSemester, TERMS } from "./calendar";
import { buildProgram, COURSE_CODE, isRow, JwxtImportError, num, rows, text } from "./program";
import type { ProgramIssue } from "./program";
import type { Calendar, Course, PlanState, Profile, Program, Term } from "./types";

export { JwxtImportError };
export const SCHEMA_VERSION = 1;

export interface ImportedRecord {
  course: Course;
  term: Term;
  status: "已修读" | "未通过" | "正在修读";
  score: number | null;
  note: string | null;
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
  for (const grade of grades) {
    const code = text(grade.code, 12);
    const term = termOfSemester(text(grade.semester, 20), year);
    if (!COURSE_CODE.test(code) || term === null) continue;
    info.set(code, grade);
    const [score, passed] = scoreOf(grade.score);
    const previous = found.get(code);
    if (!previous) {
      found.set(code, { term, score, status: passed ? "已修读" : "未通过", note: null });
      continue;
    }
    if (score !== null && (previous.score === null || score > previous.score)) previous.score = score;
    if (passed) {
      previous.term = previous.status === "已修读" ? Math.min(term, previous.term) : term;
      previous.status = "已修读";
    } else if (previous.status === "未通过") previous.term = Math.max(term, previous.term);
  }
  return found;
}

/** 之前每个学期的课表（书签脚本逐学期查的）：课程号 → 最后一次出现的学期（重修以最后一次为准）。旧版书签没有这一项，返回 null。 */
function readHistory(raw: unknown, year: number, current: Term): Map<string, Term> | null {
  if (!Array.isArray(raw)) return null;
  const terms = new Map<string, Term>();
  for (const entry of rows(raw)) {
    const term = termOfSemester(text(entry.semester, 20), year);
    if (term === null || term < 1 || term >= current || !Array.isArray(entry.codes)) continue;
    for (const value of entry.codes) {
      const code = text(value, 12);
      if (COURSE_CODE.test(code) && term > (terms.get(code) ?? 0)) terms.set(code, term);
    }
  }
  return terms;
}

export const NOTE_EXEMPT = "成绩单和每学期课表里都没有这门课（可能是免修或学分认定），学期按培养方案估的";

function customCourse(code: string, info?: Row, findOffered?: FindOffered): Course | null {
  const offered = findOffered?.(code);
  if (offered) return offered;
  const credits = num(info?.credits);
  if (!credits) return null;
  const interdisciplinary = text(info?.type, 40).includes("经法管融通");
  return {
    code, name: text(info?.name) || code, category: interdisciplinary ? "major_platform" : "general_education",
    nature: interdisciplinary ? "经法管融通" : text(info?.attr, 10) === "通选" ? "选修" : "跨专业",
    credits, offeredTerm: null, subcategory: null, prerequisiteCode: null, creditCountTo: null, inProgram: false,
  };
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
  const { program, issues } = buildProgram({ groups: table.groups, courses: courseRows }, student, options.prerequisites);
  const calendar = calendarFor(year, options.today);
  const current = calendar.currentTerm;
  const warnings: string[] = [];
  const semester = text(raw.semester, 20);
  const schoolTerm = termOfSemester(semester, year);
  if (schoolTerm !== null && schoolTerm !== current) {
    const label = TERMS.includes(schoolTerm) ? stage(schoolTerm) : semester;
    warnings.push(`教务系统的当前学期是${label}，学旅按${stage(current)}处理。`);
  }

  const info = new Map<string, Row>();
  const gradeRows = rows(raw.grades);
  const found = readGrades(gradeRows, year, info);
  const history = readHistory(raw.history, year, current);
  const done = new Map<string, number | null>();
  for (const row of courseRows) {
    const match = /^已修\(\s*([\d.]+)?\s*\)/.exec(text(row.done, 30).replaceAll(" ", ""));
    if (match) done.set(text(row.code, 12), num(match[1]));
  }
  for (const row of rows(raw.completion)) {
    const code = text(row.code, 12);
    if (!COURSE_CODE.test(code)) continue;
    if (!info.has(code)) info.set(code, { name: row.name, credits: row.credits, attr: row.attr });
    if (text(row.score, 20).includes("修读中")) {
      found.set(code, { term: current, status: "正在修读", score: null, note: null });
    }
    const [score, passed] = scoreOf(row.score);
    if (passed && !done.has(code)) done.set(code, score);
  }

  // 课表中的重修课也算在修；已提前结课的保留成绩提示。
  const sectionRows = rows(raw.sections);
  for (const row of sectionRows) {
    const code = text(row.code, 12);
    if (!COURSE_CODE.test(code) || found.get(code)?.status === "正在修读") continue;
    if (!info.has(code)) info.set(code, { name: row.name });
    const score = done.get(code);
    const note = score === undefined ? null :
      `成绩已出${score === null ? "" : `（${score}）`}，学期结束后会算进已修`;
    found.set(code, { term: current, status: "正在修读", score: null, note });
  }

  // 学校算已修、成绩单上却没有的课：学期先看之前每学期的课表；课表里也没有（免修、学分认定），才按培养方案建议学期估
  let estimated = 0;
  for (const [code, score] of done) {
    if (!COURSE_CODE.test(code) || found.has(code)) continue;
    const seen = history?.get(code);
    if (seen !== undefined) {
      found.set(code, { term: seen, status: "已修读", score, note: null });
      continue;
    }
    const course = program.courses[code];
    const allowed = course ? allowedTerms(course.offeredTerm) : [];
    const suggested = allowed.length < 8 ? allowed[0] : undefined;
    const term = Math.min(suggested ?? current - 1, current - 1);
    if (term >= 1) {
      found.set(code, { term, status: "已修读", score, note: NOTE_EXEMPT });
      estimated += 1;
    }
  }
  if (!gradeRows.length && done.size) {
    warnings.push("没从教务系统的成绩页读到任何成绩，已修课程的学期按每学期课表确定。如果你的成绩页明明有成绩，请点顶栏「反馈」告诉我们。");
  }
  if (history === null && estimated) {
    warnings.push(`有 ${estimated} 门课的学期是按培养方案估的。你的书签是旧版：回到导入页重新把「导入教务数据」拖到书签栏，再导入一次，就能按每学期的课表读到真实学期。`);
  }

  const records: ImportedRecord[] = [];
  for (const [code, result] of found) {
    if (!TERMS.includes(result.term) || result.term > current) {
      warnings.push(`${code} 的学期对不上，跳过了。`);
      continue;
    }
    const course = program.courses[code] ?? customCourse(code, info.get(code), options.findOffered);
    if (!course) continue;
    if (result.term === current && result.status !== "正在修读") {
      warnings.push(`「${course.name}」本学期成绩已出，先记为正在修读，下学期会自动算进已修。`);
      records.push({ course, ...result, status: "正在修读", score: null });
    } else records.push({ course, ...result });
  }

  const inCurrent = new Set(records.filter(r => r.term === current).map(r => r.course.code));
  const sections: Record<string, string> = {};
  for (const row of sectionRows) {
    const code = text(row.code, 12);
    const seq = text(row.seq, 10);
    if (inCurrent.has(code) && seq) sections[code] = seq;
  }
  return { program, issues, calendar, term: current, student, records, sections, warnings };
}

export function countStatus(plan: ImportPlan, status: ImportedRecord["status"]): number {
  return plan.records.filter(r => r.status === status).length;
}

/** 过去和本学期用教务记录覆盖，以后学期保留手动规划；撤销只留最近一份。 */
export function applyImport(prev: PlanState | null, plan: ImportPlan, now: Date): PlanState {
  const records: PlanState["records"] = {};
  const custom: PlanState["custom"] = {};
  let importBackup: PlanState["importBackup"] = null;
  if (prev) {
    const { importBackup: _older, ...backup } = prev;
    importBackup = backup;
    for (const [code, record] of Object.entries(prev.records)) {
      if (record.term === null || record.term <= plan.term) continue;
      records[code] = record;
      const course = prev.custom[code];
      if (course) custom[code] = course;
    }
  }
  for (const { course, term, status, score } of plan.records) {
    records[course.code] = { term, status, score };
    if (!course.inProgram) custom[course.code] = course;
  }
  const sections = { ...prev?.sections };
  if (Object.keys(plan.sections).length) sections[plan.term] = { ...plan.sections };
  return {
    schema: 1, profile: { ...plan.student }, program: plan.program, records, custom, sections, removed: [],
    interdisciplinary: [...(prev?.interdisciplinary ?? [])],
    importedAt: now.toISOString(), importBackup,
  };
}

export function undoImport(state: PlanState): PlanState | null {
  return state.importBackup && { ...state.importBackup, importBackup: null };
}
