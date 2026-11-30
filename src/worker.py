"""Cloudflare 演示版入口。在进入同步 Flask 应用前处理问卷和开课数据。"""
from __future__ import annotations

import json
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlparse

from workers import Response, WorkerEntrypoint, wsgi

from study_journey import create_app
from study_journey.models import feedback
from study_journey.models.plan import calendar_for
from study_journey.models.offerings import OfferingStore, memory_loader

OFFERINGS_PATH = "/static/data/offerings/"
files: dict[str, str] = {}
store = OfferingStore([memory_loader(files)])
app = create_app({"MODE": "demo", "SESSION_COOKIE_SECURE": True, "FEEDBACK_DB": None})
app.extensions["offerings"] = store


async def read_asset(env, origin: str, name: str) -> str | None:
    res = await env.ASSETS.fetch(origin + OFFERINGS_PATH + name)
    return await res.text() if res.ok else None


async def preload(env, url: str) -> None:
    """Load the manifest, the semesters for current term .. term 8, and the term asked for (?term=N)."""
    parsed = urlparse(url)
    origin = f"{parsed.scheme}://{parsed.netloc}"
    if "manifest.json" not in files:
        text = await read_asset(env, origin, "manifest.json")
        files["manifest.json"] = text or '{"schema_version": 1, "semesters": []}'
        store.reset()
    calendar = calendar_for(app.config["ENROLLMENT_YEAR"])
    terms = set(range(calendar.current_term, 9))
    asked = parse_qs(parsed.query).get("term", [""])[0]
    if asked.isdigit() and 1 <= int(asked) <= 8:
        terms.add(int(asked))
    for term in sorted(terms):
        semester = store.reference_id(calendar.semester_id(term))
        entry = store.entries().get(semester, ({}, None))[0] if semester else {}
        name = entry.get("file")
        if name and name not in files:
            files[name] = await read_asset(env, origin, name) or ""


def json_response(body: dict, status: int) -> Response:
    return Response(json.dumps(body, ensure_ascii=False), status=status,
                    headers={"Content-Type": "application/json; charset=utf-8"})


async def handle_feedback(request, env) -> Response:
    db = getattr(env, "FEEDBACK_DB", None)
    if db is None:
        return json_response(feedback.error_body(feedback.STORAGE_ERROR), 503)
    try:
        payload = await request.json()
        if hasattr(payload, "to_py"):
            payload = payload.to_py()
    except Exception:
        payload = None
    now = datetime.now(UTC)
    status, body, record = feedback.handle(
        payload, page_fallback="", user_agent=request.headers.get("User-Agent") or "",
        ip=request.headers.get("CF-Connecting-IP") or "",
        secret=getattr(env, "SECRET_KEY", None) or app.secret_key, mode="cloudflare", now=now,
    )
    if record is not None:
        try:
            count = await feedback.d1_count_recent(db, record["ip_hash"], feedback.since_for(now))
            if count >= feedback.RATE_LIMIT:
                return json_response(feedback.error_body(feedback.LIMIT_ERROR), 429)
            await feedback.d1_save(db, record)
        except feedback.RateLimitedError:
            return json_response(feedback.error_body(feedback.LIMIT_ERROR), 429)
        except Exception as exc:
            print(f"问卷写入 D1 失败（{type(exc).__name__}）")
            return json_response(feedback.error_body(feedback.STORAGE_ERROR), 500)
    return json_response(body, status)


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        if request.method == "POST" and urlparse(request.url).path == "/feedback":
            return await handle_feedback(request, self.env)
        secret = getattr(self.env, "SECRET_KEY", None)
        if secret:
            app.secret_key = secret
        if not urlparse(request.url).path.startswith("/static/"):
            await preload(self.env, request.url)
        return await wsgi.fetch(app, request, self.env)
