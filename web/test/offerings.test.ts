import { describe, expect, it } from "vitest";
import {
  CourseIndex, Meeting, OfferedCourse, OfferingStore, Section, Semester, compress, courseFinder, courseFromOffering, memoryLoader, semesterLabel,
} from "../src/domain/offerings";
import { moduleVersion } from "../src/domain/calendar";
import { semesterFor } from "../src/domain/timetable";

describe("学期和上课时间", () => {
  it("用起始年标秋季、结束年标春季", () => {
    expect(semesterLabel("2026-2027-1")).toBe("2026 秋");
    expect(semesterLabel("2026-2027-2")).toBe("2027 春");
  });

  it("压缩节次前先排序、去重", () => {
    expect(compress([7, 2, 1, 3, 5, 8, 2])).toBe("1–3, 5, 7–8");
  });

  it("保留空和单节的写法", () => {
    expect(compress([])).toBe("");
    expect(compress(new Set([11]))).toBe("11");
  });

  it("从教学班解析合并后的周次、周日课程和地点", () => {
    const weeks = Array.from({ length: 8 }, (_, i) => i + 9);
    const section = Section.fromJson({
      code: "X", seq: "1", meetings: [
        { day: 2, weeks, periods: [1, 2] },
        { day: 1, weeks: [15], periods: [1, 2] },
        { day: 7, weeks: weeks.map(w => w - 4), periods: [10, 11] },
        { day: 5, weeks: [5, 7, 9], periods: [8, 9], location: "文泰102" },
      ],
    });
    expect(section.meetings).toEqual([
      new Meeting(weeks, 2, [1, 2]), new Meeting([15], 1, [1, 2]),
      new Meeting([5, 6, 7, 8, 9, 10, 11, 12], 7, [10, 11]), new Meeting([5, 7, 9], 5, [8, 9], "文泰102"),
    ]);
    expect(section.meetings[0]?.label).toBe("9–16 周，周二 第 1–2 节");
    expect(section.meetings[2]?.short).toBe("周日 10–11");
  });

  it("单双周至少要有三个等差周次", () => {
    const odd = new Meeting([1, 3, 5, 7], 3, [3, 4, 5]);
    expect(odd.label).toBe("1–7 周（单周），周三 第 3–5 节");
    expect(new Meeting([4, 6, 8], 1, [1]).weeksLabel).toBe("4–8 周（双周）");
    expect(new Meeting([1, 3], 1, [1]).weeksLabel).toBe("1, 3 周");
  });

  it("教师、平台和待定依次作为教学班标签", () => {
    const section = Section.fromJson({
      code: "X", seq: "补1", teachers: ["甲", "乙"], platform: "超星", source: "adddrop",
      closed: true, gender: "女", group: "网球", note: "新增", campus: "首义", attribute: "选修", remark: "补选",
      meetings: [{ weeks: [1], day: 2, periods: [3, 4] }],
    });
    expect(section.optionLabel).toBe("补1 · 甲、乙 · 周二 3–4");
    expect(section).toMatchObject({
      source: "adddrop", closed: true, gender: "女", group: "网球", note: "新增", campus: "首义", attribute: "选修", remark: "补选",
    });
    expect(Section.fromJson({ code: "X", seq: "2", platform: "超星" }).optionLabel).toBe("2 · 超星 · 线上 / 时间待定");
    expect(new Section("X", "3").teacherLabel).toBe("教师待定");
  });
});

