import { expect, it, vi } from "vitest";
import { applyImport, buildImportPlan, countStatus, JwxtImportError, NOTE_EXEMPT, scoreOf, undoImport } from "../src/domain/jwxt";
import { itemsOf } from "../src/domain/plan";
import { computeProgress } from "../src/domain/progress";
import type { Course, PlanState } from "../src/domain/types";
import prerequisites from "../src/data/prerequisites.json";
import type rawPayload from "./golden/jwxt-payload.json";
import type expectedImport from "./golden/jwxt-expected.json";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const today = new Date(2026, 10, 30);
const options = { today, prerequisites };
function payload(): typeof rawPayload {
  return JSON.parse(readFileSync(new URL("./golden/jwxt-payload.json", import.meta.url), "utf8"));
}

it("导入学期、个人信息、警告、课序号及每条修读记录的全部字段与 Python 一致", () => {
  const raw = payload();
  const snapshot = structuredClone(raw);
  const expected: typeof expectedImport = JSON.parse(readFileSync(new URL("./golden/jwxt-expected.json", import.meta.url), "utf8"));
  const plan = buildImportPlan(raw, options);
  const records = plan.records.map(r => ({ code: r.course.code, ...r })).sort((a, b) => a.code.localeCompare(b.code));
  expect(plan.term).toBe(expected.term);
  expect(plan.calendar).toEqual({ enrollmentYear: 2024, currentTerm: expected.term });
  expect(plan.student).toEqual({ enrollmentYear: expected.student.enrollment_year, major: expected.student.major,
    className: expected.student.class });
  expect(plan.warnings).toEqual(expected.warnings);
  expect(plan.sections).toEqual(expected.sections);
  expect(records).toEqual(expected.records);
  expect(raw).toEqual(snapshot);
});

it("成绩、在修、课表和免修依次合并；显式状态和备注使用学校记录", () => {
  const plan = buildImportPlan(payload(), options);
  const byCode = Object.fromEntries(plan.records.map(r => [r.course.code, r]));
  expect(byCode.B0200193).toMatchObject({ term: 1, status: "已修读", score: 84 });
  expect(byCode.B0901323).toMatchObject({ term: 4, status: "已修读", score: 75 });
  expect(byCode.B0200133).toMatchObject({ term: 5, status: "正在修读", score: null });
  expect(byCode.B0300510).toMatchObject({ term: 5, status: "正在修读", score: null });
  expect(byCode.B0390100).toMatchObject({ status: "正在修读", note: "成绩已出（92），学期结束后会算进已修" });
  expect(byCode.B2090030).toMatchObject({ term: 1, status: "已修读", score: 95,
    note: "成绩单和每学期课表里都没有这门课（可能是免修或学分认定），学期按培养方案估的" });
  expect(byCode.B9999991).toMatchObject({ status: "未通过", score: 0, course: { nature: "跨专业" } });
  expect(byCode.B9999990?.course).toMatchObject({ nature: "经法管融通", category: "major_platform", inProgram: false });
  expect(byCode.B1580390).toMatchObject({ status: "已修读", score: null, course: { nature: "选修" } });
  expect(byCode.B1810001).toBeUndefined();
  expect(plan.sections).toEqual({ B0300510: "3", B0390100: "1", B0200133: "8" });
  expect(countStatus(plan, "正在修读")).toBe(3);
  expect(Object.keys(byCode)).toEqual(["B0200193", "B0200133", "B0901323", "B1580390", "B9999990", "B9999991",
    "B0300510", "B0390100", "B2090030"]);
});

