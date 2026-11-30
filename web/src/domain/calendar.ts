// 学期与日历：入学年份 + 今天 → 现在是第几学期；学期序号 ↔ 学校学期编号、显示名。
// 移植自 src/study_journey/models/plan.py（Calendar、calendar_for、stage）和 models/timeline.py（stage_range）。
import type { Calendar, Term } from "./types";

export const TERMS: readonly Term[] = [1, 2, 3, 4, 5, 6, 7, 8];

/** 8 月起为秋季学期，2 月起为春季学期（1 月仍算秋季学期）。结果限制在 1–8。 */
export function calendarFor(enrollmentYear: number, today: Date = new Date()): Calendar {
  const year = today.getFullYear();
  const month = today.getMonth() + 1;
  const academicStart = month >= 8 ? year : year - 1;
  const isFall = month >= 8 || month === 1;
  const term = (academicStart - enrollmentYear) * 2 + (isFall ? 1 : 2);
  return { enrollmentYear, currentTerm: Math.min(Math.max(term, 1), 8) };
}

/** 第 5 学期 → '2026 秋'（2024 级） */
export function termLabel(calendar: Calendar, term: Term): string {
  const start = calendar.enrollmentYear + Math.floor((term - 1) / 2);
  return term % 2 ? `${start} 秋` : `${start + 1} 春`;
}

/** 第 5 学期 → '2026-2027-1'（2024 级），和开课数据的学期编号一致 */
export function semesterId(calendar: Calendar, term: Term): string {
  const start = calendar.enrollmentYear + Math.floor((term - 1) / 2);
  return `${start}-${start + 1}-${term % 2 ? 1 : 2}`;
}

/** 学校学期编号 → 学期序号；格式不对返回 null。'2026-2027-1'（2024 级）→ 5 */
export function termOfSemester(semester: string, enrollmentYear: number): Term | null {
  const m = /^(\d{4})-(\d{4})-([12])$/.exec(semester.trim());
  return m ? (Number(m[1]) - enrollmentYear) * 2 + Number(m[3]) : null;
}

/** 第 5 学期 → '大三上'。界面上学期一律这样称呼。 */
export function stage(term: Term): string {
  return ["大一", "大二", "大三", "大四"][Math.floor((term - 1) / 2)] + (term % 2 ? "上" : "下");
}

/** 建议学期：[5] → '大三上'，[5, 6] → '大三上–大三下'，全部 8 个 → '不限' */
export function stageRange(terms: readonly Term[]): string {
  if (terms.length >= 8) return "不限";
  if (terms.length === 1) return stage(terms[0]!);
  return `${stage(terms[0]!)}–${stage(terms[terms.length - 1]!)}`;
}

/** 培养方案建议的开课学期：'1-8'、'5-7' 是范围，单个数字是那一学期，'A'、空或其他表示不限。 */
export function allowedTerms(offeredTerm: string | null): Term[] {
  const s = (offeredTerm ?? "").trim();
  const range = /^(\d)-(\d)$/.exec(s);
  if (range) {
    const out: Term[] = [];
    for (let t = Number(range[1]); t <= Number(range[2]); t++) out.push(t);
    return out;
  }
  if (/^\d$/.test(s) && Number(s) >= 1 && Number(s) <= 8) return [Number(s)];
  return [...TERMS];
}

/** 2024 级起用 2024 版培养方案的模块划分（开课数据里的「所属模块」按版本区分）。 */
export function moduleVersion(enrollmentYear: number): "2024" | "2022" {
  return enrollmentYear >= 2024 ? "2024" : "2022";
}
