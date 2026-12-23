import { expect, it, vi } from "vitest";
import { applyImport, buildImportPlan, countStatus, JwxtImportError, missingFromUpcoming, NOTE_EXEMPT, NOTE_PENDING, scoreOf, undoImport } from "../src/domain/jwxt";
import { CourseIndex, courseFinder } from "../src/domain/offerings";
import { itemsOf } from "../src/domain/plan";
import { computeProgress } from "../src/domain/progress";
import { buildLibrary } from "../src/domain/timeline";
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

it("导入原有字段与 Python 一致，并补上以往挂科和待补学分课程", () => {
  const raw = payload();
  const snapshot = structuredClone(raw);
  const expected: typeof expectedImport = JSON.parse(readFileSync(new URL("./golden/jwxt-expected.json", import.meta.url), "utf8"));
  const plan = buildImportPlan(raw, options);
  const records = plan.records.map(({ failed: _failed, ...r }) => ({ code: r.course.code, ...r }))
    .sort((a, b) => a.code.localeCompare(b.code));
  expect(plan.term).toBe(expected.term);
  expect(plan.calendar).toEqual({ enrollmentYear: 2024, currentTerm: expected.term });
  expect(plan.student).toEqual({ enrollmentYear: expected.student.enrollment_year, major: expected.student.major,
    className: expected.student.class });
  expect(plan.warnings).toEqual(expected.warnings);
  expect(plan.sections).toEqual(expected.sections);
  expect(records).toEqual(expected.records);
  expect(plan.records.flatMap(({ course, failed }) => failed.length ? [{ code: course.code, failed }] : [])).toEqual([
    { code: "B0200133", failed: [{ term: 2, score: 51 }] },
    { code: "B0901323", failed: [{ term: 3, score: 47 }] },
  ]);
  expect(plan.unresolved).toEqual([{
    code: "B1810001", name: "班级导师评价", attr: "必修", term: 5, status: "正在修读", score: null, failed: [],
  }]);
  expect(raw).toEqual(snapshot);
});

