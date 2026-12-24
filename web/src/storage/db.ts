// 个人数据只存在同学自己的浏览器里：IndexedDB 数据库 study-journey，一个对象仓库 kv，键 "plan" 存整份 PlanState。
// 不用第三方库：读写都是整份替换，数据量几十 KB，没必要做增量。
// 浏览器可能在空间紧张时清掉网站数据（Safari 还会清掉 7 天没打开的网站），所以：
//   1. 第一次导入后申请持久存储（navigator.storage.persist）；
//   2. 提供「下载备份」，换浏览器 / 换电脑时用备份文件恢复。
import type { PlanState } from "../domain/types";
import { repairState, type RepairedState } from "./repair";

const DB_NAME = "study-journey";
const STORE = "kv";
const KEY = "plan";
export const BACKUP_KIND = "study-journey-backup";

/** 浏览器没能写入（空间不足、被禁用），和 fn 自己抛的错误区分开 */
export class StorageError extends Error {
  constructor(cause: unknown) {
    super("没能写入浏览器存储", { cause });
    this.name = "StorageError";
  }
}

function open(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(new StorageError(req.error));
  });
}

async function run<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T> | void, factory?: IDBFactory): Promise<T | undefined> {
  const db = await open(factory);
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = body(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB 事务被中止"));
    });
  } finally {
    db.close();
  }
}

/** 存储里的原始内容，可能是坏的；没有数据时是 undefined。 */
export function loadRaw(factory?: IDBFactory): Promise<unknown> {
  return run<unknown>("readonly", (s) => s.get(KEY), factory);
}

export async function loadState(factory?: IDBFactory): Promise<PlanState | null> {
  return repairState(await loadRaw(factory))?.state ?? null;
}

/** 在一个事务里读出最新数据、改好、写回：几个标签页同时改也不会互相覆盖。
 *  数据已经被清除时返回 null，什么都不写；fn 抛错时也不写，把错误原样抛出。 */
export async function updateState(fn: (state: PlanState) => PlanState, factory?: IDBFactory): Promise<PlanState | null> {
  const db = await open(factory);
  try {
    return await new Promise<PlanState | null>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      let next: PlanState | null = null;
      let failure: { error: unknown } | null = null;
      const req = store.get(KEY);
      req.onsuccess = () => {
        try {
          const current = repairState(req.result)?.state;
          if (!current) return;
          next = fn(current);
          store.put(next, KEY);
        } catch (error) {
          failure = { error };
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve(next);
      tx.onabort = () => reject(failure ? failure.error : new StorageError(tx.error));
    });
  } finally {
    db.close();
  }
}

export async function saveState(state: PlanState, factory?: IDBFactory): Promise<void> {
  await run("readwrite", (s) => void s.put(state, KEY), factory);
}

export async function clearState(factory?: IDBFactory): Promise<void> {
  await run("readwrite", (s) => void s.delete(KEY), factory);
}

/** 申请持久存储，避免浏览器空间紧张时清掉数据。返回是否已经是持久的（不支持的浏览器返回 false）。 */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return false;
  }
}

// ---------- 备份文件：一个 JSON，换浏览器 / 换电脑时恢复 ----------
/** state 可以是坏掉的原始数据：出错页面也要能把它存下来。 */
export function backupJson(state: unknown): string {
  return JSON.stringify({ kind: BACKUP_KIND, savedAt: new Date().toISOString(), state }, null, 1);
}

export function backupFileName(state: unknown, now = new Date()): string {
  const year = (state as Partial<PlanState> | null)?.profile?.enrollmentYear;
  return `学旅备份-${year ? `${year}级-` : ""}${now.toISOString().slice(0, 10)}.json`;
}

export function downloadBackup(state: unknown): void {
  const blob = new Blob([backupJson(state)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: backupFileName(state) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** 解析备份文件；不是学旅的备份或格式不对时抛出带中文说明的错误。个别课程坏了就跳过，写在 dropped 里。 */
export function parseBackup(text: string): RepairedState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("这不是学旅的备份文件（不是 JSON）。");
  }
  if (!raw || typeof raw !== "object" || (raw as { kind?: unknown }).kind !== BACKUP_KIND) {
    throw new Error("这不是学旅的备份文件。");
  }
  const repaired = repairState((raw as { state?: unknown }).state);
  if (!repaired) throw new Error("备份文件不完整，没法恢复。");
  return repaired;
}
