import { IDBFactory } from "fake-indexeddb";
import { itemsOf } from "../src/domain/plan";
import { buildTimeline } from "../src/domain/timeline";
import { describe, expect, it, vi } from "vitest";
import { MoveError, type PlanState } from "../src/domain/types";
import { backupFileName, backupJson, clearState, loadRaw, loadState, parseBackup, saveState, updateState } from "../src/storage/db";
import { repairState } from "../src/storage/repair";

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
    expect(await loadRaw(idb)).toEqual({ schema: 2 }); // 原始内容还在，出错页可以下载
  });

  it("几个标签页同时改，后写的不会盖掉先写的", async () => {
    const idb = new IDBFactory();
    await saveState(state, idb);
    const add = (code: string) => updateState((s) => ({ ...s, removed: [...s.removed, code] }), idb);
    await Promise.all([add("A"), add("B"), add("C")]);
    expect((await loadState(idb))?.removed).toEqual([...state.removed, "A", "B", "C"]);
  });

  it("改动出错时不写入、错误原样抛出；数据已经清除时不会写回来", async () => {
    const idb = new IDBFactory();
    await saveState(state, idb);
    const error = new MoveError("不行");
    await expect(updateState(() => { throw error; }, idb)).rejects.toBe(error);
    expect(await loadState(idb)).toEqual(state);
    await clearState(idb);
    expect(await updateState((s) => s, idb)).toBeNull();
    expect(await loadRaw(idb)).toBeUndefined();
  });
});

describe("备份文件", () => {
  it("导出再导入原样恢复", () => {
    expect(parseBackup(backupJson(state))).toEqual({ state, dropped: [] });
    expect(backupFileName(state, new Date("2026-11-30T08:00:00Z"))).toBe("学旅备份-2024级-2026-11-30.json");
  });

  it("不是备份文件时给出中文说明", () => {
    expect(() => parseBackup("not json")).toThrow("不是 JSON");
    expect(() => parseBackup(JSON.stringify({ kind: "other" }))).toThrow("不是学旅的备份文件");
    expect(() => parseBackup(JSON.stringify({ kind: "study-journey-backup", state: { schema: 1 } }))).toThrow("不完整");
  });

  it("骨架坏了整份不能用", () => {
    expect(repairState(state)).toEqual({ state, dropped: [] });
    expect(repairState(null)).toBeNull();
    const wishes = { noEarly: true, noEvening: false, freeDays: [5], teachers: { X: "甲" } };
    expect(repairState({ ...state, wishes })?.state.wishes).toEqual(wishes);
    expect(repairState({ ...state, wishes: { freeDays: "五" } })?.state).toEqual(state);
    expect(repairState({ ...state, removed: "x" })).toBeNull();
    expect(repairState({ ...state, program: { ...state.program, requirements: [{}] } })).toBeNull();
  });

  it("个别课程坏了只跳过那几门，其余照常能算", () => {
    const [first, second, third] = Object.keys(state.program.courses) as [string, string, string];
    const broken = { ...state,
      program: { ...state.program, courses: { ...state.program.courses, [first]: null, [second]: { ...state.program.courses[second], credits: "3" } } },
      records: { ...state.records, [third]: { term: 99, status: "已修读", score: null } },
      sections: { "5": null },
      importBackup: { schema: 1 },
    };
    const { state: fixed, dropped } = parseBackup(backupJson(broken));
    expect(dropped).toEqual([first, state.program.courses[second]!.name, state.program.courses[third]!.name]);
    expect(Object.keys(fixed.program.courses)).toHaveLength(Object.keys(state.program.courses).length - 2);
    expect(fixed.records[third]).toBeUndefined();
    expect(fixed.sections).toEqual({});
    expect(fixed.importBackup).toBeNull();
    const cal = { enrollmentYear: 2024, currentTerm: 5 };
    expect(() => buildTimeline(itemsOf(fixed, cal), cal, fixed.program)).not.toThrow();
  });
});

it("带挂科记录和旧格式记录可以同时读回、从备份恢复", async () => {
  const idb = new IDBFactory();
  const withAttempts: PlanState = { ...state, records: { ...state.records,
    B0200133: { term: 5, status: "正在修读", score: null, failed: [{ term: 2, score: null }] },
  } };
  await saveState(withAttempts, idb);
  expect(await loadState(idb)).toEqual(withAttempts);
  expect(parseBackup(backupJson(withAttempts)).state).toEqual(withAttempts);
  expect(withAttempts.records.B0200193).toBeDefined();
  expect(withAttempts.records.B0200193).not.toHaveProperty("failed");
});
