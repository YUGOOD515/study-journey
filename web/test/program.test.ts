import { expect, it, vi } from "vitest";
import { buildProgram, classifyGroup, JwxtImportError } from "../src/domain/program";
import prerequisites from "../src/data/prerequisites.json";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const student = { enrollmentYear: 2024, major: "金融学（数字金融实验班）" };
const group = { no: "01", name: "通识教育必修", required: 2, earned: 0 };
const row = { code: "A1000000", name: "写作", group: "01", credits: "2", term: "2" };

it("从教务执行计划重建完整培养方案，所有字段与 Python 对照答案一致", () => {
  const raw = JSON.parse(readFileSync(new URL("./golden/jwxt-payload.json", import.meta.url), "utf8"));
  const expected = JSON.parse(readFileSync(new URL("./golden/program-expected.json", import.meta.url), "utf8"));
  const before = structuredClone(raw.program);
  expect(buildProgram(raw.program, student, prerequisites)).toEqual({ program: expected, issues: [] });
  expect(raw.program).toEqual(before);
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
