import { expect, it, vi } from "vitest";
import { itemsOf } from "../src/domain/plan";
import { bucketLayers, computeProgress, creditKind } from "../src/domain/progress";
import type { PlanItem, PlanState, Status } from "../src/domain/types";
import type expectedPlan from "./golden/plan-expected.json";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const state: PlanState = JSON.parse(readFileSync(new URL("./golden/plan-state.json", import.meta.url), "utf8"));
const cal = { enrollmentYear: 2024, currentTerm: 5 };
const program = state.program;

it("各类和各分组的三层学分、课程号、总计与 Python 一致", () => {
  const expected: typeof expectedPlan = JSON.parse(readFileSync(new URL("./golden/plan-expected.json", import.meta.url), "utf8"));
  const items = itemsOf(state, cal);
  const snapshot = structuredClone({ items, program });
  const p = computeProgress(items, program);
  const e = expected.progress;
  expect(p.required).toBeCloseTo(e.required, 6);
  expect(p.earned).toBeCloseTo(e.totals.earned, 6);
  expect(p.inProgress).toBeCloseTo(e.totals.in_progress, 6);
  expect(p.planned).toBeCloseTo(e.totals.planned, 6);
  expect(p.overflow.map(i => i.course.code)).toEqual(e.overflow);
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

function interdisciplinary(code: string, credits: number, status: Status = "已修读"): PlanItem {
  return { course: { ...program.courses.B0200193!, code, credits, nature: "经法管融通", inProgram: false },
    term: status === "未修读" ? null : 1, status, score: null };
}

it("六学分放满后，整门溢出到通识选修", () => {
  const items = [1, 2, 3, 4].map(n => interdisciplinary("X" + n, 2));
  const p = computeProgress(items, program);
  const buckets = p.categories.flatMap(c => c.buckets);
  expect(buckets.find(b => b.type === "interdisciplinary")?.earned).toBeCloseTo(6, 6);
  expect(buckets.find(b => b.category === "general_education" && b.type === "elective")?.earned).toBeCloseTo(2, 6);
  expect(p.overflow).toEqual([items[3]]);
});

it("按状态、再按学分选择整门课，待安排和未通过不占容量", () => {
  const items = [
    interdisciplinary("计划", 1, "计划修读"), interdisciplinary("在修", 4, "正在修读"),
    interdisciplinary("小", 2), interdisciplinary("大", 5), interdisciplinary("待安排", 10, "未修读"),
    interdisciplinary("未通过", 8, "未通过"),
  ];
  const p = computeProgress(items, program);
  const major = p.categories.flatMap(c => c.buckets).find(b => b.type === "interdisciplinary")!;
  expect(major.items.map(i => i.course.code)).toEqual(["大", "计划", "待安排", "未通过"]);
  expect(p.overflow.map(i => i.course.code)).toEqual(["小", "在修"]);
});

it("装入临界学分时只在比较中使用容差", () => {
  const items = [interdisciplinary("大", 5), interdisciplinary("小", 1 + 1e-10)];
  const p = computeProgress(items, program);
  expect(p.overflow).toEqual([]);
  const bucket = p.categories.flatMap(c => c.buckets).find(b => b.type === "interdisciplinary")!;
  expect(bucket.earned).toBe(6 + 1e-10);
  expect(bucketLayers(bucket)).toEqual([6, 0, 0]);
});

it("指定通识方向和跨专业课直接计入通识，缺少融通分组时其余融通课全部溢出", () => {
  const designated = interdisciplinary("指定", 1);
  designated.course.creditCountTo = "通识教育-选修";
  const cross = interdisciplinary("跨专业", 2);
  cross.course.nature = "跨专业";
  const pending = interdisciplinary("待安排", 2, "未修读");
  const noMajor = { ...program, requirements: program.requirements.filter(r => r.type !== "interdisciplinary") };
  const p = computeProgress([designated, cross, pending], noMajor);
  const general = p.categories.flatMap(c => c.buckets).find(b => b.category === "general_education" && b.type === "elective")!;
  expect(general.earned).toBeCloseTo(3, 6);
  expect(general.items).toEqual([designated, cross, pending]);
  expect(p.overflow).toEqual([pending]);
  const empty = computeProgress([designated, cross, pending], { ...program, requirements: [] });
  expect(empty.overflow).toEqual([pending]);
  expect(empty.earned).toBe(0);
});

it("学分归属及截断：已安排的未修读按计划计，待安排和未通过不计", () => {
  const base = interdisciplinary("课", 1);
  expect(creditKind({ ...base, term: null })).toBeNull();
  expect(creditKind({ ...base, status: "未通过" })).toBeNull();
  expect(creditKind({ ...base, status: "未修读" })).toBe("planned");
  expect(bucketLayers({ category: "other:课", type: "elective", name: "选修", required: 4, earned: 2.5,
    inProgress: 1, planned: 3, items: [] })).toEqual([2.5, 1, 0.5]);
});
