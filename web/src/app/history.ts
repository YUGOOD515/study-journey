// 四年规划的改动记录，存在 sessionStorage（关掉标签页就清空）。记录只对当时那份数据有效：
// 重新导入、恢复备份、清除数据后由 store 清掉，不然撤销会把旧状态写进新数据。
import { restoreSnapshot, type CourseSnapshot } from "../domain/plan";
import type { PlanState, Term } from "../domain/types";

const KEY = "sj-history";

export interface HistoryEntry {
  kind: "move" | "record" | "add" | "remove";
  code: string;
  name: string;
  after: string;
  before: CourseSnapshot;
  /** 一次改了整个学期选的班（自动排课、清空）：改之前的样子，null = 还没存过 */
  sections?: { term: Term; before: Record<string, string> | null };
}

/** 退回这一步之前 */
export function undoEntry(state: PlanState, entry: HistoryEntry): PlanState {
  if (!entry.sections) return restoreSnapshot(state, entry.code, entry.before);
  const { [String(entry.sections.term)]: _now, ...sections } = state.sections;
  if (entry.sections.before) sections[String(entry.sections.term)] = entry.sections.before;
  return { ...state, sections };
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
