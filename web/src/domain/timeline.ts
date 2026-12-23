import { allowedTerms, stage, stageRange, termLabel, TERMS } from "./calendar";
import { compareItems } from "./order";
import { isLocked } from "./plan";
import { bucketLayers, creditKind } from "./progress";
import type { ModuleProgress, Progress } from "./progress";
import type { Calendar, CategoryCode, FailedAttempt, PlanItem, Program, Term } from "./types";

/** 已发布的开课表只需提供学期名和按课程号查询的能力。 */
export interface OfferingsLike {
  readonly label: string;
  offers(code: string): boolean;
}

export interface Card {
  item: PlanItem;
  warning: string | null;
  attempt?: FailedAttempt;
}

export interface TermColumn {
  term: Term;
  label: string;
  stage: string;
  cards: Card[];
  isCurrent: boolean;
  isPast: boolean;
  credits: number;
}

export function warningFor(
  item: PlanItem, terms: Record<string, Term | null>, names: Record<string, string>,
  offerings?: Record<number, OfferingsLike>,
): string | null {
  if (isLocked(item) || item.term === null) return null;
  const { course, term } = item;
  const notes: string[] = [];
  const semester = offerings?.[term];
  if (semester && course.category !== "practice_education" && !semester.offers(course.code)) {
    notes.push(`${semester.label}的开课表里没有找到这门课`);
  }
  const allowed = allowedTerms(course.offeredTerm);
  if (allowed.length && !allowed.includes(term)) notes.push(`培养方案建议在${stageRange(allowed)}修读`);
  const pre = course.prerequisiteCode;
  if (pre && Object.hasOwn(terms, pre)) {
    const previous = terms[pre];
    if (previous === null || (previous !== undefined && previous >= term)) {
      notes.push(`先修课「${names[pre]}」需安排在更早的学期`);
    }
  }
  return notes.join("；") || null;
}

/** 排在某学期、学期过去了还没导入过：不知道修没修，不替同学算进已修。 */
export const OVERDUE = "这个学期已经结束，重新导入教务数据后才知道有没有修完";

export function buildTimeline(
  items: PlanItem[], calendar: Calendar, program: Program, offerings?: Record<number, OfferingsLike>,
): TermColumn[] {
  const terms = Object.fromEntries(items.map(i => [i.course.code, i.term]));
  const names = Object.fromEntries(items.map(i => [i.course.code, i.course.name]));
  const columns: TermColumn[] = TERMS.map(term => ({
    term, label: termLabel(calendar, term), stage: stage(term), cards: [],
    isCurrent: term === calendar.currentTerm, isPast: term < calendar.currentTerm, credits: 0,
  }));
  // 重修前的那一次也是它那个学期的一张卡，和别的课按同样的顺序混排，不单独放到列尾（不刻意突出）
  const cards: Card[] = items.flatMap(item => [
    ...(item.term === null ? [] : [{ item, warning: item.term < calendar.currentTerm && !isLocked(item)
      ? OVERDUE : warningFor(item, terms, names, offerings) }]),
    ...(item.failed ?? []).map(attempt => ({
      item: { ...item, term: attempt.term, status: "未通过" as const, score: attempt.score }, warning: null, attempt,
    })),
  ]);
  cards.sort((a, b) => compareItems(a.item, b.item, program.categoryOrder));
  for (const card of cards) {
    const column = columns[card.item.term! - 1];
    if (!column) continue;
    column.cards.push(card);
    if (card.item.status !== "未通过") column.credits += card.item.course.credits;
  }
  return columns;
}

export interface LibraryGroup {
  category: CategoryCode;
  name: string;
  required: number;
  counted: number;
  missing: number;
  cards: Card[];
  pending: Card[];
  modules?: ModuleProgress[];
  /** 只为方便看分类单独列出的一组：学分计入同类的哪一项（「选修」），自己没有学分要求 */
  countsTo?: string;
}

export interface LibrarySection {
  category: CategoryCode;
  name: string;
  required: number;
  counted: number;
  missing: number;
  groups: LibraryGroup[];
}

const scheduledCredits = (cards: Card[]) =>
  cards.reduce((sum, c) => sum + (creditKind(c.item) ? c.item.course.credits : 0), 0);

/** 开课目录里没写板块（或是旧版板块）的课补成「其他」一行，让各行加起来等于总数。 */
function withUnsorted(modules: ModuleProgress[], total: number): ModuleProgress[] {
  const sorted = modules.reduce((sum, m) => sum + m.earned + m.inProgress + m.planned, 0);
  return total - sorted > 1e-9
    ? [...modules, { name: "其他", min: null, earned: total - sorted, inProgress: 0, planned: 0 }] : modules;
}

export function buildLibrary(progress: Progress, program: Program): LibrarySection[] {
  return progress.categories.map(cat => {
    const groups = cat.buckets.flatMap((b): LibraryGroup[] => {
      const seen = new Set<string>();
      const cards: Card[] = [];
      const sorted = [...b.items].sort((a, b) =>
        Number(a.term !== null) - Number(b.term !== null) || compareItems(a, b, program.categoryOrder));
      for (const item of sorted) {
        if (seen.has(item.course.code)) continue;
        seen.add(item.course.code);
        cards.push({ item, warning: null });
      }
      const counted = bucketLayers(b).reduce((sum, n) => sum + n, 0);
      // 别的专业的专业课学分计入通识选修，但不属于任何板块，单独列一组
      const cross = cards.filter(c => c.item.course.nature === "跨专业");
      const own = cards.filter(c => c.item.course.nature !== "跨专业");
      const crossCredits = scheduledCredits(cross);
      const modules = b.modules && withUnsorted(b.modules, scheduledCredits(own));
      const groups: LibraryGroup[] = [{
        category: cat.code, name: b.name, required: b.required, counted, missing: Math.max(b.required - counted, 0),
        cards: own, pending: own.filter(c => c.item.term === null),
        ...(modules && { modules }),
      }];
      if (cross.length) groups.push({
        category: cat.code, name: "跨专业", required: 0, counted: crossCredits, missing: 0, countsTo: b.name,
        cards: cross, pending: cross.filter(c => c.item.term === null),
      });
      return groups;
    });
    const counted = cat.earned + cat.inProgress + cat.planned;
    return { category: cat.code, name: cat.name, required: cat.required, counted, missing: Math.max(cat.required - counted, 0), groups };
  });
}
