// 学期课表、挑教学班和找课。所有选择都由调用方传入。
import { compareItems } from "./order";
import { DAY_NAMES, Meeting, Section, courseFromOffering, compress } from "./offerings";
import type { OfferingStore, Semester } from "./offerings";
import type { ArrangeWishes, CategoryCode, Course, PlanItem } from "./types";

export const PERIODS: readonly number[] = Array.from({ length: 12 }, (_, i) => i + 1);
export const PERIOD_GROUPS: readonly (readonly [string, number, number])[] = [
  ["上午", 1, 5], ["下午", 6, 9], ["晚上", 10, 12],
];
export const SEARCH_LIMIT = 20000;

/** 按 Unicode 码点比较，和 Python 字符串的顺序一致。 */
function compareText(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length) {
    const left = a.codePointAt(i)!;
    const right = b.codePointAt(i)!;
    if (left !== right) return left - right;
    i += left > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

/** Python 的班号正则也接受全角等 Unicode 十进制数字。各套数字均从 0 起连续排列。 */
function classNumber(digits: string): number {
  if (/^[0-9]+$/.test(digits)) return Number(digits);
  let value = 0;
  for (const digit of digits) {
    const point = digit.codePointAt(0)!;
    let zero = point;
    while (/\p{Decimal_Number}/u.test(String.fromCodePoint(zero - 1))) zero--;
    value = value * 10 + (point - zero) % 10;
  }
  return value;
}

/** 参考往年的开课表时，把班名换成当年同年级的班。 */
export function shiftClass(name: string | null, years: number): string | null {
  if (!name || !years) return name;
  const m = /^([^\n]*?)(\p{Decimal_Number}{2})(\p{Decimal_Number}{2})班$/u.exec(name);
  if (!m) return name;
  return m[1] + String(classNumber(m[2]!) - years).padStart(2, "0") + m[3] + "班";
}

export function inClass(classes: readonly string[], name: string | null): boolean {
  if (!name) return false;
  const match = /^([^\n]*?)(\p{Decimal_Number}{4})班$/u.exec(name);
  return classes.some(raw => {
    const cls = raw.startsWith("首") ? raw.slice(1) : raw;
    if (cls === name) return true;
    const range = /^([^\n]*?)\[(\p{Decimal_Number}{4})-(\p{Decimal_Number}{4})\]班$/u.exec(cls);
    return !!(match && range && range[1] === match[1] &&
      classNumber(range[2]!) <= classNumber(match[2]!) && classNumber(match[2]!) <= classNumber(range[3]!));
  });
}

function intersection(a: readonly number[], b: readonly number[]): number[] {
  return [...new Set(a.filter(n => b.includes(n)))].sort((x, y) => x - y);
}

/** 同一天且节次有交集时，返回重叠的周次。 */
export function overlap(a: Meeting, b: Meeting): number[] {
  if (a.day !== b.day || !a.periods.some(p => b.periods.includes(p))) return [];
  return intersection(a.weeks, b.weeks);
}

export class Conflict {
  constructor(
    readonly first: string, readonly second: string, readonly day: number,
    readonly periods: readonly number[], readonly weeks: readonly number[],
  ) {}

  get when(): string {
    return `周${DAY_NAMES[this.day - 1]} 第 ${compress(this.periods)} 节（第 ${compress(this.weeks)} 周）`;
  }
}

export function findConflicts(chosen: Map<string, Section>): Conflict[] {
  const codes = [...chosen.keys()].sort(compareText);
  const found: Conflict[] = [];
  for (const [i, first] of codes.entries()) {
    for (const second of codes.slice(i + 1)) {
      for (const a of chosen.get(first)!.meetings) {
        for (const b of chosen.get(second)!.meetings) {
          const weeks = overlap(a, b);
          if (weeks.length) found.push(new Conflict(first, second, a.day, intersection(a.periods, b.periods), weeks));
        }
      }
    }
  }
  return found;
}

export function sectionClash(a: Section, b: Section): number {
  let total = 0;
  for (const ma of a.meetings) {
    for (const mb of b.meetings) {
      const weeks = overlap(ma, mb);
      if (weeks.length) total += weeks.length * intersection(ma.periods, mb.periods).length;
    }
  }
  return total;
}

export function penalty(section: Section, myClass: string | null, courseHasMyClass: boolean): number {
  return (courseHasMyClass && !inClass(section.classes, myClass) ? 20 : 0) +
    (section.gender ? 5 : 0) + (section.closed ? 1 : 0);
}

export const NO_WISHES: ArrangeWishes = { noEarly: false, noEvening: false, freeDays: [], teachers: {} };

export type WishMiss = "teacher" | "early" | "evening" | "day";

/** 这个教学班没满足哪些偏好。想要的老师这学期没开这门课时，不算没满足。 */
export function wishMisses(section: Section, wishes: ArrangeWishes, sections: readonly Section[]): WishMiss[] {
  const misses: WishMiss[] = [];
  const teacher = wishes.teachers[section.code];
  if (teacher && !section.teachers.includes(teacher) && sections.some(s => s.teachers.includes(teacher))) misses.push("teacher");
  if (wishes.noEarly && section.meetings.some(m => m.periods.includes(1))) misses.push("early");
  if (wishes.noEvening && section.meetings.some(m => m.periods.some(p => p >= 10))) misses.push("evening");
  if (section.meetings.some(m => wishes.freeDays.includes(m.day))) misses.push("day");
  return misses;
}

/** 先后顺序：不冲突（每处 1000 起）> 点名的老师（100）> 时间偏好（每项 30）> 本班（20）。必修课也能换班，本班只是都一样时的默认。 */
const WISH_COST: Record<WishMiss, number> = { teacher: 100, early: 30, evening: 30, day: 30 };
export function wishCost(section: Section, wishes: ArrangeWishes, sections: readonly Section[]): number {
  return wishMisses(section, wishes, sections).reduce((n, miss) => n + WISH_COST[miss], 0);
}

/** 先定选择少的课程。每层先试增加代价最小的班，达到搜索上限后保留已有最优解。 */
export function autoArrange(
  candidates: Map<string, readonly Section[]>, fixed: Map<string, Section>, myClass: string | null = null,
  wishes: ArrangeWishes = NO_WISHES,
): Map<string, Section> {
  const courses = [...candidates].map(([code, sections]) => {
    const hasMine = sections.some(s => inClass(s.classes, myClass));
    const ranked = sections.map(section => ({
      section,
      cost: penalty(section, myClass, hasMine) + wishCost(section, wishes, sections),
    }));
    return { code, options: ranked.sort((a, b) => a.cost - b.cost).slice(0, 40) };
  }).sort((a, b) => a.options.length - b.options.length);

  const picks = new Map<string, Section>();
  let best = new Map<string, Section>();
  let bestCost = Infinity;
  let tried = 0;
  function search(i: number, cost: number): void {
    if (cost >= bestCost) return;
    const course = courses[i];
    if (!course) {
      best = new Map(picks);
      bestCost = cost;
      return;
    }
    const placed = [...fixed.values(), ...picks.values()];
    const scored = course.options.map(option => ({
      section: option.section,
      extra: option.cost + 1000 * placed.reduce((n, other) => n + sectionClash(option.section, other), 0),
    })).sort((a, b) => a.extra - b.extra);
    for (const { section, extra } of scored) {
      if (++tried > SEARCH_LIMIT && bestCost !== Infinity) return;
      picks.set(course.code, section);
      search(i + 1, cost + extra);
      picks.delete(course.code);
    }
  }
  search(0, 0);
  return best;
}

export class CourseRow {
  constructor(
    readonly item: PlanItem, readonly sections: readonly Section[], readonly chosen: Section | null,
    readonly mine: readonly string[], readonly conflicts: readonly string[] = [],
  ) {}

  get onlineOnly(): boolean { return this.chosen !== null && !this.chosen.meetings.length; }
}

export class SectionOption {
  constructor(
    readonly section: Section, readonly conflicts: readonly string[], readonly mine: boolean, readonly chosen: boolean,
  ) {}
}

export class SectionGroup {
  constructor(readonly key: string, readonly meetings: readonly Meeting[], readonly options: readonly SectionOption[]) {}

  get conflicts(): readonly string[] { return this.options[0]!.conflicts; }
  get chosen(): boolean { return this.options.some(o => o.chosen); }
  get mine(): boolean { return this.options.some(o => o.mine); }

  get label(): string {
    return this.meetings.map(m => m.short + (m.weeks.length >= 16 ? "" : `（${m.weeksLabel}）`)).join("；") ||
      "线上课程或时间待定";
  }
}

export class Pick {
  constructor(readonly row: CourseRow, readonly groups: SectionGroup[]) {}
  get count(): number { return this.groups.reduce((n, g) => n + g.options.length, 0); }
}

export class Block {
  constructor(
    readonly code: string, readonly name: string, readonly category: string, readonly section: Section,
    readonly meeting: Meeting, readonly conflict: boolean, readonly lane = 0, readonly lanes = 1,
    readonly groups: readonly SectionGroup[] = [],
  ) {}

  get ghost(): boolean { return this.groups.length > 0; }
  get options(): SectionOption[] { return this.groups.flatMap(g => g.options); }

  get target(): SectionGroup {
    const target = this.groups.find(g => !g.conflicts.length) ?? this.groups[0];
    if (!target) throw new RangeError("课块没有候选教学班");
    return target;
  }

  get partlyConflicting(): boolean { return !this.conflict && this.groups.some(g => g.conflicts.length > 0); }
  get start(): number { return Math.min(...this.meeting.periods); }
  get end(): number { return Math.max(...this.meeting.periods); }
}

export class Timetable {
  constructor(
    readonly term: number, readonly label: string, readonly semester: Semester | null,
    readonly isReference: boolean, readonly myClass: string | null, readonly rows: CourseRow[],
    readonly days: number[], readonly blocks: Map<number, Block[]>, readonly conflicts: Conflict[],
    readonly week: number | null, readonly maxWeek: number, readonly names = new Map<string, string>(),
    readonly pick: Pick | null = null, readonly chosen = new Map<string, Section>(),
  ) {}

  get unplaced(): CourseRow[] { return this.rows.filter(r => r.sections.length && !r.chosen); }
  get notOffered(): CourseRow[] { return this.rows.filter(r => !r.sections.length); }
  get credits(): number { return this.rows.reduce((n, r) => n + r.item.course.credits, 0); }
}

/** 同一天有重叠的课块共享车道数，复用结束节次早于当前课块的第一条车道。 */
export function assignLanes(blocks: Block[]): Block[] {
  const sorted = [...blocks].sort((a, b) => a.start - b.start || a.end - b.end || compareText(a.code, b.code));
  const result: Block[] = [];
  const group: { block: Block; lane: number }[] = [];
  const ends: number[] = [];
  let groupEnd = 0;
  function flush(): void {
    for (const { block: b, lane } of group) {
      result.push(new Block(b.code, b.name, b.category, b.section, b.meeting, b.conflict, lane, ends.length, b.groups));
    }
    group.length = 0;
    ends.length = 0;
    groupEnd = 0;
  }
  for (const block of sorted) {
    if (block.start > groupEnd) flush();
    const free = ends.findIndex(end => end < block.start);
    const lane = free === -1 ? ends.length : free;
    ends[lane] = block.end;
    group.push({ block, lane });
    groupEnd = Math.max(groupEnd, block.end);
  }
  flush();
  return result;
}

export function clashes(section: Section, others: Map<string, Section>, names: Map<string, string>): string[] {
  const courses = new Set<string>();
  for (const [code, other] of others) {
    if (section.meetings.some(a => other.meetings.some(b => overlap(a, b).length))) {
      courses.add(names.get(code) ?? code);
    }
  }
  return [...courses].sort(compareText);
}

function compareNumbers(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

function compareTime(a: Meeting, b: Meeting): number {
  return a.day - b.day || compareNumbers(a.periods, b.periods);
}

/** 周次、星期和节次完全相同的教学班分为一组，教室和教师不参与分组。 */
export function groupSections(row: CourseRow, others: Map<string, Section>, names: Map<string, string>): SectionGroup[] {
  const groups = new Map<string, { meetings: Meeting[]; options: SectionOption[] }>();
  for (const section of row.sections) {
    const meetings = [...section.meetings].sort(compareTime);
    const key = JSON.stringify([...meetings].sort((a, b) => compareTime(a, b) || compareNumbers(a.weeks, b.weeks))
      .map(m => [m.day, m.periods, m.weeks]));
    let group = groups.get(key);
    if (!group) {
      group = { meetings, options: [] };
      groups.set(key, group);
    }
    group.options.push(new SectionOption(section, clashes(section, others, names),
      row.mine.includes(section.seq), row.chosen?.seq === section.seq));
  }
  return [...groups.values()].map(({ meetings, options }, i) => {
    options.sort((a, b) => Number(b.mine) - Number(a.mine) ||
      Number(a.section.closed) - Number(b.section.closed) || compareText(a.section.seq, b.section.seq));
    return new SectionGroup(`g${i}`, meetings, options);
  }).sort((a, b) => Number(!!a.conflicts.length) - Number(!!b.conflicts.length) ||
    Number(b.mine) - Number(a.mine) || Number(!a.meetings.length) - Number(!b.meetings.length) ||
    (a.meetings[0] && b.meetings[0] ? compareTime(a.meetings[0], b.meetings[0]) : 0));
}

/** 同一天同样节次只画一个虚线块；它可以包含周次不同的多组教学班。 */
function ghostBlocks(pick: Pick, week: number | null): Block[] {
  const slots = new Map<string, { meeting: Meeting; groups: Set<SectionGroup> }>();
  for (const group of pick.groups) {
    for (const meeting of group.meetings) {
      if (week !== null && !meeting.weeks.includes(week)) continue;
      const key = JSON.stringify([meeting.day, meeting.periods]);
      const slot = slots.get(key);
      if (slot) slot.groups.add(group);
      else slots.set(key, { meeting, groups: new Set([group]) });
    }
  }
  const { code, name, category } = pick.row.item.course;
  return [...slots.values()].map(slot => {
    const groups = [...slot.groups];
    return new Block(code, name, category, groups[0]!.options[0]!.section, slot.meeting,
      groups.every(g => g.conflicts.length > 0), 0, 1, groups);
  });
}

/** 生成指定学期或某一周的课表；过期的课序号视为未选。 */
export function build(
  term: number, label: string, items: PlanItem[], semester: Semester | null, isReference: boolean,
  choices: Record<string, string>, myClass: string | null, categoryOrder: readonly CategoryCode[],
  week: number | null = null, pick: string | null = null,
): Timetable {
  const inTerm = items.filter(i => i.term === term).sort((a, b) => compareItems(a, b, categoryOrder));
  const chosen = new Map<string, Section>();
  const names = new Map<string, string>();
  for (const { course } of inTerm) {
    names.set(course.code, course.name);
    const selection = semester?.sections.get(course.code)?.find(s => s.seq === choices[course.code]);
    if (selection) chosen.set(course.code, selection);
  }
  const conflicts = findConflicts(chosen);
  const clashWith = new Map<string, Set<string>>();
  function addClash(code: string, other: string): void {
    const name = names.get(other)!;
    const found = clashWith.get(code);
    if (found) found.add(name);
    else clashWith.set(code, new Set([name]));
  }
  for (const { first, second } of conflicts) {
    addClash(first, second);
    addClash(second, first);
  }
  const rows = inTerm.map(item => {
    const code = item.course.code;
    const sections = semester?.sections.get(code) ?? [];
    return new CourseRow(item, sections, chosen.get(code) ?? null,
      sections.filter(s => inClass(s.classes, myClass)).map(s => s.seq), [...(clashWith.get(code) ?? [])].sort(compareText));
  }).sort((a, b) => Number(!a.sections.length) - Number(!b.sections.length) ||
    Number(a.item.course.category === "practice_education") - Number(b.item.course.category === "practice_education"));

  const picked = rows.find(row => row.item.course.code === pick);
  const others = new Map(chosen);
  if (picked) others.delete(picked.item.course.code);
  const panel = picked ? new Pick(picked, groupSections(picked, others, names)) : null;
  const blocks = panel ? ghostBlocks(panel, week) : [];
  for (const [code, section] of others) {
    const course = inTerm.find(item => item.course.code === code)!.course;
    for (const meeting of section.meetings) {
      if (week !== null && !meeting.weeks.includes(week)) continue;
      const conflict = [...chosen].some(([otherCode, other]) => otherCode !== code && other.meetings.some(m => {
        const weeks = overlap(meeting, m);
        return week === null ? weeks.length > 0 : weeks.includes(week);
      }));
      blocks.push(new Block(code, course.name, course.category, section, meeting, conflict));
    }
  }

  let maxWeek = 16;
  for (const section of [...chosen.values(), ...(picked?.sections ?? [])]) {
    for (const m of section.meetings) {
      for (const w of m.weeks) maxWeek = Math.max(maxWeek, w);
    }
  }
  const days = [1, 2, 3, 4, 5, 6, 7];
  const byDay = new Map(days.map(d => [d, assignLanes(blocks.filter(b => b.meeting.day === d))]));
  return new Timetable(term, label, semester, isReference, myClass, rows, days, byDay,
    conflicts.filter(c => week === null || c.weeks.includes(week)), week, maxWeek, names, panel, chosen);
}

export const FINDER_KINDS: readonly string[] = ["培养方案", "通识选修", "经法管融通", "素质教育", "其他专业课"];

export function finderKind(course: Course): string {
  if (course.inProgram) return "培养方案";
  if (course.nature === "经法管融通") return "经法管融通";
  if (course.category === "quality_education") return "素质教育";
  if (course.nature === "选修" && course.category === "general_education") return "通识选修";
  return "其他专业课";
}

export class FinderCourse {
  constructor(readonly course: Course, readonly sections: readonly Section[], readonly note: string | null = null) {}
  get kind(): string { return finderKind(this.course); }
}

export class Finder {
  constructor(
    readonly day: number | null, readonly period: number | null, readonly q: string,
    readonly groups: [string, FinderCourse[]][],
  ) {}

  get title(): string {
    return this.day === null ? "加课" : `周${DAY_NAMES[this.day - 1]}第 ${this.period ?? "None"} 节能上的课`;
  }

  get total(): number { return this.groups.reduce((n, [, courses]) => n + courses.length, 0); }
}

/** 只列出与已选课程不冲突的教学班，可再按节次和关键词筛选。 */
export function findCourses(
  semester: Semester | null, candidates: Map<string, [Course, string | null]>, chosen: Map<string, Section>,
  day: number | null = null, period: number | null = null, q = "",
): Finder {
  q = q.trim();
  const groups = new Map<string, FinderCourse[]>(FINDER_KINDS.map(k => [k, []]));
  if (semester && (day !== null || q)) {
    const occupied = [...chosen.values()].flatMap(s => s.meetings);
    for (const [code, [course, note]] of candidates) {
      if (q && !course.name.toLowerCase().includes(q.toLowerCase()) && !code.includes(q.toUpperCase())) continue;
      const fitting = (semester.sections.get(code) ?? []).filter(s =>
        s.meetings.length &&
        (day === null || s.meetings.some(m => m.day === day && period !== null && m.periods.includes(period))) &&
        !s.meetings.some(a => occupied.some(b => overlap(a, b).length)));
      if (fitting.length) groups.get(finderKind(course))!.push(new FinderCourse(course, fitting, note));
    }
  }
  for (const courses of groups.values()) {
    courses.sort((a, b) => Number(!a.course.name.startsWith(q)) - Number(!b.course.name.startsWith(q)) ||
      b.sections.length - a.sections.length || compareText(a.course.name, b.course.name));
  }
  return new Finder(day, period, q, [...groups].filter(([, courses]) => courses.length > 0));
}

/** 从没排过的学期，每门课先选上开课数据中第一个本班教学班。 */
export function defaultChoices(items: PlanItem[], semester: Semester | null, myClass: string | null): Record<string, string> {
  const picks = new Map<string, string>();
  for (const { course } of items) {
    const first = semester?.sections.get(course.code)?.find(s => inClass(s.classes, myClass));
    if (first) picks.set(course.code, first.seq);
  }
  return Object.fromEntries(picks);
}

export function timetableCandidates(
  items: PlanItem[], term: number, semester: Semester, programCodes: ReadonlySet<string>,
  termLabelOf: (term: number) => string, moduleVersion: string,
): Map<string, [Course, string | null]> {
  const byCode = new Map(items.map(item => [item.course.code, item]));
  const result = new Map<string, [Course, string | null]>();
  for (const [code, offered] of semester.courses) {
    const item = byCode.get(code);
    if (item) {
      const locked = item.status !== "未修读" && item.status !== "计划修读";
      if (locked || item.term === term || item.course.category === "practice_education") continue;
      result.set(code, [item.course, item.term ? `原计划在${termLabelOf(item.term)}` : "待安排"]);
    } else if (!programCodes.has(code)) {
      result.set(code, [courseFromOffering(offered, moduleVersion), null]);
    }
  }
  return result;
}

export function semesterFor(
  store: OfferingStore, wantedSemesterId: string, myClass: string | null,
): [Semester | null, boolean, string | null] {
  const semester = store.referenceFor(wantedSemesterId);
  const years = semester ? Number(wantedSemesterId.slice(0, 4)) - Number(semester.id.slice(0, 4)) : 0;
  return [semester, semester !== null && semester.id !== wantedSemesterId, shiftClass(myClass, years)];
}
