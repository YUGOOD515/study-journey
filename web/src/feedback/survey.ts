// 站内问卷的题目选项和校验规则：前端弹窗和 worker/index.ts（POST /feedback）共用。
// 移植自 Flask 版 models/feedback.py；表结构见仓库根目录 scripts/feedback.sql（D1 study-journey-feedback）。
// 选项的 key 要和 models/feedback.py 的 USEFUL_OPTIONS 保持一致，导出 CSV 时靠它翻译成中文。

export const GRADES = ["大一", "大二", "大三", "大四", "其他"] as const;
export const WOULD_USE = ["会", "可能", "不会"] as const;
export const USEFUL_OPTIONS: Record<string, string> = {
  import: "从教务系统一键导入",
  plan: "四年规划里拖课排学期",
  credits: "学分进度和「还差多少」",
  search: "搜课（含培养方案以外的课）",
  sections: "学期课表里挑教学班",
  auto: "自动排课",
  slot: "点课表空格找课",
};
export const RATE_LIMIT = 10; // 同一 IP 每小时最多几条

export const FORMAT_ERROR = "提交格式不对，请刷新后再试";
export const STORAGE_ERROR = "反馈暂时无法保存";
export const LIMIT_ERROR = "提交太频繁了，过一会儿再试";

export interface SurveyAnswers {
  grade: string;
  major: string;
  rating: number;
  useful: string[];
  would_use: string;
  confusing: string;
  wish: string;
  contact: string;
  page: string;
  client_id: string;
}

export class SurveyError extends Error {
  constructor(message: string, readonly field: string | null = null) {
    super(message);
  }
}

const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
export const stripControls = (s: string) => s.replace(CONTROLS, "");
/** 按字符（不是 UTF-16 码元）计长度，和 Python 的 len 一致 */
const charLength = (s: string) => [...s].length;
const clip = (s: string, n: number) => [...s].slice(0, n).join("");

function text(payload: Record<string, unknown>, field: string): string {
  const value = payload[field] ?? "";
  if (typeof value !== "string") throw new SurveyError("请填写文字", field);
  return stripControls(value);
}

/** 蜜罐字段有内容 = 机器人：假装成功，什么都不存 */
export function isSpam(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const website = (payload as Record<string, unknown>).website;
  return typeof website === "string" && website !== "";
}

/** 校验问卷内容；不通过时抛 SurveyError（带上出错的题目，前端据此标红） */
export function validate(payload: unknown): SurveyAnswers {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new SurveyError(FORMAT_ERROR);
  const p = payload as Record<string, unknown>;
  const grade = p.grade;
  if (typeof grade !== "string" || !(GRADES as readonly string[]).includes(grade)) throw new SurveyError("请选择年级", "grade");
  let rating = p.rating;
  if (typeof rating === "string" && /^0*[1-5]$/.test(rating)) rating = Number(rating);
  if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new SurveyError("请给一个 1–5 的评分", "rating");
  }
  const wouldUse = p.would_use;
  if (typeof wouldUse !== "string" || !(WOULD_USE as readonly string[]).includes(wouldUse)) {
    throw new SurveyError("请选择会不会再用", "would_use");
  }
  const useful = p.useful ?? [];
  if (!Array.isArray(useful) || useful.some((k) => typeof k !== "string" || !(k in USEFUL_OPTIONS))) {
    throw new SurveyError("请选择列表里的功能", "useful");
  }
  const clean: SurveyAnswers = {
    grade, rating, would_use: wouldUse,
    useful: Object.keys(USEFUL_OPTIONS).filter((k) => useful.includes(k)),
    major: "", confusing: "", wish: "", contact: "", page: "", client_id: "",
  };
  const limits = [["major", "专业", 40], ["confusing", "哪里卡住了", 1000], ["wish", "希望改进什么", 1000], ["contact", "联系方式", 60]] as const;
  for (const [field, label, limit] of limits) {
    const value = text(p, field).trim();
    if (charLength(value) > limit) throw new SurveyError(`「${label}」最多 ${limit} 字`, field);
    clean[field] = value;
  }
  clean.page = clip(text(p, "page"), 200);
  clean.client_id = text(p, "client_id").replace(/[^A-Za-z0-9-]/g, "").slice(0, 40);
  text(p, "website");
  return clean;
}

export const COLUMNS = [
  "created_at", "mode", "grade", "major", "rating", "useful", "would_use",
  "confusing", "wish", "contact", "page", "client_id", "user_agent", "ip_hash",
] as const;
export type FeedbackRecord = Record<(typeof COLUMNS)[number], string | number>;

export function buildRecord(clean: SurveyAnswers, meta: { userAgent: string; ipHash: string; mode: string; now: Date }): FeedbackRecord {
  return {
    created_at: utcString(meta.now), mode: meta.mode, grade: clean.grade, major: clean.major, rating: clean.rating,
    useful: clean.useful.join(","), would_use: clean.would_use, confusing: clean.confusing, wish: clean.wish,
    contact: clean.contact, page: clean.page, client_id: clean.client_id,
    user_agent: clip(stripControls(meta.userAgent), 300), ip_hash: meta.ipHash,
  };
}

/** 2026-11-30T08:00:00Z（秒级，和 Flask 版写进 D1 的格式一致，限流触发器靠它比较） */
export const utcString = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
