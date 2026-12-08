// WorkBuddy 发布适配层：静态托管学旅 web/dist + History 路由 SPA 回退 + 本地问卷存储。
// 与 Cloudflare 正式站并存，互不影响。运行：node server.mjs（监听 $PORT，绑定 0.0.0.0）
// 静态文件由 `node sync.mjs` 从 ../dist 同步到 ./site；问卷写到 ./data/feedback.jsonl。
import { createServer } from "node:http";
import { appendFile, copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash, timingSafeEqual } from "node:crypto";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const SITE = resolve(ROOT, "site");
const DATA_DIR = join(ROOT, "data");
const DATA_FILE = join(DATA_DIR, "feedback.jsonl");
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";

// 只读导出：GET /feedback/export?key=...（默认原样返回 jsonl，&format=json 返回数组）。
// 密钥可用环境变量 FEEDBACK_EXPORT_KEY 覆盖；没配或不对一律 404，不对外暴露这个接口的存在。
const EXPORT_KEY = process.env.FEEDBACK_EXPORT_KEY || "MwHA-wwlT08i3lzPwO6ypcWrLOFE07Tp";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

// 校验规则与 web/src/feedback/survey.ts 保持一致，前端弹窗的行为不变。
const GRADES = ["大一", "大二", "大三", "大四", "其他"];
const WOULD_USE = ["会", "可能", "不会"];
const USEFUL_KEYS = ["import", "plan", "credits", "search", "sections", "auto", "slot"];
const RATE_LIMIT = 10;
const FORMAT_ERROR = "提交格式不对，请刷新后再试";
const STORAGE_ERROR = "反馈暂时无法保存";
const LIMIT_ERROR = "提交太频繁了，过一会儿再试";

class SurveyError extends Error {
  constructor(message, field = null) {
    super(message);
    this.field = field;
  }
}
const stripControls = (s) => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
const charLength = (s) => [...s].length;
const clip = (s, n) => [...s].slice(0, n).join("");
const utcString = (d) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

function text(p, field) {
  const v = p[field] ?? "";
  if (typeof v !== "string") throw new SurveyError("请填写文字", field);
  return stripControls(v);
}

function validate(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new SurveyError(FORMAT_ERROR);
  const p = payload;
  if (typeof p.grade !== "string" || !GRADES.includes(p.grade)) throw new SurveyError("请选择年级", "grade");
  let rating = p.rating;
  if (typeof rating === "string" && /^0*[1-5]$/.test(rating)) rating = Number(rating);
  if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new SurveyError("请给一个 1–5 的评分", "rating");
  }
  if (typeof p.would_use !== "string" || !WOULD_USE.includes(p.would_use)) {
    throw new SurveyError("请选择会不会再用", "would_use");
  }
  const useful = p.useful ?? [];
  if (!Array.isArray(useful) || useful.some((k) => typeof k !== "string" || !USEFUL_KEYS.includes(k))) {
    throw new SurveyError("请选择列表里的功能", "useful");
  }
  const clean = {
    grade: p.grade, rating, would_use: p.would_use,
    useful: USEFUL_KEYS.filter((k) => useful.includes(k)),
    major: "", confusing: "", wish: "", contact: "", page: "", client_id: "",
  };
  for (const [field, label, limit] of [
    ["major", "专业", 40], ["confusing", "哪里卡住了", 1000],
    ["wish", "希望改进什么", 1000], ["contact", "联系方式", 60],
  ]) {
    const value = text(p, field).trim();
    if (charLength(value) > limit) throw new SurveyError(`「${label}」最多 ${limit} 字`, field);
    clean[field] = value;
  }
  clean.page = clip(text(p, "page"), 200);
  clean.client_id = text(p, "client_id").replace(/[^A-Za-z0-9-]/g, "").slice(0, 40);
  text(p, "website");
  return clean;
}

const json = (res, status, body) => {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "X-Content-Type-Options": "nosniff",
  });
  res.end(data);
};
const fail = (res, status, error, field = null) => json(res, status, { ok: false, error, field });

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  const raw = (typeof fwd === "string" ? fwd.split(",")[0] : "") || req.socket.remoteAddress || "";
  return raw.trim();
}
const hashIp = (ip) => (ip ? createHash("sha256").update(`study-journey-feedback|${ip}`).digest("hex").slice(0, 16) : "");

// 串行写入，避免并发时计数与追加交错。
let writeQueue = Promise.resolve();
async function saveFeedback(record) {
  await mkdir(DATA_DIR, { recursive: true });
  let recent = 0;
  try {
    const content = await readFile(DATA_FILE, "utf8");
    const since = Date.now() - 3600_000;
    for (const row of content.trim().split("\n")) {
      if (!row) continue;
      try {
        const prev = JSON.parse(row);
        if (prev.ip_hash === record.ip_hash && Date.parse(prev.created_at) >= since) recent++;
      } catch { /* 跳过坏行 */ }
    }
  } catch { /* 文件还不存在 */ }
  if (recent >= RATE_LIMIT) return { limited: true };
  await appendFile(DATA_FILE, JSON.stringify(record) + "\n", "utf8");
  return { limited: false };
}

