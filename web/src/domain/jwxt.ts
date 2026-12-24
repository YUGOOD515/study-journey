import { isSport, type SportClass } from "./sport";
import { allowedTerms, calendarFor, semesterId, stage, termOfSemester, TERMS } from "./calendar";
import { buildProgram, COURSE_CODE, isPlanOnly, isRow, JwxtImportError, num, rows, text } from "./program";
import type { ProgramIssue } from "./program";
import type { Calendar, Course, FailedAttempt, PlanState, Profile, Program, Term } from "./types";

export { JwxtImportError };
export const SCHEMA_VERSION = 1;

export interface ImportedRecord {
  course: Course;
  term: Term;
  /** 计划修读 = 教务已经公布的下学期课表里的课 */
  status: "已修读" | "未通过" | "正在修读" | "计划修读";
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
  /** 下学期课表已经公布（里面有课）：那是哪个学期、课表里选定的教学班。
   *  那学期的开课表学旅还没有时 sections 是空的：课表页会借往年同季的开课表，课序号对过去会是别的班。 */
  upcoming?: { term: Term; sections: Record<string, string> };
  /** 最近一次体育专项上的是哪个班：下学期要接着上同一个项目 */
  sportClass?: SportClass;
}

export function scoreOf(value: unknown): [number | null, boolean] {
  const s = text(value, 20);
  const n = num(s);
  if (n !== null) return [n >= 0 && n <= 100 ? n : null, n >= 60];
  return [null, !s.includes("不") && ["优秀", "良好", "中等", "及格", "合格", "通过"].some(word => s.includes(word))];
}

