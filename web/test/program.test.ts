import { expect, it, vi } from "vitest";
import { buildProgram, classifyGroup, JwxtImportError, readPlan } from "../src/domain/program";
import prerequisites from "../src/data/prerequisites.json";
import type rawPayload from "./golden/jwxt-payload.json";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const originalPlan = JSON.parse(readFileSync(new URL("./golden/program-plan.json", import.meta.url), "utf8"));
const planMissing = {
  level: "warning", code: "plan-missing",
  message: "没读到培养方案原文的学分安排，毕业要求按完成情况表算，可能少了通识选修这类不列具体课程的要求。重新拖一次书签再导入可以补上。",
};
function executionTable(): typeof rawPayload.program {
  return JSON.parse(readFileSync(new URL("./golden/jwxt-payload.json", import.meta.url), "utf8")).program;
}
const student = { enrollmentYear: 2024, major: "金融学（数字金融实验班）" };
const group = { no: "01", name: "通识教育必修", required: 2, earned: 0 };
const row = { code: "A1000000", name: "写作", group: "01", credits: "2", term: "2" };

it("从教务执行计划重建完整培养方案，所有字段与 Python 对照答案一致", () => {
  const table = executionTable();
  const expected = JSON.parse(readFileSync(new URL("./golden/program-expected.json", import.meta.url), "utf8"));
  const before = structuredClone(table);
  expect(buildProgram(table, student, prerequisites)).toEqual({ program: expected, issues: [planMissing] });
  expect(table).toEqual(before);
});

it.each([
  ["01通识教育必修", [], "general_education", "required", "通识教育必修"],
  ["02大类平台限选", ["必修"], "major_platform", "elective", "大类平台限选"],
  ["03专业任选", [], "professional_education", "elective", "专业任选"],
  ["素质选修", [], "quality_education", "elective", "素质选修"],
  ["实践教学环节", ["必修", "必修"], "practice_education", "required", "实践教学环节"],
  ["通识经法管融通必修", [], "major_platform", "interdisciplinary", "通识经法管融通必修"],
  ["08 语言能力必修", [], "other:语言能力", "required", "语言能力必修"],
  ["语言能力", [], "other:语言能力", "elective", "语言能力"],
  ["实践环节", ["必修", "选修"], "practice_education", "elective", "实践环节"],
  ["专业实践", [], "practice_education", "elective", "专业实践"],
] as const)("分组分类：%s", (name, natures, category, type, baseName) => {
  expect(classifyGroup(name, [...natures])).toEqual({ category, type, baseName });
});

it("分组与课程都没读到时返回两条阻断问题", () => {
  expect(buildProgram({ groups: [], courses: [] }, student).issues).toEqual([
    { level: "error", code: "no-groups", message: "没读到培养方案的分组（应修学分），请确认教务系统里能打开培养方案页面。" },
    { level: "error", code: "too-few-courses", message: "培养方案里只读到 0 门课，不太对，请确认教务系统里能打开培养方案页面。" },
    planMissing,
  ]);
});

it("未知大类保留教务要求，同类别同类型合并，并保留首次出现的次序", () => {
  const groups = [
    { ...group, name: "01书院限选" }, { ...group, no: "02", name: "02语言能力必修" },
    { ...group, no: "03", name: "03书院任选" }, { ...group, no: "04", name: "专业教育" },
  ];
  const { program, issues } = buildProgram({ groups, courses: [{ ...row, group: "04", nature: "必修" }] }, student);
  expect(program.categoryOrder).toEqual(["professional_education", "other:书院", "other:语言能力"]);
  expect(program.requirements.map(r => [r.name, r.type, r.credits])).toEqual([
    ["必修", "required", 2], ["书院限选", "elective", 4], ["语言能力必修", "required", 2],
  ]);
  expect(program.categoryNames["other:书院"]).toBe("书院");
  expect(issues.filter(i => i.code === "unknown-group").map(i => i.message)).toEqual(
    groups.slice(0, 3).map(g => `「${g.name}」这个分组学旅还不认识，先单独列出来，学分要求照教务的算。`));
});

it("分别汇总未匹配和重复的课程号，保留第一条有效课程", () => {
  const second = { ...row, code: "A1000001" };
  const courses = [second, row, { ...row, name: "另一条" }, second, { ...row, code: "A1000002", group: null },
    { ...row, code: "A1000003", group: "1" }];
  const { program, issues } = buildProgram({ groups: [group], courses }, student);
  expect(Object.keys(program.courses)).toEqual([second.code, row.code]);
  expect(program.courses[row.code]?.name).toBe("写作");
  expect(issues).toContainEqual({ level: "warning", code: "course-without-group", courses: ["A1000002", "A1000003"],
    message: "有 2 门课没对上培养方案的分组，先跳过了。" });
  expect(issues).toContainEqual({ level: "warning", code: "duplicate-course", courses: [row.code, second.code],
    message: "有 2 门课在培养方案里出现了两次，只保留了第一次。" });
});