const fall = "2025-2026-1";
const spring = "2025-2026-2";
function semesterData(id: string, code: string) {
  return {
    schema_version: 1, semester: id, generated: "生成日期",
    courses: { [code]: { modules: { default: "科学思维", "2024": "经法管融通" } }, EMPTY: {} },
    sections: [{ code, seq: "2" }, { code, seq: "1" }],
  };
}
function manifest(...entries: [string, string, string][]) {
  return JSON.stringify({ semesters: entries.map(([semester, version, updated]) =>
    ({ semester, version, updated, file: semester + ".json" })) });
}
function sources(localDate = "2026-01-02") {
  const local = { "manifest.json": manifest([fall, "new", localDate]), [fall + ".json"]: JSON.stringify(semesterData(fall, "LOCAL")) };
  const bundled = {
    "manifest.json": manifest([spring, "b", "2026-01-01"], [fall, "old", "2026-01-01"]),
    [fall + ".json"]: JSON.stringify(semesterData(fall, "BUNDLED")), [spring + ".json"]: JSON.stringify(semesterData(spring, "B1")),
  };
  return { local, store: new OfferingStore([memoryLoader(local), memoryLoader(bundled)]) };
}

describe("开课数据和来源选择", () => {
  it("版本不兼容时给出实际版本", () => {
    expect(() => Semester.fromJson({ schema_version: 2 })).toThrow("开课数据格式版本不支持：2");
    expect(() => Semester.fromJson({})).toThrow("开课数据格式版本不支持：None");
  });

  it("按开班判定是否开课，保留课序号的原始顺序", () => {
    const sem = Semester.fromJson(semesterData(fall, "X"));
    expect([sem.label, sem.updated, sem.offers("X"), sem.offers("EMPTY")]).toEqual(["2025 秋", "生成日期", true, false]);
    expect(sem.sections.get("X")?.map(s => s.seq)).toEqual(["2", "1"]);
    const course = sem.courses.get("X")!;
    expect([course.name, course.credits, course.module("2024"), course.module("2022")]).toEqual(["X", 0, "经法管融通", "科学思维"]);
  });

  it("按模块优先归类，自选课保留完整字段", () => {
    const course = Semester.fromJson(semesterData(fall, "X")).courses.get("X")!;
    expect(courseFromOffering(course, "2024")).toEqual({
      code: "X", name: "X", credits: 0, category: "major_platform", nature: "经法管融通", subcategory: "经法管融通",
      offeredTerm: null, prerequisiteCode: null, creditCountTo: null, inProgram: false,
    });
    expect(courseFromOffering(course, "2022").nature).toBe("选修");
    expect(courseFromOffering(new OfferedCourse("Y", "其他专业"), "2024").nature).toBe("跨专业");
  });

  it("取最新来源，同日优先排在前面的来源", () => {
    expect(sources().store.get(fall)?.offers("LOCAL")).toBe(true);
    expect(sources("2026-01-01").store.get(fall)?.offers("LOCAL")).toBe(true);
    expect(sources("2025-12-31").store.get(fall)?.offers("BUNDLED")).toBe(true);
  });

  it("按学期列出清单，只用已发布的同季学期作参考", () => {
    const { store } = sources();
    expect(store.semesters().map(s => s.semester)).toEqual([fall, spring]);
    expect(store.referenceId("2026-2027-1")).toBe(fall);
    expect(store.referenceId("2027-2028-2")).toBe(spring);
    expect(store.referenceId("2024-2025-1")).toBeNull();
    expect(store.get("2030-2031-1")).toBeNull();
  });

  it("缓存清单和已读学期，重置后重新读取", () => {
    const { store, local } = sources();
    const first = store.get(fall);
    local["manifest.json"] = manifest([fall, "next", "2026-02-01"]);
    local[fall + ".json"] = JSON.stringify(semesterData(fall, "NEW"));
    expect(store.get(fall)).toBe(first);
    store.reset();
    expect(store.get(fall)).toMatchObject({ version: "next", updated: "2026-02-01" });
    expect(store.get(fall)?.offers("NEW")).toBe(true);
  });

  it("只有清单时可选参考学期，缺失的正文可稍后载入", () => {
    const files: Record<string, string> = { "manifest.json": manifest([fall, "v", ""]) };
    const store = new OfferingStore([memoryLoader({}), memoryLoader(files)]);
    expect(store.referenceId("2027-2028-1")).toBe(fall);
    expect(store.referenceFor("2027-2028-1")).toBeNull();
    files[fall + ".json"] = JSON.stringify(semesterData(fall, "X"));
    expect(store.referenceFor("2027-2028-1")?.id).toBe(fall);
  });

  it("参考往年时平移行政班年级，本学期和无数据时沿用原班名", () => {
    const { store } = sources();
    expect(semesterFor(store, fall, "数金2401班")).toEqual([store.get(fall), false, "数金2401班"]);
    expect(semesterFor(store, "2026-2027-1", "数金2401班")).toEqual([store.get(fall), true, "数金2301班"]);
    expect(semesterFor(store, "2024-2025-1", "数金2401班")).toEqual([null, false, "数金2401班"]);
  });
});

