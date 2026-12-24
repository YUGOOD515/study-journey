// 旧版课程库的分组。旧版下线时连同 src/classic/ 一起删。
import { expect, it, vi } from "vitest";
import { buildLibrary } from "../src/classic/groups";
import { itemsOf } from "../src/domain/plan";
import { computeProgress } from "../src/domain/progress";
import type { PlanState } from "../src/domain/types";

const { readFileSync } = await vi.importActual<{ readFileSync(file: URL, encoding: "utf8"): string }>("node:fs");
const state: PlanState = JSON.parse(readFileSync(new URL("./golden/plan-state.json", import.meta.url), "utf8"));
const items = itemsOf(state, { enrollmentYear: 2024, currentTerm: 5 });

it("课程库里每门课只出现一次，待安排的排在前面，缺口和学分进度一致", () => {
  const progress = computeProgress(items, state.program);
  const library = buildLibrary(progress, state.program);
  const codes = library.flatMap((s) => s.groups.flatMap((g) => g.cards.map((c) => c.item.course.code)));
  expect(new Set(codes).size).toBe(codes.length);
  expect(codes.length).toBe(new Set(items.map((i) => i.course.code)).size);
  for (const g of library.flatMap((s) => s.groups)) {
    const firstPlaced = g.cards.findIndex((c) => c.item.term !== null);
    if (firstPlaced >= 0) expect(g.cards.slice(firstPlaced).every((c) => c.item.term !== null)).toBe(true);
  }
  expect(library.map((s) => s.missing)).toEqual(progress.categories.map((c) => Math.max(c.required - c.earned - c.inProgress - c.planned, 0)));
});
