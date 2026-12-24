import { expect, it, vi } from "vitest";
import { buildChoices, choiceGroups, CROSS_MODULE, filterChoices, filterPlaced, groupForCategory, modulesOf, OTHER_GROUP, REQUIRED_GROUP } from "../src/domain/choose";
import { Semester } from "../src/domain/offerings";
import { itemsOf, moveCourse, placeCourse, restoreSnapshot, snapshotCourse } from "../src/domain/plan";
import { computeProgress } from "../src/domain/progress";
import type { PlanState } from "../src/domain/types";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const state: PlanState = JSON.parse(readFileSync(new URL("./golden/plan-state.json", import.meta.url), "utf8"));
const cal = { enrollmentYear: 2024, currentTerm: 5 };
const course = (name: string, category: string | null, module?: string) =>
  ({ name, credits: 2, category, ...(module && { modules: { default: module } }) });
const semester = Semester.fromJson({
  schema_version: 1, semester: "2026-2027-1",
  courses: {
    G1000001: course("电影赏析", "通识教育课程", "美学素养与艺术鉴赏"),
    G1000002: course("茶艺", "通识教育课程", "劳动教育与劳动体验"),
    G1000003: course("园艺", "通识教育课程", "劳动教育与体育素养"),
    J1000001: course("国际商务", "通识教育课程", "大类平台（经法管融通）"),
    Z1000001: course("民法总论", "专业课程"),
    N1000001: course("没有教学班的课", "通识教育课程", "美学素养与艺术鉴赏"),
  },
  sections: ["G1000001", "G1000002", "G1000003", "J1000001", "Z1000001"].map((code, i) =>
    ({ code, seq: "1", teachers: [`老师${i}`], meetings: [{ weeks: [1, 2], day: 1, periods: [6, 7] }] })),
});

function look(s: PlanState) {
  const items = itemsOf(s, cal);
  const groups = choiceGroups(computeProgress(items, s.program), items);
  return { items, groups, choices: buildChoices(groups, items, semester, "2024") };
}
const names = (list: { course: { name: string } }[]) => list.map(c => c.course.name);
const pickOf = (s: PlanState, code: string) => look(s).choices.find(c => c.course.code === code)!;

it("必修单独一组，按没排的门数算；其余每项学分要求一组", () => {
  const required = Object.values(state.program.courses).find(c => c.nature === "必修" && c.category === "professional_education")!;
  const { groups } = look(moveCourse(state, cal, required.code, null));
  expect(groups.map(g => g.name)).toEqual(["必修", "通识选修", "大类选修", "经法管融通", "专业选修", "素质选修"]);
  expect(groups[0]!.missing).toBe(groups[0]!.pending.length);
  expect(groups[0]!.pending.map(i => i.course.code)).toContain(required.code);
});

it("别的专业的课不混进通识选修，点「跨专业」或搜索才列出来；没有教学班的课不列", () => {
  const { groups, choices } = look(state);
  const ge = groups.find(g => g.name === "通识选修")!;
  const all = names(filterChoices(choices, ge.id, "", ""));
  expect(all).toEqual(expect.arrayContaining(["电影赏析", "茶艺", "园艺"]));
  expect(all).not.toContain("民法总论");
  expect(all).not.toContain("没有教学班的课");
  expect(names(filterChoices(choices, ge.id, CROSS_MODULE, ""))).toEqual(["民法总论"]);
  expect(names(filterChoices(choices, ge.id, "劳动教育", "")).sort()).toEqual(["园艺", "茶艺"].sort());
  expect(modulesOf(choices, ge).at(-1)).toBe(CROSS_MODULE);
});

it("培养方案里没有对应学分要求的课，没排学期时单独列一组，不会凭空消失", () => {
  const [base] = Object.values(state.program.courses);
  const odd = { ...base!, code: "Q1000001", name: "海外研修", category: "practice_education" as const, nature: "选修" as const, inProgram: false };
  const requirements = state.program.requirements.filter(r => !(r.category === "practice_education" && r.type === "elective"));
  const before = { ...state, program: { ...state.program, requirements } };
  expect(look(before).groups.some(g => g.id === OTHER_GROUP)).toBe(false);
  const { groups, choices } = look({ ...before, custom: { ...state.custom, [odd.code]: odd } });
  expect(groups.at(-1)).toMatchObject({ id: OTHER_GROUP, name: "其他" });
  expect(names(filterChoices(choices, OTHER_GROUP, "", ""))).toEqual(["海外研修"]);
});

