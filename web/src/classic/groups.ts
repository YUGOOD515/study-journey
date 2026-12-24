// 旧版课程库的数据：大类 › 小组 › 课程，待安排的在前、已安排的在后。新版选课区用 domain/choose.ts。
import { compareItems } from "../domain/order";
import { bucketLayers, creditKind } from "../domain/progress";
import type { ModuleProgress, Progress } from "../domain/progress";
import type { Card } from "../domain/timeline";
import type { CategoryCode, Program } from "../domain/types";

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
