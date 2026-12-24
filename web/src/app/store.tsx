// 全局状态：同学自己的 PlanState（存在 IndexedDB），加上一条临时提示（比如「已导入……，可撤销」）。
// 每次改动都在一个事务里读出最新数据、改好、写回，再更新界面；写失败时提示，界面照常更新（下次改动会整份再写一次）。
// 同一个浏览器里开了几个学旅标签页时，改完用 BroadcastChannel 通知其他标签页重新读一次。
import { createContext, type ComponentChildren } from "preact";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { calendarFor } from "../domain/calendar";
import type { Calendar, PlanState } from "../domain/types";
import { clearState, loadRaw, requestPersistence, saveState, StorageError, updateState } from "../storage/db";
import { repairState } from "../storage/repair";
import { clearHistory } from "./history";

export interface Flash {
  message: string;
  tone?: "info" | "error";
  /** 导入后的提示带「撤销导入」 */
  undoImport?: boolean;
}

interface Store {
  loading: boolean;
  state: PlanState | null;
  /** 存着数据但读不懂（骨架坏了）：原始内容，给出错页面下载用 */
  damaged: unknown;
  /** 整份数据每换一次加一；页面用它当 key，把跟着旧数据走的界面状态（改动记录）一起清掉 */
  epoch: number;
  calendar: Calendar | null;
  flash: Flash | null;
  setFlash(flash: Flash | null): void;
  /** 改动规划：fn 返回新状态（纯函数，可能抛 MoveError，由调用方处理） */
  update(fn: (state: PlanState) => PlanState): Promise<void>;
  /** 整份替换（导入、恢复备份、撤销导入）；null = 清除全部数据 */
  replace(state: PlanState | null): Promise<void>;
}

const StoreContext = createContext<Store | null>(null);
const SAVE_FAILED: Flash = { message: "没能保存到浏览器里（存储空间不足或被禁用）。刚才的改动在关闭页面后会丢失。", tone: "error" };
type Change = "updated" | "replaced";

export function droppedMessage(dropped: string[]): string {
  return `有 ${dropped.length} 门课的数据坏了，先跳过了：「${dropped.slice(0, 5).join("」「")}」${dropped.length > 5 ? "等" : ""}。重新导入教务数据就能补上。`;
}

export function StoreProvider({ children }: { children: ComponentChildren }) {
  const [loading, setLoading] = useState(true);
  const [state, setState] = useState<PlanState | null>(null);
  const [damaged, setDamaged] = useState<unknown>(undefined);
  const [epoch, setEpoch] = useState(0);
  const [flash, setFlash] = useState<Flash | null>(null);
  /** 界面上的数据；写失败以后它比存储里的新，后面的改动要以它为准 */
  const shown = useRef<PlanState | null>(null);
  const unsaved = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);

  const show = useCallback((next: PlanState | null, replaced = next?.importedAt !== shown.current?.importedAt) => {
    shown.current = next;
    setState(next);
    if (replaced) {
      clearHistory();
      setEpoch((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    const read = async () => {
      const raw = await loadRaw();
      const repaired = repairState(raw);
      setDamaged(raw !== undefined && !repaired ? raw : undefined);
      return repaired;
    };
    read()
      .then((repaired) => {
        shown.current = repaired?.state ?? null; // 刚打开：改动记录是这个标签页自己的，留着
        setState(shown.current);
        if (repaired?.dropped.length) setFlash({ message: droppedMessage(repaired.dropped), tone: "error" });
      })
      .catch(() => setFlash({ message: "这个浏览器不允许网站保存数据（可能是无痕模式），学旅没法使用。", tone: "error" }))
      .finally(() => setLoading(false));

    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel("study-journey");
    channel.current = ch;
    ch.onmessage = (e: MessageEvent<Change>) => {
      if (unsaved.current) return; // 这个标签页有没存上的改动，不能被盖掉
      read().then((repaired) => show(repaired?.state ?? null, e.data === "replaced" || undefined)).catch(() => {});
    };
    return () => ch.close();
  }, [show]);

  const update = useCallback(async (fn: (s: PlanState) => PlanState) => {
    if (!shown.current) return;
    if (!unsaved.current) {
      try {
        show(await updateState(fn));
        channel.current?.postMessage("updated" satisfies Change);
        return;
      } catch (err) {
        if (!(err instanceof StorageError)) throw err;
      }
    }
    // 存储写不进去：先改界面上的，再试着整份写一次
    const next = fn(shown.current);
    show(next);
    try {
      await saveState(next);
      unsaved.current = false;
      channel.current?.postMessage("updated" satisfies Change);
    } catch {
      unsaved.current = true;
      setFlash(SAVE_FAILED);
    }
  }, [show]);

  const replace = useCallback(async (next: PlanState | null) => {
    show(next, true);
    setDamaged(undefined);
    try {
      if (next) await saveState(next);
      else await clearState();
      unsaved.current = false;
      channel.current?.postMessage("replaced" satisfies Change);
    } catch {
      unsaved.current = true;
      setFlash(SAVE_FAILED);
    }
    if (next) void requestPersistence();
  }, [show]);

  const calendar = useMemo(() => (state ? calendarFor(state.profile.enrollmentYear) : null), [state?.profile.enrollmentYear]);
  const value = useMemo(
    () => ({ loading, state, damaged, epoch, calendar, flash, setFlash, update, replace }),
    [loading, state, damaged, epoch, calendar, flash, update, replace],
  );
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStore 必须在 StoreProvider 里面用");
  return store;
}