it("搜索不分组，能搜老师和课程号，本组的排在前面", () => {
  const { groups, choices } = look(state);
  const ge = groups.find(g => g.name === "通识选修")!.id;
  expect(names(filterChoices(choices, "professional_education|elective", "", "老师0"))).toEqual(["电影赏析"]);
  expect(names(filterChoices(choices, ge, "", "z1000001"))).toEqual(["民法总论"]);
  const found = filterChoices(choices, "major_platform|interdisciplinary", "", "老师");
  expect(found[0]!.course.name).toBe("国际商务");
  expect(found).toHaveLength(5);
});

it("经法管课从哪一组挑，学分就归哪一组；撤销后归属和课都回到原样", () => {
  const { course: business, groups } = pickOf(state, "J1000001");
  expect(groups).toEqual(["major_platform|interdisciplinary", "major_platform|elective"]);
  const before = snapshotCourse(state, business.code);
  const placed = placeCourse(state, cal, business, 6, true);
  expect(itemsOf(placed, cal).find(i => i.course.code === business.code)).toMatchObject({ term: 6, course: { creditCountTo: "经法管融通" } });
  expect(look(placed).choices.some(c => c.course.code === business.code)).toBe(false);
  expect(placeCourse(placed, cal, business, 6, true)).toEqual(placed); // 重复执行结果不变
  const undone = restoreSnapshot(placed, business.code, before);
  expect(undone).toEqual({ ...state, interdisciplinary: [] });
  expect(placeCourse(state, cal, business, null)).toBe(state);
});

it("点学分概览：先翻到学分不够的选修，选修够了但必修没排就翻到必修", () => {
  const { groups } = look(state);
  const required = Object.values(state.program.courses).find(c => c.nature === "必修" && c.category === "professional_education")!;
  const full = look(moveCourse(state, cal, required.code, null)).groups.map(g => ({ ...g, missing: g.id === REQUIRED_GROUP ? g.missing : 0 }));
  expect(groupForCategory(full, "professional_education")).toBe(REQUIRED_GROUP);
  const short = groups.map(g => ({ ...g, missing: g.type === "interdisciplinary" ? 3 : 0 }));
  expect(groupForCategory(short, "major_platform")).toBe("major_platform|interdisciplinary");
});

it("已经排好的课也列在自己那一组，按学期排；搜索时不分组", () => {
  const { groups, items } = look(state);
  const required = groups[0]!, quality = groups.find(g => g.name === "素质选修")!;
  expect(required.missing).toBe(0);
  expect(required.placed.length).toBeGreaterThan(40);
  expect(required.placed.map(i => i.term)).toEqual(required.placed.map(i => i.term!).sort((a, b) => a - b));
  expect(quality.missing).toBe(0);
  expect(filterPlaced(groups, quality, "", "")).toHaveLength(1);
  expect(groups.reduce((n, g) => n + g.placed.length, 0)).toBe(items.filter(i => i.term !== null).length);
  const some = required.placed[0]!;
  expect(filterPlaced(groups, quality, "", some.course.code.toLowerCase())).toEqual([some]);
});

it("必修没通过、还没排重修时不算够，排到以后学期重修就够了", () => {
  const code = look(state).groups[0]!.placed.find(i => i.status === "已修读")!.course.code;
  const failed: PlanState = { ...state, records: { ...state.records, [code]: { ...state.records[code]!, status: "未通过", score: 40 } } };
  const { groups } = look(failed), [required] = groups;
  expect(required!.missing).toBe(1);
  expect(required!.placed[0]!.course.code).toBe(code);
  expect(look(placeCourse(failed, cal, required!.placed[0]!.course, 6)).groups[0]!.missing).toBe(0);
});
