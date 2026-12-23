import { describe, expect, it } from "vitest";
import { termLabel } from "../src/domain/calendar";
import { Meeting, OfferingStore, Section, Semester, courseFromOffering, memoryLoader } from "../src/domain/offerings";
import {
  Block, assignLanes, autoArrange, build, defaultChoices, findConflicts, findCourses, inClass, overlap, shiftClass,
  timetableCandidates, wishMisses, NO_WISHES,
} from "../src/domain/timetable";
import type { Finder } from "../src/domain/timetable";
import type { CategoryCode, Course, PlanItem, Status } from "../src/domain/types";

// 浏览器项目没有 Node 类型；仅为测试用到的同步读取签名声明类型。
const fsModule: string = "node:fs";
const { readFileSync }: { readFileSync(file: URL, encoding: "utf8"): string } = await import(fsModule);

const myClass = "数金2401班";
const weeks = Array.from({ length: 16 }, (_, i) => i + 1);
const meeting = (day: number, periods: number[]) => new Meeting(weeks, day, periods);
function section(seq: string, day: number, periods: number[], classes: string[] = []) {
  return new Section("X", seq, ["老师"], classes, null, null, [meeting(day, periods)]);
}

describe("班级、冲突和自动排课", () => {
  it("班级名支持首义前缀和闭区间", () => {
    expect(inClass([myClass, "金融2401班"], myClass)).toBe(true);
    expect(inClass(["首数金2401班"], myClass)).toBe(true);
    expect(inClass(["数金[2401-2403]班"], "数金2402班")).toBe(true);
    expect(inClass(["数金（双）2401班"], myClass)).toBe(false);
    expect(inClass([myClass], null)).toBe(false);
    expect(shiftClass(myClass, 1)).toBe("数金2301班");
    expect(shiftClass(myClass, 0)).toBe(myClass);
    expect(shiftClass("实验班", 1)).toBe("实验班");
    expect(shiftClass("数金２４０１班", 1)).toBe("数金23０１班");
    expect(inClass(["数金[2401-2403]班"], "数金２４０２班")).toBe(true);
  });

  it("冲突要求星期、节次和周次均有交集", () => {
    const a = new Meeting(weeks.slice(0, 8), 2, [3, 4, 5]);
    expect(overlap(a, new Meeting(weeks.slice(4), 2, [5, 6]))).toEqual([5, 6, 7, 8]);
    expect(overlap(a, new Meeting(weeks.slice(8), 2, [3, 4]))).toEqual([]);
    expect(overlap(a, meeting(3, [3, 4]))).toEqual([]);
    expect(overlap(a, meeting(2, [1, 2]))).toEqual([]);
  });

  it("冲突课程号排序，文字只列重合节次", () => {
    const conflicts = findConflicts(new Map([
      ["B", section("1", 1, [2, 3])], ["C", section("1", 2, [1, 2])], ["A", section("1", 1, [1, 2])],
    ]));
    expect(conflicts.map(c => [c.first, c.second, c.periods, c.when])).toEqual([["A", "B", [2], "周一 第 2 节（第 1–16 周）"]]);
  });

  it("固定已选班，先避开冲突、再优先本班", () => {
    const fixed = new Map([["A", section("1", 1, [1, 2])]]);
    const picks = autoArrange(new Map([
      ["B", [section("1", 1, [1, 2], [myClass]), section("2", 3, [1, 2]), section("3", 4, [1, 2], [myClass])]],
      ["C", [section("1", 3, [1, 2]), section("2", 5, [6, 7])]],
    ]), fixed, myClass);
    expect(picks.get("B")?.seq).toBe("3");
    expect(["1", "2"]).toContain(picks.get("C")?.seq);
    expect(findConflicts(new Map([...fixed, ...picks]))).toEqual([]);
    expect([...picks.keys()]).toEqual(["C", "B"]);
  });

  it("只保留按惩罚值稳定排序后的前四十个班", () => {
    const first = Array.from({ length: 40 }, (_, i) => section(String(i), 1, [1]));
    const picks = autoArrange(new Map([["B", [...first, section("40", 2, [2])]]]), new Map([["A", first[0]!]]), null);
    expect(picks.get("B")?.seq).toBe("0");
  });

  it("搜索截断时返回已经找到的最好组合", () => {
    const busy = section("1", 1, [1]);
    const candidates = new Map([["A", [busy, section("2", 2, [1])]]]);
    for (let i = 0; i < 14; i++) candidates.set("线上" + i, [new Section("X", "1"), new Section("X", "2")]);
    candidates.set("Z", [busy, busy]);
    const picks = autoArrange(candidates, new Map(), null);
    expect(picks.size).toBe(candidates.size);
    expect(picks.get("A")?.seq).toBe("1");
    expect(findConflicts(picks)).toHaveLength(1);
  });

  it("偏好：避开早八晚课和想空出的日子，本班的班不合适就换", () => {
    const wishes = { ...NO_WISHES, noEarly: true, noEvening: true, freeDays: [5] };
    const all = [section("1", 1, [1, 2]), section("2", 2, [10, 11]), section("3", 5, [6, 7]), section("4", 3, [6, 7])];
    expect(all.map(s => wishMisses(s, wishes, all))).toEqual([["early"], ["evening"], ["day"], []]);
    expect(autoArrange(new Map([["X", all]]), new Map(), null, wishes).get("X")?.seq).toBe("4");
    const mine = [section("1", 5, [1, 10], [myClass]), section("2", 3, [6, 7])];
    expect(autoArrange(new Map([["X", mine]]), new Map(), myClass, wishes).get("X")?.seq).toBe("2");
    expect(autoArrange(new Map([["X", mine]]), new Map(), myClass).get("X")?.seq).toBe("1");
  });

  it("偏好：点名的老师优先于本班，但不制造冲突；老师没开课时不算没满足", () => {
    const by = (seq: string, day: number, teacher: string, classes: string[] = []) =>
      new Section("X", seq, [teacher], classes, null, null, [meeting(day, [6, 7])]);
    const all = [by("1", 1, "甲", [myClass]), by("2", 2, "乙")];
    const wishes = { ...NO_WISHES, teachers: { X: "乙" } };
    expect(autoArrange(new Map([["X", all]]), new Map(), myClass, wishes).get("X")?.seq).toBe("2");
    const busy = new Map([["Y", section("9", 2, [6, 7])]]);
    expect(autoArrange(new Map([["X", all]]), busy, myClass, wishes).get("X")?.seq).toBe("1");
    expect(wishMisses(all[0]!, wishes, all)).toEqual(["teacher"]);
    expect(wishMisses(all[0]!, { ...NO_WISHES, teachers: { X: "丙" } }, all)).toEqual([]);
  });

  it("相交课块分道，脱离重叠区间后恢复单道", () => {
    const block = (code: string, periods: number[]) =>
      new Block(code, code, "major_platform", section("1", 1, periods), meeting(1, periods), false);
    expect(assignLanes([block("C", [6, 7]), block("B", [2, 3]), block("A", [1, 2])])
      .map(b => [b.code, b.lane, b.lanes])).toEqual([["A", 0, 2], ["B", 1, 2], ["C", 0, 1]]);
  });
});

