// 学校发布的开课数据。个人规划和教学班选择由调用方管理。
import type { CategoryCode, Course, Nature } from "./types";

export const SCHEMA_VERSION = 1;
export const DAY_NAMES = "一二三四五六日";

export function semesterLabel(semester: string): string {
  const parts = semester.split("-");
  if (parts.length !== 3) throw new Error(`学期编号格式错误：${semester}`);
  const [start, end, half] = parts;
  return half === "1" ? `${start} 秋` : `${end} 春`;
}

/** 把连续的周次或节次合并，如「1–3, 5, 7–8」。 */
export function compress(numbers: Iterable<number>): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!;
    let end = start;
    while (sorted[i + 1] === end + 1) end = sorted[++i]!;
    parts.push(start === end ? String(start) : `${start}–${end}`);
  }
  return parts.join(", ");
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("开课数据应为对象");
  }
  return value as Record<string, unknown>;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TypeError("开课数据应为数组");
  return value;
}

function str(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("开课数据应为字符串");
  return value;
}

function nullable(value: unknown): string | null {
  return value == null ? null : str(value);
}

function num(value: unknown): number {
  if (typeof value !== "number") throw new TypeError("开课数据应为数字");
  return value;
}

export class Meeting {
  constructor(
    readonly weeks: readonly number[],
    readonly day: number,
    readonly periods: readonly number[],
    readonly location: string | null = null,
  ) {}

  get weeksLabel(): string {
    const first = this.weeks[0]!;
    if (this.weeks.length > 2 && this.weeks.every((w, i, ws) => i === 0 || w === ws[i - 1]! + 2)) {
      return `${first}–${this.weeks.at(-1)} 周（${first % 2 ? "单" : "双"}周）`;
    }
    return `${compress(this.weeks)} 周`;
  }

  get label(): string {
    return `${this.weeksLabel}，周${DAY_NAMES[this.day - 1]} 第 ${compress(this.periods)} 节`;
  }

  get short(): string {
    return `周${DAY_NAMES[this.day - 1]} ${compress(this.periods)}`;
  }
}

export class Section {
  constructor(
    readonly code: string,
    readonly seq: string,
    readonly teachers: readonly string[] = [],
    readonly classes: readonly string[] = [],
    readonly campus: string | null = null,
    readonly attribute: string | null = null,
    readonly meetings: readonly Meeting[] = [],
    readonly source: string = "main",
    readonly group: string | null = null,
    readonly note: string | null = null,
    readonly gender: string | null = null,
    readonly closed: boolean = false,
    readonly platform: string | null = null,
    readonly remark: string | null = null,
  ) {}

  get teacherLabel(): string {
    return this.teachers.join("、") || this.platform || "教师待定";
  }

  get optionLabel(): string {
    const times = this.meetings.map(m => m.short).join("、") || "线上 / 时间待定";
    return `${this.seq} · ${this.teacherLabel} · ${times}`;
  }

  static fromJson(raw: unknown): Section {
    const s = record(raw);
    const meetings = array(s.meetings ?? []).map(value => {
      const m = record(value);
      return new Meeting(array(m.weeks).map(num), num(m.day), array(m.periods).map(num), nullable(m.location));
    });
    if (s.closed !== undefined && typeof s.closed !== "boolean") throw new TypeError("closed 应为布尔值");
    return new Section(
      str(s.code), str(s.seq), array(s.teachers ?? []).map(str), array(s.classes ?? []).map(str),
      nullable(s.campus), nullable(s.attribute), meetings, str(s.source ?? "main"), nullable(s.group),
      nullable(s.note), nullable(s.gender), s.closed, nullable(s.platform), nullable(s.remark),
    );
  }
}

export class OfferedCourse {
  constructor(
    readonly code: string,
    readonly name: string,
    readonly credits: number = 0,
    readonly hours: number = 0,
    readonly department: string | null = null,
    readonly category: string | null = null,
    readonly attribute: string | null = null,
    readonly modules: readonly (readonly [string, string])[] = [],
    /** 学分和现在不一样的那些学期：{ '2024-2025-1': 2 }（只有课程索引里有） */
    readonly pastCredits: Readonly<Record<string, number>> = {},
  ) {}

