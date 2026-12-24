import { COUNT_TO_INTERDISCIPLINARY } from "./plan";
import type { CategoryCode, PlanItem, Program, RequirementType } from "./types";

export interface ModuleProgress {
  name: string;
  min: number | null;
  earned: number;
  inProgress: number;
  planned: number;
}

export interface Bucket {
  category: CategoryCode;
  type: RequirementType;
  name: string;
  required: number;
  earned: number;
  inProgress: number;
  planned: number;
  items: PlanItem[];
  modules?: ModuleProgress[];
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
  required: number;
  earned: number;
  inProgress: number;
  planned: number;
}

/** 各项毕业要求分别截断，超修的学分不能抵另一项的缺口。 */
export function bucketLayers(b: Bucket): [number, number, number] {
  // 学校目前各板块互相打通，min 只展示，以后要强制最低学分时在这里加。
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
  if (!kind) return;
  const { credits, subcategory } = item.course;
  bucket[kind] += credits;
  if (subcategory === null) return;
  const key = (name: string) => name.replace(/\s/g, "").replace("四史", "五史"); // 两种叫法是同一个板块
  const module = bucket.modules?.find(m => key(m.name) === key(subcategory));
  if (module) module[kind] += credits;
}

export function computeProgress(items: PlanItem[], program: Program): Progress {
  const buckets = new Map<string, Bucket>();
  for (const r of program.requirements) {
    buckets.set(`${r.category}|${r.type}`, {
      category: r.category, type: r.type, name: r.name, required: r.credits,
      earned: 0, inProgress: 0, planned: 0, items: [],
      ...(r.modules && { modules: r.modules.map(m => ({ ...m, earned: 0, inProgress: 0, planned: 0 })) }),
    });
  }
  // 学分要求都是「至少修读」：经法管课属于大类平台选修，同学自己选每门计入「大类平台·选修」（默认）还是「经法管融通」，
  // 没有上限，也不会转到别的类别。培养方案里没有对应分组时，计入大类平台的另一项。
  const majorElective = buckets.get("major_platform|elective");
  const interdisciplinary = buckets.get("major_platform|interdisciplinary");
  for (const item of items) {
    const c = item.course;
    if (c.nature === "经法管融通") {
      const chosen = c.creditCountTo === COUNT_TO_INTERDISCIPLINARY;
      add(chosen ? interdisciplinary ?? majorElective : majorElective ?? interdisciplinary, item);
    } else if (c.nature === "跨专业") add(buckets.get("general_education|elective"), item);
    else add(buckets.get(`${c.category}|${c.nature === "必修" ? "required" : "elective"}`), item);
  }

  const result: Progress = { categories: [], required: 0, earned: 0, inProgress: 0, planned: 0 };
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