const a = "B0390090";
const b = "B0301870";
const movie = "X0000001";
const offerings = {
  schema_version: 1, semester: "2026-2027-1",
  courses: {
    [a]: { name: "课甲", credits: 2 }, [b]: { name: "课乙", credits: 2 },
    [movie]: { name: "电影赏析", credits: 2, category: "通识教育课程" },
  },
  sections: [
    { code: a, seq: "1", teachers: ["甲"], classes: [myClass], meetings: [meeting(2, [3, 4, 5])] },
    { code: a, seq: "2", teachers: ["乙"], classes: ["金融2401班"], meetings: [meeting(4, [1, 2])] },
    { code: b, seq: "1", teachers: ["丙"], classes: ["其他班"], meetings: [meeting(2, [4, 5])] },
    { code: movie, seq: "1", teachers: ["丁"], classes: [], meetings: [meeting(3, [6, 7])] },
    { code: movie, seq: "2", teachers: ["戊"], classes: [], meetings: [meeting(2, [3, 4])] },
  ],
};
const sem = Semester.fromJson(offerings);
const items: PlanItem[] = [a, b].map(code => ({
  course: { ...courseFromOffering(sem.courses.get(code)!, "2024"), inProgram: true },
  term: 5, status: "计划修读", score: null,
}));
const choices = defaultChoices(items, sem, myClass);
const both = { ...choices, [b]: "1" };
const tableFor = (selected: Record<string, string>, semester: Semester | null = sem,
  week: number | null = null, pick: string | null = null) =>
  build(5, "2026 秋", items, semester, false, selected, myClass, [], week, pick);
