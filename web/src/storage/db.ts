// 个人数据只存在同学自己的浏览器里：IndexedDB 数据库 study-journey，一个对象仓库 kv，键 "plan" 存整份 PlanState。
// 不用第三方库：读写都是整份替换，数据量几十 KB，没必要做增量。
// 浏览器可能在空间紧张时清掉网站数据（Safari 还会清掉 7 天没打开的网站），所以：
//   1. 第一次导入后申请持久存储（navigator.storage.persist）；
//   2. 提供「下载备份」，换浏览器 / 换电脑时用备份文件恢复。
import type { PlanState } from "../domain/types";

const DB_NAME = "study-journey";
const STORE = "kv";
const KEY = "plan";
export const BACKUP_KIND = "study-journey-backup";

function open(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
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

export async function loadState(factory?: IDBFactory): Promise<PlanState | null> {
  const value = await run<unknown>("readonly", (s) => s.get(KEY), factory);
  return isPlanState(value) ? value : null;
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
export function backupJson(state: PlanState): string {
  return JSON.stringify({ kind: BACKUP_KIND, savedAt: new Date().toISOString(), state }, null, 1);
}

export function backupFileName(state: PlanState, now = new Date()): string {
  const d = now.toISOString().slice(0, 10);
  return `学旅备份-${state.profile.enrollmentYear}级-${d}.json`;
}

/** 解析备份文件；不是学旅的备份或格式不对时抛出带中文说明的错误。 */
export function parseBackup(text: string): PlanState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("这不是学旅的备份文件（不是 JSON）。");
  }
  if (!raw || typeof raw !== "object" || (raw as { kind?: unknown }).kind !== BACKUP_KIND) {
    throw new Error("这不是学旅的备份文件。");
  }
  const state = (raw as { state?: unknown }).state;
  if (!isPlanState(state)) throw new Error("备份文件不完整，没法恢复。");
  return state;
}

/** 结构检查：只看关键字段，防止坏数据让页面崩掉。 */
export function isPlanState(value: unknown): value is PlanState {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  const program = v.program as Record<string, unknown> | undefined;
  return (
    v.schema === 1 &&
    typeof v.profile === "object" && v.profile !== null &&
    typeof program === "object" && program !== null &&
    typeof program.courses === "object" && Array.isArray(program.requirements) && Array.isArray(program.categoryOrder) &&
    typeof v.records === "object" && v.records !== null &&
    typeof v.custom === "object" && v.custom !== null &&
    Array.isArray(v.removed) &&
    typeof v.sections === "object" && v.sections !== null
  );
}
