import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readChoice, resolveLook } from "../src/app/look";

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());

it("以前用过、还没选过的同学：先显示旧版并弹提示", () => {
  expect(resolveLook(readChoice(), true)).toEqual({ look: "classic", ask: true });
});

it("第一次来的同学直接用新版，不弹提示", () => {
  expect(resolveLook(readChoice(), false)).toEqual({ look: "new", ask: false });
});

it("选过以后按选的来，不再弹", () => {
  localStorage.setItem("sj-look", "classic");
  localStorage.setItem("sj-look-switch", "1");
  expect(readChoice()).toEqual({ look: "classic", switchable: true });
  expect(resolveLook(readChoice(), true)).toEqual({ look: "classic", ask: false });
  localStorage.setItem("sj-look", "new");
  expect(resolveLook(readChoice(), true)).toEqual({ look: "new", ask: false });
});

it("存的值不认识、或读不了存储时，当作没选过", () => {
  localStorage.setItem("sj-look", "v3");
  expect(readChoice().look).toBeNull();
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("禁用"); } });
  expect(readChoice()).toEqual({ look: null, switchable: false });
});