it("必修课学分合计与应修不符时显示两边的数值", () => {
  const { issues } = buildProgram({ groups: [group], courses: [{ ...row, credits: "1.25" }] }, student);
  expect(issues).toContainEqual({ code: "required-credits-mismatch", level: "warning",
    message: "通识教育必修：培养方案要求 2 学分，列出的必修课一共 1.25 学分。" });
});

it("跳过空白、无效和非正学分以及无效课程号，只保留方案内先修关系", () => {
  const courses = [" ", "1e2", "0", "-3", ".5", "+2."].map((credits, i) => ({ ...row, code: "A100000" + i, credits }));
  courses.push({ ...row, code: "1000009" });
  const { program } = buildProgram({ groups: [group], courses }, student, { A1000004: "A1000005", A1000005: "A1000002" });
  expect(Object.keys(program.courses)).toEqual(["A1000004", "A1000005"]);
  expect(program.courses.A1000004?.prerequisiteCode).toBe("A1000005");
  expect(program.courses.A1000005?.prerequisiteCode).toBeNull();
});

it.each([null, {}, [null], [new Date()], [[]], Array.from({ length: 401 }, () => ({}))].map(value => ({ value })))(
  "拒绝不合格式或超长的表 %#", ({ value }) => {
    for (const raw of [{ groups: value, courses: [] }, { groups: [], courses: value }]) {
      expect(() => buildProgram(raw, student)).toThrow(JwxtImportError);
      expect(() => buildProgram(raw, student)).toThrow("教务数据格式不对，请回到教务页面重新点一次书签。");
    }
  });

it("保留教务原始的小数学分，不用应修总额反推课程学分", () => {
  const courses = [{ ...row, credits: "0.2" }, { ...row, code: "A1000001", credits: "0.25" }];
  const { program, issues } = buildProgram({ groups: [{ ...group, required: 0.5 }], courses }, student);
  expect(program.courses[row.code]?.credits).toBeCloseTo(0.2, 6);
  expect(program.courses.A1000001?.credits).toBeCloseTo(0.25, 6);
  expect(issues).toContainEqual({ level: "warning", code: "required-credits-mismatch",
    message: "通识教育必修：培养方案要求 0.5 学分，列出的必修课一共 0.45 学分。" });
});


const generalModules = [
  "读懂中国与“五史”教育", "科学思维与人文精神", "创新创业与就业实践",
  "美学素养与艺术鉴赏", "劳动教育与劳动体验", "交叉融通与全面发展",
].map(name => ({ name, min: 2 }));

it("原文读出五类学分和通识选修六个板块", () => {
  expect(readPlan(originalPlan)).toEqual({
    total: 160,
    parts: [
      { category: "general_education", name: "通识教育", required: 32, elective: 16 },
      { category: "major_platform", name: "大类平台", required: 30, elective: 16 },
      { category: "professional_education", name: "专业方向", required: 18, elective: 20 },
      { category: "quality_education", name: "素质教育", required: 6, elective: 6 },
      { category: "practice_education", name: "实践教学", required: 16, elective: null },
    ],
    modules: generalModules.map(module => ({ category: "general_education", module })),
    courses: [{ category: "quality_education", name: "课外素质教育", credits: 6 }],
  });
});

it("原文里没有课程号、只写名称和学分的选修课变成一门方案课，放在课程库待安排", () => {
  const { program } = buildProgram({ ...executionTable(), plan: originalPlan }, student, prerequisites);
  expect(program.courses["P-课外素质教育"]).toEqual({
    code: "P-课外素质教育", name: "课外素质教育", category: "quality_education", nature: "选修", credits: 6,
    offeredTerm: null, subcategory: null, prerequisiteCode: null, creditCountTo: null, inProgram: true,
  });
  // 必修部分没有课程号的行、通识选修的「≥2」板块都不算课
  const schedule = [["必修", "某个说明", "2"], ["通识教育必修学分合计"], ["选 修", "板块一", "≥2"], ["通识教育选修学分合计"]];
  expect(readPlan({ ...originalPlan, schedule })?.courses).toEqual([]);
});

it("原文格式无效或没有类别学分时回退", () => {
  const badTables = ["", [{}], Array.from({ length: 401 }, () => []), [[123]], [["长".repeat(201)]]];
  expect(readPlan(null)).toBeNull();
  expect(readPlan({ summary: [["总学分合计", "160"]], schedule: [] })).toBeNull();
  for (const table of badTables) {
    expect(readPlan({ ...originalPlan, summary: table })).toBeNull();
    expect(readPlan({ ...originalPlan, schedule: table })).toBeNull();
  }
});

