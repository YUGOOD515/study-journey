// 第二版样稿（选课重做）：node docs/design/build-v2.mjs
// 课程和学分用测试数据（不含成绩），通识选修和经法管融通用 2026-2027-1 的真实开课表。
import { readFileSync, writeFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const s = JSON.parse(read("../../web/test/golden/plan-state.json"));
const offered = JSON.parse(read("../../public/static/data/offerings/2026-2027-1.json"));
const index = JSON.parse(read("../../public/static/data/offerings/courses.json"));
const p = s.program;
const st = { 已修读: "done", 正在修读: "doing", 计划修读: "plan" };

// 样例里通识选修已经超额、必修也都排好了，看不出选课的样子：去掉几门、拿出两门
const DROP = new Set(["计算机网络", "商法与企业经营管理", "税法（税）", "生活中的经济学"]);
const UNPLACE = new Set(["学年论文", "金融风险管理"]);

const groupOf = (c) => (c.nature === "必修" ? "required" : c.category === "major_platform" && c.nature === "经法管融通" ? "interdisciplinary" : "elective");
const courses = [...Object.values(p.courses), ...Object.values(s.custom).filter((c) => !p.courses[c.code])].filter((c) => !DROP.has(c.name)).map((c) => {
  const r = UNPLACE.has(c.name) ? null : s.records[c.code];
  return { code: c.code, name: c.name, cat: c.nature === "跨专业" ? "general_education" : c.category, type: groupOf(c), cr: c.credits,
    hint: c.offeredTerm, term: r?.term ?? null, st: st[r?.status] ?? "none" };
});

const DAY = "一二三四五六日";
const span = (ps) => (ps.length > 1 ? `${ps[0]}–${ps.at(-1)}` : `${ps[0]}`);
const bySection = Map.groupBy(offered.sections, (x) => x.code);
const taken = new Set(courses.map((c) => c.code));
const info = index.courses ?? index;
for (const c of Object.values(offered.courses)) {
  const mod = (c.modules?.["2024"] || c.modules?.default)?.replace("“四史”", "“五史”");
  const credits = c.credits || info[c.code]?.credits;
  if (!mod || taken.has(c.code) || !credits || !bySection.has(c.code)) continue;
  const inter = mod.includes("经法管融通");
  courses.push({ code: c.code, name: c.name, cat: inter ? "major_platform" : "general_education", type: inter ? "interdisciplinary" : "elective", cr: credits,
    hint: null, term: null, st: "none", offer: true, mod: inter ? null : mod,
    secs: bySection.get(c.code).slice(0, 4).map((x) => [x.teachers?.join("、") || x.platform || "老师待定", x.meetings.map((m) => `周${DAY[m.day - 1]} ${span(m.periods)}`).join("、") || "不排时间"]),
    n: bySection.get(c.code).length });
}
const cats = p.categoryOrder.map((code) => {
  const buckets = p.requirements.filter((r) => r.category === code).map((r) => ({ type: r.type, req: r.credits }));
  return { code, name: p.categoryNames[code], req: buckets.reduce((n, b) => n + b.req, 0), buckets };
});
const data = JSON.stringify({ cats, courses });
for (const [from, to] of [["template-v2.html", "2026-12-24-choose.html"], ["template-v3.html", "2026-12-24-timeline.html"]]) {
  writeFileSync(new URL(to, import.meta.url), read(from).replace("/*DATA*/", () => data));
}
const g = {};
for (const c of courses) (g[`${c.cat}:${c.type}`] ??= { placed: 0, pool: 0 })[c.term === null ? "pool" : "placed"] += c.term === null ? 1 : c.cr;
console.log(g, Object.fromEntries(Object.entries(Object.groupBy(courses.filter((c) => c.mod), (c) => c.mod)).map(([k, v]) => [k, v.length])));
console.log(courses.filter((c) => c.offer).slice(0, 3));
