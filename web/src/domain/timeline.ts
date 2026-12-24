import { allowedTerms, stage, stageRange, termLabel, TERMS } from "./calendar";
import { compareItems } from "./order";
import { isLocked } from "./plan";
import type { Calendar, FailedAttempt, PlanItem, Program, Term } from "./types";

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
