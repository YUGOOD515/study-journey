import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import type { PlanState } from "../src/domain/types";
import { backupFileName, backupJson, clearState, isPlanState, loadState, parseBackup, saveState } from "../src/storage/db";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const state = JSON.parse(readFileSync(new URL("./golden/plan-state.json", import.meta.url), "utf8")) as PlanState;

describe("IndexedDB 存储", () => {
  it("没有数据时读到 null；存进去再读出来一样；清除后又是 null", async () => {
    const idb = new IDBFactory();
    expect(await loadState(idb)).toBeNull();
    await saveState(state, idb);
    expect(await loadState(idb)).toEqual(state);
    await clearState(idb);
    expect(await loadState(idb)).toBeNull();
  });

  it("存的是整份替换", async () => {
    const idb = new IDBFactory();
    await saveState(state, idb);
    const next: PlanState = { ...state, removed: ["X1"] };
    await saveState(next, idb);
    expect((await loadState(idb))?.removed).toEqual(["X1"]);
  });

  it("库里是坏数据时当作没有", async () => {
    const idb = new IDBFactory();
    await saveState({ schema: 2 } as unknown as PlanState, idb);
    expect(await loadState(idb)).toBeNull();
  });
});

describe("备份文件", () => {
  it("导出再导入原样恢复", () => {
    expect(parseBackup(backupJson(state))).toEqual(state);
    expect(backupFileName(state, new Date("2026-11-30T08:00:00Z"))).toBe("学旅备份-2024级-2026-11-30.json");
  });

  it("不是备份文件时给出中文说明", () => {
    expect(() => parseBackup("not json")).toThrow("不是 JSON");
    expect(() => parseBackup(JSON.stringify({ kind: "other" }))).toThrow("不是学旅的备份文件");
    expect(() => parseBackup(JSON.stringify({ kind: "study-journey-backup", state: { schema: 1 } }))).toThrow("不完整");
  });

  it("结构检查", () => {
    expect(isPlanState(state)).toBe(true);
    expect(isPlanState(null)).toBe(false);
    expect(isPlanState({ ...state, removed: "x" })).toBe(false);
  });
});

it("带挂科记录和旧格式记录可以同时读回、从备份恢复", async () => {
  const idb = new IDBFactory();
  const withAttempts: PlanState = { ...state, records: { ...state.records,
    B0200133: { term: 5, status: "正在修读", score: null, failed: [{ term: 2, score: null }] },
  } };
  await saveState(withAttempts, idb);
  expect(await loadState(idb)).toEqual(withAttempts);
  expect(parseBackup(backupJson(withAttempts))).toEqual(withAttempts);
  expect(withAttempts.records.B0200193).toBeDefined();
  expect(withAttempts.records.B0200193).not.toHaveProperty("failed");
});
