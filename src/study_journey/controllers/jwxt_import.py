"""导入教务数据：书签脚本在同学自己已登录的教务页面里读数据，用 postMessage 交给 /import 页，
页面再把 JSON 发到这里预览、确认。服务器从头到尾不碰学校的登录凭据。"""
from __future__ import annotations

from functools import lru_cache
from urllib.parse import quote

from flask import Blueprint, current_app, flash, jsonify, redirect, render_template, request, session, url_for

from ..models.catalog import DATA_DIR, load_catalog
from ..models.demo_repository import BACKUP_KEY
from ..services.importers.jwxt import JwxtImportError, build_plan
from . import module_version, needs_import, repository
from .timeline import find_offered

bp = Blueprint("jwxt_import", __name__)
JWXT_ORIGIN = "https://jwxt.zuel.edu.cn"
JWXT_LOGIN = "https://jwxt.zuel.edu.cn/jsxsd/sso.jsp"  # 跳到学校统一身份认证
MAX_PAYLOAD = 512 * 1024
# 放在包里（.txt 会作为文本模块打包进 Cloudflare Worker；public/ 只是静态资源，Python 读不到）
BOOKMARKLET_SOURCE = DATA_DIR / "jwxt-bookmarklet.js.txt"


@lru_cache(maxsize=4)
def bookmarklet(origin: str) -> str:
    """把书签脚本源码变成 javascript: 链接：去掉整行注释和缩进，填入学旅自己的地址。"""
    lines = []
    for line in BOOKMARKLET_SOURCE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("//"):
            lines.append(line)
    code = "\n".join(lines).replace("__STUDY_JOURNEY_ORIGIN__", origin)
    return "javascript:" + quote(f"(()=>{{{code}\nsjRun();}})();", safe="")


def own_origin() -> str:
    return request.host_url.rstrip("/")


@bp.app_context_processor
def import_state():
    """顶栏和页面都要知道：能不能撤销导入、网页版是不是已经导入了自己的数据。"""
    if request.endpoint in (None, "static"):
        return {}
    repo = repository()
    return {"can_undo_import": repo.can_undo_import(), "demo_imported": bool(getattr(repo, "imported", False)),
            "needs_import": needs_import()}


def _context(**extra) -> dict:
    repo = repository()
    return {
        "catalog": load_catalog(), "calendar": repo.calendar,
        "is_demo": current_app.config["MODE"] == "demo",
        "jwxt_login": JWXT_LOGIN, "jwxt_origin": JWXT_ORIGIN, **extra,
    }


@bp.get("/import")
def page():
    return render_template("import.html", bookmarklet=bookmarklet(own_origin()), welcome=needs_import(), **_context())


def welcome():
    """网页版首页（还没导入时）：欢迎 + 导入引导。"""
    return render_template("import.html", bookmarklet=bookmarklet(own_origin()), welcome=True, **_context())


def _plan():
    if (request.content_length or 0) > MAX_PAYLOAD:
        raise JwxtImportError("数据太大了，不像是教务系统的页面。")
    raw = request.get_json(silent=True)
    repo = repository()
    return build_plan(raw, load_catalog(), repo.calendar, find_offered, module_version())


@bp.post("/import/preview")
def preview():
    try:
        plan = _plan()
    except JwxtImportError as e:
        return render_template("_import_error.html", message=str(e)), 422
    return render_template("_import_preview.html", plan=plan, **_context())


@bp.post("/import/apply")
def apply():
    try:
        plan = _plan()
    except JwxtImportError as e:
        return jsonify(error=str(e)), 422
    before = dict(session)
    repository().import_records(plan.records, plan.sections, plan.student)
    flash(
        f"已导入教务数据：已修读 {plan.count('已修读')} 门、未通过 {plan.count('未通过')} 门、正在修读 {plan.count('正在修读')} 门。"
        "以后学期的计划没有改动。",
        "import",
    )
    if current_app.config["MODE"] == "demo" and _cookie_size() > COOKIE_BUDGET:
        # 演示版的数据都在会话 cookie 里，浏览器只收 4KB 以内的 cookie，超了会悄悄丢掉。
        # 先舍弃撤销备份；还是放不下就恢复原样，明确告诉同学。
        session.pop(BACKUP_KEY, None)
        if _cookie_size() > COOKIE_BUDGET:
            session.clear()
            session.update(before)
            return jsonify(error="课程太多，网页演示版存不下（浏览器只给 4KB）。可以下载学旅在自己电脑上运行，本地版没有这个限制。"), 422
    return jsonify(redirect=url_for("timeline.index"))


COOKIE_BUDGET = 3800  # 留出 cookie 名字和属性的空间


def _cookie_size() -> int:
    return len(current_app.session_interface.get_signing_serializer(current_app).dumps(dict(session)))


@bp.post("/import/undo")
def undo():
    if repository().undo_import():
        flash("已撤销导入，规划恢复到导入之前。")
    return redirect(url_for("timeline.index"))

