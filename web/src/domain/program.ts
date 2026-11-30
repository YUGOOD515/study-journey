import { formatCredits } from "./format";
import type { CategoryCode, Nature, Program, Requirement, RequirementType } from "./types";

export interface JwxtProgramGroup {
  no: string;
  name: string;
  required: number;
  earned: number;
}

export interface JwxtProgramCourse {
  code: string;
  name: string;
  group: string | null;
  done: string;
  nature?: string;
  attr?: string;
  credits: string;
  term: string;
}

export type ProgramIssueCode =
  | "no-groups" | "too-few-courses" | "unknown-group" | "course-without-group"
  | "duplicate-course" | "required-credits-mismatch";

export interface ProgramIssue {
  level: "error" | "warning";
  code: ProgramIssueCode;
  message: string;
  courses?: string[];
}

export class JwxtImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JwxtImportError";
  }
}

export function isRow(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function rows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value) && value.length <= 400 && Array.from(value).every(isRow)) return value;
  throw new JwxtImportError("教务数据格式不对，请回到教务页面重新点一次书签。");
}

export function text(value: unknown, limit = 120): string {
  return String(value ?? "").trim().slice(0, limit);
}

export function num(value: unknown): number | null {
  const s = String(value ?? "").trim();
  return /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(s) ? Number(s) : null;
}

export const COURSE_CODE = /^[A-Z]\d{6,8}$/;
const standardNames = {
  general_education: "通识教育",
  major_platform: "大类平台",
  professional_education: "专业教育",
  quality_education: "素质教育",
  practice_education: "实践教育",
};
const keywords: [string, CategoryCode][] = [
  ["通识", "general_education"], ["大类平台", "major_platform"], ["素质", "quality_education"],
  ["实践", "practice_education"], ["专业", "professional_education"],
];
const natureOf: Record<RequirementType, Nature> = {
  required: "必修", elective: "选修", interdisciplinary: "经法管融通",
};
const typeOrder: RequirementType[] = ["required", "elective", "interdisciplinary"];

export function classifyGroup(name: string, natures: string[]): {
  category: CategoryCode; type: RequirementType; baseName: string;
} {
  const baseName = name.replace(/^\d+/, "").trim();
  if (baseName.includes("经法管融通")) return { category: "major_platform", type: "interdisciplinary", baseName };
  const base = baseName.replace(/必修|选修|限选|任选/g, "").trim() || baseName;
  const category = keywords.find(([word]) => baseName.includes(word))?.[1] ?? `other:${base}`;
  const required = baseName.includes("必修") ||
    (!/选修|限选|任选/.test(baseName) && natures.length > 0 && natures.every(n => n === "必修"));
  return { category, type: required ? "required" : "elective", baseName };
}

export function buildProgram(
  raw: { groups: unknown; courses: unknown },
  student: { enrollmentYear: number; major: string },
  prerequisites: Record<string, string> = {},
): { program: Program; issues: ProgramIssue[] } {
  const groups = rows(raw?.groups);
  const courseRows = rows(raw?.courses);
  const issues: ProgramIssue[] = [];
  if (!groups.length) issues.push({
    level: "error", code: "no-groups",
    message: "没读到培养方案的分组（应修学分），请确认教务系统里能打开培养方案页面。",
  });

  const categoryNames: Program["categoryNames"] = { ...standardNames };
  const categories = new Set<CategoryCode>();
  const byNumber = new Map<string, ReturnType<typeof classifyGroup>>();
  const merged = new Map<string, Requirement>();
  for (const group of groups) {
    const no = text(group.no);
    const name = text(group.name);
    const natures = courseRows.filter(row => text(row.group) === no).map(row => text(row.nature)).filter(Boolean);
    const classification = classifyGroup(name, natures);
    const { category, type, baseName } = classification;
    byNumber.set(no, classification);
    categories.add(category);
    const other = category.startsWith("other:");
    if (other) {
      categoryNames[category] = category.slice("other:".length);
      issues.push({ level: "warning", code: "unknown-group",
        message: `「${name}」这个分组学旅还不认识，先单独列出来，学分要求照教务的算。` });
    }
    const key = `${category}|${type}`;
    const credits = num(group.required) ?? 0;
    const previous = merged.get(key);
    if (previous) previous.credits += credits;
    else merged.set(key, { category, type, name: other ? baseName : natureOf[type], credits });
  }

  const courses: Program["courses"] = {};
  const withoutGroup = new Set<string>();
  const duplicates = new Set<string>();
  for (const row of courseRows) {
    const code = text(row.code, 12);
    const credits = num(row.credits);
    if (!COURSE_CODE.test(code) || credits === null || credits <= 0) continue;
    const group = byNumber.get(text(row.group));
    if (!group) {
      withoutGroup.add(code);
      continue;
    }
    if (courses[code]) {
      duplicates.add(code);
      continue;
    }
    courses[code] = {
      code, name: text(row.name) || code, category: group.category, nature: natureOf[group.type],
      credits, offeredTerm: text(row.term, 10) || null, subcategory: null,
      prerequisiteCode: null, creditCountTo: null, inProgram: true,
    };
  }
  const listed = Object.values(courses);
  for (const course of listed) {
    const pre = prerequisites[course.code];
    if (pre && Object.hasOwn(courses, pre)) course.prerequisiteCode = pre;
  }
  if (withoutGroup.size) issues.push({ level: "warning", code: "course-without-group", courses: [...withoutGroup],
    message: `有 ${withoutGroup.size} 门课没对上培养方案的分组，先跳过了。` });
  if (duplicates.size) issues.push({ level: "warning", code: "duplicate-course", courses: [...duplicates],
    message: `有 ${duplicates.size} 门课在培养方案里出现了两次，只保留了第一次。` });
  if (listed.length < 5) issues.push({ level: "error", code: "too-few-courses",
    message: `培养方案里只读到 ${listed.length} 门课，不太对，请确认教务系统里能打开培养方案页面。` });

  const categoryOrder = [
    ...(Object.keys(standardNames) as CategoryCode[]).filter(c => categories.has(c)),
    ...Array.from(categories).filter(c => c.startsWith("other:")),
  ];
  const requirements = [...merged.values()].sort((a, b) =>
    categoryOrder.indexOf(a.category) - categoryOrder.indexOf(b.category) || typeOrder.indexOf(a.type) - typeOrder.indexOf(b.type));
  for (const r of requirements) {
    if (r.type !== "required") continue;
    const total = listed.reduce((sum, c) => sum + (c.category === r.category && c.nature === "必修" ? c.credits : 0), 0);
    if (Math.abs(total - r.credits) > 0.01) issues.push({
      level: "warning", code: "required-credits-mismatch",
      message: `${categoryNames[r.category]}必修：培养方案要求 ${formatCredits(r.credits)} 学分，列出的必修课一共 ${formatCredits(total)} 学分。`,
    });
  }
  const name = `${student.major || "我的专业"} · ${student.enrollmentYear} 级`;
  return { program: { name, enrollmentYear: student.enrollmentYear, categoryNames, categoryOrder, requirements, courses }, issues };
}