it("空列不改变解析，板块以学分合计行分段并保留同名第一条", () => {
  const addBlanks = (rows: string[][]) => rows.map(row => row.flatMap(cell => ["", cell]));
  expect(readPlan({ summary: addBlanks(originalPlan.summary), schedule: addBlanks(originalPlan.schedule) }))
    .toEqual(readPlan(originalPlan));
  const schedule = [
    ["选 修", "不归入选修", "≥1"], ["通识教育必修学分合计"],
    ["板块一", "≥ 2"], ["选 修", "板块一", "≥3"], ["通识教育选修学分合计"],
    ["板块二", "≥1.5"], ["专业方向选修学分合计"],
  ];
  expect(readPlan({ ...originalPlan, schedule })?.modules).toEqual([
    { category: "general_education", module: { name: "板块一", min: 2 } },
    { category: "professional_education", module: { name: "板块二", min: 1.5 } },
  ]);
});

it("按原文补齐选修要求并提示执行表应修学分差异", () => {
  const table = executionTable();
  const omitted = ["02", "05", "09"];
  const groups = table.groups.filter(g => !omitted.includes(g.no))
    .map(g => g.no === "04" ? { ...g, required: 17 } : g);
  const courses = table.courses.filter(c => !omitted.includes(c.group));
  const { program, issues } = buildProgram({ groups, courses, plan: originalPlan }, student, prerequisites);
  const elective = (category: string) => program.requirements.find(r => r.category === category && r.type === "elective");
  expect(elective("general_education")).toEqual({
    category: "general_education", type: "elective", name: "选修", credits: 16, modules: generalModules,
  });
  expect(elective("quality_education")).toEqual({
    category: "quality_education", type: "elective", name: "选修", credits: 6,
  });
  expect(elective("major_platform")?.credits).toBe(16);
  expect(program.totalCredits).toBe(160);
  expect(program.requirements.reduce((sum, r) => sum + r.credits, 0)).toBe(160);
  expect(issues.filter(i => i.code === "plan-credits-mismatch")).toEqual([{
    level: "warning", code: "plan-credits-mismatch",
    message: "大类平台选修：完成情况表写应修 17 学分，培养方案原文是 16 学分，按原文算。",
  }]);
  expect(issues.map(i => i.code)).not.toContain("plan-total-mismatch");
});

it("经法管融通保留执行表学分，从同一原文选修额度扣除", () => {
  const table = executionTable();
  const groups = table.groups.map(g => g.no === "05" ? { ...g, required: 4 } : g);
  const { program } = buildProgram({ ...table, groups, plan: originalPlan }, student);
  expect(program.requirements.filter(r => r.category === "major_platform").map(r => [r.type, r.credits]))
    .toEqual([["required", 30], ["elective", 12], ["interdisciplinary", 4]]);
});

it("执行表把经法管融通单列时，大类平台选修和经法管融通加起来再和原文比", () => {
  const table = executionTable();
  const groups = table.groups.map(g => g.no === "04" ? { ...g, required: 12 } : g.no === "05" ? { ...g, required: 4 } : g);
  const { issues } = buildProgram({ ...table, groups, plan: originalPlan }, student);
  expect(issues.filter(i => i.code === "plan-credits-mismatch" && i.message.startsWith("大类平台"))).toEqual([]);
});

it("保留执行表独有的要求和分组警告，并检查原文独有类别与总学分", () => {
  const plan = { summary: [["通识教育", "3", "必修", "3"], ["校本课程", "1", "选修", "1"], ["总学分合计", "4"]], schedule: [] };
  const groups = [group, { ...group, no: "02", name: "书院选修" }];
  const { program, issues } = buildProgram({ groups, courses: [row], plan }, student);
  expect(program.categoryOrder).toEqual(["general_education", "other:书院", "other:校本课程"]);
  expect(program.categoryNames["other:校本课程"]).toBe("校本课程");
  expect(program.requirements.map(r => [r.name, r.credits])).toEqual([["必修", 3], ["书院选修", 2], ["选修", 1]]);
  expect(issues.map(i => i.code)).toContain("unknown-group");
  expect(issues).toContainEqual({ level: "warning", code: "required-credits-mismatch",
    message: "通识教育必修：培养方案要求 3 学分，列出的必修课一共 2 学分。" });
  expect(issues).toContainEqual({ level: "warning", code: "plan-total-mismatch",
    message: "培养方案原文总学分 4，各类要求加起来是 6。" });
});
