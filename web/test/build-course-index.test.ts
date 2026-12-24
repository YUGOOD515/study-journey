import { expect, it, vi } from "vitest";

const fs = await vi.importActual<{
  mkdtempSync(prefix: string): string;
  readFileSync(file: string, encoding: "utf8"): string;
  rmSync(file: string, options: { recursive: boolean; force: boolean }): void;
  writeFileSync(file: string, data: string, encoding: "utf8"): void;
}>("node:fs");
const { tmpdir } = await vi.importActual<{ tmpdir(): string }>("node:os");
const { join } = await vi.importActual<{ join(...paths: string[]): string }>("node:path");
const { writeCourseIndex } = await vi.importActual<{ writeCourseIndex(directory: string): Promise<void> }>(
  "../scripts/build-course-index.mjs",
);

it("从乱序学期文件生成稳定索引，课程字段取最新学期，模块逐键合并", async () => {
  const directory = fs.mkdtempSync(join(tmpdir(), "study-journey-courses-"));
  const earlier = { semester: "2025-2026-1", file: "fall.json", updated: "2026-10-22" };
  const later = { semester: "2025-2026-2", file: "spring.json", updated: "2026-10-21" };
  const latest = { semester: "2026-2027-1", file: "next-fall.json", updated: "2026-10-20" };
  const files = {
    "manifest.json": { schema_version: 1, semesters: [later, latest, earlier] },
    [earlier.file]: { semester: earlier.semester, courses: {
      B0900190: { name: "旧名", credits: 4, category: "专业教育课程", attribute: "选修",
        modules: { "2022": "旧方案", "2024": "旧模块" } },
    } },
    [later.file]: { semester: later.semester, courses: {
      B0900190: { name: "操作系统", credits: 3, category: null, attribute: "必修",
        modules: { "2024": "新模块", default: "通用模块" } },
      B0200000: { name: "缺省学分的课" },
    } },
    [latest.file]: { semester: latest.semester, courses: {
      B0900190: { name: "操作系统（新版）", attribute: "补修", modules: { default: "新版通用模块" } },
    } },
  };
  try {
    for (const [file, data] of Object.entries(files)) {
      fs.writeFileSync(join(directory, file), JSON.stringify(data), "utf8");
    }
    const indexPath = join(directory, "courses.json");
    await writeCourseIndex(directory);
    const first = fs.readFileSync(indexPath, "utf8");
    const result = JSON.parse(first);
    expect(Object.keys(result.courses)).toEqual(["B0200000", "B0900190"]);
    expect(result).toEqual({
      schema_version: 1, generated: earlier.updated, courses: {
        B0200000: { name: "缺省学分的课", credits: 0, category: null, attribute: null,
          modules: {}, semesters: [later.semester] },
        B0900190: { name: "操作系统（新版）", credits: 3, category: null, attribute: "补修",
          modules: { "2022": "旧方案", "2024": "新模块", default: "新版通用模块" },
          semesters: [earlier.semester, later.semester, latest.semester],
          past_credits: { [earlier.semester]: 4 } },
      },
    });
    expect(first).toBe(JSON.stringify(result) + "\n");
    await writeCourseIndex(directory);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(first);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