const labelOf = (t: number) => termLabel({ enrollmentYear: 2024, currentTerm: 5 }, t);
function finderGroups(finder: Finder) {
  return finder.groups.map(([kind, courses]) => [kind, courses.map(c =>
    ({ code: c.course.code, sections: c.sections.map(s => s.seq), note: c.note }))]);
}

describe("学期课表和挑班找课", () => {
  it("默认选上第一个本班教学班，清空后保留空选择", () => {
    expect(choices).toEqual({ [a]: "1" });
    expect([...tableFor(choices).blocks.values()].flat()).toHaveLength(1);
    const empty = tableFor({});
    expect(empty.unplaced).toHaveLength(2);
    expect([...empty.blocks.values()].flat()).toHaveLength(0);
    const arranged = autoArrange(new Map(empty.unplaced.map(r => [r.item.course.code, r.sections])), empty.chosen, myClass);
    const result = tableFor(Object.fromEntries([...arranged].map(([code, s]) => [code, s.seq])));
    expect(result.conflicts).toHaveLength(0);
    expect([...result.blocks.values()].flat()).toHaveLength(2);
  });

  it("两门课一处冲突标出两个课块，换班可以解开", () => {
    const table = tableFor(both);
    expect(table.conflicts).toHaveLength(1);
    expect(table.blocks.get(2)?.filter(block => block.conflict)).toHaveLength(2);
    expect(tableFor({ ...both, [a]: "2" }).conflicts).toHaveLength(0);
    expect(tableFor(both, sem, 17).conflicts).toHaveLength(0);
    expect(tableFor(both, sem, 3).blocks.get(2)).toHaveLength(2);
  });

  it("空学期保留计划行，已失效的课序号视为未选", () => {
    const table = tableFor(both, null);
    expect(table.notOffered).toHaveLength(2);
    expect(table.rows.every(r => !r.sections.length)).toBe(true);
    expect(table.unplaced).toEqual([]);
    expect(tableFor({ [a]: "过期" }).rows.find(row => row.item.course.code === a)?.chosen).toBeNull();
  });

  it("挑班时用两个候选块替代原块，第一个可选时段没有冲突", () => {
    const table = tableFor(both, sem, null, a);
    const ghosts = [...table.blocks.values()].flat().filter(block => block.ghost);
    expect(ghosts).toHaveLength(2);
    expect(ghosts.filter(block => block.conflict)).toHaveLength(1);
    expect(table.pick?.count).toBe(2);
    expect(table.pick?.groups.map(g => [g.label, g.chosen, g.mine, g.conflicts])).toEqual([
      ["周四 1–2", false, false, []], ["周二 3–5", true, true, ["课乙"]],
    ]);
  });

  it("同节次不同周次共用候选块，优先定位到不冲突的组", () => {
    const alternate = { ...offerings.sections[0]!, seq: "3", meetings: [new Meeting([17], 2, [3, 4, 5])] };
    const extended = Semester.fromJson({ ...offerings, sections: [...offerings.sections, alternate, { ...alternate, seq: "4" }] });
    const table = tableFor(both, extended, null, a);
    const ghost = table.blocks.get(2)!.find(block => block.ghost)!;
    expect(table.maxWeek).toBe(17);
    expect(ghost.partlyConflicting).toBe(true);
    expect(ghost.options.map(o => o.section.seq)).toEqual(["3", "4", "1"]);
    expect(ghost.target.label).toBe("周二 3–5（17 周）");
    const late = tableFor(both, extended, 17, a).blocks.get(2)!;
    expect(late).toHaveLength(1);
    expect(late[0]?.groups).toHaveLength(1);
  });

  it("按空闲时间或课程名找到通识选修，排除与已选课冲突的班", () => {
    const candidates = timetableCandidates(items, 5, sem, new Set([a, b]), labelOf, "2024");
    const chosen = tableFor(both).chosen;
    const slot = findCourses(sem, candidates, chosen, 3, 6);
    expect(slot.title).toBe("周三第 6 节能上的课");
    expect(finderGroups(slot)).toEqual([["通识选修", [{ code: movie, note: null, sections: ["1"] }]]]);
    expect(findCourses(sem, candidates, chosen, 2, 3).total).toBe(0);
    expect(finderGroups(findCourses(sem, candidates, chosen, null, null, " 电影 "))).toEqual(finderGroups(slot));
    expect(findCourses(sem, candidates, chosen).total).toBe(0);
    expect(findCourses(null, candidates, chosen, 3, 6).total).toBe(0);
  });

  it("找课面板选中的自选课可直接用于构建课表，移出后课块随之消失", () => {
    const candidates = timetableCandidates(items, 5, sem, new Set([a, b]), labelOf, "2024");
    const found = findCourses(sem, candidates, tableFor(both).chosen, 3, 6);
    const film = found.groups[0]![1][0]!;
    const added: PlanItem = { course: film.course, status: "计划修读", term: 5, score: null };
    const selected = { ...both, [movie]: film.sections[0]!.seq };
    const table = build(5, "2026 秋", [...items, added], sem, false, selected, myClass, []);
    expect(table.chosen.get(movie)?.seq).toBe("1");
    expect(table.blocks.get(3)?.map(block => block.name)).toEqual(["电影赏析"]);
    expect(tableFor(selected).chosen.has(movie)).toBe(false);
  });

  it("候选课排除已锁定、实践课和缺少规划记录的方案课，保留原学期备注", () => {
    const codes = ["计划", "待排", "已修", "在修", "未通过", "本学期", "实践", "方案内", "自选"];
    const semester = Semester.fromJson({ ...offerings, courses: Object.fromEntries(codes.map(code => [code, {}])) });
    const record = (code: string, term: number | null, status: Status, category: CategoryCode = "major_platform"): PlanItem =>
      ({ course: { ...items[0]!.course, code, category }, term, status, score: null });
    const plan = [
      record("计划", 7, "计划修读"), record("待排", null, "未修读"), record("已修", 3, "已修读"),
      record("在修", 4, "正在修读"), record("未通过", 4, "未通过"), record("本学期", 5, "计划修读"),
      record("实践", 7, "计划修读", "practice_education"),
    ];
    const candidates = timetableCandidates(plan, 5, semester, new Set(["方案内"]), labelOf, "2024");
    expect([...candidates].map(([code, [, note]]) => [code, note])).toEqual([
      ["计划", "原计划在2027 秋"], ["待排", "待安排"], ["自选", null],
    ]);
  });

  it("搜索忽略大小写，前缀排序仍区分大小写，并支持按课程号搜索", () => {
    const semester = Semester.fromJson({
      ...offerings, courses: { A: { name: "AI应用" }, B: { name: "ai应用" }, AI3: { name: "机器学习" } },
      sections: ["A", "B", "B", "AI3"].map((code, i) => ({ code, seq: String(i), meetings: [meeting(4, [2])] })),
    });
    const candidates = timetableCandidates([], 5, semester, new Set(), labelOf, "2024");
    const found = findCourses(semester, candidates, new Map(), null, null, "AI");
    expect(found.groups[0]?.[1].map(c => c.course.code)).toEqual(["A", "B", "AI3"]);
    expect(findCourses(semester, candidates, new Map(), null, null, "ai3").total).toBe(1);
  });
});

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("样例缺少对象");
  return value as Record<string, unknown>;
}
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("样例缺少列表");
  return value;
}
function isCategory(value: unknown): value is CategoryCode {
  return typeof value === "string" && (["general_education", "major_platform", "professional_education",
    "quality_education", "practice_education"].includes(value) || value.startsWith("other:"));
}
function isStatus(value: unknown): value is Status {
  return value === "未修读" || value === "计划修读" || value === "正在修读" || value === "已修读" || value === "未通过";
}
function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}
function fixtureCourse(value: unknown): Course {
  const { code, name, credits, category, nature, offeredTerm, subcategory, prerequisiteCode, creditCountTo, inProgram } = object(value);
  if (typeof code !== "string" || typeof name !== "string" || typeof credits !== "number" || !isCategory(category) ||
      !(nature === "必修" || nature === "选修" || nature === "经法管融通" || nature === "跨专业") ||
      !nullableString(offeredTerm) || !nullableString(subcategory) || !nullableString(prerequisiteCode) ||
      !nullableString(creditCountTo) || typeof inProgram !== "boolean") throw new Error("样例课程字段有误");
  return { code, name, credits, category, nature, offeredTerm, subcategory, prerequisiteCode, creditCountTo, inProgram };
}
function golden(file: string): Record<string, unknown> {
  return object(JSON.parse(readFileSync(new URL(`./golden/${file}.json`, import.meta.url), "utf8")));
}
const expected = golden("timetable-expected");
const state = golden("plan-state");
const program = object(state.program);
const programCourses = object(program.courses);
const custom = object(state.custom);
const goldenItems = list(golden("plan-expected").items).map((value): PlanItem => {
  const { code, term, score, status } = object(value);
  if (typeof code !== "string" || !isStatus(status) || (term !== null && typeof term !== "number") ||
      (score !== null && typeof score !== "number")) throw new Error("样例计划字段有误");
  return { course: fixtureCourse(programCourses[code] ?? custom[code]), term, score, status };
});
const categoryOrder = list(program.categoryOrder);
if (!categoryOrder.every(isCategory)) throw new Error("样例课程分类有误");
if (typeof expected.myClass !== "string") throw new Error("样例班名有误");
const goldenClass = expected.myClass;