it("多次考试乱序时仍取第一次通过的学期和最高分，全部未通过则取最后一次考试的学期", () => {
  const raw = payload();
  const grade = raw.grades[0]!;
  raw.grades = [
    { ...grade, semester: "2025-2026-2", score: "99" }, { ...grade, semester: "2024-2025-2", score: "61" },
    { ...grade, semester: "2024-2025-1", score: "59" },
    { ...grade, code: "A1234567", semester: "2025-2026-1", score: "45" },
    { ...grade, code: "A1234567", semester: "2024-2025-1", score: "52" },
  ];
  const plan = buildImportPlan(raw, options);
  expect(plan.records.slice(0, 2)).toMatchObject([
    { term: 2, status: "已修读", score: 99 }, { term: 3, status: "未通过", score: 52 },
  ]);
});

it.each([
  [{ v: 0 }, "书签版本太旧了：请回到学旅的导入页，重新把「导入教务数据」拖到书签栏。"],
  [{ student: {} }, "没读到你的年级，请确认教务系统已经登录。"],
  [{ student: { enrollment_year: "2024" } }, "没读到你的年级，请确认教务系统已经登录。"],
  [{ student: { enrollment_year: 2024.5 } }, "没读到你的年级，请确认教务系统已经登录。"],
  [{ grades: "x" }, "教务数据格式不对，请回到教务页面重新点一次书签。"],
  [{ completion: [null] }, "教务数据格式不对，请回到教务页面重新点一次书签。"],
  [{ sections: Array(401).fill({}) }, "教务数据格式不对，请回到教务页面重新点一次书签。"],
] as const)("拒绝版本、年级或表结构错误的输入 %#", (overrides, message) => {
  const run = () => buildImportPlan({ ...payload(), ...overrides }, options);
  expect(run).toThrow(JwxtImportError);
  expect(run).toThrow(new JwxtImportError(message));
});

it("培养方案完整性错误仍返回预览", () => {
  const plan = buildImportPlan({ ...payload(), program: { groups: [], courses: [] } }, options);
  expect(plan.issues.filter(i => i.level === "error").map(i => i.code)).toEqual(["no-groups", "too-few-courses"]);
});

it.each([
  ["84", 84, true], [" 84.5 ", 84.5, true], ["0", 0, false], ["59.5", 59.5, false],
  ["通过", null, true], ["不合格", null, false], ["", null, false], ["101", null, true],
] as const)("解析成绩 %s", (value, score, passed) => {
  expect(scoreOf(value)).toEqual([score, passed]);
});

it("本学期出分的课先记在修，学期在四年以外或在未来的记录跳过并提醒", () => {
  const raw = payload();
  const grade = raw.grades[0]!;
  raw.semester = "2025-2026-2";
  raw.grades.push({ ...grade, code: "B0301940", semester: "2026-2027-1", score: "88" },
    { ...grade, code: "X9999998", semester: "2026-2027-2" }, { ...grade, code: "X9999999", semester: "2022-2023-2" });
  const plan = buildImportPlan(raw, options);
  const current = plan.records.find(r => r.course.code === "B0301940")!;
  expect(current).toMatchObject({ term: 5, status: "正在修读", score: null });
  expect(plan.warnings).toEqual(["教务系统的当前学期是大二下，学旅按大三上处理。",
    `「${current.course.name}」本学期成绩已出，先记为正在修读，下学期会自动算进已修。`,
    "X9999998 的学期对不上，跳过了。", "X9999999 的学期对不上，跳过了。"]);
  expect(plan.records.some(r => r.course.code.startsWith("X"))).toBe(false);
});

it("课表只有课号时使用开课表分类，合格无分数的成绩已出提示不含分数", () => {
  const raw = payload();
  raw.sections.push({ code: "X1234567", name: "法庭模拟", seq: "01" }, { code: "X0000000", name: "无学分", seq: "2" });
  raw.completion.push({ code: "X1234567", name: "", attr: "通选", score: "合格", credits: "" });
  const offered: Course = { code: "X1234567", name: "法庭模拟", category: "practice_education", nature: "选修",
    credits: 1, subcategory: "实训", creditCountTo: null, offeredTerm: null, prerequisiteCode: null, inProgram: false };
  const plan = buildImportPlan(raw, { ...options, findOffered: code => code === offered.code ? offered : null });
  expect(plan.records.find(r => r.course.code === offered.code)).toEqual({ course: offered, term: 5, status: "正在修读",
    score: null, note: "成绩已出，学期结束后会算进已修" });
  expect(plan.sections[offered.code]).toBe("01");
  expect(plan.sections.X0000000).toBeUndefined();
});

