// AI 补录（导入预览里的「还有课没导进来」）：同学粘贴文字或截图 → Worker 转给 DeepSeek 抽出课程 → 这里对上课程、学期、状态，
// 同学在预览里勾选、补学期或学分后，并进这次导入（和书签读到的课一起确认、一起撤销）。
// AI 只负责「读」：学分优先按培养方案和学旅的开课库，都查不到才用 AI 从同学内容里读到的学分（同学可以改）。
// parseAiCourses 和几个上限 Worker 也用，保证两边对 AI 输出的清洗一致。
import { semesterId, TERMS } from "./calendar";
import { makeCustomCourse, scoreOf, type ImportedRecord, type ImportPlan } from "./jwxt";
import { courseNameKey } from "./offerings";
import { COURSE_CODE, text } from "./program";
import type { Course, Term } from "./types";

export const AI_MAX_TEXT = 6000;
export const AI_MAX_IMAGES = 3;
/** 每张截图（data URL）的长度上限，约 1.1MB 图片；前端会先把截图压到这以内 */
export const AI_MAX_IMAGE_CHARS = 1_500_000;
export const AI_MAX_COURSES = 80;
export const NOTE_AI = "AI 补录";
/** 没有课程号的课在学旅里的课程号前缀（像培养方案原文课的 P-），不会和教务课程号撞上 */
export const AI_CODE_PREFIX = "X-";

/** AI 从同学内容里读出的一门课（已清洗） */
export interface AiCourse {
  code: string | null;
  name: string;
  /** 学期原文：'2024-2025-1'、'大二上'、'2025 春'…… */
  semester: string | null;
  credits: number | null;
  /** 成绩原文：'92'、'良好'、'不及格'…… */
  score: string | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 清洗 AI 返回的 JSON：{ courses: [...] }。不认识的字段丢掉，看不懂的值记为 null。 */
export function parseAiCourses(raw: unknown): AiCourse[] {
  const list = isObject(raw) && Array.isArray(raw.courses) ? raw.courses : [];
  const out: AiCourse[] = [];
  for (const item of list.slice(0, AI_MAX_COURSES)) {
    if (!isObject(item)) continue;
    const name = text(item.name, 60);
    if (!name) continue;
    const code = text(item.code, 12).toUpperCase();
    const credits = typeof item.credits === "number" ? item.credits : Number(text(item.credits, 8) || NaN);
    out.push({
      code: COURSE_CODE.test(code) ? code : null,
      name,
      semester: text(item.semester, 20) || null,
      credits: Number.isFinite(credits) && credits > 0 && credits <= 30 ? credits : null,
      score: text(item.score, 20) || null,
    });
  }
  return out;
}

const STAGES = ["一", "二", "三", "四"];

/** 学期原文 → 学期序号；看不出或不在大一上到大四下之间返回 null。 */
export function termOfAiSemester(semester: string | null, enrollmentYear: number): Term | null {
  const s = (semester ?? "").normalize("NFKC").replace(/\s+/g, "");
  let term: number | null = null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{4})-([12])$/.exec(s))) {
    const [a, b, n] = [Number(m[1]), Number(m[2]), Number(m[3])];
    // AI 偶尔把「2025 春」写成 2025-2025-2：按学年起始年纠正
    const start = b === a + 1 ? a : n === 2 ? a - 1 : a;
    term = (start - enrollmentYear) * 2 + n;
  } else if ((m = /^(\d{4})年?(春|秋)/.exec(s))) {
    const y = Number(m[1]);
    term = m[2] === "秋" ? (y - enrollmentYear) * 2 + 1 : (y - 1 - enrollmentYear) * 2 + 2;
  } else if ((m = /大([一二三四])(上|下)/.exec(s))) {
    term = STAGES.indexOf(m[1]!) * 2 + (m[2] === "上" ? 1 : 2);
  } else if ((m = /^第?([1-8])学期$/.exec(s))) {
    term = Number(m[1]);
  }
  return term !== null && TERMS.includes(term) ? term : null;
}

/** 预览里的一行候选 */
export interface AiDraft {
  /** 学旅里的课程号：教务课程号，或者 X-课程名（没有课程号又对不上的课） */
  code: string;
  name: string;
  /** 培养方案或开课库里对上的课（学分以它为准）；null = 对不上，学分用 AI 读到的或同学填的 */
  matched: Course | null;
  /** AI 从同学内容里读到的学分 */
  aiCredits: number | null;
  /** 看不出学期时为 null，要同学选 */
  term: Term | null;
  score: string | null;
  /** 这次导入里已经有这门课（勾选后用 AI 补录的结果替换） */
  existing: boolean;
}

