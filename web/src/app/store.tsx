// 全局状态：同学自己的 PlanState（存在 IndexedDB），加上一条临时提示（比如「已导入……，可撤销」）。
// 每次改动先更新界面，再整份写回 IndexedDB；写失败时提示，界面数据不回滚（下次改动会再写一次）。
import { createContext, type ComponentChildren } from "preact";
import { useCallback, useContext, useEffect, useMemo, useState } from "preact/hooks";
import { calendarFor } from "../domain/calendar";
import type { Calendar, PlanState } from "../domain/types";
import { clearState, loadState, requestPersistence, saveState } from "../storage/db";

export interface Flash {
  message: string;
  tone?: "info" | "error";
  /** 导入后的提示带「撤销导入」 */
  undoImport?: boolean;
}

interface Store {
  loading: boolean;
  state: PlanState | null;
  calendar: Calendar | null;
  flash: Flash | null;
  setFlash(flash: Flash | null): void;
  /** 改动规划：fn 返回新状态（纯函数，可能抛 MoveError，由调用方处理） */
  update(fn: (state: PlanState) => PlanState): Promise<void>;
  /** 整份替换（导入、恢复备份、撤销导入）；null = 清除全部数据 */
  replace(state: PlanState | null): Promise<void>;
}

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ComponentChildren }) {
  const [loading, setLoading] = useState(true);
  const [state, setState] = useState<PlanState | null>(null);
  const [flash, setFlash] = useState<Flash | null>(null);

  useEffect(() => {
    loadState()
      .then(setState)
      .catch(() => setFlash({ message: "这个浏览器不允许网站保存数据（可能是无痕模式），学旅没法使用。", tone: "error" }))
      .finally(() => setLoading(false));
  }, []);

  const persist = useCallback(async (next: PlanState | null) => {
    try {
      if (next) await saveState(next);
      else await clearState();
    } catch {
      setFlash({ message: "没能保存到浏览器里（存储空间不足或被禁用）。刚才的改动在关闭页面后会丢失。", tone: "error" });
    }
  }, []);

  const update = useCallback(
    async (fn: (s: PlanState) => PlanState) => {
      if (!state) return;
      const next = fn(state);
      setState(next);
      await persist(next);
    },
    [state, persist],
  );

  const replace = useCallback(
    async (next: PlanState | null) => {
      setState(next);
      await persist(next);
      if (next) void requestPersistence();
    },
    [persist],
  );

  const calendar = useMemo(() => (state ? calendarFor(state.profile.enrollmentYear) : null), [state?.profile.enrollmentYear]);
  const value = useMemo(
    () => ({ loading, state, calendar, flash, setFlash, update, replace }),
    [loading, state, calendar, flash, update, replace],
  );
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStore 必须在 StoreProvider 里面用");
  return store;
}