it("2025 级法学从自己的三个分组生成方案，导入后能计算完整学分进度", () => {
  const groups = [
    { no: "01", name: "01通识教育必修", required: 2 }, { no: "02", name: "02专业教育限选", required: 2 },
    { no: "03", name: "03实践教学环节", required: 3 },
  ];
  const courses = ["01", "01", "02", "02", "03"].map((group, i) => ({
    code: "L100000" + i, name: ["写作", "思辨", "民法", "商法", "法律实习"][i], group, nature: "必修",
    credits: ["1", "1", "2", "2", "3"][i], term: ["1", "2", "3", "4", "6"][i],
  }));
  const raw = { v: 1, student: { enrollment_year: 2025, major: "法学", class: " " }, program: { groups, courses },
    semester: "2026-2027-1", grades: [{ code: "L1000000", semester: "2025-2026-1", score: "85" }],
    completion: [{ code: "L1000002", score: "修读中" }], sections: [] };
  const plan = buildImportPlan(raw, { today });
  expect(plan.issues).toEqual([]);
  expect(plan.term).toBe(3);
  const state = applyImport(null, plan, today);
  expect(state.profile).toEqual({ enrollmentYear: 2025, major: "法学", className: null });
  expect(state.program.name).toBe("法学 · 2025 级");
  const p = computeProgress(itemsOf(state, plan.calendar), state.program);
  expect(p.required).toBeCloseTo(groups.reduce((total, g) => total + g.required, 0), 6);
  expect([p.earned, p.inProgress, p.planned]).toEqual([1, 2, 3]);
});

it("首次导入只从教务生成记录和自选课，无备份时可撤销为空", () => {
  const plan = buildImportPlan(payload(), options);
  const before = structuredClone(plan);
  const state = applyImport(null, plan, today);
  expect(state.importBackup).toBeNull();
  expect(state.schema).toBe(1);
  expect(state.importedAt).toBe(today.toISOString());
  expect(state.sections["5"]).toEqual(plan.sections);
  expect(state.sections["5"]).not.toBe(plan.sections);
  expect(state.custom.B9999990?.inProgram).toBe(false);
  expect(plan).toEqual(before);
  const snapshot = structuredClone(state);
  expect(undoImport(state)).toBeNull();
  expect(state).toEqual(snapshot);
});

it("重新导入替换当前和过去的记录，保留未来记录、自选课及其他学期教学班，只备份上一份", () => {
  const plan = buildImportPlan(payload(), options);
  const first = applyImport(null, plan, today);
  const previous: PlanState = { ...first, removed: ["旧课"],
    sections: { "4": { A: "2" }, "5": { B: "3" } },
    records: { B0300404: { term: 3, status: "已修读", score: 90 }, B0300490: { term: 6, status: "计划修读", score: null },
      X1000001: { term: 7, status: "计划修读", score: null }, X1000002: { term: 5, status: "正在修读", score: null },
      X1000003: { term: null, status: "未修读", score: null } },
    custom: Object.fromEntries(["X1000001", "X1000002", "X1000003"].map(code => [code, { ...first.custom.B9999990!, code }])) };
  const { importBackup: _firstBackup, ...firstSnapshot } = first;
  previous.importBackup = firstSnapshot;
  const snapshot = structuredClone(previous);
  const result = applyImport(previous, plan, today);
  expect(previous).toEqual(snapshot);
  expect(result.records.B0300404).toBeUndefined();
  expect(result.records.B0300490).toEqual(previous.records.B0300490);
  expect(result.records.X1000001).toEqual(previous.records.X1000001);
  expect(result.custom.X1000001).toEqual(previous.custom.X1000001);
  for (const code of ["X1000002", "X1000003"]) {
    expect(result.records[code]).toBeUndefined();
    expect(result.custom[code]).toBeUndefined();
  }
  expect(result.removed).toEqual([]);
  expect(result.sections).toEqual({ "4": { A: "2" }, "5": plan.sections });
  expect(applyImport(previous, { ...plan, sections: {} }, today).sections).toEqual(previous.sections);
  const { importBackup: _older, ...backup } = previous;
  expect(result.importBackup).toEqual(backup);
  const after = structuredClone(result);
  expect(undoImport(result)).toEqual({ ...backup, importBackup: null });
  expect(result).toEqual(after);
});

