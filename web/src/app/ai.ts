// AI 补录的浏览器部分：人机验证（Cloudflare Turnstile）、设备令牌、压缩截图、调用 Worker 的 /ai/*。
// 设备令牌存在 localStorage（30 天有效），换浏览器或清数据后重新做一次人机验证。
import { AI_MAX_IMAGE_CHARS, type AiCourse } from "../domain/ai-import";

const TOKEN_KEY = "sj-ai-token";
/** Turnstile 站点密钥（公开的）。开发时用 Cloudflare 的测试密钥（永远通过），正式构建用 VITE_TURNSTILE_SITEKEY。 */
export const TURNSTILE_SITEKEY: string =
  import.meta.env.VITE_TURNSTILE_SITEKEY || (import.meta.env.DEV ? "1x00000000000000000000AA" : "");

export class AiError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "AiError";
  }
}

export function savedToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
function saveToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch { /* 无痕模式：这次会话里还能用，下次重新验证 */ }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new AiError("连不上学旅的服务器，检查一下网络再试。", "network");
  }
  const body = (await res.json().catch(() => null)) as ({ ok?: boolean; error?: string; code?: string } & T) | null;
  if (!res.ok || !body?.ok) {
    if (res.status === 404 || !body) throw new AiError("这个网址的学旅还不支持 AI 补录。", "unsupported");
    if (body.code === "token") saveToken(null);
    throw new AiError(body.error || "AI 补录出错了。", body.code || "error");
  }
  return body;
}

export interface AiStatus { enabled: boolean; valid: boolean; remaining: number; limit: number }

export function aiStatus(): Promise<AiStatus> {
  const token = savedToken();
  return call<AiStatus>("/ai/status", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
}

/** 人机验证通过后换一个设备令牌 */
export async function startSession(turnstile: string): Promise<{ remaining: number }> {
  const r = await call<{ token: string; remaining: number }>("/ai/session", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnstile }),
  });
  saveToken(r.token);
  return r;
}

export async function recognize(text: string, images: string[]): Promise<{ courses: AiCourse[]; remaining: number; truncated: boolean }> {
  const token = savedToken();
  if (!token) throw new AiError("需要先做一次人机验证。", "token");
  return call("/ai/recognize", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, images }),
  });
}

// ---------- Turnstile ----------

interface Turnstile {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  remove(id: string): void;
}
declare global { interface Window { turnstile?: Turnstile } }

let script: Promise<Turnstile> | null = null;

function loadTurnstile(): Promise<Turnstile> {
  script ??= new Promise<Turnstile>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile")));
    s.onerror = () => { script = null; reject(new Error("turnstile")); };
    document.head.appendChild(s);
  });
  return script;
}

/** 在 el 里放人机验证；通过后回调验证结果。返回清理函数。 */
export function mountTurnstile(el: HTMLElement, onPass: (answer: string) => void, onError: (message: string) => void): () => void {
  let id: string | null = null;
  let gone = false;
  loadTurnstile()
    .then((t) => {
      if (gone) return;
      id = t.render(el, {
        sitekey: TURNSTILE_SITEKEY, action: "ai-import", language: "zh-cn", appearance: "interaction-only",
        callback: onPass,
        "error-callback": () => onError("人机验证加载失败，刷新页面再试一次。"),
        "expired-callback": () => onError("人机验证过期了，刷新页面再试一次。"),
      });
    })
    .catch(() => onError("人机验证加载不出来（可能是网络拦截了 challenges.cloudflare.com）。"));
  return () => {
    gone = true;
    if (id && window.turnstile) window.turnstile.remove(id);
  };
}

// ---------- 截图 ----------

/** 把截图缩到最长边 2000 像素、转成 JPEG，保证在上限以内（课表截图这个尺寸足够看清）。 */
export async function compressImage(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new AiError("这张图片打不开，请用 PNG 或 JPG 截图。", "image");
  });
  for (const [side, quality] of [[2000, 0.85], [1600, 0.75], [1200, 0.7]] as const) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff"; // 透明背景的 PNG 转 JPEG 不变黑
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= AI_MAX_IMAGE_CHARS) {
      bitmap.close();
      return url;
    }
  }
  bitmap.close();
  throw new AiError("这张截图太大了，请截小一点。", "image");
}