async function handleFeedback(req, res) {
  let body = "";
  try {
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 64 * 1024) return fail(res, 413, FORMAT_ERROR);
    }
  } catch {
    return fail(res, 400, FORMAT_ERROR);
  }
  let payload;
  try {
    payload = JSON.parse(body || "null");
  } catch {
    return fail(res, 400, FORMAT_ERROR);
  }
  // 蜜罐：静默丢弃，不落盘。
  if (payload && typeof payload === "object" && typeof payload.website === "string" && payload.website !== "") {
    return json(res, 201, { ok: true });
  }
  let clean;
  try {
    clean = validate(payload);
  } catch (e) {
    if (e instanceof SurveyError) return fail(res, 400, e.message, e.field);
    return fail(res, 400, FORMAT_ERROR);
  }
  const record = {
    created_at: utcString(new Date()), mode: "workbuddy",
    grade: clean.grade, major: clean.major, rating: clean.rating,
    useful: clean.useful.join(","), would_use: clean.would_use,
    confusing: clean.confusing, wish: clean.wish, contact: clean.contact,
    page: clean.page, client_id: clean.client_id,
    user_agent: clip(stripControls(String(req.headers["user-agent"] ?? "")), 300),
    ip_hash: hashIp(clientIp(req)),
  };
  const task = writeQueue.then(() => saveFeedback(record));
  writeQueue = task.catch(() => {});
  try {
    const result = await task;
    if (result.limited) return fail(res, 429, LIMIT_ERROR);
    return json(res, 201, { ok: true });
  } catch {
    return fail(res, 500, STORAGE_ERROR);
  }
}

// 启动时把已有的 feedback.jsonl 复制一份到 data/backup/，容器重建或误操作前至少留个底。
async function backupOnBoot() {
  try {
    const info = await stat(DATA_FILE);
    if (!info.isFile() || info.size === 0) return;
    const dir = join(DATA_DIR, "backup");
    await mkdir(dir, { recursive: true });
    const name = `feedback-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
    await copyFile(DATA_FILE, join(dir, name));
    console.log(`feedback 备份：${name}（${info.size} 字节）`);
  } catch {
    /* 还没有数据文件 */
  }
}

function exportKeyOk(provided) {
  if (!EXPORT_KEY) return false;
  const a = createHash("sha256").update(String(provided ?? "")).digest();
  const b = createHash("sha256").update(EXPORT_KEY).digest();
  return timingSafeEqual(a, b);
}

async function handleExport(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") return fail(res, 405, "只接受 GET");
  if (!exportKeyOk(url.searchParams.get("key"))) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("404 Not Found");
    return;
  }
  let content = "";
  try {
    content = await readFile(DATA_FILE, "utf8");
  } catch {
    /* 还没有数据文件，按空导出 */
  }
  if (url.searchParams.get("format") === "json") {
    const records = [];
    for (const row of content.split("\n")) {
      if (!row) continue;
      try { records.push(JSON.parse(row)); } catch { /* 跳过坏行 */ }
    }
    return json(res, 200, { ok: true, count: records.length, records });
  }
  const body = Buffer.from(content, "utf8");
  res.writeHead(200, {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Content-Length": body.length,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

async function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname).replace(/^\/+/, "");
  } catch {
    res.writeHead(400); res.end("Bad Request"); return;
  }
  const target = resolve(SITE, rel || "index.html");
  if (target !== SITE && !target.startsWith(SITE + sep)) {
    res.writeHead(403); res.end("Forbidden"); return;
  }
  let info = null;
  try { info = await stat(target); } catch { /* 不存在 */ }
  if (info?.isFile()) {
    const type = MIME[extname(target).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": info.size,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
    });
    if (req.method === "HEAD") { res.end(); return; }
    createReadStream(target).pipe(res);
    return;
  }
  // History API 路由（/timetable、/import、/plan 等）统一回退到 index.html。
  if (!extname(pathname)) {
    const html = join(SITE, "index.html");
    const s = await stat(html).catch(() => null);
    if (s?.isFile()) {
      const buf = await readFile(html);
      res.writeHead(200, {
        "Content-Type": MIME[".html"],
        "Content-Length": buf.length,
        "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : buf);
      return;
    }
  }
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("404 Not Found");
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const pathname = url.pathname;
  if (pathname === "/feedback/export") {
    handleExport(req, res, url);
    return;
  }
  if (pathname === "/feedback") {
    if (req.method !== "POST") return fail(res, 405, "只接受 POST");
    handleFeedback(req, res);
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405); res.end(); return;
  }
  serveStatic(req, res, pathname);
});

backupOnBoot().finally(() => {
  server.listen(PORT, HOST, () => {
    console.log(`study-journey (workbuddy) listening on ${HOST}:${PORT}`);
  });
});
