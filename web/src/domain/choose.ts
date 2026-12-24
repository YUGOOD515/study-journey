// 选课区：还要选的课分成几组。必修自己一组（都要修，按「几门没排」算）；其余每一项学分要求一组（在里面挑够学分）。
// 每组能挑的课 = 规划里还没排学期的课 + 开课表里属于这一组、还没加进规划的课。
import { allowedTerms } from "./calendar";
import { courseFromOffering, type Section, type Semester } from "./offerings";
import { bucketLayers, creditKind, type Progress } from "./progress";
import type { CategoryCode, Course, PlanItem, RequirementType } from "./types";

/** 必修那一组的 id；其余是「大类|类型」 */
export const REQUIRED_GROUP = "required";
/** 培养方案里没有对应学分要求、又没排学期的课；没有这种课时不出现 */
export const OTHER_GROUP = "other";
/** 通识选修里「跨专业」那一格：别的专业的课太多，只有点了它或搜索时才列出来 */
export const CROSS_MODULE = "跨专业";

export interface ChoiceGroup {
  id: string;
  name: string;
  category: CategoryCode | null;
  type: RequirementType;
  /** 必修：没排的门数，没通过、还没排重修的也算；其余：还差的学分 */
  missing: number;
  pending: PlanItem[];
  /** 已经排了学期的课：没通过的在前，其余按学期 */
  placed: PlanItem[];
  /** 板块 → 已经排了多少学分（学校各板块互相打通，只展示） */
  modules: Map<string, number>;
}

export interface Choice {
  course: Course;
  /** 规划里已有的课；null = 只在开课表里 */
  item: PlanItem | null;
  /** 属于哪几组：经法管课既能算经法管融通，也能算大类选修 */
  groups: string[];
  module: string | null;
  sections: readonly Section[];
}

/** 劳动教育在开课表里拆成几个名字，归成一格 */
export function moduleOf(course: Course): string | null {
  if (course.nature === "跨专业") return CROSS_MODULE;
  const name = course.subcategory?.replace(/\s/g, "") ?? null;
  return name?.startsWith("劳动教育") ? "劳动教育" : name;
}

const failed = (i: PlanItem) => i.status === "未通过";
const byTerm = (a: PlanItem, b: PlanItem) => Number(failed(b)) - Number(failed(a)) || a.term! - b.term!;

export function choiceGroups(progress: Progress, items: PlanItem[]): ChoiceGroup[] {
  const required: ChoiceGroup = {
    id: REQUIRED_GROUP, name: "必修", category: null, type: "required", missing: 0, pending: [], placed: [], modules: new Map(),
  };
  const groups: ChoiceGroup[] = [required];
  for (const category of progress.categories) {
    for (const b of category.buckets) {
      const pending = b.items.filter(i => i.term === null);
      const placed = b.items.filter(i => i.term !== null).sort(byTerm);
      if (b.type === "required") {
        required.pending.push(...pending);
        required.placed.push(...placed);
        continue;
      }
      const modules = new Map<string, number>();
      for (const item of b.items) {
        const name = moduleOf(item.course);
        if (name && creditKind(item)) modules.set(name, (modules.get(name) ?? 0) + item.course.credits);
      }
      groups.push({
        id: `${b.category}|${b.type}`, category: b.category, type: b.type, pending, placed, modules,
        name: b.type === "interdisciplinary" ? "经法管融通" : `${category.name.replace(/(教育|平台)$/, "")}选修`,
        missing: Math.max(b.required - bucketLayers(b).reduce((s, n) => s + n, 0), 0),
      });
    }
  }
  required.placed.sort(byTerm);
  required.missing = required.pending.length + required.placed.filter(failed).length;
  const counted = new Set(progress.categories.flatMap(c => c.buckets.flatMap(b => b.items.map(i => i.course.code))));
  const rest = items.filter(i => i.term === null && !counted.has(i.course.code));
  if (rest.length) groups.push({ id: OTHER_GROUP, name: "其他", category: null, type: "elective", missing: 0, pending: rest, placed: [], modules: new Map() });
  return groups;
}

