// 四年规划的改动记录，存在 sessionStorage（关掉标签页就清空）。记录只对当时那份数据有效：
// 重新导入、恢复备份、清除数据后由 store 清掉，不然撤销会把旧状态写进新数据。
import type { CourseSnapshot } from "../domain/plan";

const KEY = "sj-history";

export interface HistoryEntry {
  kind: "move" | "record" | "add" | "remove";
  code: string;
  name: string;
  after: string;
  before: CourseSnapshot;
}

export function readHistory(): HistoryEntry[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(KEY) ?? "[]") as HistoryEntry[];
    // 旧版本的记录没有 sections，没法完整撤销，不要了
    return Array.isArray(list) ? list.filter((h) => h?.before?.sections) : [];
  } catch {
    return [];
  }
}

export function writeHistory(list: HistoryEntry[]): void {
  try { sessionStorage.setItem(KEY, JSON.stringify(list)); } catch { /* 无痕模式等 */ }
}

export function clearHistory(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* 无痕模式等 */ }
}