type Row = Record<string, unknown>;
type Result = Omit<ImportedRecord, "course">;
type FindOffered = (code: string, semesterId?: string) => Course | null;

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
function readHistory(raw: Row[], year: number, current: Term, info: Map<string, Row>): Map<string, Term[]> {
  const terms = new Map<string, Term[]>();
  const entries = raw.map(entry => ({ entry, term: termOfSemester(text(entry.semester, 20), year) }));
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

/** 每学期课表里某一学期的课；没读到那个学期或者还没有课时返回 null。旧书签只有课程号，没有课序号。 */
function timetableOf(history: Row[], term: Term, year: number): Row[] | null {
  const entry = history.find(e => termOfSemester(text(e.semester, 20), year) === term && Array.isArray(e.codes) && e.codes.length);
  if (!entry) return null;
  return entry.courses === undefined ? (entry.codes as unknown[]).map(code => ({ code })) : rows(entry.courses);
}

const codesOf = (list: Row[]) => new Set(list.map(row => text(row.code, 12)).filter(code => COURSE_CODE.test(code)));

/** 本学期在修，或者排在以后学期的课；之前没通过的几次带上。 */
function studying(status: "正在修读" | "计划修读", term: Term, previous?: Result, note: string | null = null): Result {
  const failed = previous?.status === "未通过"
    ? [...previous.failed, { term: previous.term, score: previous.score }].filter(a => TERMS.includes(a.term) && a.term < term)
    : [];
  return { term, status, score: null, note, failed };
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

function customCourse(code: string, semester: string, info?: Row, findOffered?: FindOffered): Course | null {
  const offered = findOffered?.(code, semester);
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
  /** 学旅有没有这个学期（'2026-2027-2'）的开课表；不传当作没有 */
  isPublished?: (semester: string) => boolean;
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
  // 教务课表页默认显示的学期不一定是本学期：下学期课表公布后会提前切过去，学期刚开始时又可能还停在上学期。
  // 所以 sections 按它自己的学期归类，本学期的课表再从每学期课表里找。四年以外的学期（延期毕业）和日历一样归到头尾两个学期。
  const sectionRows = rows(raw.sections);
  const historyRows = Array.isArray(raw.history) ? rows(raw.history) : null;
  const schoolTerm = Math.min(Math.max(termOfSemester(semester, year) ?? current, 1), 8);
  const currentRows = schoolTerm === current ? sectionRows : timetableOf(historyRows ?? [], current, year);
  const upcomingTerm = schoolTerm > current ? schoolTerm : current + 1;
  const upcomingRows = schoolTerm > current ? sectionRows : timetableOf(historyRows ?? [], upcomingTerm, year) ?? [];
  const earlierRows = schoolTerm < current ? sectionRows : [];
  const currentCodes = codesOf(currentRows ?? []);
  const otherCodes = codesOf([...upcomingRows, ...earlierRows]);
  if (schoolTerm > current && currentRows === null) {
    warnings.push(`教务系统的当前学期已经是${stage(schoolTerm)}，没读到${stage(current)}（本学期）的课表，在修的课可能不全。` + (historyRows
      ? "请重新点一次书签再导入。"
      : "你的书签是旧版：回到导入页重新把「导入教务数据」拖到书签栏，再导入一次。"));
  } else if (schoolTerm < current) {
    warnings.push(`教务系统的当前学期还是${stage(schoolTerm)}，那张课表按${stage(schoolTerm)}的课导入。` +
      (currentRows === null ? `${stage(current)}（本学期）的课表没读到，等教务系统切换学期后再导入一次。` : ""));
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
    // 「修读中」不分学期：只出现在别的学期课表里的课，跟着那张课表走
    if (text(row.score, 20).includes("修读中") && found.get(code)?.status !== "正在修读"
      && (currentCodes.has(code) || !otherCodes.has(code))) {
      found.set(code, studying("正在修读", current, found.get(code)));
    }
    const [score, passed] = scoreOf(row.score);
    if (passed && !done.has(code) && !programResults.has(code)) done.set(code, score);
  }

  // 课表中的重修课也算在修；已提前结课的保留成绩提示。
  for (const row of currentRows ?? []) {
    const code = text(row.code, 12);
    if (!COURSE_CODE.test(code)) continue;
    addCourseDetails(info, code, row);
    if (found.get(code)?.status === "正在修读") continue;
    const score = done.get(code);
    const note = score === undefined ? null :
      `成绩已出${score === null ? "" : `（${score}）`}，学期结束后会算进已修`;
    found.set(code, studying("正在修读", current, found.get(code), note));
  }

  const earlier = earlierRows.length ? [{ semester, codes: earlierRows.map(row => row.code), courses: earlierRows }] : [];
  const history = readHistory([...(historyRows ?? []), ...earlier], year, current, info);
  for (const [code, terms] of history) {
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

  // 下学期课表里的课排进计划。已经修过或本学期在修的课保留原来的记录：一门课只有一条记录，换过去会少算学分。
  const kept: string[] = [];
  const upcomingCodes = codesOf(upcomingRows);
  for (const row of upcomingRows) {
    const code = text(row.code, 12);
    if (!COURSE_CODE.test(code)) continue;
    addCourseDetails(info, code, row);
    const previous = found.get(code);
    if (!previous || previous.status === "未通过") found.set(code, studying("计划修读", upcomingTerm, previous));
    else if (previous.status !== "计划修读") kept.push(program.courses[code]?.name ?? (text(row.name) || code));
  }
  if (kept.length) {
    warnings.push(`${stage(upcomingTerm)}课表里的「${[...new Set(kept)].join("」「")}」已经修过或正在修，保留原来的记录，没有再排进${stage(upcomingTerm)}。`);
  }
  for (const [code, { passed, name }] of programResults) {
    if (!passed && !grades.has(code) && !history.has(code) && !currentCodes.has(code) && !upcomingCodes.has(code)) {
      warnings.push(`「${name}」在成绩单和每学期课表里都找不到是哪个学期，没有导入。`);
    }
  }
  if (!blocked && !gradeRows.length && done.size) {
    warnings.push("没从教务系统的成绩页读到任何成绩，已修课程的学期按每学期课表确定。如果你的成绩页明明有成绩，请点顶栏「反馈」告诉我们。");
  }
  if (historyRows === null && estimated) {
    warnings.push(`有 ${estimated} 门课的学期是按培养方案估的。你的书签是旧版：回到导入页重新把「导入教务数据」拖到书签栏，再导入一次，就能按每学期的课表读到真实学期。`);
  }

  // 课程号格式不认识的课说出来，不能悄悄丢掉
  const strange = new Map<string, string>();
  for (const row of [...courseRows, ...gradeRows, ...rows(raw.completion), ...sectionRows,
    ...(historyRows ?? []).flatMap(e => e.courses === undefined ? [] : rows(e.courses))]) {
    const code = text(row.code, 20);
    if (/\d/.test(code) && !COURSE_CODE.test(code)) strange.set(code, text(row.name) || code);
  }
  if (strange.size) {
    warnings.push(`有 ${strange.size} 门课的课程号学旅不认识，没有导入：「${[...strange.values()].join("」「")}」。请点顶栏「反馈」告诉我们。`);
  }

  const records: ImportedRecord[] = [];
  const unresolved: UnresolvedCourse[] = [];
  for (const [code, result] of found) {
    if (!TERMS.includes(result.term) || (result.term > current && result.status !== "计划修读")) {
      warnings.push(`${code} 的学期对不上，跳过了。`);
      continue;
    }
    const details = info.get(code);
    const course = program.courses[code] ?? customCourse(code, semesterId(calendar, result.term), details, options.findOffered);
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

  const unresolvedSections: Record<string, string> = {};
  const sectionsIn = (term: Term, list: Row[]) => {
    const known = new Set(records.filter(r => r.term === term).map(r => r.course.code));
    const unknown = new Set(unresolved.filter(r => r.term === term).map(r => r.code));
    const picked: Record<string, string> = {};
    for (const row of list) {
      const code = text(row.code, 12);
      const seq = text(row.seq, 10);
      if (!seq) continue;
      if (known.has(code)) picked[code] = seq;
      else if (unknown.has(code)) unresolvedSections[code] = seq;
    }
    return picked;
  };
  const sections = sectionsIn(current, currentRows ?? []);
  const upcoming = upcomingRows.length
    ? { term: upcomingTerm, sections: options.isPublished?.(semesterId(calendar, upcomingTerm)) ? sectionsIn(upcomingTerm, upcomingRows) : {} } : null;
  // 课序号在每学期课表和成绩页里都有；还没评教时只有课表那份
  const sportRows = [
    ...(historyRows ?? []).flatMap(e => (Array.isArray(e.courses) ? rows(e.courses) : []).map(row => ({ row, term: termOfSemester(text(e.semester, 20), year) }))),
    ...gradeRows.map(row => ({ row, term: termOfSemester(text(row.semester, 20), year) })),
    ...sectionRows.map(row => ({ row, term: schoolTerm })),
  ];
  const sportCodes = new Set(records.filter(r => isSport(r.course.name)).map(r => r.course.code));
  const sportClass = sportRows.flatMap(({ row, term }): SportClass[] => {
    const code = text(row.code, 12), seq = text(row.seq, 10);
    return term !== null && term <= current && seq && sportCodes.has(code) ? [{ term, code, seq }] : [];
  }).sort((a, b) => b.term - a.term)[0];
  return {
    program, issues, calendar, term: current, student, records, sections, warnings, unresolved,
    ...(Object.keys(unresolvedSections).length ? { unresolvedSections } : {}),
    ...(upcoming ? { upcoming } : {}),
    ...(sportClass ? { sportClass } : {}),
  };
}

export function countStatus(plan: ImportPlan, status: ImportedRecord["status"]): number {
  return plan.records.filter(r => r.status === status).length;
}

/** 原来排在下学期、但公布的下学期课表里没有的课：可能退掉了，也可能是同学自己的打算，分不出来，在预览里问。
 *  课外素质教育这类原文课教务里本来就没有，不问。 */
export function missingFromUpcoming(prev: PlanState | null, plan: ImportPlan): Course[] {
  if (!prev || !plan.upcoming) return [];
  const inSchool = new Set([...plan.records.map(r => r.course.code), ...plan.unresolved.map(u => u.code)]);
  return Object.entries(prev.records).flatMap(([code, record]) => {
    if (record.term !== plan.upcoming!.term || inSchool.has(code) || isPlanOnly({ code })) return [];
    const course = plan.program.courses[code] ?? prev.custom[code];
    return course ? [course] : [];
  });
}

/** 过去和本学期用教务记录覆盖，以后学期保留手动规划（已经公布的下学期课表只往里加课、选班）；撤销只留最近一份。
 *  drop：同学在预览里确认要移出下学期的课（见 missingFromUpcoming），方案课回到待安排，自选课删掉。 */
export function applyImport(
  prev: PlanState | null, plan: ImportPlan, now: Date, credits?: Record<string, number>, drop: readonly string[] = [],
): PlanState {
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
      if (drop.includes(code)) {
        // 必修课没有记录时会按建议学期自动排回去，所以要明确记成待安排
        if (Object.hasOwn(plan.program.courses, code)) records[code] = { term: null, status: "未修读", score: null };
        continue;
      }
      records[code] = record;
      const course = prev.custom[code];
      if (course) custom[code] = course;
    }
  }
  const imported: (Omit<ImportedRecord, "note"> & { note?: string | null })[] = [...plan.records];
  const importedSections = { ...plan.sections };
  const upcomingSections = { ...plan.upcoming?.sections };
  for (const { code, name, attr, term, status, score, failed } of plan.unresolved) {
    const amount = credits?.[code] ?? 0;
    if (!(amount > 0 && Number.isFinite(amount))) continue;
    const course = makeCustomCourse(code, name, attr, amount);
    imported.push({ course, term, status, score, failed });
    const seq = plan.unresolvedSections?.[code];
    if (term === plan.term && seq) importedSections[code] = seq;
    else if (term === plan.upcoming?.term && seq) upcomingSections[code] = seq;
  }
  for (const { course, term, status, score, failed, note } of imported) {
    records[course.code] = {
      term, status, score,
      ...(failed.length ? { failed: [...failed] } : {}),
      ...(note === NOTE_PENDING ? { scorePending: true } : {}),
    };
    if (!course.inProgram) custom[course.code] = course;
  }
  const sections = { ...prev?.sections };
  if (Object.keys(importedSections).length) sections[plan.term] = importedSections;
  if (plan.upcoming) {
    const { term } = plan.upcoming;
    const kept = Object.entries(sections[term] ?? {}).filter(([code]) => !drop.includes(code));
    if (sections[term] || Object.keys(upcomingSections).length) sections[term] = { ...Object.fromEntries(kept), ...upcomingSections };
  }
  return {
    schema: 1, profile: { ...plan.student }, program: plan.program, records, custom, sections, removed: [],
    interdisciplinary: [...(prev?.interdisciplinary ?? [])],
    ...(prev?.wishes ? { wishes: prev.wishes } : {}),
    ...(plan.sportClass ?? prev?.sportClass ? { sportClass: plan.sportClass ?? prev!.sportClass! } : {}),
    importedAt: now.toISOString(), importBackup,
  };
}

export function undoImport(state: PlanState): PlanState | null {
  return state.importBackup && { ...state.importBackup, importBackup: null };
}
