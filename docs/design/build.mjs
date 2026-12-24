// 用测试数据里的培养方案和课程安排拼出方向稿（不含成绩）：node docs/design/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
const at = (p) => new URL(p, import.meta.url);
const s = JSON.parse(readFileSync(at("../../web/test/golden/plan-state.json"), "utf8"));
const p = s.program;
const st = { 已修读: "done", 正在修读: "doing", 计划修读: "plan" };
const courses = [...Object.values(p.courses), ...Object.values(s.custom).filter((c) => !p.courses[c.code])].map((c) => {
  const r = s.records[c.code];
  const cross = c.nature === "跨专业";
  return { code: c.code, name: c.name, cat: cross ? "general_education" : c.category, nature: c.nature, cr: c.credits, hint: c.offeredTerm,
    bucket: c.nature === "必修" ? "required" : "elective", term: r?.term ?? null, st: st[r?.status] ?? "none" };
});
const cats = p.categoryOrder.map((code) => {
  const rs = p.requirements.filter((r) => r.category === code);
  const elective = rs.filter((r) => r.type !== "required").reduce((n, r) => n + r.credits, 0);
  const required = rs.filter((r) => r.type === "required").reduce((n, r) => n + r.credits, 0);
  return { code, name: p.categoryNames[code], req: required + elective, buckets: [{ type: "required", req: required }, { type: "elective", req: elective }] };
});
const html = readFileSync(at("template.html"), "utf8").replace("/*DATA*/", () => JSON.stringify({ cats, courses }));
writeFileSync(at("2026-12-24-directions.html"), html);
const t = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => courses.filter((c) => c.term === n).reduce((a, c) => a + c.cr, 0));
console.log(cats.map((c) => c.name + c.req), t, courses.filter((c) => c.term === null).length);