it("第一学期没有可估的过去学期，跳过仅在执行计划中认定的课", () => {
  const raw = payload();
  const plan = buildImportPlan(raw, { today: new Date(2024, 8, 1) });
  expect(plan.term).toBe(1);
  expect(plan.records.some(r => r.course.code === "B2090030")).toBe(false);
});

it("免修只估到上一学期，执行计划的认定成绩优先于完成情况", () => {
  const raw = payload();
  const exempt = raw.program.courses.find(c => c.code === "B2090030")!;
  exempt.term = "8";
  raw.completion.push({ name: exempt.name, credits: exempt.credits, code: exempt.code, attr: "必修", score: "89" });
  const plan = buildImportPlan(raw, options);
  expect(plan.records.find(r => r.course.code === exempt.code)).toMatchObject({ term: 4, score: 95, status: "已修读" });
});

it("成绩单上没有的已修课：学期用之前每学期的课表（重修取最后一次），本学期和以后的课表不算", () => {
  const raw = payload();
  raw.history = [
    { semester: "2024-2025-1", codes: ["B2090030"] },
    { semester: "2025-2026-2", codes: ["B2090030", "bad code"] },
    { semester: "2026-2027-1", codes: ["B2090030"] }, // 本学期，忽略
  ] as never;
  const plan = buildImportPlan(raw, options);
  const record = plan.records.find(r => r.course.code === "B2090030");
  expect(record).toMatchObject({ term: 4, status: "已修读", score: 95, note: null });
  expect(plan.warnings.join("")).not.toContain("旧版");
});

it("课表里也没有的才按培养方案估，并标注出来", () => {
  const plan = buildImportPlan(payload(), options);
  expect(plan.records.find(r => r.course.code === "B2090030")).toMatchObject({ term: 1, note: NOTE_EXEMPT });
});

it("旧版书签（没有每学期课表）导入时，提示重新拖书签", () => {
  const raw: Record<string, unknown> = payload();
  delete raw.history;
  const plan = buildImportPlan(raw, options);
  expect(plan.warnings.some(w => w.includes("有 1 门课的学期是按培养方案估的") && w.includes("旧版"))).toBe(true);
});

it("一条成绩都没读到时说出来，学期全靠课表", () => {
  const raw = payload();
  raw.grades = [];
  raw.history = [{ semester: "2024-2025-2", codes: ["B2090030"] }] as never;
  const plan = buildImportPlan(raw, options);
  expect(plan.warnings.some(w => w.startsWith("没从教务系统的成绩页读到任何成绩"))).toBe(true);
  expect(plan.records.find(r => r.course.code === "B2090030")).toMatchObject({ term: 2, note: null });
});

it("重新导入时保留同学选的经法管学分归属", () => {
  const plan = buildImportPlan(payload(), options);
  const first = { ...applyImport(null, plan, today), interdisciplinary: ["B9999990"] };
  expect(applyImport(null, plan, today).interdisciplinary).toEqual([]);
  expect(applyImport(first, plan, today).interdisciplinary).toEqual(["B9999990"]);
});
