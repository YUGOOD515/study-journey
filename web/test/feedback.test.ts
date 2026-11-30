// 问卷校验（src/feedback/survey.ts）和 worker 的 POST /feedback：规则对齐 Flask 版 tests 里的 models/feedback.py。
import { describe, expect, it } from "vitest";
import { buildRecord, isSpam, validate, SurveyError, utcString } from "../src/feedback/survey";
import worker from "../worker/index";

const ok = { grade: "大二", rating: 4, would_use: "会", useful: ["auto", "plan", "plan"], major: " 数字金融 ", page: "/timetable", client_id: "abc-123<>" };

describe("validate", () => {
  it("清洗合法提交：选项按固定顺序去重，文字去首尾空白，client_id 只留安全字符", () => {
    const c = validate(ok);
    expect(c.useful).toEqual(["plan", "auto"]);
    expect(c.major).toBe("数字金融");
    expect(c.client_id).toBe("abc-123");
    expect(c.confusing).toBe("");
  });
  it("评分接受 \"05\" 这样的字符串，拒绝 6、3.5、true", () => {
    expect(validate({ ...ok, rating: "05" }).rating).toBe(5);
    for (const rating of [6, 3.5, true, "x"]) expect(() => validate({ ...ok, rating })).toThrow(SurveyError);
  });
  it("缺必填项时指出是哪道题", () => {
    const field = (p: object) => { try { validate(p); } catch (e) { return (e as SurveyError).field; } return "none"; };
    expect(field({ ...ok, grade: "研一" })).toBe("grade");
    expect(field({ ...ok, would_use: undefined })).toBe("would_use");
    expect(field({ ...ok, useful: ["hack"] })).toBe("useful");
    expect(field({ ...ok, contact: 12 })).toBe("contact");
    expect(field({ ...ok, contact: "微".repeat(61) })).toBe("contact");
    expect(field([])).toBeNull();
  });
  it("按字符计长度：60 个 emoji 不算超长", () => {
    expect(validate({ ...ok, contact: "😀".repeat(60) }).contact).toHaveLength(120);
  });
  it("去掉控制字符", () => {
    expect(validate({ ...ok, wish: "a\u0000b\u0085c\nd" }).wish).toBe("abc\nd");
  });
  it("蜜罐", () => {
    expect(isSpam({ website: "x" })).toBe(true);
    expect(isSpam({ website: "" })).toBe(false);
  });
  it("记录：useful 用逗号拼，时间到秒", () => {
    const r = buildRecord(validate(ok), { userAgent: "UA", ipHash: "h", mode: "local-first", now: new Date("2026-11-30T08:00:00.123Z") });
    expect(r.useful).toBe("plan,auto");
    expect(r.created_at).toBe("2026-11-30T08:00:00Z");
    expect(utcString(new Date(0))).toBe("1970-01-01T00:00:00Z");
  });
});

// 假的 D1：记下写入的参数，可以模拟「已经达到上限」和「触发器忽略」
function fakeEnv(opts: { recent?: number; changes?: number } = {}) {
  const inserts: unknown[][] = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind: (...a: unknown[]) => { args = a; return stmt; },
        first: async () => opts.recent ?? 0,
        run: async () => { if (sql.startsWith("INSERT")) inserts.push(args); return { meta: { changes: opts.changes ?? 1 } }; },
      };
      return stmt;
    },
  };
  const env = { ASSETS: { fetch: async () => new Response("asset") }, FEEDBACK_DB: db };
  return { env, inserts };
}
const post = (body: unknown, method = "POST") =>
  new Request("https://x.dev/feedback", { method, body: method === "POST" ? JSON.stringify(body) : undefined, headers: { "CF-Connecting-IP": "1.2.3.4" } });

describe("worker POST /feedback", () => {
  it("合法提交写入 D1，IP 只存哈希", async () => {
    const { env, inserts } = fakeEnv();
    const res = await worker.fetch(post(ok), env);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(inserts).toHaveLength(1);
    const row = inserts[0]!;
    expect(row).toContain("local-first");
    expect(row.at(-1)).toMatch(/^[0-9a-f]{16}$/);
    expect(row).not.toContain("1.2.3.4");
  });
  it("校验失败返回 400 和出错的题目", async () => {
    const res = await worker.fetch(post({ ...ok, rating: 9 }), fakeEnv().env);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, field: "rating" });
  });
  it("机器人假装成功，不写库", async () => {
    const { env, inserts } = fakeEnv();
    expect((await worker.fetch(post({ website: "spam" }), env)).status).toBe(201);
    expect(inserts).toHaveLength(0);
  });
  it("每小时上限：计数超了或触发器忽略都返回 429", async () => {
    expect((await worker.fetch(post(ok), fakeEnv({ recent: 10 }).env)).status).toBe(429);
    expect((await worker.fetch(post(ok), fakeEnv({ changes: 0 }).env)).status).toBe(429);
  });
  it("GET /feedback 405；别的路径交给静态资源", async () => {
    const { env } = fakeEnv();
    expect((await worker.fetch(post(null, "GET"), env)).status).toBe(405);
    expect(await (await worker.fetch(new Request("https://x.dev/timetable"), env)).text()).toBe("asset");
  });
});