  module(version: string): string | null {
    const modules = new Map(this.modules);
    // 2026-2027-2 起的目录才有 2026 版这一列，之前的学期按 2024 版看
    const name = modules.get(version) || (version === "2026" && modules.get("2024")) || (modules.get("default") ?? null);
    // 「四史」「五史」是同一个板块的两种叫法，统一成「五史」
    return name && name.replace("“四史”", "“五史”");
  }

  creditsIn(semester?: string): number {
    return (semester !== undefined && this.pastCredits[semester]) || this.credits;
  }
}

function readCourses(raw: unknown): ReadonlyMap<string, OfferedCourse> {
  const courses = new Map<string, OfferedCourse>();
  for (const [code, value] of Object.entries(record(raw))) {
    const c = record(value);
    const modules = record(c.modules ?? {});
    courses.set(code, new OfferedCourse(
      code, str(c.name ?? code), num(c.credits ?? 0), num(c.hours ?? 0), nullable(c.department),
      nullable(c.category), nullable(c.attribute), Object.keys(modules).sort().map(k => [k, str(modules[k])]),
      Object.fromEntries(Object.entries(record(c.past_credits ?? {})).map(([k, v]) => [k, num(v)])),
    ));
  }
  return courses;
}

function offeringsData(raw: unknown): Record<string, unknown> {
  const data = record(raw);
  if (data.schema_version !== SCHEMA_VERSION) {
    throw new Error(`开课数据格式版本不支持：${data.schema_version ?? "None"}`);
  }
  return data;
}

export class CourseIndex {
  private constructor(private readonly courses: ReadonlyMap<string, OfferedCourse>) {}

  static fromJson(raw: unknown): CourseIndex {
    return new CourseIndex(readCourses(offeringsData(raw).courses));
  }

  get(code: string): OfferedCourse | null { return this.courses.get(code) ?? null; }

  get size(): number { return this.courses.size; }

  private names?: Map<string, OfferedCourse[]>;

  /** 按课程名找（忽略空格、全半角括号差别）；AI 补录时同学给的内容常常没有课程号。 */
  byName(name: string): OfferedCourse[] {
    if (!this.names) {
      this.names = new Map();
      for (const course of this.courses.values()) {
        const key = courseNameKey(course.name);
        this.names.set(key, [...(this.names.get(key) ?? []), course]);
      }
    }
    return this.names.get(courseNameKey(name)) ?? [];
  }
}

const NUMERALS: Record<string, string> = { I: "1", II: "2", III: "3", IV: "4", 一: "1", 二: "2", 三: "3", 四: "4" };

/** 课程名比较用：去空白、括号和连接符，结尾的「一 / Ⅰ / (1)」统一成数字，英文字母小写。
 *  「微积分（一）」「微积分Ⅰ」「微积分 1」都算同一个名字。 */
export function courseNameKey(name: string): string {
  return name.normalize("NFKC").replace(/[\s()[\]（）【】·•\-—–_]/g, "")
    .replace(/(III|II|IV|I|一|二|三|四)$/, (m) => NUMERALS[m]!).toLowerCase();
}

export class Semester {
  constructor(
    readonly id: string,
    readonly version: string,
    readonly updated: string,
    readonly courses: ReadonlyMap<string, OfferedCourse>,
    readonly sections: ReadonlyMap<string, readonly Section[]>,
  ) {}

  get label(): string { return semesterLabel(this.id); }

  offers(code: string): boolean { return this.sections.has(code); }

  static fromJson(raw: unknown, version = "", updated = ""): Semester {
    const data = offeringsData(raw);
    const courses = readCourses(data.courses);
    const sections = new Map<string, Section[]>();
    for (const value of array(data.sections)) {
      const section = Section.fromJson(value);
      const group = sections.get(section.code);
      if (group) group.push(section);
      else sections.set(section.code, [section]);
    }
    return new Semester(str(data.semester), version, updated || str(data.generated ?? ""), courses, sections);
  }
}

export type Loader = (name: string) => string | null;

export function memoryLoader(files: Record<string, string>): Loader {
  return name => Object.hasOwn(files, name) ? files[name]! : null;
}