export interface Finders {
  byCode?: (code: string, semesterId?: string) => Course | null;
  byName?: (name: string) => Course | null;
}

/** AI 读出的课 → 预览候选：按课程号、再按课程名在培养方案和开课库里找。同一门课只留第一次出现的。 */
export function draftsFrom(courses: AiCourse[], plan: ImportPlan, finders: Finders = {}): AiDraft[] {
  const programByName = new Map<string, Course[]>();
  for (const course of Object.values(plan.program.courses)) {
    const key = courseNameKey(course.name);
    programByName.set(key, [...(programByName.get(key) ?? []), course]);
  }
  const imported = new Set([...plan.records.map((r) => r.course.code), ...plan.unresolved.map((u) => u.code)]);
  const seen = new Set<string>();
  const drafts: AiDraft[] = [];
  for (const c of courses) {
    let matched: Course | null = null;
    const term = termOfAiSemester(c.semester, plan.student.enrollmentYear);
    if (c.code) {
      matched = plan.program.courses[c.code] ?? finders.byCode?.(c.code, term === null ? undefined : semesterId(plan.calendar, term)) ?? null;
    }
    if (!matched) {
      const sameName = programByName.get(courseNameKey(c.name)) ?? [];
      matched = sameName.length === 1 ? sameName[0]! : c.code ? null : finders.byName?.(c.name) ?? null;
    }
    const code = matched?.code ?? c.code ?? AI_CODE_PREFIX + c.name;
    if (seen.has(code)) continue;
    seen.add(code);
    drafts.push({
      code, name: matched?.name ?? c.name, matched, aiCredits: c.credits,
      term, score: c.score, existing: imported.has(code),
    });
  }
  return drafts;
}

/** 状态和成绩：本学期 = 正在修读；以前学期按成绩判断，没成绩记已修读。以后的学期不收（直接在规划里排）。 */
export function aiStatus(term: Term, score: string | null, currentTerm: Term):
  { status: ImportedRecord["status"]; score: number | null } | { problem: string } {
  if (term > currentTerm) return { problem: "是以后的学期，导入后在规划里直接排就行" };
  if (term === currentTerm) return { status: "正在修读", score: null };
  const s = (score ?? "").normalize("NFKC").trim();
  // 交换、辅修的成绩单常见等级制：A–D、P/Pass、优良中；F/Fail 是没通过
  if (!s || /免修|免考|认定|转换/.test(s) || /^([A-D][+-]?|P|PASS|优|良|中)$/i.test(s)) return { status: "已修读", score: null };
  if (/^(F|FAIL)$/i.test(s)) return { status: "未通过", score: null };
  const [n, passed] = scoreOf(s);
  return { status: passed ? "已修读" : "未通过", score: n };
}

/** 同学在预览里确认过的一行 → 导入记录；还缺学期或学分时返回要补什么。 */
export function aiRecord(draft: AiDraft, term: Term | null, credits: number | null, currentTerm: Term): ImportedRecord | { problem: string } {
  if (term === null) return { problem: "选一下是哪个学期" };
  const course = draft.matched ?? (credits && credits > 0 && credits <= 30 ? makeCustomCourse(draft.code, draft.name, "", credits) : null);
  if (!course) return { problem: "填上学分" };
  const status = aiStatus(term, draft.score, currentTerm);
  if ("problem" in status) return status;
  return { course, term, ...status, note: NOTE_AI, failed: [] };
}

/** 把确认的补录记录并进这次导入：同一门课替换掉原来的（保留之前没通过的那几次），查不到学分的列表里也去掉。 */
export function withAiRecords(plan: ImportPlan, added: ImportedRecord[]): ImportPlan {
  const byCode = new Map(added.map((r) => [r.course.code, r]));
  const records = plan.records.map((r) => {
    const next = byCode.get(r.course.code);
    if (!next) return r;
    byCode.delete(r.course.code);
    return { ...next, failed: r.failed.filter((a) => a.term < next.term) };
  });
  return {
    ...plan,
    records: [...records, ...byCode.values()],
    unresolved: plan.unresolved.filter((u) => !added.some((r) => r.course.code === u.code)),
  };
}