it("课程索引用课程号查课程，按方案版本转换并跳过零学分", () => {
  const index = CourseIndex.fromJson({ schema_version: 1, courses: {
    B0900190: { name: "操作系统", credits: 3, attribute: "必修",
      modules: { "2024": "大类平台（经法管融通）", default: "专业基础" } },
    B0000000: { name: "零学分课", credits: 0 },
  } });
  expect(index.size).toBe(2);
  expect(index.get("B0900190")).toBeInstanceOf(OfferedCourse);
  expect(index.get("B0900190")).toMatchObject({ credits: 3, hours: 0, department: null, attribute: "必修" });
  expect(index.get("MISSING")).toBeNull();
  const find = courseFinder(index, "2024");
  expect(find("B0900190")).toEqual(courseFromOffering(index.get("B0900190")!, "2024"));
  expect(find("B0900190")).toMatchObject({ credits: 3, nature: "经法管融通", category: "major_platform", inProgram: false });
  expect(find("MISSING")).toBeNull();
  expect(find("B0000000")).toBeNull();
  expect(() => CourseIndex.fromJson({ schema_version: 2 })).toThrow("开课数据格式版本不支持：2");
});

it("学分后来改过的课按修读的学期取；不给学期或那个学期没变过时用最新的", () => {
  const find = courseFinder(CourseIndex.fromJson({ schema_version: 1, courses: {
    B1580420: { name: "攀岩", credits: 1, category: "通识教育课程", past_credits: { "2024-2025-1": 2 } },
  } }), "2024");
  expect(find("B1580420", "2024-2025-1")?.credits).toBe(2);
  expect(find("B1580420", "2025-2026-1")?.credits).toBe(1);
  expect(find("B1580420")?.credits).toBe(1);
});

it("以前在通识目录、现在只当专业课开的课算跨专业；只在旧目录里出现过的通选课仍是通识", () => {
  const modules = [["default", "家国情怀"]] as const;
  expect(courseFromOffering(new OfferedCourse("A", "专业课", 2, 0, null, null, "选修", modules), "2024"))
    .toMatchObject({ nature: "跨专业", subcategory: null });
  expect(courseFromOffering(new OfferedCourse("B", "旧通选", 2, 0, null, null, null, modules), "2024"))
    .toMatchObject({ nature: "选修", subcategory: "家国情怀" });
  expect(courseFromOffering(new OfferedCourse("C", "旧名板块", 2, 0, null, "通识教育课程", "通选", [["default", "读懂中国与“四史”教育"]]), "2024").subcategory)
    .toBe("读懂中国与“五史”教育");
});

it("2026 级看 2026 版板块；以前的目录没有这一列时按 2024 版看", () => {
  const both = new OfferedCourse("A", "新目录", 2, 0, null, "通识教育课程", "通选", [["2024", "交叉融通与全面发展"], ["2026", "劳动教育与劳动体验"]]);
  const old = new OfferedCourse("B", "旧目录", 2, 0, null, "通识教育课程", "通选", [["2024", "科学思维与人文精神"]]);
  expect(both.module(moduleVersion(2026))).toBe("劳动教育与劳动体验");
  expect(both.module(moduleVersion(2025))).toBe("交叉融通与全面发展");
  expect(old.module(moduleVersion(2026))).toBe("科学思维与人文精神");
});
