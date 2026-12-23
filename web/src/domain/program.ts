import { formatCredits } from "./format";
import type { CategoryCode, Nature, Program, Requirement, RequirementModule, RequirementType } from "./types";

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
  | "duplicate-course" | "required-credits-mismatch"
  | "plan-missing" | "plan-credits-mismatch" | "plan-total-mismatch";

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

/** 一到三个字母加数字：B0200193 是本校的课，LG1880040、MD18800010 是外校开的通识课，WL020020 是网络课程。 */
export const COURSE_CODE = /^[A-Z]{1,3}\d{6,8}$/;

/** 培养方案原文里没有课程号、只写了名称和学分的选修课（如素质教育选修的「课外素质教育」6 学分）在学旅里的课程号。
 *  不像教务课程号，所以导入时不会和成绩、课表里的课对上，也不在开课表里。 */
export const PLAN_ONLY_PREFIX = "P-";
export const isPlanOnly = (course: { code: string }) => course.code.startsWith(PLAN_ONLY_PREFIX);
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

function categoryOf(name: string, fallback = name): CategoryCode {
  return keywords.find(([word]) => name.includes(word))?.[1] ?? `other:${fallback}`;
}

export function classifyGroup(name: string, natures: string[]): {
  category: CategoryCode; type: RequirementType; baseName: string;
} {
  const baseName = name.replace(/^\d+/, "").trim();
  if (baseName.includes("经法管融通")) return { category: "major_platform", type: "interdisciplinary", baseName };
  const base = baseName.replace(/必修|选修|限选|任选/g, "").trim() || baseName;
  const category = categoryOf(baseName, base);
  const required = baseName.includes("必修") ||
    (!/选修|限选|任选/.test(baseName) && natures.length > 0 && natures.every(n => n === "必修"));
  return { category, type: required ? "required" : "elective", baseName };
}

export interface PlanSummary {
  total: number | null;
  parts: { category: CategoryCode; name: string; required: number | null; elective: number | null }[];
  modules: { category: CategoryCode; module: RequirementModule }[];
  /** 选修下面没有课程号、只有名称和学分的一行（不是「≥2」那种板块），当成一门课放进课程库 */
  courses: { category: CategoryCode; name: string; credits: number }[];
}

function isPlanTable(value: unknown): value is string[][] {
  if (!Array.isArray(value) || value.length > 400) return false;
  for (const row of value) {
    if (!Array.isArray(row)) return false;
    for (const cell of row) {
      if (typeof cell !== "string" || cell.length > 200) return false;
    }
  }
  return true;
}

export function readPlan(raw: unknown): PlanSummary | null {
  if (!isRow(raw) || !isPlanTable(raw.summary) || !isPlanTable(raw.schedule)) return null;

  let total: number | null = null;
  const byCategory = new Map<CategoryCode, PlanSummary["parts"][number]>();
  let part: PlanSummary["parts"][number] | undefined;
  for (const row of raw.summary) {
    const cells = row.map(cell => cell.trim()).filter(Boolean);
    for (const [i, name] of cells.entries()) {
      const credits = num(cells[i + 1]);
      if (credits === null || credits < 0 || num(name) !== null) continue;
      const label = name.replace(/\s/g, "");
      if (label === "总学分合计") {
        total = credits;
      } else if (label === "必修" || label === "选修") {
        if (part) part[label === "必修" ? "required" : "elective"] = credits;
      } else {
        const category = categoryOf(name);
        part = byCategory.get(category) ?? { category, name, required: null, elective: null };
        byCategory.set(category, part);
      }
    }
  }
  const parts = [...byCategory.values()].filter(p => p.required !== null || p.elective !== null);
  if (!parts.length) return null;

  const modules: PlanSummary["modules"] = [];
  const courses: PlanSummary["courses"] = [];
  const seen = new Set<string>();
  let pending: RequirementModule[] = [];
  let pendingCourses: { name: string; credits: number }[] = [];
  for (const row of raw.schedule) {
    const cells = row.map(cell => cell.trim()).filter(Boolean);
    const first = cells[0] ?? "";
    if (first.includes("学分合计")) {
      const elective = /^(.+?)选修学分合计/.exec(first);
      if (elective) {
        const category = categoryOf(elective[1]!.trim());
        for (const module of pending) {
          const key = module.name.replace(/\s/g, "");
          if (seen.has(key)) continue;
          seen.add(key);
          modules.push({ category, module });
        }
        for (const course of pendingCourses) {
          if (!courses.some(c => c.name === course.name)) courses.push({ category, ...course });
        }
      }
      pending = [];
      pendingCourses = [];
      continue;
    }
    // 没有课程号、也没有「≥」：第一个文字格是名称，后面第一个数字是学分（再往后是学时）
    if (!cells.some(cell => COURSE_CODE.test(cell) || cell.startsWith("≥"))) {
      const labels = cells.filter(cell => !/^(选修|必修)$/.test(cell.replace(/\s/g, "")));
      const name = labels[0]?.replace(/\s/g, "") ?? "";
      const credits = num(labels[1]);
      if (name && num(name) === null && credits !== null && credits > 0) pendingCourses.push({ name, credits });
      continue;
    }
    let name = "";
    for (const cell of cells) {
      const minimum = /^≥\s*([\d.]+)$/.exec(cell);
      if (minimum) {
        const min = num(minimum[1]);
        if (name && min !== null) pending.push({ name, min });
        break;
      }
      if (!/^(选修|必修)$/.test(cell.replace(/\s/g, "")) && !cell.includes("学分合计")) name = cell;
    }
  }
  return { total, parts, modules, courses };
}

