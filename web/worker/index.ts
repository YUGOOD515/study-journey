// 学旅线上唯一的服务器代码：站内问卷 POST /feedback（写进 D1 study-journey-feedback），
// 和导入预览里的 AI 补录 /ai/*（见 ai.ts：人机验证、限次数、转发给 DeepSeek，不保存内容）。
// 其他请求全部交给静态资源（wrangler.jsonc 里 run_worker_first 只匹配这两处，别的路径根本不会进这里）。
// 同学的规划数据仍然只在浏览器里。
import {
  COLUMNS, FORMAT_ERROR, LIMIT_ERROR, RATE_LIMIT, STORAGE_ERROR, SurveyError,
  buildRecord, isSpam, utcString, validate,
} from "../src/feedback/survey";
import { handleAi, type AiEnv, type D1 } from "./ai";

// 只声明用到的那一点 D1 / 静态资源接口（D1 的见 ai.ts），省得引入整套 workers-types
interface Env extends AiEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  FEEDBACK_DB?: D1;
  /** 给 IP 加盐做哈希；没设置时用固定盐（只用于限流，D1 里不存原始 IP） */
  SECRET_KEY?: string;
}

const INSERT_SQL = `INSERT INTO feedback (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`;
const RECENT_SQL = "SELECT COUNT(*) AS n FROM feedback WHERE ip_hash = ? AND created_at >= ?";

const json = (body: object, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
const fail = (status: number, error: string, field: string | null = null) => json({ ok: false, error, field }, status);

async function hashIp(secret: string, ip: string): Promise<string> {
  if (!ip) return "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${secret}|${ip}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

async function handleFeedback(request: Request, env: Env): Promise<Response> {
  const db = env.FEEDBACK_DB;
  if (!db) return fail(503, STORAGE_ERROR);
  const payload: unknown = await request.json().catch(() => null);
  if (isSpam(payload)) return json({ ok: true }, 201);
  let clean;
  try {
    clean = validate(payload);
  } catch (e) {
    if (e instanceof SurveyError) return fail(400, e.message, e.field);
    return fail(400, FORMAT_ERROR);
  }
  const now = new Date();
  const record = buildRecord(clean, {
    userAgent: request.headers.get("User-Agent") ?? "",
    ipHash: await hashIp(env.SECRET_KEY || "study-journey-feedback", request.headers.get("CF-Connecting-IP") ?? ""),
    mode: "local-first",
    now,
  });
  try {
    const since = utcString(new Date(now.getTime() - 3600_000));
    const recent = await db.prepare(RECENT_SQL).bind(record.ip_hash, since).first("n");
    if (Number(recent ?? 0) >= RATE_LIMIT) return fail(429, LIMIT_ERROR);
    const result = await db.prepare(INSERT_SQL).bind(...COLUMNS.map((c) => record[c])).run();
    // 两个请求同时通过计数检查时，表上的触发器会忽略多出来的那条
    if (result.meta?.changes === 0) return fail(429, LIMIT_ERROR);
  } catch (e) {
    console.error(`问卷写入 D1 失败（${e instanceof Error ? e.name : typeof e}）`);
    return fail(500, STORAGE_ERROR);
  }
  return json({ ok: true }, 201);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/feedback") {
      if (request.method !== "POST") return fail(405, "只接受 POST");
      return handleFeedback(request, env);
    }
    if (path.startsWith("/ai/")) return handleAi(request, env, path);
    return env.ASSETS.fetch(request);
  },
};
