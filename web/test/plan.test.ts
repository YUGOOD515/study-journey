import { describe, expect, it, vi } from "vitest";
import {
  addCourse, checkAdd, checkMove, checkRecord, chooseSections, clearSections, defaultTerm, isLocked,
  itemsOf, movedTo, moveCourse, recordCourse, removeCourse, restoreSnapshot, sectionChoices, snapshotCourse,
} from "../src/domain/plan";
import { undoEntry, type HistoryEntry } from "../src/app/history";
import { MoveError } from "../src/domain/types";
import type { Course, PlanItem, PlanState, Status } from "../src/domain/types";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const state: PlanState = JSON.parse(readFileSync(new URL("./golden/plan-state.json", import.meta.url), "utf8"));
const cal = { enrollmentYear: 2024, currentTerm: 5 };
const micro = state.program.courses.B0200193!;
const custom: Course = { ...micro, code: "X0000001", name: "电影赏析", inProgram: false };
const item: PlanItem = { course: micro, term: 1, status: "已修读", score: 97 };

/** 每次写入都独立检查原状态，包括输入中嵌套的记录和教学班。 */
function change(before: PlanState, action: (s: PlanState) => PlanState): PlanState {
  const snapshot = structuredClone(before);
  const after = action(before);
  expect(before).toEqual(snapshot);
  expect(after).not.toBe(before);
  return after;
}

it("全部方案课和自选课的学期、状态、成绩与 Python 一致", () => {
  const expected = JSON.parse(readFileSync(new URL("./golden/plan-expected.json", import.meta.url), "utf8"));
  const snapshot = structuredClone(state);
  const got = itemsOf(state, cal).map(({ course, term, status, score }) => ({ code: course.code, term, status, score }));
  expect(got.map(i => i.code)).toEqual([...Object.keys(state.program.courses), ...Object.keys(state.custom)]);
  expect(got.sort((a, b) => a.code.localeCompare(b.code))).toEqual(expected.items);
  expect(state).toEqual(snapshot);
});

it("无记录时只默认安排未来的必修课，并过滤无对应课程的记录、自选重复项和软删除项", () => {
  const courses = ["3", "5", "6-8", "A", "6"].map((offeredTerm, i): Course => ({
    ...micro, code: "A100000" + i, offeredTerm, nature: i === 4 ? "选修" : "必修",
  }));
  const first = courses[0]!;
  const base: PlanState = { ...state, program: { ...state.program, courses: Object.fromEntries(courses.map(c => [c.code, c])) },
    custom: { [first.code]: first, X0000001: custom, X0000002: { ...custom, code: "X0000002" } },
    records: { orphan: { term: 1, status: "已修读", score: 90 } }, removed: [first.code, "X0000001"] };
  expect(courses.map(c => defaultTerm(c, cal))).toEqual([null, 5, 6, null, null]);
  expect(itemsOf(base, cal).map(i => [i.course.code, i.term, i.status, i.score])).toEqual([
    ["A1000000", null, "未修读", null], ["A1000001", null, "未修读", null], ["A1000002", 6, "计划修读", null],
    ["A1000003", null, "未修读", null], ["A1000004", null, "未修读", null], ["X0000002", null, "未修读", null],
  ]);
});

it.each([
  ["已修读", 3, true, "已修读", 75], ["未通过", 2, true, "未通过", 49],
  ["正在修读", 2, true, "已修读", null], ["计划修读", 3, false, "已修读", null],
  ["已修读", 5, true, "正在修读", null], ["未修读", 5, false, "计划修读", null],
  ["已修读", 7, true, "计划修读", null], ["未通过", null, true, "未修读", null],
] as const)("%s 移到 %s 后的锁定、状态和成绩", (status, term, locked, after, score) => {
  const before = { ...item, status, score: status === "未通过" ? 49 : status === "已修读" ? 75 : null };
  const snapshot = structuredClone(before);
  expect(isLocked(before)).toBe(locked);
  expect(movedTo(before, term, 5)).toEqual({ ...before, term, status: after, score });
  expect(before).toEqual(snapshot);
});

it("移动和编辑记录后可原样写回", () => {
  const moved = change(state, s => moveCourse(s, cal, micro.code, 2));
  expect(moved.records[micro.code]).toEqual({ term: 2, status: "已修读", score: 97 });
  const future = change(moved, s => moveCourse(s, cal, micro.code, 7));
  expect(future.records[micro.code]).toEqual({ term: 7, status: "计划修读", score: null });
  const recorded = change(future, s => recordCourse(s, cal, micro.code, 3, "未通过", 49));
  const original = state.records[micro.code]!;
  const restored = change(recorded, s => recordCourse(s, cal, micro.code, original.term, original.status, original.score));
  expect(restored).toEqual(state);
});

