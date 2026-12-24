// 数据检查：从 IndexedDB 或备份文件读出来的内容不能直接信。骨架坏了整份不能用；只是个别课程坏了就跳过那几门，
// 其余照常显示，不让一门课的问题弄得整站打不开。
import { STATUSES, type Course, type FailedAttempt, type ItemRecord, type PlanState, type Program } from "../domain/types";

export interface RepairedState {
  state: PlanState;
  /** 跳过的课程（有名字写名字，没有写课程号） */
  dropped: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isTerm = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 8;
const isTextOrNull = (v: unknown) => v === null || isText(v);

function isCourse(v: unknown, code: string): v is Course {
  return isObj(v) && v.code === code && isText(v.name) && isText(v.category) && isText(v.nature) && isNum(v.credits)
    && isTextOrNull(v.offeredTerm ?? null) && isTextOrNull(v.subcategory ?? null) && isTextOrNull(v.prerequisiteCode ?? null);
}

function isAttempt(v: unknown): v is FailedAttempt {
  return isObj(v) && isTerm(v.term) && (v.score === null || isNum(v.score));
}

function isRecord(v: unknown): v is ItemRecord {
  return isObj(v) && (v.term === null || isTerm(v.term)) && (STATUSES as readonly unknown[]).includes(v.status)
    && (v.score === null || isNum(v.score)) && (v.failed === undefined || (Array.isArray(v.failed) && v.failed.every(isAttempt)));
}

function isProgram(v: unknown): v is Program {
  if (!isObj(v) || !isText(v.name) || !isObj(v.courses) || !isObj(v.categoryNames)) return false;
  const names = v.categoryNames;
  return Array.isArray(v.categoryOrder) && v.categoryOrder.every((c) => isText(c) && isText(names[c]))
    && Array.isArray(v.requirements) && v.requirements.every((r) => isObj(r) && isText(r.category) && isText(r.type) && isText(r.name) && isNum(r.credits)
      && (r.modules === undefined || (Array.isArray(r.modules) && r.modules.every((m) => isObj(m) && isText(m.name)))));
}

/** 整份都要有的部分：缺了就没法算学分和学期 */
function hasFrame(v: unknown): v is PlanState {
  return isObj(v) && v.schema === 1 && isObj(v.profile) && isNum(v.profile.enrollmentYear) && isProgram(v.program)
    && isObj(v.records) && isObj(v.custom) && isObj(v.sections) && Array.isArray(v.removed) && isText(v.importedAt);
}

/** 坏的条目去掉；一条没坏时返回原对象 */
function keep<T>(entries: Record<string, T>, ok: (value: unknown, key: string) => boolean, onDrop?: (key: string, value: unknown) => void): Record<string, T> {
  const bad = Object.keys(entries).filter((key) => !ok(entries[key], key));
  if (!bad.length) return entries;
  for (const key of bad) onDrop?.(key, entries[key]);
  return Object.fromEntries(Object.entries(entries).filter(([key]) => !bad.includes(key)));
}

const isSections = (v: unknown) => isObj(v) && Object.values(v).every(isText);

function isWishes(v: unknown): boolean {
  return isObj(v) && typeof v.noEarly === "boolean" && typeof v.noEvening === "boolean"
    && Array.isArray(v.freeDays) && v.freeDays.every(isNum) && isSections(v.teachers)
    && (v.sport === undefined || isText(v.sport));
}

function isSportClass(v: unknown): boolean {
  return isObj(v) && isNum(v.term) && isText(v.code) && isText(v.seq);
}

/** 检查并修好一份数据；骨架坏了（或根本不是学旅的数据）返回 null。 */
export function repairState(value: unknown): RepairedState | null {
  if (!hasFrame(value)) return null;
  const dropped = new Map<string, string>();
  const courses = value.program.courses;
  const drop = (code: string, course: unknown = courses[code] ?? value.custom[code]) => {
    const name = isObj(course) && isText(course.name) && course.name ? course.name : code;
    dropped.set(code, name);
  };
  const state: PlanState = {
    ...value,
    program: { ...value.program, courses: keep(courses, isCourse, drop) },
    custom: keep(value.custom, isCourse, drop),
    records: keep(value.records, isRecord, (code) => drop(code)),
    sections: keep(value.sections, isSections),
    removed: value.removed.filter(isText),
    importBackup: value.importBackup && hasFrame(value.importBackup) ? value.importBackup : null,
  };
  if (state.wishes !== undefined && !isWishes(state.wishes)) delete state.wishes;
  if (state.sportClass !== undefined && !isSportClass(state.sportClass)) delete state.sportClass;
  return { state, dropped: [...dropped.values()] };
}
