// 课程排序：先按大类（培养方案的 categoryOrder），再按课程性质，再按课程号。
// 移植自 src/study_journey/models/timeline.py 的 sort_key / NATURE_ORDER。四年规划和学期课表都用它。
import type { CategoryCode, PlanItem } from "./types";

export const NATURE_ORDER: Record<string, number> = { 必修: 0, 选修: 1, 经法管融通: 2, 跨专业: 3 };

/** categoryOrder 里找不到的大类排在最后（按出现顺序稳定）。 */
export function compareItems(a: PlanItem, b: PlanItem, categoryOrder: readonly CategoryCode[]): number {
  const rank = (c: CategoryCode) => {
    const i = categoryOrder.indexOf(c);
    return i === -1 ? categoryOrder.length : i;
  };
  return (
    rank(a.course.category) - rank(b.course.category) ||
    (NATURE_ORDER[a.course.nature] ?? 9) - (NATURE_ORDER[b.course.nature] ?? 9) ||
    (a.course.code < b.course.code ? -1 : a.course.code > b.course.code ? 1 : 0)
  );
}