it.each([
  [null, "计划修读", null, "待安排的课只能是：未修读。"],
  [2, "正在修读", null, "大一下的课只能是：已修读、未通过。"],
  [5, "已修读", null, "大三上的课只能是：正在修读、计划修读。"],
  [7, "已修读", 90, "大四上的课只能是：计划修读。"],
  [1, "已修读", 120, "成绩要在 0–100 之间，而且只有已经修完的课才有成绩。"],
  [1, "已修读", NaN, "成绩要在 0–100 之间，而且只有已经修完的课才有成绩。"],
  [5, "正在修读", 90, "成绩要在 0–100 之间，而且只有已经修完的课才有成绩。"],
] satisfies [number | null, Status, number | null, string][])("校验写入 %s、%s、%s", (term, status, score, message) => {
  expect(() => checkRecord(item, term, status, score, cal)).toThrow(new MoveError(message));
});

it("找不到课程、学期无效和加课冲突都给出对应错误", () => {
  expect(() => checkMove(undefined, 9)).toThrow(new MoveError("找不到这门课程。"));
  expect(() => checkMove(item, 9)).toThrow(new MoveError("学期不对。"));
  expect(() => removeCourse(state, cal, "不存在")).toThrow(new MoveError("找不到这门课程。"));
  expect(() => checkAdd(item, micro, 7)).toThrow(new MoveError(`「${micro.name}」已经安排在大一上。`));
  expect(() => checkAdd(undefined, micro, 9)).toThrow(MoveError);
});

it.each(["已修读", "正在修读"] as const)("可以删除%s的自选课，恢复原记录或重新加课", status => {
  const course = { ...custom, inProgram: true };
  const original = structuredClone(course);
  // 以前的学期也能补加，算已修
  expect(itemsOf(addCourse(state, cal, course, 3), cal).find(i => i.course.code === course.code)).toMatchObject({ term: 3, status: "已修读", score: null });
  const added = change(state, s => addCourse(s, cal, course, 6));
  expect(added.custom[course.code]?.inProgram).toBe(false);
  expect(course).toEqual(original);
  expect(() => addCourse(added, cal, course, 7)).toThrow(MoveError);
  const term = status === "已修读" ? 3 : 5;
  const score = status === "已修读" ? 88 : null;
  const recorded = change(added, s => recordCourse(s, cal, course.code, term, status, score));
  const chosen = { ...recorded, sections: { "5": { [course.code]: "3", keep: "4" }, "6": { [course.code]: "7" } } };
  const removed = change(chosen, s => removeCourse(s, cal, course.code));
  expect(removed.sections).toEqual({ "5": { keep: "4" }, "6": {} });
  expect(removed.records[course.code]).toBeUndefined();
  expect(removed.custom[course.code]).toEqual(added.custom[course.code]);
  expect(itemsOf(removed, cal).some(i => i.course.code === course.code)).toBe(false);
  const back = change(removed, s => restoreSnapshot(s, course.code, snapshotCourse(chosen, course.code)));
  expect(back).toEqual(chosen);
  const again = change(removed, s => addCourse(s, cal, course, 6));
  expect(again.records[course.code]).toEqual({ term: 6, status: "计划修读", score: null });
});

it("方案课删除后回到待安排，可重新安排", () => {
  const removed = change(state, s => removeCourse(s, cal, micro.code));
  expect(removed.records[micro.code]).toEqual({ term: null, status: "未修读", score: null });
  const added = change(removed, s => addCourse(s, cal, micro, 6));
  expect(added.records[micro.code]?.term).toBe(6);
  expect(added.custom[micro.code]).toBeUndefined();
});

it("教学班区分从未选过和清空，查询给出独立副本", () => {
  expect(sectionChoices(state, 5)).toBeNull();
  const picks = { A: "1", B: "2" };
  const snapshot = structuredClone(picks);
  const chosen = change(state, s => chooseSections(s, 5, picks));
  expect(picks).toEqual(snapshot);
  const choices = sectionChoices(chosen, 5)!;
  delete choices.A;
  expect(chosen.sections["5"]).toEqual(picks);
  const next = change(chosen, s => chooseSections(s, 5, { B: null, C: "3" }));
  expect(sectionChoices(next, 5)).toEqual({ A: "1", C: "3" });
  expect(sectionChoices(change(next, s => clearSections(s, 5)), 5)).toEqual({});
  expect(sectionChoices(change(state, s => chooseSections(s, 6, {})), 6)).toEqual({});
});

