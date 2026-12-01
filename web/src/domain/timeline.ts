import { allowedTerms, stage, stageRange, termLabel, TERMS } from "./calendar";
import { compareItems } from "./order";
import { isLocked } from "./plan";
import { bucketLayers } from "./progress";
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

export function buildTimeline(
  items: PlanItem[], calendar: Calendar, program: Program, offerings?: Record<number, OfferingsLike>,
): TermColumn[] {
  const terms = Object.fromEntries(items.map(i => [i.course.code, i.term]));
  const names = Object.fromEntries(items.map(i => [i.course.code, i.course.name]));
  const columns: TermColumn[] = TERMS.map(term => ({
    term, label: termLabel(calendar, term), stage: stage(term), cards: [],
    isCurrent: term === calendar.currentTerm, isPast: term < calendar.currentTerm, credits: 0,
  }));
  const sorted = [...items].sort((a, b) => compareItems(a, b, program.categoryOrder));
  for (const item of sorted) {
    if (item.term === null) continue;
    const column = columns[item.term - 1];
    if (!column) continue;
    column.cards.push({ item, warning: warningFor(item, terms, names, offerings) });
    if (item.status !== "未通过") column.credits += item.course.credits;
  }
  // 先放主要记录，再按相同的课程顺序放过去的挂科记录。
  for (const item of sorted) {
    for (const attempt of item.failed ?? []) {
      columns[attempt.term - 1]?.cards.push({
        item: { ...item, term: attempt.term, status: "未通过", score: attempt.score },
        warning: null, attempt,
      });
    }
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
}

export interface LibrarySection {
  category: CategoryCode;
  name: string;
  required: number;
  counted: number;
  missing: number;
  groups: LibraryGroup[];
}

export function buildLibrary(progress: Progress, program: Program): LibrarySection[] {
  return progress.categories.map(cat => {
    const groups = cat.buckets.map(b => {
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
      return {
        category: cat.code, name: b.name, required: b.required, counted, missing: Math.max(b.required - counted, 0),
        cards, pending: cards.filter(c => c.item.term === null),
        ...(b.modules && { modules: b.modules }),
      };
    });
    const counted = cat.earned + cat.inProgress + cat.planned;
    return { category: cat.code, name: cat.name, required: cat.required, counted, missing: Math.max(cat.required - counted, 0), groups };
  });
}
