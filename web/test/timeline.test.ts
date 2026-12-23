import { expect, it, vi } from "vitest";
import { itemsOf } from "../src/domain/plan";
import { computeProgress } from "../src/domain/progress";
import { buildLibrary, buildTimeline, warningFor } from "../src/domain/timeline";
import type { PlanItem, PlanState } from "../src/domain/types";
import type expectedPlan from "./golden/plan-expected.json";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const state: PlanState = JSON.parse(readFileSync(new URL("./golden/plan-state.json", import.meta.url), "utf8"));
const expected: typeof expectedPlan = JSON.parse(readFileSync(new URL("./golden/plan-expected.json", import.meta.url), "utf8"));
const cal = { enrollmentYear: 2024, currentTerm: 5 };
const { program } = state;
// 经法管归属同 progress.test.ts：三门选了「经法管融通」，B0480090 默认计入大类平台选修
const items = itemsOf({ ...state, interdisciplinary: ["B0280080", "B0480240", "B0780020"] }, cal);

it("八学期每一列的排列、提醒、标志和学分与 Python 一致", () => {
  const snapshot = structuredClone(items);
  const columns = buildTimeline(items, cal, program);
  expect(columns).toHaveLength(8);
  for (const [index, { cards, credits, ...fields }] of columns.entries()) {
    const { cards: expectedCards, credits: expectedCredits, ...expectedFields } = expected.timeline[index]!;
    expect(fields).toEqual(expectedFields);
    expect(credits).toBeCloseTo(expectedCredits, 6);
    expect(cards.map(c => ({ code: c.item.course.code, warning: c.warning }))).toEqual(expectedCards);
  }
  expect(items).toEqual(snapshot);
});

it("课程库各节各组的学分、缺口、待安排课程和完整排序与 Python 一致", () => {
  const progress = computeProgress(items, program);
  const snapshot = structuredClone(progress);
  const lib = buildLibrary(progress, program);
  expect(lib).toHaveLength(expected.library.length);
  for (const [i, section] of lib.entries()) {
    const es = expected.library[i]!;
    expect([section.category, section.name]).toEqual([es.category, es.name]);
    for (const key of ["required", "counted", "missing"] as const) expect(section[key]).toBeCloseTo(es[key], 6);
    // 「跨专业」是网页版单独列出来的一组，合回它计入的那一组再和 Python 比
    const own = section.groups.filter(g => !g.countsTo);
    expect(own).toHaveLength(es.groups.length);
    for (const [j, group] of own.entries()) {
      const eg = es.groups[j]!;
      const cross = section.groups.find(g => g.countsTo === group.name);
      expect(group.name).toBe(eg.name);
      expect(group.category).toBe(es.category);
      for (const key of ["required", "counted", "missing"] as const) expect(group[key]).toBeCloseTo(eg[key], 6);
      const isCross = (code: string) => cross?.cards.some(c => c.item.course.code === code) ?? false;
      expect(group.cards.map(c => c.item.course.code)).toEqual(eg.cards.filter(c => !isCross(c)));
      expect(cross?.cards.map(c => c.item.course.code) ?? []).toEqual(eg.cards.filter(isCross));
      expect(group.pending.map(c => c.item.course.code)).toEqual(eg.pending.filter(c => !isCross(c)));
      expect(cross?.cards.every(c => c.item.course.nature === "跨专业") ?? true).toBe(true);
      expect(group.cards.every(c => c.warning === null)).toBe(true);
    }
  }
  expect(progress).toEqual(snapshot);
});

const prerequisite = program.courses.B0300404!;
const investment: PlanItem = { course: { ...program.courses.B0300883!, offeredTerm: "4-5" },
  term: 6, status: "计划修读", score: null };
const offerings = { 6: { label: "2027 春", offers: () => false } };
const names = { [prerequisite.code]: prerequisite.name };

it("先修课同学期或待安排时，三种提醒按开课表、建议学期、先修课连接", () => {
  for (const preTerm of [6, 7, null]) {
    expect(warningFor(investment, { [prerequisite.code]: preTerm }, names, offerings)).toBe(
      "2027 春的开课表里没有找到这门课；培养方案建议在大二下–大三上修读；先修课「货币金融学」需安排在更早的学期");
  }
  const timeline = buildTimeline([investment, { ...investment, course: prerequisite }], cal, program);
  expect(timeline[5]?.cards.find(c => c.item === investment)?.warning).toContain("先修课「货币金融学」");
});

it("先修课已提前、已锁定、尚未安排及不开课表的实践课程的提醒", () => {
  const scheduled = { ...investment, course: { ...investment.course, offeredTerm: "6" } };
  expect(warningFor(scheduled, { [prerequisite.code]: 5 }, names)).toBeNull();
  expect(warningFor({ ...investment, status: "正在修读" }, {}, {}, offerings)).toBeNull();
  expect(warningFor({ ...investment, term: null }, {}, {}, offerings)).toBeNull();
  expect(warningFor({ ...scheduled, course: { ...scheduled.course, category: "practice_education" } }, {}, {}, offerings)).toBeNull();
});

it("未通过课程保留卡片，列学分只计算其余课程", () => {
  const columns = buildTimeline([investment, { ...investment, course: prerequisite, status: "未通过" }], cal, program);
  expect(columns[5]?.cards).toHaveLength(2);
  expect(columns[5]?.credits).toBeCloseTo(investment.course.credits, 6);
});

it("同一组内先列待安排，再按课程排序；同号只保留最前的一张", () => {
  const pending = { ...investment, term: null };
  const other = { ...investment, course: { ...investment.course, code: "A1000001" } };
  const p = computeProgress([investment, other, pending], program);
  const group = buildLibrary(p, program).flatMap(s => s.groups).find(g => g.cards.length)!;
  expect(group.cards.map(c => c.item)).toEqual([pending, other]);
  expect(group.pending.map(c => c.item)).toEqual([pending]);
});

it("重修前那次的卡片和别的课按同样的顺序混排，且不计学分", () => {
  const first = { ...investment, course: { ...investment.course, code: "A1000001" },
    failed: [{ term: 1, score: null }, { term: 2, score: 49 }] };
  const second = { ...investment, course: { ...investment.course, code: "A1000002" },
    failed: [{ term: 2, score: 55 }] };
  const regular: PlanItem = { ...investment, course: { ...investment.course, code: "A1000005" }, term: 2, status: "已修读", score: 82 };
  const columns = buildTimeline([second, regular, first], cal, program);
  expect(columns[0]).toMatchObject({ credits: 0, cards: [
    { item: { term: 1, status: "未通过", score: null }, attempt: { term: 1, score: null }, warning: null },
  ] });
  expect(columns[1]?.cards.map(c => [c.item.course.code, c.item.status, c.item.score, c.attempt])).toEqual([
    [first.course.code, "未通过", 49, { term: 2, score: 49 }],
    [second.course.code, "未通过", 55, { term: 2, score: 55 }],
    [regular.course.code, "已修读", 82, undefined],
  ]);
  expect(columns[1]?.credits).toBe(regular.course.credits);
  expect(columns[5]?.cards.map(c => c.item)).toEqual([first, second]);
  const cards = buildLibrary(computeProgress([second, regular, first], program), program)
    .flatMap(section => section.groups.flatMap(group => group.cards));
  expect(cards.map(c => c.item)).toEqual([first, second, regular]);
  expect(cards.every(c => c.attempt === undefined)).toBe(true);
});
