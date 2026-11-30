"""测试共用：一份「已经导入过教务数据」的网页版会话。

网页版没有演示数据，没导入时只显示导入引导；测试里的页面和仓库用 fixtures/sample_plan.json 当作导入结果。"""
from __future__ import annotations

import json
from pathlib import Path

from study_journey.models.catalog import load_catalog
from study_journey.models.demo_repository import CLASS_KEY, CUSTOM_KEY, IMPORTED_KEY, SESSION_KEY
from study_journey.models.plan import Calendar, calendar_for

SAMPLE = Path(__file__).parent / "fixtures" / "sample_plan.json"


def sample_session(calendar: Calendar) -> dict:
    """把样例规划写成网页版会话里的样子：过去的学期已修读（带成绩），本学期正在修读，以后计划修读。"""
    moves, custom = {}, {}
    for e in json.loads(SAMPLE.read_text(encoding="utf-8"))["courses"]:
        term = e["term"]
        if term < calendar.current_term:
            status, score = "已修读", e.get("score")
        else:
            status, score = ("正在修读" if term == calendar.current_term else "计划修读"), None
        moves[e["code"]] = {"term": term, "status": status, "score": score}
        if e.get("custom"):
            custom[e["code"]] = e["custom"]
    return {IMPORTED_KEY: True, SESSION_KEY: moves, CUSTOM_KEY: custom,
            CLASS_KEY: f"数金{calendar.enrollment_year % 100:02d}01班"}


def seed(client, enrollment_year: int = 2024) -> None:
    """让测试客户端带上「已经导入过」的会话。"""
    load_catalog()
    with client.session_transaction() as s:
        s.update(sample_session(calendar_for(enrollment_year)))