/** 一门课能在哪几组里挑。经法管课两组都算，加进规划时按同学从哪一组挑的记学分归属。 */
export function groupsOf(course: Course, ids: ReadonlySet<string>): string[] {
  const wanted = course.nature === "必修" ? [REQUIRED_GROUP]
    : course.nature === "经法管融通" ? ["major_platform|interdisciplinary", "major_platform|elective"]
    : course.nature === "跨专业" ? ["general_education|elective"]
    : [`${course.category}|elective`];
  return wanted.filter(id => ids.has(id));
}

/** 能挑的全部课。taken = 已经在规划里的课程号（不管排没排学期）。 */
export function buildChoices(groups: ChoiceGroup[], items: PlanItem[], semester: Semester | null, moduleVersion: string): Choice[] {
  const ids = new Set(groups.map(g => g.id));
  const taken = new Set(items.map(i => i.course.code));
  const choice = (course: Course, item: PlanItem | null): Choice => ({
    course, item, groups: item && !groupsOf(course, ids).length ? [OTHER_GROUP] : groupsOf(course, ids), module: moduleOf(course), sections: semester?.sections.get(course.code) ?? [],
  });
  const list = items.filter(i => i.term === null).map(i => choice(i.course, i));
  for (const [code, offered] of semester?.courses ?? []) {
    if (!taken.has(code) && semester!.sections.has(code)) list.push(choice(courseFromOffering(offered, moduleVersion), null));
  }
  const first = (c: Choice) => (c.course.inProgram ? allowedTerms(c.course.offeredTerm)[0]! : 9);
  return list.sort((a, b) => first(a) - first(b) || a.course.name.localeCompare(b.course.name, "zh"));
}

/** 当前这一组要列出来的课。搜索时不分组，名称、课程号、老师都能搜，本组的排在前面。 */
export function filterChoices(choices: Choice[], group: string, module: string, query: string): Choice[] {
  const q = query.trim().toLowerCase();
  const own = (c: Choice) => c.groups.includes(group);
  if (q) {
    const rank = (c: Choice) => Number(!own(c)) * 2 + Number(!c.course.name.toLowerCase().startsWith(q));
    return choices.filter(c => c.course.name.toLowerCase().includes(q) || c.course.code.toLowerCase().includes(q)
      || c.sections.some(s => s.teachers.some(t => t.toLowerCase().includes(q)))).sort((a, b) => rank(a) - rank(b));
  }
  // 经法管课在大类选修里也能挑，排在培养方案自己的选修后面
  const secondary = (c: Choice) => Number(c.groups[0] !== group);
  return choices.filter(c => own(c) && (module ? c.module === module : c.item !== null || c.module !== CROSS_MODULE))
    .sort((a, b) => secondary(a) - secondary(b));
}

/** 已经排好的课里要列出来的：平时只列这一组的，搜索时不分组。 */
export function filterPlaced(groups: ChoiceGroup[], group: ChoiceGroup, module: string, query: string): PlanItem[] {
  const q = query.trim().toLowerCase();
  if (q) return groups.flatMap(g => g.placed).filter(i => i.course.name.toLowerCase().includes(q) || i.course.code.toLowerCase().includes(q));
  return module ? group.placed.filter(i => moduleOf(i.course) === module) : group.placed;
}

/** 这一组有哪些板块可以翻（少于两个就不用分）。 */
export function modulesOf(choices: Choice[], group: ChoiceGroup): string[] {
  if (group.category !== "general_education") return [];
  const names = new Set([...group.modules.keys(), ...choices.filter(c => c.groups.includes(group.id)).flatMap(c => c.module ?? [])]);
  const cross = names.delete(CROSS_MODULE);
  const list = [...names].sort((a, b) => a.localeCompare(b, "zh"));
  if (cross) list.push(CROSS_MODULE);
  return list.length > 1 ? list : [];
}

/** 点学分概览里的一类：翻到缺的那一组；缺的是必修就翻到必修。 */
export function groupForCategory(groups: ChoiceGroup[], category: CategoryCode): string {
  const own = groups.filter(g => g.category === category);
  const short = own.find(g => g.missing > 1e-9);
  const all = groups.find(g => g.id === REQUIRED_GROUP);
  const required = all && [...all.pending, ...all.placed.filter(failed)].some(i => i.course.category === category);
  return short?.id ?? (required ? REQUIRED_GROUP : own[0]?.id ?? REQUIRED_GROUP);
}
