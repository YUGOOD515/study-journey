import { expect, it, vi } from "vitest";
import { applyImport, buildImportPlan } from "../src/domain/jwxt";
import { Meeting, Section, Semester } from "../src/domain/offerings";
import { sportClass, sportOf, sportsIn } from "../src/domain/sport";
import { arrangeResult, autoArrange, NO_WISHES } from "../src/domain/timetable";
import type { PlanState } from "../src/domain/types";
import { repairState } from "../src/storage/repair";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const json = (name: string) => JSON.parse(readFileSync(new URL(`./golden/${name}`, import.meta.url), "utf8"));
const state: PlanState = json("plan-state.json");
const first = "B1500030", second = "B1500040"; // 体育专项（1）、（2）
const meet = (day: number) => new Meeting([1, 2, 3], day, [3, 4]);
const pe = (code: string, seq: string, group: string, day: number, teacher = "老师") =>
  new Section(code, seq, [teacher], [], null, null, [meet(day)], "main", group);
const autumn = Semester.fromJson({ schema_version: 1, semester: "2025-2026-1", courses: { [first]: { name: "体育专项（1）", credits: 1 } },
  sections: [{ code: first, seq: "7", group: "男篮" }, { code: first, seq: "8", group: "网球" }] });

it("从另一个学期选的班认出项目；自己选过的优先，不限就不排前面", () => {
  expect(sportClass(state, 6)).toBeNull();
  const picked: PlanState = { ...state, sections: { "3": { [first]: "7" }, "6": { [second]: "1" } } };
  expect(sportClass(picked, 6)).toEqual({ term: 3, code: first, seq: "7" });
  expect(sportOf(picked, sportClass(picked, 6), autumn)).toBe("男篮");
  expect(sportOf(picked, sportClass(picked, 6), null)).toBeNull();
  const wish = (sport: string): PlanState => ({ ...picked, wishes: { ...NO_WISHES, sport } });
  expect(sportOf(wish("网球"), sportClass(picked, 6), autumn)).toBe("网球");
  expect(sportOf(wish(""), sportClass(picked, 6), autumn)).toBeNull();
});

it("导入时记下以前学期体育专项的课序号，成绩页写 07 也认得", () => {
  const raw = json("jwxt-payload.json");
  const semester = "2025-2026-1";
  const plan = buildImportPlan({ ...raw, grades: [...raw.grades.filter((g: { code: string }) => g.code !== first),
    { code: first, name: "体育专项（1）", semester, seq: "07", score: "86" }] }, { today: new Date(2026, 10, 30), prerequisites: {} });
  expect(plan.sportClass).toEqual({ term: 3, code: first, seq: "07" });
  const imported = applyImport(null, plan, new Date(2026, 10, 30));
  expect(sportOf(imported, sportClass(imported, 6), autumn)).toBe("男篮");
  expect(repairState(imported)?.state.sportClass).toEqual(plan.sportClass);
  expect(repairState({ ...imported, sportClass: { term: "三" } })?.state).not.toHaveProperty("sportClass");
});

it("自动排课先排同一个项目，但不为它撞时间，也比点名的老师要紧", () => {
  const all = [pe(second, "1", "网球", 1, "甲"), pe(second, "2", "男篮", 2, "乙")];
  const cands = new Map([[second, all]]), sports = new Map([[second, "男篮"]]);
  const wishes = { ...NO_WISHES, teachers: { [second]: "甲" } };
  expect(autoArrange(cands, new Map(), null, wishes, sports).get(second)?.seq).toBe("2");
  const busy = new Map([["X", new Section("X", "1", [], [], null, null, [meet(2)])]]);
  const picks = autoArrange(cands, busy, null, NO_WISHES, sports);
  expect(picks.get(second)?.seq).toBe("1");
  expect(arrangeResult(picks, cands, busy, NO_WISHES, () => "体育专项（2）", sports)).toBe("体育专项（2）没排到男篮");
  expect(arrangeResult(picks, cands, busy, NO_WISHES, () => "体育专项（2）")).toBe("");
});

it("项目按班数从多到少列出", () => {
  expect(sportsIn([pe(second, "1", "网球", 1), pe(second, "2", "男篮", 1), pe(second, "3", "男篮", 1)])).toEqual(["男篮", "网球"]);
});
