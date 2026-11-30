"""站内问卷的校验、限流和存储。"""
from __future__ import annotations

import hashlib
import re
from collections.abc import Mapping
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    import sqlite3

GRADES: tuple[str, ...] = ("大一", "大二", "大三", "大四", "其他")
WOULD_USE: tuple[str, ...] = ("会", "可能", "不会")
USEFUL_OPTIONS: dict[str, str] = {
    "import": "从教务系统一键导入",  # 本地优先版（web/）新增；选项和 web/src/feedback/survey.ts 保持一致
    "plan": "四年规划里拖课排学期",
    "credits": "学分进度和「还差多少」",
    "search": "搜课（含培养方案以外的课）",
    "sections": "学期课表里挑教学班",
    "auto": "自动排课",
    "slot": "点课表空格找课",
}
RATE_LIMIT = 10
COLUMNS: tuple[str, ...] = (
    "created_at", "mode", "grade", "major", "rating", "useful", "would_use",
    "confusing", "wish", "contact", "page", "client_id", "user_agent", "ip_hash",
)
SCHEMA_SQL = f"""CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    mode TEXT NOT NULL,
    grade TEXT NOT NULL,
    major TEXT NOT NULL,
    rating INTEGER NOT NULL,
    useful TEXT NOT NULL,
    would_use TEXT NOT NULL,
    confusing TEXT NOT NULL,
    wish TEXT NOT NULL,
    contact TEXT NOT NULL,
    page TEXT NOT NULL,
    client_id TEXT NOT NULL,
    user_agent TEXT NOT NULL,
    ip_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_ip_time ON feedback (ip_hash, created_at);

-- 两个请求可能同时通过计数检查，写入时再判一次。
CREATE TRIGGER IF NOT EXISTS feedback_hourly_limit
BEFORE INSERT ON feedback
WHEN (SELECT COUNT(*) FROM feedback
      WHERE ip_hash = NEW.ip_hash
        AND created_at >= strftime('%Y-%m-%dT%H:%M:%SZ', NEW.created_at, '-1 hour')) >= {RATE_LIMIT}
BEGIN
    SELECT RAISE(IGNORE);
END;
"""
INSERT_SQL = f"INSERT INTO feedback ({', '.join(COLUMNS)}) VALUES ({', '.join('?' for _ in COLUMNS)})"
RECENT_SQL = "SELECT COUNT(*) AS n FROM feedback WHERE ip_hash = ? AND created_at >= ?"
EXPORT_HEADERS = {
    "id": "编号", "created_at": "提交时间（UTC）", "grade": "年级", "major": "专业",
    "rating": "评分", "useful": "有用的功能", "would_use": "会不会再用",
    "confusing": "哪里卡住了", "wish": "希望改进什么", "contact": "联系方式",
    "page": "提交页面", "mode": "运行模式", "client_id": "客户端标识", "user_agent": "浏览器信息",
}
FORMAT_ERROR = "提交格式不对，请刷新后再试"
STORAGE_ERROR = "反馈暂时无法保存"
LIMIT_ERROR = "提交太频繁了，过一会儿再试"
_CONTROLS = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


class FeedbackError(ValueError):
    def __init__(self, message: str, field: str | None = None):
        super().__init__(message)
        self.message = message
        self.field = field


class RateLimitedError(Exception):
    """并发请求在写入时已达到每小时上限。"""


def error_body(message: str, field: str | None = None) -> dict:
    return {"ok": False, "error": message, "field": field}


def is_spam(payload: Mapping) -> bool:
    website = payload.get("website")
    return isinstance(website, str) and bool(website)


def _string(payload: Mapping, field: str) -> str:
    value = payload.get(field, "")
    if value is None and field == "major":
        return ""
    if not isinstance(value, str):
        raise FeedbackError("请填写文字", field)
    return _CONTROLS.sub("", value)


