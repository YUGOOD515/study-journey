import type { CategoryCode, PlanItem, Program, RequirementType, Status } from "./types";

export interface Bucket {
  category: CategoryCode;
  type: RequirementType;
  name: string;
  required: number;
  earned: number;
  inProgress: number;
  planned: number;
  items: PlanItem[];
}

export interface CategoryProgress {
  code: CategoryCode;
  name: string;
  required: number;
  buckets: Bucket[];
  earned: number;
  inProgress: number;
  planned: number;
  missing: number;
}

export interface Progress {
  categories: CategoryProgress[];
  overflow: PlanItem[];
  required: number;
  earned: number;
  inProgress: number;
  planned: number;
}

export const INTERDISCIPLINARY_CAP = 6;
const statusPriority: Record<Status, number> = { 已修读: 0, 正在修读: 1, 计划修读: 2, 未修读: 3, 未通过: 4 };

/** 各项毕业要求分别截断，超修的学分不能抵另一项的缺口。 */
export function bucketLayers(b: Bucket): [number, number, number] {
  const earned = Math.min(b.earned, b.required);
  const studying = Math.min(b.earned + b.inProgress, b.required);
  const scheduled = Math.min(b.earned + b.inProgress + b.planned, b.required);
  return [earned, studying - earned, scheduled - studying];
}

export function creditKind(item: PlanItem): "earned" | "inProgress" | "planned" | null {
  if (item.term === null || item.status === "未通过") return null;
  if (item.status === "已修读") return "earned";
  if (item.status === "正在修读") return "inProgress";
  return "planned";
}

function add(bucket: Bucket | undefined, item: PlanItem): void {
  if (!bucket) return;
  bucket.items.push(item);
  const kind = creditKind(item);
  if (kind) bucket[kind] += item.course.credits;
}

export function computeProgress(items: PlanItem[], program: Program): Progress {
  const buckets = new Map<string, Bucket>();
  for (const r of program.requirements) {
    buckets.set(`${r.category}|${r.type}`, {
      category: r.category, type: r.type, name: r.name, required: r.credits,
      earned: 0, inProgress: 0, planned: 0, items: [],
    });
  }
  const general = buckets.get("general_education|elective");
  const toMajor: PlanItem[] = [];
  for (const item of items) {
    const c = item.course;
    if (c.nature === "经法管融通" && c.creditCountTo !== "通识教育-选修") toMajor.push(item);
    else if (c.nature === "经法管融通" || c.nature === "跨专业") add(general, item);
    else add(buckets.get(`${c.category}|${c.nature === "必修" ? "required" : "elective"}`), item);
  }

  // 大类平台按状态优先，同状态先放学分大的；放不下的整门转入通识选修。
  const major = buckets.get("major_platform|interdisciplinary");
  toMajor.sort((a, b) => statusPriority[a.status] - statusPriority[b.status] || b.course.credits - a.course.credits);
  let remaining = INTERDISCIPLINARY_CAP;
  const overflow: PlanItem[] = [];
  for (const item of toMajor) {
    const counts = creditKind(item) !== null;
    if (!major || (counts && item.course.credits > remaining + 1e-9)) {
      overflow.push(item);
      add(general, item);
    } else {
      add(major, item);
      if (counts) remaining -= item.course.credits;
    }
  }

  const result: Progress = { categories: [], overflow, required: 0, earned: 0, inProgress: 0, planned: 0 };
  for (const code of program.categoryOrder) {
    const cat: CategoryProgress = {
      code, name: program.categoryNames[code]!, buckets: [], required: 0,
      earned: 0, inProgress: 0, planned: 0, missing: 0,
    };
    for (const b of buckets.values()) {
      if (b.category !== code) continue;
      cat.buckets.push(b);
      const [earned, inProgress, planned] = bucketLayers(b);
      cat.required += b.required;
      cat.earned += earned;
      cat.inProgress += inProgress;
      cat.planned += planned;
    }
    cat.missing = Math.max(cat.required - cat.earned - cat.inProgress - cat.planned, 0);
    result.categories.push(cat);
    result.required += cat.required;
    result.earned += cat.earned;
    result.inProgress += cat.inProgress;
    result.planned += cat.planned;
  }
  return result;
}
