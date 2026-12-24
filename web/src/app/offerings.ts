// 开课数据：学校公开发布的开课表，作为静态文件放在 /static/data/offerings/（每学期一个 JSON，约 1MB）。
// 按需下载：先拿 manifest，再只拿要用的学期（本学期到大四下，以及它们的同季参考学期）。下载好的文件放进内存，
// 交给同步的 OfferingStore（领域模块 offerings.ts）。浏览器 HTTP 缓存会复用已下载的文件。
import { useEffect, useState } from "preact/hooks";
import { semesterId } from "../domain/calendar";
import { CourseIndex, memoryLoader, OfferingStore, type Semester } from "../domain/offerings";
import type { Calendar, Term } from "../domain/types";

const BASE = "/static/data/offerings/";
const files: Record<string, string> = {};
export const offeringStore = new OfferingStore([memoryLoader(files)]);
const pending = new Map<string, Promise<void>>();

function fetchFile(name: string): Promise<void> {
  if (name in files) return Promise.resolve();
  let p = pending.get(name);
  if (!p) {
    p = fetch(BASE + name)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((text) => {
        files[name] = text;
        offeringStore.reset();
      })
      .finally(() => pending.delete(name));
    pending.set(name, p);
  }
  return p;
}

const ensureManifest = () => fetchFile("manifest.json").catch(() => {
  files["manifest.json"] = '{"schema_version": 1, "semesters": []}';
});

/** 学旅有哪些学期（'2026-2027-1'）的开课表 */
export async function publishedSemesters(): Promise<ReadonlySet<string>> {
  await ensureManifest();
  return new Set(offeringStore.entries().keys());
}

/** 确保这些学期（学期序号）要用的开课数据都已下载。拿不到的（没网、没发布）跳过，不报错。 */
export async function ensureOfferings(calendar: Calendar, terms: Iterable<Term>): Promise<void> {
  await ensureManifest();
  const wanted = new Set<string>();
  for (const t of terms) {
    const ref = offeringStore.referenceId(semesterId(calendar, t));
    if (ref) {
      const entry = offeringStore.entries().get(ref)?.[0] as { file?: unknown } | undefined;
      if (typeof entry?.file === "string") wanted.add(entry.file);
    }
  }
  await Promise.all([...wanted].map((name) => fetchFile(name).catch(() => undefined)));
}

/** 某学期用哪份开课数据：[数据, 是否是参考学期（还没发布，用往年同季）] */
export function semesterOf(calendar: Calendar, term: Term): [Semester | null, boolean] {
  const wanted = semesterId(calendar, term);
  const semester = offeringStore.referenceFor(wanted);
  return [semester, semester !== null && semester.id !== wanted];
}

/** 选课时该看哪个学期：下学期的开课表发布了就是下学期，没发布就是本学期 */
export function upcomingTerm(calendar: Calendar): Term {
  const next = calendar.currentTerm + 1;
  return next <= 8 && offeringStore.entries().has(semesterId(calendar, next)) ? next : calendar.currentTerm;
}

/** 本学期到大四下已经发布了开课表的学期：{学期序号: Semester}（排课提醒「开课表里没有找到」用） */
export function publishedOfferings(calendar: Calendar): Record<number, Semester> {
  const found: Record<number, Semester> = {};
  for (let t = calendar.currentTerm; t <= 8; t++) {
    const s = offeringStore.get(semesterId(calendar, t));
    if (s) found[t] = s;
  }
  return found;
}

/** 组件里用：下载需要的学期，下载完成后让组件重新渲染。返回 ready 和一个递增的版本号。 */
export function useOfferings(calendar: Calendar | null, terms: Term[]): { ready: boolean; version: number } {
  const [version, setVersion] = useState(0);
  const [ready, setReady] = useState(false);
  const key = terms.join(",");
  useEffect(() => {
    if (!calendar) return;
    let alive = true;
    setReady(false);
    ensureOfferings(calendar, terms).finally(() => {
      if (alive) {
        setReady(true);
        setVersion((v) => v + 1);
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendar?.enrollmentYear, calendar?.currentTerm, key]);
  return { ready, version };
}

/** 课程索引（courses.json：全部学期开课表按课程号合并，只有名称、学分、类别）：导入教务数据时按课程号查学分用。
 *  只下载一次；拿不到（没网、还没生成）时返回 null，导入照样进行，查不到学分的课会让同学手填。 */
let courseIndex: Promise<CourseIndex | null> | null = null;
export function loadCourseIndex(): Promise<CourseIndex | null> {
  courseIndex ??= fetch(BASE + "courses.json")
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((raw) => CourseIndex.fromJson(raw))
    .catch(() => {
      courseIndex = null; // 下次再试
      return null;
    });
  return courseIndex;
}
