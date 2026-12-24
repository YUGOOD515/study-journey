// 体育专项：上下两学期要上同一个项目（男篮、网球……）。项目写在开课表每个班的 group 里。
// 优先用同学自己选的，没选过就看另一个学期的体育专项选了哪个班。
import type { Section, Semester } from "./offerings";
import type { PlanState, Term } from "./types";

export const isSport = (name: string) => name.startsWith("体育专项");

export interface SportClass { term: Term; code: string; seq: string }

/** 另一个学期的体育专项选的是哪个班：先看课表里选的，再看导入时教务记的 */
export function sportClass(state: PlanState, term: Term): SportClass | null {
  const nameOf = (code: string) => (state.program.courses[code] ?? state.custom[code])?.name ?? "";
  const picked = Object.entries(state.sections).flatMap(([t, choices]) => Object.entries(choices)
    .flatMap(([code, seq]) => (Number(t) !== term && isSport(nameOf(code)) ? [{ term: Number(t) as Term, code, seq }] : [])));
  const near = (c: SportClass) => Math.abs(c.term - term);
  return picked.sort((a, b) => near(a) - near(b))[0] ?? (state.sportClass && state.sportClass.term !== term ? state.sportClass : null);
}

/** 这位同学上的项目；不知道、或者选了「不限」时返回 null。semester 是 source 那个学期自己的开课表 */
export function sportOf(state: PlanState, source: SportClass | null, semester: Semester | null): string | null {
  if (state.wishes?.sport !== undefined) return state.wishes.sport || null;
  if (!source) return null;
  const plain = (seq: string) => seq.replace(/^0+(?=\d)/, ""); // 成绩页写 01，开课表写 1
  return semester?.sections.get(source.code)?.find((s) => plain(s.seq) === plain(source.seq))?.group ?? null;
}

/** 这门体育专项开了哪些项目，班多的在前 */
export function sportsIn(sections: readonly Section[]): string[] {
  const count = new Map<string, number>();
  for (const { group } of sections) if (group) count.set(group, (count.get(group) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).map(([group]) => group);
}