const realId = "2026-2027-1";
const offeringFile = (file: string): string =>
  readFileSync(new URL(`../../public/static/data/offerings/${file}`, import.meta.url), "utf8");
const realStore = new OfferingStore([memoryLoader({
  "manifest.json": offeringFile("manifest.json"), [realId + ".json"]: offeringFile(realId + ".json"),
})]);
// 整套对照共用一次解析的真实学期。
const realSemester = realStore.get(realId)!;
const goldenChoices = defaultChoices(goldenItems.filter(i => i.term === 5), realSemester, goldenClass);
const table = build(5, "2026 秋", goldenItems, realSemester, false, goldenChoices, goldenClass, categoryOrder);
const realCandidates = timetableCandidates(goldenItems, 5, realSemester, new Set(Object.keys(programCourses)), labelOf, "2024");

describe("与 Python 生成的真实学期对照", () => {
  it("五个学期的参考来源", () => {
    const ids = object(expected.referenceIds);
    expect(Object.keys(ids)).toHaveLength(5);
    for (const [id, reference] of Object.entries(ids)) expect(realStore.referenceId(id), id).toBe(reference);
  });

  it("二百门自选课的全部分类字段", () => {
    const courses = object(expected.classifiedOfferings);
    expect(Object.keys(courses)).toHaveLength(200);
    for (const [code, value] of Object.entries(courses)) {
      // Python 版没有把旧目录的「四史」改成培养方案里的「五史」
      const course = { ...(value as Record<string, unknown>) };
      if (typeof course.subcategory === "string") course.subcategory = course.subcategory.replace("四史", "五史");
      expect(courseFromOffering(realSemester.courses.get(code)!, "2024"), code).toEqual(course);
    }
  });

  it("大三上默认选班", () => {
    expect(goldenClass).toBe(shiftClass("数金2401班", 0));
    expect(goldenChoices).toEqual(expected.defaultChoices);
  });

  it("逐行、逐日比对整张课表", () => {
    expect({
      rows: table.rows.map(r => ({
        code: r.item.course.code, sections: r.sections.length, chosen: r.chosen?.seq ?? null, mine: r.mine, conflicts: r.conflicts,
      })),
      conflicts: table.conflicts.map(c => ({ first: c.first, second: c.second, when: c.when })),
      days: table.days,
      blocks: Object.fromEntries([...table.blocks].map(([day, blocks]) => [day, blocks.map(b => ({
        code: b.code, day: b.meeting.day, start: b.start, end: b.end, lane: b.lane, lanes: b.lanes,
        conflict: b.conflict, ghost: b.ghost, seq: b.section.seq,
      }))])),
      unplaced: table.unplaced.map(r => r.item.course.code), credits: table.credits, maxWeek: table.maxWeek,
    }).toEqual(expected.table);
  });

  it("保留已选教学班，自动排入其余课程", () => {
    const picks = autoArrange(new Map(table.unplaced.map(r => [r.item.course.code, r.sections])), table.chosen, goldenClass);
    expect(Object.fromEntries([...picks].map(([code, s]) => [code, s.seq]))).toEqual(expected.autoArrange);
  });

  it("周三第六节可选课程的分组、顺序、班次和备注", () => {
    const found = findCourses(realSemester, realCandidates, table.chosen, 3, 6);
    expect({ day: found.day, period: found.period, groups: finderGroups(found) }).toEqual(expected.finderSlot);
  });

  it("按金融搜索的分组、顺序、班次和备注", () => {
    const found = findCourses(realSemester, realCandidates, table.chosen, null, null, "金融");
    expect({ q: found.q, groups: finderGroups(found) }).toEqual(expected.finderSearch);
  });
});