type Entry = [Record<string, unknown>, Loader];

/** 多个来源有同一学期时取更新日期最新的，日期相同时优先使用前面的来源。 */
export class OfferingStore {
  private manifests: Map<string, Entry> | null = null;
  private readonly cache = new Map<string, Semester>();

  constructor(readonly loaders: Loader[]) {}

  entries(): Map<string, Entry> {
    if (this.manifests) return this.manifests;
    const found = new Map<string, Entry>();
    for (const loader of this.loaders) {
      const text = loader("manifest.json");
      if (!text) continue;
      for (const value of array(record(JSON.parse(text)).semesters ?? [])) {
        const entry = record(value);
        const id = str(entry.semester);
        const old = found.get(id);
        if (!old || str(entry.updated ?? "") > str(old[0].updated ?? "")) found.set(id, [entry, loader]);
      }
    }
    this.manifests = new Map([...found.keys()].sort().map(id => [id, found.get(id)!]));
    return this.manifests;
  }

  reset(): void {
    this.manifests = null;
    this.cache.clear();
  }

  semesters(): Record<string, unknown>[] {
    return [...this.entries().values()].map(([entry]) => entry);
  }

  get(semester: string): Semester | null {
    const cached = this.cache.get(semester);
    if (cached) return cached;
    const found = this.entries().get(semester);
    if (!found) return null;
    const [entry, loader] = found;
    const text = loader(str(entry.file));
    if (!text) return null;
    const data = Semester.fromJson(JSON.parse(text), str(entry.version ?? ""), str(entry.updated ?? ""));
    this.cache.set(semester, data);
    return data;
  }

  referenceId(semester: string): string | null {
    const entries = this.entries();
    if (entries.has(semester)) return semester;
    const suffix = "-" + semester.slice(-1);
    let earlier: string | null = null;
    for (const id of entries.keys()) {
      if (id >= semester) break;
      if (id.endsWith(suffix)) earlier = id;
    }
    return earlier;
  }

  referenceFor(semester: string): Semester | null {
    const id = this.referenceId(semester);
    return id ? this.get(id) : null;
  }
}

/** 按培养方案版本，把开课表里的课程归入相应的自选课类别。 */
export function courseFromOffering(offered: OfferedCourse, moduleVersion: string, semesterId?: string): Course {
  // 以前在通识目录里、现在只作为某个专业的专业课开（分类是空的，属性是选修 / 必修）：旧的所属模块不算数
  const majorOnly = offered.category === null && offered.attribute !== null && offered.attribute !== "通选";
  const listed = offered.module(moduleVersion);
  const module = majorOnly && !listed?.includes("经法管融通") ? null : listed;
  let category: CategoryCode = "general_education";
  let nature: Nature = "选修";
  if (module?.includes("经法管融通")) {
    category = "major_platform";
    nature = "经法管融通";
  } else if (offered.category === "素质教育课程") {
    category = "quality_education";
  } else if (offered.category !== "通识教育课程" && !(module && offered.category === null)) {
    nature = "跨专业";
  }
  return {
    code: offered.code, name: offered.name, category, nature, credits: offered.creditsIn(semesterId) || 0,
    offeredTerm: null, subcategory: module, prerequisiteCode: null, creditCountTo: null, inProgram: false,
  };
}

/** 按课程号查课；给了学期（'2024-2025-1'）就用那个学期的学分，少数课的学分后来改过。 */
export function courseFinder(index: CourseIndex, moduleVersion: string): (code: string, semesterId?: string) => Course | null {
  return (code, semesterId) => {
    const offered = index.get(code);
    return offered && offered.credits > 0 ? courseFromOffering(offered, moduleVersion, semesterId) : null;
  };
}

/** 按课程名在开课库里找，只有唯一一门（学分大于 0）时才算找到。 */
export function courseNameFinder(index: CourseIndex, moduleVersion: string): (name: string) => Course | null {
  return name => {
    const found = index.byName(name).filter(c => c.credits > 0);
    const codes = new Set(found.map(c => c.code));
    return codes.size === 1 ? courseFromOffering(found[0]!, moduleVersion) : null;
  };
}