it("移动和编辑保留更早的挂科，删去同学期及以后项", () => {
  const failed = [{ term: 1, score: 45 }, { term: 3, score: null }, { term: 4, score: 52 }];
  const before: PlanState = { ...state, records: { ...state.records,
    [micro.code]: { term: 5, status: "正在修读", score: null, failed },
  } };
  expect(itemsOf(before, cal).find(i => i.course.code === micro.code)?.failed).toEqual(failed);
  const later = change(before, s => moveCourse(s, cal, micro.code, 6));
  expect(later.records[micro.code]?.failed).toEqual(failed);
  const earlier = change(later, s => moveCourse(s, cal, micro.code, 3));
  expect(earlier.records[micro.code]?.failed).toEqual([{ term: 1, score: 45 }]);
  const recorded = change(earlier, s => recordCourse(s, cal, micro.code, 3, "未通过", 55));
  expect(recorded.records[micro.code]?.failed).toEqual([{ term: 1, score: 45 }]);
  const first = change(recorded, s => moveCourse(s, cal, micro.code, 1));
  expect(first.records[micro.code]).not.toHaveProperty("failed");
  const pending = change(recorded, s => moveCourse(s, cal, micro.code, null));
  expect(pending.records[micro.code]).not.toHaveProperty("failed");
});

it("撤销只还原那一门课：重修前的记录回来，别的课后来的改动留着", () => {
  const failed = [{ term: 2, score: 45 }];
  const before: PlanState = { ...state, records: { ...state.records,
    [micro.code]: { term: 5, status: "正在修读", score: null, failed },
  }, sections: { "5": { [micro.code]: "3" } } };
  const snap = snapshotCourse(before, micro.code);
  const moved = change(before, s => moveCourse(s, cal, micro.code, null));
  expect(moved.records[micro.code]).not.toHaveProperty("failed");
  const other = change(moved, s => addCourse(s, cal, custom, 7));
  const undone = change(other, s => restoreSnapshot(s, micro.code, snap));
  expect(undone.records[micro.code]).toEqual({ term: 5, status: "正在修读", score: null, failed });
  expect(undone.sections["5"]).toEqual({ [micro.code]: "3" });
  expect(undone.records[custom.code]?.term).toBe(7);
  // 撤销加课：这门课在存储里的痕迹全部去掉
  expect(change(undone, s => restoreSnapshot(s, custom.code, snapshotCourse(before, custom.code)))).toEqual(before);
});

it("一次撤销退回整个学期选的班，别的学期不动；从没存过的退回没存过", () => {
  const before: PlanState = { ...state, sections: { "5": { A: "1", B: "2" }, "7": { C: "3" } } };
  const entry = (term: number, old: Record<string, string> | null): HistoryEntry =>
    ({ kind: "record", code: "", name: "课表", after: "已清空", before: snapshotCourse(before, ""), sections: { term, before: old } });
  const cleared = change(before, s => clearSections(s, 5));
  expect(change(cleared, s => undoEntry(s, entry(5, sectionChoices(before, 5))))).toEqual(before);
  const arranged = change(before, s => chooseSections(s, 6, { D: "4" }));
  expect(change(arranged, s => undoEntry(s, entry(6, sectionChoices(before, 6))))).toEqual(before);
});

describe("导入后学期往前走，还没重新导入", () => {
  const spring = { enrollmentYear: 2024, currentTerm: 6 };
  const find = (s: PlanState, c: typeof cal, code: string) => itemsOf(s, c).find(i => i.course.code === code);

  it("在修的课算已修、成绩待确认，存储里的记录不改", () => {
    const studying: PlanState = { ...state, records: { ...state.records, [micro.code]: { term: 5, status: "正在修读", score: null } } };
    expect(find(studying, cal, micro.code)).toMatchObject({ term: 5, status: "正在修读" });
    const snapshot = structuredClone(studying);
    expect(find(studying, spring, micro.code)).toMatchObject({ term: 5, status: "已修读", score: null, scorePending: true });
    expect(studying).toEqual(snapshot);
    // 在过去学期之间挪动仍然待确认；填了成绩就不再是
    const moved = change(studying, s => moveCourse(s, spring, micro.code, 4));
    expect(moved.records[micro.code]).toEqual({ term: 4, status: "已修读", score: null, scorePending: true });
    expect(change(moved, s => recordCourse(s, spring, micro.code, 4, "已修读", 88)).records[micro.code]).toEqual({ term: 4, status: "已修读", score: 88 });
    expect(change(moved, s => moveCourse(s, spring, micro.code, 7)).records[micro.code]).toEqual({ term: 7, status: "计划修读", score: null });
  });

  it("按建议学期默认排好的必修课留在原来的学期，不掉回待安排", () => {
    const fresh: PlanState = { ...state, records: {} };
    const later = itemsOf(fresh, cal).filter(i => i.term !== null);
    expect(later.some(i => i.term === 6)).toBe(true);
    for (const currentTerm of [6, 7, 8]) {
      const now = itemsOf(fresh, { enrollmentYear: 2024, currentTerm });
      for (const i of later) expect(now.find(n => n.course.code === i.course.code)).toMatchObject({ term: i.term, status: "计划修读" });
    }
  });
});