it("导入时将培养方案原文交给毕业要求计算", () => {
  const raw = payload();
  const plan = JSON.parse(readFileSync(new URL("./golden/program-plan.json", import.meta.url), "utf8"));
  const { program, issues } = buildImportPlan({ ...raw, program: { ...raw.program, plan } }, options);
  expect(program.totalCredits).toBe(160);
  expect(program.requirements.reduce((sum, r) => sum + r.credits, 0)).toBe(160);
  expect(issues.map(i => i.code)).not.toContain("plan-missing");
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
    { term: 2, status: "已修读", score: 99, failed: [{ term: 1, score: 59 }] },
    { term: 3, status: "未通过", score: 52, failed: [{ term: 1, score: 52 }] },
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
  expect(plan.warnings).toEqual(["教务系统的当前学期还是大二下，那张课表按大二下的课导入。大三上（本学期）的课表没读到，等教务系统切换学期后再导入一次。",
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
    score: null, note: "成绩已出，学期结束后会算进已修", failed: [] });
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
  expect(plan.issues.map(i => [i.level, i.code])).toEqual([["warning", "plan-missing"]]);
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

it("重新导入保留同学自己排在过去学期的原文课（课外素质教育），方案里没有了就不留", () => {
  const plan = buildImportPlan(payload(), options);
  const extra: Course = { code: "P-课外素质教育", name: "课外素质教育", category: "quality_education", nature: "选修", credits: 6,
    offeredTerm: null, subcategory: null, prerequisiteCode: null, creditCountTo: null, inProgram: true };
  const withExtra = { ...plan, program: { ...plan.program, courses: { ...plan.program.courses, [extra.code]: extra } } };
  const done = { term: 2, status: "已修读" as const, score: null };
  const previous: PlanState = { ...applyImport(null, withExtra, today), records: { [extra.code]: done } };
  expect(applyImport(previous, withExtra, today).records[extra.code]).toEqual(done);
  expect(applyImport(previous, plan, today).records[extra.code]).toBeUndefined();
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

it("旧书签没有课表名称、属性和评教提示时仍可按课程号导入", () => {
  const raw = payload();
  raw.history = [
    { semester: "2024-2025-1", codes: ["B2090030"] },
    { semester: "2025-2026-2", codes: ["B2090030", "bad code"] },
    { semester: "2026-2027-1", codes: ["B2090030"] }, // 本学期，忽略
  ] as never;
  const plan = buildImportPlan(raw, options);
  const record = plan.records.find(r => r.course.code === "B2090030");
  expect(record).toMatchObject({ term: 4, status: "已修读", score: 95, note: null, failed: [] });
  expect(plan.sections.B0200133).toBe("8");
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

function timetablePayload(done: Record<string, string> = {}) {
  const raw = payload();
  return {
    v: raw.v, student: raw.student, semester: raw.semester,
    program: { ...raw.program, courses: raw.program.courses.map(c => ({ ...c, done: done[c.code] ?? "" })) },
    grades: [], completion: [], sections: [], history: [],
  };
}

it("评教拦截时用开课库给历史课表里的方案外课程补学分，先按已修计入", () => {
  const code = "X1000001";
  const findOffered = courseFinder(CourseIndex.fromJson({ schema_version: 1, courses: {
    [code]: { name: "电影赏析", credits: 2, category: "通识教育课程" },
  } }), "2024");
  const plan = buildImportPlan({
    ...timetablePayload({ B2090030: "已修()" }),
    semester: "2025-2026-2", blocked: ["grades", "completion"],
    history: [{ semester: "2024-2025-2", codes: [code], courses: [{ code, name: "教务课名", attr: "通选" }] }],
  }, { ...options, findOffered });
  expect(plan.records.find(r => r.course.code === code)).toMatchObject({
    course: { name: "电影赏析", credits: 2, category: "general_education", nature: "选修" },
    term: 2, status: "已修读", score: null, note: NOTE_PENDING, failed: [],
  });
  const state = applyImport(null, plan, today);
  const item = itemsOf(state, plan.calendar).find(i => i.course.code === code)!;
  expect(computeProgress([item], state.program).earned).toBe(2);
  expect(plan.warnings[0]).toBe("教务系统提示本学期还没评教，成绩页暂时读不到：以前学期课表里的课先按已修计入，成绩待确认。评教后重新导入一次就能补上成绩。");
  expect(plan.warnings[1]).toContain("教务系统的当前学期");
  expect(plan.warnings.join("")).not.toContain("请点顶栏「反馈」");
});

it("用培养方案和历史课表区分挂科重修、仍未通过及跨学期的已修课", () => {
  const plan = buildImportPlan({
    ...timetablePayload({ B0200133: "不及格", B0901323: "不及格", B0390100: "已 修( 88 )", B2090030: "不及格( 45.5 )" }),
    sections: [{ code: "B0200133", name: "宏观经济学", seq: "8" }],
    history: [
      { semester: "2025-2026-2", codes: ["B0901323", "B0390100", "B2090030"] },
      { semester: "2024-2025-2", codes: ["B0200133", "B0200133", "B2090030"] },
      { semester: "2025-2026-1", codes: ["B0390100", "B2090030"] },
      { semester: "2024-2025-2", codes: ["B0200133"] },
      { semester: "2026-2027-1", codes: ["B2090030"] },
    ],
  }, options);
  const byCode = Object.fromEntries(plan.records.map(r => [r.course.code, r]));
  expect(byCode.B0200133).toMatchObject({ term: 5, status: "正在修读", score: null, failed: [{ term: 2, score: null }] });
  expect(byCode.B0901323).toMatchObject({ term: 4, status: "未通过", score: null, note: null, failed: [] });
  expect(byCode.B0390100).toMatchObject({ term: 4, status: "已修读", score: 88, note: null, failed: [] });
  expect(byCode.B2090030).toMatchObject({ term: 4, status: "未通过", score: 45.5, note: null,
    failed: [{ term: 2, score: null }, { term: 3, score: null }] });
  const state = applyImport(null, plan, today);
  expect(state.records.B0200133?.failed).toEqual(byCode.B0200133?.failed);
  expect(state.records.B0200133?.failed).not.toBe(byCode.B0200133?.failed);
  expect(state.records.B0390100).not.toHaveProperty("failed");
});

it("成绩页同学期挂科去重取最高分，通过当期和以后的挂科不另记", () => {
  const raw = timetablePayload();
  const code = "B0200133";
  const plan = buildImportPlan({ ...raw, grades: [
    { code, semester: "2025-2026-2", score: "94" },
    { code, semester: "2024-2025-2", score: "不合格" },
    { code, semester: "2024-2025-1", score: "55" },
    { code, semester: "2025-2026-1", score: "63" },
    { code, semester: "2024-2025-1", score: "35" },
    { code, semester: "2025-2026-1", score: "58" },
    { code, semester: "2025-2026-2", score: "57" },
  ] }, options);
  expect(plan.records[0]).toMatchObject({ term: 3, status: "已修读", score: 94,
    failed: [{ term: 1, score: 55 }, { term: 2, score: null }] });
});

it.each(["sections", "completion"])("成绩页未通过的课被 %s 认作在修后，把全部旧挂科带上", source => {
  const code = "B0200133";
  const passed = "B0390100";
  const inProgress = [code, passed].map(code => ({ code, score: "修读中", seq: "8" }));
  const plan = buildImportPlan({ ...timetablePayload(), [source]: inProgress, grades: [
    { code, semester: "2024-2025-1", score: "37" },
    { code, semester: "2025-2026-1", score: "49" },
    { code: passed, semester: "2024-2025-2", score: "35" },
    { code: passed, semester: "2025-2026-1", score: "71" },
  ] }, options);
  expect(plan.records).toMatchObject([
    { course: { code }, term: 5, status: "正在修读", score: null,
      failed: [{ term: 1, score: 37 }, { term: 3, score: 49 }] },
    { course: { code: passed }, term: 5, status: "正在修读", score: null, failed: [] },
  ]);
});

it("查不到学分的课程按学期和课程号列出，手填后保存记录和当期课序号", () => {
  const past = "X1000001";
  const current = "X1000002";
  const unnamed = "X1000003";
  const plan = buildImportPlan({
    ...timetablePayload(),
    history: [{ semester: "2024-2025-2", codes: [unnamed, past], courses: [
      { code: past, name: "电影赏析", attr: "通选" }, { code: "X1000004", name: "不在 codes 里" },
    ] }],
    completion: [{ code: current, score: "修读中", name: "", credits: "0" }],
    sections: [{ code: current, name: "模拟法庭", attr: "任选", seq: "06" }],
  }, { ...options, findOffered: () => null });
  expect(plan.records).toEqual([]);
  expect(plan.sections).toEqual({});
  expect(plan.unresolved).toEqual([
    { code: past, name: "电影赏析", attr: "通选", term: 2, status: "已修读", score: null, failed: [] },
    { code: unnamed, name: unnamed, attr: "", term: 2, status: "已修读", score: null, failed: [] },
    { code: current, name: "模拟法庭", attr: "任选", term: 5, status: "正在修读", score: null, failed: [] },
  ]);
  const skipped = applyImport(null, plan, today, { [past]: 0 });
  expect(skipped.records).toEqual({});
  expect(skipped.custom).toEqual({});
  expect(skipped.sections).toEqual({});
  const imported = applyImport(null, structuredClone(plan), today, { [past]: 2, [current]: 1.5 });
  expect(imported.records).toEqual({
    [past]: { term: 2, status: "已修读", score: null }, [current]: { term: 5, status: "正在修读", score: null },
  });
  expect(imported.custom[past]).toEqual({
    code: past, name: "电影赏析", credits: 2, category: "general_education", nature: "选修",
    offeredTerm: null, subcategory: null, prerequisiteCode: null, creditCountTo: null, inProgram: false,
  });
  expect(imported.custom[current]).toMatchObject({ name: "模拟法庭", credits: 1.5, nature: "跨专业" });
  expect(imported.sections).toEqual({ "5": { [current]: "06" } });
});

it("培养方案说不及格，成绩页和课表都找不到时提示无法定位学期", () => {
  const raw = timetablePayload({ B0200133: " 不及格 " });
  const plan = buildImportPlan(raw, options);
  expect(plan.records).toEqual([]);
  expect(plan.unresolved).toEqual([]);
  expect(plan.warnings).toEqual(["「宏观经济学」在成绩单和每学期课表里都找不到是哪个学期，没有导入。"]);
});

it("课程资料依次使用培养方案、开课库和成绩页，缺的名称从课表补", () => {
  const offered = "X1000001";
  const fallback = "X1000002";
  const programCode = "B0200133";
  const index = CourseIndex.fromJson({ schema_version: 1, courses: {
    [programCode]: { name: "开课库的宏观经济学", credits: 9 },
    [offered]: { name: "开课库课名", credits: 2 },
  } });
  const semester = "2024-2025-1";
  const plan = buildImportPlan({
    ...timetablePayload(),
    grades: [programCode, offered, fallback].map(code => ({ code, semester, score: "85", credits: "1", name: "" })),
    history: [{ semester, codes: [fallback], courses: [{ code: fallback, name: "课表课名", attr: "通选" }] }],
  }, { ...options, findOffered: courseFinder(index, "2024") });
  expect(plan.records.map(r => r.course)).toMatchObject([
    plan.program.courses[programCode],
    { code: offered, name: "开课库课名", credits: 2 },
    { code: fallback, name: "课表课名", credits: 1, nature: "选修" },
  ]);
});

// ---------- 教务系统的当前学期和日期算出来的本学期不一致 ----------
const NEXT = "B0300490";
/** 12 月下旬：下学期课表已经公布，教务课表页默认显示下学期；本学期课表在 history 里（和真实书签的输出一致） */
function nextTermPayload() {
  const raw = payload();
  const current = raw.sections;
  return {
    ...raw, semester: "2026-2027-2",
    sections: [{ code: NEXT, name: "下学期的课", seq: "2", attr: "必修" }],
    history: [{ semester: "2026-2027-1", codes: current.map(s => s.code), courses: current }],
  };
}

it("下学期课表公布后，里面的课排进下学期的计划，不算在修；本学期的课照常在修", () => {
  const plan = buildImportPlan(nextTermPayload(), options);
  const byCode = Object.fromEntries(plan.records.map(r => [r.course.code, r]));
  expect(plan.term).toBe(5);
  expect(byCode[NEXT]).toMatchObject({ term: 6, status: "计划修读", score: null });
  for (const code of ["B0300510", "B0390100", "B0200133"]) expect(byCode[code]).toMatchObject({ term: 5, status: "正在修读" });
  expect(plan.sections).toEqual({ B0300510: "3", B0390100: "1", B0200133: "8" });
});

it("教务页面说「修读中」的课，只在下学期课表里出现时也不算本学期在修", () => {
  const raw = nextTermPayload();
  raw.completion.push({ code: NEXT, name: "", credits: "3", attr: "必修", score: "修读中" });
  expect(buildImportPlan(raw, options).records.find(r => r.course.code === NEXT)).toMatchObject({ term: 6, status: "计划修读" });
});

it("评教拦截、下学期课表已公布时，本学期的课仍从每学期课表里读到", () => {
  const raw = { ...nextTermPayload(), grades: [], completion: [], blocked: ["grades", "completion"] };
  const plan = buildImportPlan(raw, options);
  expect(plan.records.filter(r => r.term === 5).map(r => r.course.code).sort()).toEqual(["B0200133", "B0300510", "B0390100"]);
  expect(plan.warnings.join("")).not.toContain("没读到大三上");
});

it("下学期课表公布了但没读到本学期课表时说明原因，旧书签提示重新拖", () => {
  const raw = nextTermPayload();
  expect(buildImportPlan({ ...raw, history: [] }, options).warnings[0])
    .toBe("教务系统的当前学期已经是大三下，没读到大三上（本学期）的课表，在修的课可能不全。请重新点一次书签再导入。");
  const { history: _history, ...old } = raw;
  const plan = buildImportPlan(old, options);
  expect(plan.warnings[0]).toContain("你的书签是旧版");
  expect(plan.records.find(r => r.course.code === NEXT)).toMatchObject({ term: 6, status: "计划修读" });
});

it("下学期课表里的重修课带上之前没通过的几次；已修过或本学期在修的课保留原记录并提醒", () => {
  const raw = nextTermPayload();
  const [failed, passed, studyingNow] = ["B0901323", "B0200193", "B0300510"];
  raw.grades = raw.grades.filter(g => g.code !== failed).concat({ ...raw.grades[0]!, code: failed, semester: "2025-2026-1", score: "47" });
  raw.sections.push(...[failed, passed, studyingNow].map(code => ({ code, name: "", seq: "1", attr: "必修" })));
  const plan = buildImportPlan(raw, options);
  const byCode = Object.fromEntries(plan.records.map(r => [r.course.code, r]));
  expect(byCode[failed]).toMatchObject({ term: 6, status: "计划修读", failed: [{ term: 3, score: 47 }] });
  expect(byCode[passed]).toMatchObject({ term: 1, status: "已修读", score: 84 });
  expect(byCode[studyingNow]).toMatchObject({ term: 5, status: "正在修读" });
  const kept = plan.warnings.filter(w => w.includes("保留原来的记录"));
  expect(kept).toHaveLength(1);
  expect(kept[0]).toContain(`「${byCode[passed]!.course.name}」「${byCode[studyingNow]!.course.name}」`);
});

it("导入下学期课表：只往计划里加课，同学自己排的其他课不动；开课表发布了才选好教学班", () => {
  const raw = nextTermPayload();
  const manual = { term: 6, status: "计划修读" as const, score: null };
  const base = applyImport(null, buildImportPlan(payload(), options), today);
  const previous: PlanState = { ...base, records: { ...base.records, B0300404: manual, [NEXT]: { ...manual, term: 7 } },
    sections: { ...base.sections, "6": { B0300404: "5" } } };

  const unpublished = applyImport(previous, buildImportPlan(raw, options), today);
  expect(unpublished.records.B0300404).toEqual(manual);
  expect(unpublished.records[NEXT]).toEqual(manual);
  expect(unpublished.sections["6"]).toEqual({ B0300404: "5" });

  const published = applyImport(previous, buildImportPlan(raw, { ...options, isPublished: id => id === "2026-2027-2" }), today);
  expect(published.sections["6"]).toEqual({ B0300404: "5", [NEXT]: "2" });
  expect(published.sections["5"]).toEqual({ B0300510: "3", B0390100: "1", B0200133: "8" });
  expect(undoImport(published)?.records).toEqual(previous.records);
});

it("之前误导成本学期在修的下学期课，重新导入一次就改正，学分从在修变成计划", () => {
  const raw = nextTermPayload();
  const plan = buildImportPlan(raw, options);
  const base = applyImport(null, plan, today);
  const wrong: PlanState = { ...base, records: { ...base.records, [NEXT]: { term: 5, status: "正在修读", score: null } } };
  const fixed = applyImport(wrong, plan, today);
  const totals = (s: PlanState) => computeProgress(itemsOf(s, plan.calendar), s.program);
  const credits = plan.program.courses[NEXT]!.credits;
  expect(fixed.records[NEXT]).toEqual({ term: 6, status: "计划修读", score: null });
  expect(totals(wrong).inProgress - totals(fixed).inProgress).toBe(credits);
  expect(totals(fixed).planned - totals(wrong).planned).toBe(credits);
});

it("下学期课表里查不到学分的课也列出来手填，填了排进下学期", () => {
  const raw = nextTermPayload();
  raw.sections = [{ code: "X1000009", name: "微专业课", seq: "4", attr: "任选" }];
  const plan = buildImportPlan(raw, { ...options, isPublished: () => true });
  expect(plan.unresolved).toContainEqual({ code: "X1000009", name: "微专业课", attr: "任选", term: 6, status: "计划修读", score: null, failed: [] });
  const state = applyImport(null, plan, today, { X1000009: 2 });
  expect(state.records.X1000009).toEqual({ term: 6, status: "计划修读", score: null });
  expect(state.sections["6"]).toEqual({ X1000009: "4" });
});

it("新学期开始了、教务还停在上学期：那张课表算上学期已修，不算在修", () => {
  const plan = buildImportPlan({ ...payload(), completion: [], grades: [] }, { ...options, today: new Date(2027, 1, 10) });
  expect(plan.term).toBe(6);
  expect(plan.records.find(r => r.course.code === "B0300510")).toMatchObject({ term: 5, status: "已修读", note: NOTE_PENDING });
  expect(countStatus(plan, "正在修读")).toBe(0);
  expect(plan.sections).toEqual({});
  expect(plan.warnings[0]).toContain("教务系统的当前学期还是大三上");
});

it("延期毕业、教务学期超出四年：课表仍按大四下在修处理", () => {
  const plan = buildImportPlan({ ...payload(), semester: "2028-2029-1" }, { ...options, today: new Date(2028, 9, 10) });
  expect(plan.term).toBe(8);
  expect(plan.records.find(r => r.course.code === "B0300510")).toMatchObject({ term: 8, status: "正在修读" });
});

it("教务还停在本学期、但下学期课表已经读到时，也排进计划；后面学期的课表是空的就不管", () => {
  const next = nextTermPayload();
  const raw = { ...payload(), history: [{ semester: "2026-2027-2", codes: next.sections.map(s => s.code), courses: next.sections }] };
  const plan = buildImportPlan(raw, options);
  expect(plan.records.find(r => r.course.code === NEXT)).toMatchObject({ term: 6, status: "计划修读" });
  expect(plan.upcoming).toEqual({ term: 6, sections: {} });
  expect(plan.warnings).toEqual([]);
  expect(buildImportPlan({ ...raw, history: [{ semester: "2026-2027-2", codes: [], courses: [] }] }, options).upcoming).toBeUndefined();
});

it("新学期开始、教务还停在上学期，但已经读到本学期课表：照常在修", () => {
  const raw = { ...payload(), completion: [], grades: [],
    history: [{ semester: "2026-2027-2", codes: [NEXT], courses: [{ code: NEXT, name: "", seq: "2", attr: "必修" }] }] };
  const plan = buildImportPlan(raw, { ...options, today: new Date(2027, 1, 10) });
  expect(plan.records.find(r => r.course.code === NEXT)).toMatchObject({ term: 6, status: "正在修读" });
  expect(plan.sections).toEqual({ [NEXT]: "2" });
  expect(plan.warnings.join("")).not.toContain("没读到");
});

it("下学期计划里、教务课表没有的课列出来问；勾选的移出，没勾选的保留", () => {
  const plan = buildImportPlan(nextTermPayload(), options);
  const base = applyImport(null, plan, today);
  const planned = { term: 6, status: "计划修读" as const, score: null };
  const custom = { ...base.custom.B9999990!, code: "X1000001", name: "自选课" };
  const previous: PlanState = { ...base,
    records: { ...base.records, B0300404: planned, B0300510: { ...planned, term: 7 }, X1000001: planned, "P-课外素质教育": planned },
    custom: { ...base.custom, X1000001: custom }, sections: { ...base.sections, "6": { B0300404: "1", X1000001: "3", [NEXT]: "2" } } };
  expect(missingFromUpcoming(previous, plan).map(c => c.code).sort()).toEqual(["B0300404", "X1000001"]);
  expect(missingFromUpcoming(null, plan)).toEqual([]);
  expect(missingFromUpcoming(previous, buildImportPlan(payload(), options))).toEqual([]);

  const kept = applyImport(previous, plan, today);
  expect(kept.records.B0300404).toEqual(planned);
  expect(kept.custom.X1000001).toEqual(custom);
  const dropped = applyImport(previous, plan, today, {}, ["B0300404", "X1000001"]);
  expect(itemsOf(dropped, plan.calendar).find(i => i.course.code === "B0300404")).toMatchObject({ term: null, status: "未修读" });
  expect(dropped.records.X1000001).toBeUndefined();
  expect(dropped.custom.X1000001).toBeUndefined();
  expect(dropped.sections["6"]).toEqual({ [NEXT]: "2" });
});

it("外校开的通识课（LG、MD、DZ 开头）能认出来；真认不出的课程号会说出来", () => {
  const raw = { ...payload(), history: [{ semester: "2024-2025-2", codes: ["LG1880040", "MD18800010"], courses: [
    { code: "LG1880040", name: "校园侵权法学(GX)", attr: "通选" }, { code: "MD18800010", name: "影视中的服饰文化", attr: "通选" },
    { code: "2024课程", name: "怪课", attr: "" }] }] };
  const plan = buildImportPlan(raw, options);
  expect(plan.unresolved.map(u => u.code)).toEqual(expect.arrayContaining(["LG1880040", "MD18800010"]));
  expect(plan.warnings).toContain("有 1 门课的课程号学旅不认识，没有导入：「怪课」。请点顶栏「反馈」告诉我们。");
});

it("真实开课库：通识选修不漏课，跨专业单独一组，各行加起来等于总学分", () => {
  const index = CourseIndex.fromJson(JSON.parse(readFileSync(new URL("../../public/static/data/offerings/courses.json", import.meta.url), "utf8")));
  const plan = JSON.parse(readFileSync(new URL("./golden/program-plan.json", import.meta.url), "utf8"));
  const base = payload();
  const past = ["B0680050", "B0680290", "B0780040", "B1080120", "B1580390", "B1881170", "LG1880040"];
  const now = ["B0580140", "B0601320", "B0600052"].map((code, i) => ({ code, name: "", seq: String(i + 1), attr: "" }));
  const raw = { ...base, program: { ...base.program, plan, courses: base.program.courses.filter(c => ![...past, ...now.map(s => s.code)].includes(c.code)) },
    grades: [], completion: [], sections: now, history: [{ semester: "2025-2026-1", codes: past }] };
  const imported = buildImportPlan(raw, { ...options, findOffered: courseFinder(index, "2024") });
  const state = applyImport(null, imported, today);
  const section = buildLibrary(computeProgress(itemsOf(state, imported.calendar), state.program), state.program).find(s => s.category === "general_education")!;
  const elective = section.groups.find(g => g.name === "选修")!;
  const cross = section.groups.find(g => g.name === "跨专业")!;
  const shown = (name: string) => { const m = elective.modules!.find(m => m.name.includes(name))!; return m.earned + m.inProgress + m.planned; };
  expect(shown("科学思维")).toBe(5);
  expect(elective.modules!.some(m => m.name === "其他")).toBe(false);
  expect(elective.modules!.reduce((s, m) => s + m.earned + m.inProgress + m.planned, 0)).toBe(12.5);
  expect(cross).toMatchObject({ counted: 4, countsTo: "选修", missing: 0 });
  expect(cross.cards.map(c => c.item.course.name).sort()).toEqual(["中国农业与农村经济", "产业经济学"].sort());
  expect(elective).toMatchObject({ required: 16, counted: 16, missing: 0 }); // 12.5 + 4 = 16.5，按要求的 16 截断
});
