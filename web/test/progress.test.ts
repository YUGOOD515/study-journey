import { expect, it, vi } from "vitest";
import { COUNT_TO_INTERDISCIPLINARY, itemsOf, setInterdisciplinary } from "../src/domain/plan";
import { bucketLayers, computeProgress, creditKind } from "../src/domain/progress";
import { buildLibrary } from "../src/domain/timeline";
import type { Course, PlanItem, PlanState, Status } from "../src/domain/types";
import type expectedPlan from "./golden/plan-expected.json";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const state: PlanState = JSON.parse(readFileSync(new URL("./golden/plan-state.json", import.meta.url), "utf8"));
const cal = { enrollmentYear: 2024, currentTerm: 5 };
const program = state.program;

// 金标准来自 Python 版；2026-11-30 经法管改成「同学自选归属、没有上限」后，原来手动计入通识的 B0480090 默认回到大类平台选修，
// 其余三门经法管课在这里选成「经法管融通」。
it("各类和各分组的三层学分、课程号、总计与金标准一致", () => {
  const expected: typeof expectedPlan = JSON.parse(readFileSync(new URL("./golden/plan-expected.json", import.meta.url), "utf8"));
  const items = itemsOf({ ...state, interdisciplinary: ["B0280080", "B0480240", "B0780020"] }, cal);
  const snapshot = structuredClone({ items, program });
  const p = computeProgress(items, program);
  const e = expected.progress;
  expect(p.required).toBeCloseTo(e.required, 6);
  expect(p.earned).toBeCloseTo(e.totals.earned, 6);
  expect(p.inProgress).toBeCloseTo(e.totals.in_progress, 6);
  expect(p.planned).toBeCloseTo(e.totals.planned, 6);
  expect(p.categories).toHaveLength(e.categories.length);
  for (const [index, c] of p.categories.entries()) {
    const expectedCategory = e.categories[index]!;
    expect([c.code, c.name]).toEqual([expectedCategory.code, expectedCategory.name]);
    for (const key of ["required", "earned", "inProgress", "planned", "missing"] as const) {
      expect(c[key]).toBeCloseTo(expectedCategory[key], 6);
    }
    expect(c.buckets).toHaveLength(expectedCategory.buckets.length);
    for (const [j, b] of c.buckets.entries()) {
      const eb = expectedCategory.buckets[j]!;
      expect([b.category, b.type, b.name]).toEqual([c.code, eb.type, eb.name]);
      for (const key of ["required", "earned", "inProgress", "planned"] as const) expect(b[key]).toBeCloseTo(eb[key], 6);
      bucketLayers(b).forEach((v, k) => expect(v).toBeCloseTo(eb.layers[k]!, 6));
      expect(b.items.map(i => i.course.code).sort()).toEqual(eb.items);
    }
  }
  expect({ items, program }).toEqual(snapshot);
});

function interdisciplinary(code: string, credits: number, status: Status = "已修读", chosen = false): PlanItem {
  return { course: { ...program.courses.B0200193!, code, credits, nature: "经法管融通", inProgram: false,
    creditCountTo: chosen ? COUNT_TO_INTERDISCIPLINARY : null }, term: status === "未修读" ? null : 1, status, score: null };
}
const bucketOf = (p: ReturnType<typeof computeProgress>, category: string, type: string) =>
  p.categories.flatMap(c => c.buckets).find(b => b.category === category && b.type === type)!;

it("经法管课默认计入大类平台选修，选了「经法管融通」的计入经法管；没有上限，也不转到通识", () => {
  const items = [1, 2, 3, 4, 5].map(n => interdisciplinary("J" + n, 2, "已修读", true)).concat(interdisciplinary("默认", 3));
  const p = computeProgress(items, program);
  const inter = bucketOf(p, "major_platform", "interdisciplinary");
  expect(inter.earned).toBeCloseTo(10, 6); // 超过 6 分照样记着，进度条按至少 6 分截断
  expect(bucketLayers(inter)).toEqual([6, 0, 0]);
  expect(bucketOf(p, "major_platform", "elective").items.map(i => i.course.code)).toEqual(["默认"]);
  expect(bucketOf(p, "general_education", "elective").items).toEqual([]);
});