def validate(payload: object) -> dict:
    if not isinstance(payload, dict):
        raise FeedbackError(FORMAT_ERROR)
    grade = payload.get("grade")
    if grade not in GRADES:
        raise FeedbackError("请选择年级", "grade")
    rating = payload.get("rating")
    if isinstance(rating, str) and re.fullmatch(r"0*[1-5]", rating):
        rating = int(rating[-1])
    if type(rating) is not int or not 1 <= rating <= 5:
        raise FeedbackError("请给一个 1–5 的评分", "rating")
    would_use = payload.get("would_use")
    if would_use not in WOULD_USE:
        raise FeedbackError("请选择会不会再用", "would_use")
    useful = payload.get("useful")
    if useful is None:
        useful = []
    if not isinstance(useful, list) or any(
        not isinstance(key, str) or key not in USEFUL_OPTIONS for key in useful
    ):
        raise FeedbackError("请选择列表里的功能", "useful")

    clean = {
        "grade": grade, "rating": rating, "would_use": would_use,
        "useful": [key for key in USEFUL_OPTIONS if key in useful],
    }
    for field, label, limit in (
        ("major", "专业", 40), ("confusing", "哪里卡住了", 1000),
        ("wish", "希望改进什么", 1000), ("contact", "联系方式", 60),
    ):
        value = _string(payload, field).strip()
        if len(value) > limit:
            raise FeedbackError(f"「{label}」最多 {limit} 字", field)
        clean[field] = value
    clean["page"] = _string(payload, "page")
    clean["client_id"] = _string(payload, "client_id")
    _string(payload, "website")
    return clean


def _utc_string(now: datetime) -> str:
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    return now.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def since_for(now: datetime) -> str:
    return _utc_string(now - timedelta(hours=1))


def build_record(clean: dict, *, page: str, client_id: str, user_agent: str, ip: str,
                 secret: str, mode: str, now: datetime) -> dict:
    return {
        "created_at": _utc_string(now), "mode": mode, "grade": clean["grade"],
        "major": clean["major"], "rating": clean["rating"], "useful": ",".join(clean["useful"]),
        "would_use": clean["would_use"], "confusing": clean["confusing"], "wish": clean["wish"],
        "contact": clean["contact"], "page": _CONTROLS.sub("", page)[:200],
        "client_id": re.sub(r"[^A-Za-z0-9-]", "", client_id)[:40],
        "user_agent": _CONTROLS.sub("", user_agent)[:300],
        "ip_hash": hashlib.sha256(f"{secret}|{ip}".encode()).hexdigest()[:16] if ip else "",
    }


def handle(payload: object, *, page_fallback: str, user_agent: str, ip: str, secret: str,
           mode: str, now: datetime) -> tuple[int, dict, dict | None]:
    if isinstance(payload, dict) and is_spam(payload):
        return 201, {"ok": True}, None
    try:
        clean = validate(payload)
    except FeedbackError as exc:
        return 400, error_body(exc.message, exc.field), None
    record = build_record(
        clean, page=clean["page"] if "page" in payload else page_fallback,
        client_id=clean["client_id"], user_agent=user_agent, ip=ip, secret=secret, mode=mode, now=now,
    )
    return 201, {"ok": True}, record


class SqliteFeedbackStore:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as db:
            db.executescript(SCHEMA_SQL)

    def _connect(self) -> sqlite3.Connection:
        import sqlite3

        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        return db

    def save(self, record: dict) -> None:
        with closing(self._connect()) as db, db:
            cursor = db.execute(INSERT_SQL, [record[c] for c in COLUMNS])
            if cursor.rowcount == 0:
                raise RateLimitedError

    def count_recent(self, ip_hash: str, since: str) -> int:
        with closing(self._connect()) as db:
            return db.execute(RECENT_SQL, (ip_hash, since)).fetchone()[0]

    def rows(self) -> list[dict]:
        with closing(self._connect()) as db:
            return [dict(row) for row in db.execute("SELECT * FROM feedback ORDER BY id")]


async def d1_count_recent(db: Any, ip_hash: str, since: str) -> int:
    count = await db.prepare(RECENT_SQL).bind(ip_hash, since).first("n")
    return int(count) if count is not None else 0


async def d1_save(db: Any, record: dict) -> None:
    result = await db.prepare(INSERT_SQL).bind(*[record[c] for c in COLUMNS]).run()
    meta = result.get("meta") if isinstance(result, dict) else getattr(result, "meta", None)
    changes = meta.get("changes") if isinstance(meta, dict) else getattr(meta, "changes", None)
    if changes == 0:
        raise RateLimitedError
