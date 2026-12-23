import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function buildCourseIndex(manifest, semesters) {
  const courses = new Map();
  const creditsBySemester = new Map();
  let generated = "";
  const entries = [...manifest.semesters].sort((a, b) => a.semester.localeCompare(b.semester));
  for (const { semester, file, updated } of entries) {
    if (updated > generated) generated = updated;
    for (const [code, course] of Object.entries(semesters.get(file).courses)) {
      const previous = courses.get(code);
      if (course.credits) creditsBySemester.set(code, { ...creditsBySemester.get(code), [semester]: course.credits });
      courses.set(code, {
        name: course.name ?? code,
        // 有些学期只有课程分类，缺学分时沿用最近一次有值的学期。
        credits: course.credits ?? previous?.credits ?? 0,
        category: course.category ?? null,
        attribute: course.attribute ?? null,
        modules: { ...previous?.modules, ...course.modules },
        semesters: [...(previous?.semesters ?? []), semester],
      });
    }
  }
  // 学分改过的课，另外记下和最新值不一样的学期，导入时按修读的学期取
  for (const [code, bySemester] of creditsBySemester) {
    const course = courses.get(code);
    const past = Object.entries(bySemester).filter(([, credits]) => credits !== course.credits);
    if (past.length) course.past_credits = Object.fromEntries(past);
  }
  return {
    schema_version: 1,
    generated,
    courses: Object.fromEntries([...courses.keys()].sort().map(code => [code, courses.get(code)])),
  };
}

export async function writeCourseIndex(directory) {
  const readJson = async (file) => JSON.parse(await readFile(resolve(directory, file), "utf8"));
  const manifest = await readJson("manifest.json");
  const semesters = new Map(await Promise.all(manifest.semesters.map(async ({ file }) => [file, await readJson(file)])));
  const index = buildCourseIndex(manifest, semesters);
  await writeFile(resolve(directory, "courses.json"), JSON.stringify(index) + "\n", "utf8");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeCourseIndex(fileURLToPath(new URL("../../public/static/data/offerings/", import.meta.url)));
}