it("培养方案里缺哪一项，就计入大类平台的另一项；跨专业课仍计入通识选修", () => {
  const chosen = interdisciplinary("选了经法管", 2, "已修读", true);
  const plain = interdisciplinary("默认", 2);
  const cross = { ...interdisciplinary("跨专业", 2), course: { ...plain.course, code: "跨专业", nature: "跨专业" as const } };
  const noInter = { ...program, requirements: program.requirements.filter(r => r.type !== "interdisciplinary") };
  expect(bucketOf(computeProgress([chosen, plain], noInter), "major_platform", "elective").earned).toBeCloseTo(4, 6);
  const noElective = { ...program, requirements: program.requirements.filter(r => !(r.category === "major_platform" && r.type === "elective")) };
  expect(bucketOf(computeProgress([chosen, plain], noElective), "major_platform", "interdisciplinary").earned).toBeCloseTo(4, 6);
  expect(bucketOf(computeProgress([cross], program), "general_education", "elective").earned).toBeCloseTo(2, 6);
  expect(computeProgress([chosen, plain], { ...program, requirements: [] }).earned).toBe(0);
});

it("学分归属存在个人数据里，只影响经法管课，切回默认就去掉", () => {
  const code = Object.values(program.courses).find(c => c.nature === "必修")!.code;
  const extra: Course = { ...program.courses[code]!, code: "B7000001", nature: "经法管融通", inProgram: false, creditCountTo: null };
  let s: PlanState = { ...state, custom: { ...state.custom, B7000001: extra }, interdisciplinary: undefined };
  const find = (st: PlanState, c: string) => itemsOf(st, cal).find(i => i.course.code === c)!;
  expect(find(s, "B7000001").course.creditCountTo).toBeNull();
  s = setInterdisciplinary(s, "B7000001", true);
  s = setInterdisciplinary(s, code, true); // 不是经法管课：记下也不生效
  expect(find(s, "B7000001").course.creditCountTo).toBe(COUNT_TO_INTERDISCIPLINARY);
  expect(find(s, code).course.creditCountTo).toBeNull();
  expect(s.custom.B7000001!.creditCountTo).toBeNull(); // 存储里的课程本身不改
  s = setInterdisciplinary(s, "B7000001", false);
  expect(s.interdisciplinary).toEqual([code]);
  expect(find(s, "B7000001").course.creditCountTo).toBeNull();
});

it("学分归属及截断：已安排的未修读按计划计，待安排和未通过不计", () => {
  const base = interdisciplinary("课", 1);
  expect(creditKind({ ...base, term: null })).toBeNull();
  expect(creditKind({ ...base, status: "未通过" })).toBeNull();
  expect(creditKind({ ...base, status: "未修读" })).toBe("planned");
  expect(bucketLayers({ category: "other:课", type: "elective", name: "选修", required: 4, earned: 2.5,
    inProgress: 1, planned: 3, items: [] })).toEqual([2.5, 1, 0.5]);
});


it("通选按板块累计三层学分，跨专业只累计通识选修总分", () => {
  const modules = [{ name: "创新创业与就业实践", min: 2 }, { name: "劳动教育与劳动体验", min: 2 }];
  const withModules = {
    ...program,
    requirements: program.requirements.map(r => r.category === "general_education" && r.type === "elective"
      ? { ...r, credits: 16, modules } : r),
  };
  const seed = interdisciplinary("通选", 1);
  const base: PlanItem = {
    ...seed,
    course: { ...seed.course, category: "general_education", nature: "选修",
      subcategory: " 创新创业 \t与就业实践 " },
  };
  const cross: PlanItem = {
    ...base, course: { ...base.course, code: "跨专业", credits: 13, category: "professional_education",
      subcategory: null, nature: "跨专业" },
  };
  const items: PlanItem[] = [
    base, cross,
    { ...base, course: { ...base.course, code: "在修" }, status: "正在修读" },
    { ...base, course: { ...base.course, code: "计划" }, status: "计划修读" },
    { ...base, course: { ...base.course, code: "挂科" }, status: "未通过" },
    { ...base, course: { ...base.course, code: "待安排" }, term: null },
  ];
  const progress = computeProgress(items, withModules);
  const general = progress.categories.find(c => c.code === "general_education")!;
  const elective = bucketOf(progress, "general_education", "elective");
  expect(general.missing).toBe(general.required - 16);
  expect(elective).toMatchObject({ earned: 14, inProgress: 1, planned: 1 });
  expect(elective.modules).toEqual([
    { ...modules[0], earned: 1, inProgress: 1, planned: 1 },
    { ...modules[1], earned: 0, inProgress: 0, planned: 0 },
  ]);
  expect(bucketOf(progress, "general_education", "required")).not.toHaveProperty("modules");
  const group = buildLibrary(progress, withModules).find(s => s.category === "general_education")?.groups.find(g => g.name === "选修");
  expect(group?.modules).toBe(elective.modules);
  expect(group?.missing).toBe(0);
});