export function buildProgram(
  raw: { groups: unknown; courses: unknown; plan?: unknown },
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

  const plan = readPlan(raw.plan);
  if (plan) {
    const interdisciplinaryCredits = merged.get("major_platform|interdisciplinary")?.credits ?? 0;
    for (const part of plan.parts) {
      const { category } = part;
      categories.add(category);
      if (category.startsWith("other:")) categoryNames[category] = part.name;
      for (const type of ["required", "elective"] as const) {
        const credits = part[type];
        if (credits === null) continue;
        const key = `${category}|${type}`;
        const execution = merged.get(key);
        // 原文的大类平台选修含经法管融通；执行表拆成两组时，两组加起来再和原文比
        const listedCredits = (execution?.credits ?? 0) +
          (category === "major_platform" && type === "elective" ? interdisciplinaryCredits : 0);
        if (execution && Math.abs(listedCredits - credits) > 1e-8) issues.push({
          level: "warning", code: "plan-credits-mismatch",
          message: `${categoryNames[category]}${natureOf[type]}：完成情况表写应修 ${formatCredits(listedCredits)} 学分，培养方案原文是 ${formatCredits(credits)} 学分，按原文算。`,
        });
        if (type === "elective" && credits === 0) {
          merged.delete(key);
          continue;
        }
        const modules = type === "elective" ? plan.modules.filter(m => m.category === category).map(m => m.module) : [];
        // 原文的大类平台选修已包含经法管融通，拆列时只计一次。
        const finalCredits = category === "major_platform" && type === "elective"
          ? Math.max(0, credits - interdisciplinaryCredits) : credits;
        merged.set(key, { category, type, name: natureOf[type], credits: finalCredits, ...(modules.length ? { modules } : {}) });
      }
    }
    // 原文里只写了名称和学分的选修课（课外素质教育）：放进课程库，待安排，同学自己拖到学期里
    for (const extra of plan.courses) {
      if (!merged.has(`${extra.category}|elective`)) continue;
      const code = PLAN_ONLY_PREFIX + extra.name;
      if (courses[code]) continue;
      courses[code] = {
        code, name: extra.name, category: extra.category, nature: "选修", credits: extra.credits,
        offeredTerm: null, subcategory: null, prerequisiteCode: null, creditCountTo: null, inProgram: true,
      };
    }
  } else {
    issues.push({
      level: "warning", code: "plan-missing",
      message: "没读到培养方案原文的学分安排，毕业要求按完成情况表算，可能少了通识选修这类不列具体课程的要求。重新拖一次书签再导入可以补上。",
    });
  }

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
  const totalCredits = plan?.total ?? null;
  if (totalCredits !== null) {
    const sum = requirements.reduce((total, r) => total + r.credits, 0);
    if (Math.abs(sum - totalCredits) > 1e-8) issues.push({
      level: "warning", code: "plan-total-mismatch",
      message: `培养方案原文总学分 ${formatCredits(totalCredits)}，各类要求加起来是 ${formatCredits(sum)}。`,
    });
  }
  const name = `${student.major || "我的专业"} · ${student.enrollmentYear} 级`;
  const program = {
    name, enrollmentYear: student.enrollmentYear, categoryNames, categoryOrder, requirements, courses,
    ...(totalCredits !== null ? { totalCredits } : {}),
  };
  return { program, issues };
}
