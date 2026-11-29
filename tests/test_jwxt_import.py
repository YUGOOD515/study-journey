"""导入教务数据：规则（services/importers/jwxt.py）、仓库写入与撤销、页面接口。数据都是编的。"""
import copy

import pytest

from study_journey import create_app
from study_journey.models.catalog import load_catalog
from study_journey.models.demo_repository import demo_calendar
from study_journey.models.plan import Calendar
from study_journey.models.sqlite_repository import SqliteRepository
from study_journey.services.importers.jwxt import JwxtImportError, build_plan

CAL = Calendar(2024, 5)  # 2024 级，现在第 5 学期（2026-2027-1）


def payload() -> dict:
    catalog = load_catalog()
    courses = [{"code": c.code, "name": c.name, "group": "01", "done": "", "credits": str(c.credits), "term": c.offered_term or ""}
               for c in catalog.courses.values()]
    for c in courses:
        if c["code"] == "B2090030":  # 军训：成绩页没有，执行表算已修 → 估成培养方案的第 1 学期
            c["done"] = "已修( 95 )"
    grade = lambda code, sem, score, exam="正常考试", attr="必修", type_="", credits="3": {  # noqa: E731
        "code": code, "name": code, "semester": sem, "seq": "01", "score": score, "flag": "",
        "credits": credits, "exam": exam, "attr": attr, "type": type_}
    return {
        "v": 1,
        "student": {"enrollment_year": 2024, "major": "金融学（数字金融实验班）", "class": "数金2401"},
        "semester": "2026-2027-1",
        "program": {"groups": [{"no": "01", "name": "通识教育必修", "required": 32, "earned": 0}], "courses": courses},
        "grades": [
            grade("B0200193", "2024-2025-1", "84"),
            grade("B0200133", "2024-2025-2", "49"),                       # 宏观：挂了，补考也没过
            grade("B0200133", "2024-2025-2", "51", exam="补考一"),
            grade("B0901323", "2025-2026-1", "47"),                       # 线代：挂了，下学期重修过了
            grade("B0901323", "2025-2026-2", "75", exam="重修"),
            grade("B1580390", "2024-2025-2", "合格", attr="通选", credits="0.5"),
            grade("B9999990", "2025-2026-1", "93", attr="通选", type_="大类平台（经法管融通）", credits="2"),
            grade("B9999991", "2025-2026-2", "0", attr="任选", credits="4"),  # 缺考
        ],
        "completion": [
            {"code": "B0300510", "name": "金融计量学（双语）", "credits": "3", "attr": "选修", "score": "修读中"},
            {"code": "B1810001", "name": "班级导师评价", "credits": "0", "attr": "必修", "score": "修读中"},
            {"code": "B0390100", "name": "商业银行综合业务处理（实验）", "credits": "2", "attr": "选修", "score": "92"},
        ],
        "sections": [
            {"code": "B0300510", "name": "金融计量学（双语）", "seq": "3"},
            {"code": "B0390100", "name": "商业银行综合业务处理（实验）", "seq": "1"},  # 前八周的课，成绩已出
            {"code": "B0200133", "name": "宏观经济学", "seq": "8"},                    # 重修中
        ],
    }


def plan_of(raw, calendar=CAL):
    return build_plan(raw, load_catalog(), calendar, lambda code: None, "2024")


def test_rules():
    plan = plan_of(payload())
    got = {r.course.code: r for r in plan.records}
    assert (got["B0200193"].term, got["B0200193"].status, got["B0200193"].score) == (1, "已修读", 84)
    assert (got["B0901323"].term, got["B0901323"].status, got["B0901323"].score) == (4, "已修读", 75)  # 记在重修通过的学期
    assert (got["B0200133"].term, got["B0200133"].status) == (5, "正在修读")  # 本学期课表里有 = 重修中
    assert (got["B0300510"].term, got["B0300510"].status, got["B0300510"].score) == (5, "正在修读", None)
    assert got["B0390100"].status == "正在修读" and "92" in got["B0390100"].note
    assert (got["B2090030"].term, got["B2090030"].status, got["B2090030"].score) == (1, "已修读", 95)
    assert got["B2090030"].note
    assert got["B9999991"].status == "未通过"
    jfg = got["B9999990"].course
    assert (jfg.category, jfg.nature, jfg.in_program) == ("major_platform", "经法管融通", False)
    assert got["B1580390"].status == "已修读" and got["B1580390"].score is None  # 「合格」没有分数
    assert "B1810001" not in got  # 0 学分的不进规划
    assert plan.sections == {"B0300510": "3", "B0390100": "1", "B0200133": "8"}
    assert plan.count("正在修读") == 3


@pytest.mark.parametrize("change, message", [
    (lambda p: p.update(v=0), "书签版本"),
    (lambda p: p["student"].update(enrollment_year=2023), "2023 级"),
    (lambda p: p["program"].update(courses=p["program"]["courses"][:10]), "培养方案"),
    (lambda p: p.update(grades="x"), "格式不对"),
])
def test_rejects(change, message):
    raw = payload()
    change(raw)
    with pytest.raises(JwxtImportError, match=message):
        plan_of(raw)


def test_current_term_grade_stays_in_progress():
    raw = payload()
    raw["grades"].append({"code": "B0301940", "semester": "2026-2027-1", "score": "88", "credits": "3"})
    plan = plan_of(raw)
    rec = next(r for r in plan.records if r.course.code == "B0301940")
    assert (rec.term, rec.status, rec.score) == (5, "正在修读", None) and plan.warnings


def test_sqlite_import_and_undo(tmp_path):
    repo = SqliteRepository(load_catalog(), tmp_path / "t.sqlite3", CAL)
    repo.record("B0300404", 3, "已修读", 90)   # 手动记的、教务里没有的过去记录 → 回待安排
    repo.move("B0300490", 6)                  # 以后的计划 → 不动
    before = {i.course.code: (i.term, i.status, i.score) for i in repo.items()}
    plan = plan_of(payload())
    repo.import_records(plan.records, plan.sections)
    items = {i.course.code: i for i in repo.items()}
    assert (items["B0300404"].term, items["B0300404"].status) == (None, "未修读")
    assert items["B0300490"].term == 6
    assert (items["B0200193"].term, items["B0200193"].status, items["B0200193"].score) == (1, "已修读", 84)
    assert items["B9999990"].course.nature == "经法管融通"
    assert repo.choices(5) == plan.sections
    assert repo.can_undo_import()
    assert repo.undo_import() and not repo.can_undo_import()
    assert {i.course.code: (i.term, i.status, i.score) for i in repo.items()} == before


def client(tmp_path, mode):
    app = create_app({"MODE": mode, "DATABASE": tmp_path / "t.sqlite3", "TESTING": True, "ENROLLMENT_YEAR": 2024})
    return app, app.test_client()


def test_import_page_has_bookmarklet(tmp_path):
    _, c = client(tmp_path, "local")
    r = c.get("/import")
    assert r.status_code == 200 and 'href="javascript:' in r.text
    assert "http%3A%2F%2Flocalhost" in r.text  # 书签里写的是学旅自己的地址
    assert "__STUDY_JOURNEY_ORIGIN__" not in r.text


def test_preview_apply_undo_demo(tmp_path, monkeypatch):
    app, c = client(tmp_path, "demo")
    monkeypatch.setattr("study_journey.controllers.jwxt_import.find_offered", lambda code: None)
    assert c.post("/import/preview", json={"v": 1}).status_code == 422
    calendar = demo_calendar()
    raw = copy.deepcopy(payload())
    shift = calendar.enrollment_year - 2024  # 演示版的年级跟着日期走
    raw["student"]["enrollment_year"] += shift
    for g in raw["grades"]:
        a, b, k = g["semester"].split("-")
        g["semester"] = f"{int(a) + shift}-{int(b) + shift}-{k}"
    r = c.post("/import/preview", json=raw)
    assert r.status_code == 200 and "确认导入" in r.text
    r = c.post("/import/apply", json=raw)
    assert r.status_code == 200 and r.get_json()["redirect"] == "/"
    r = c.get("/")
    assert "已导入教务数据" in r.text and "撤销导入" in r.text and "从教务系统导入的数据" in r.text
    c.post("/import/undo")
    assert "这是演示数据" in c.get("/").text


def test_demo_import_too_big_for_cookie(tmp_path, monkeypatch):
    """演示版的数据在 cookie 里，超过预算就拒绝导入，原来的数据不动。"""
    app, c = client(tmp_path, "demo")
    monkeypatch.setattr("study_journey.controllers.jwxt_import.find_offered", lambda code: None)
    monkeypatch.setattr("study_journey.controllers.jwxt_import.COOKIE_BUDGET", 50)
    calendar = demo_calendar()
    raw = copy.deepcopy(payload())
    shift = calendar.enrollment_year - 2024
    raw["student"]["enrollment_year"] += shift
    for g in raw["grades"]:
        a, b, k = g["semester"].split("-")
        g["semester"] = f"{int(a) + shift}-{int(b) + shift}-{k}"
    r = c.post("/import/apply", json=raw)
    assert r.status_code == 422 and "4KB" in r.get_json()["error"]
    assert "这是演示数据" in c.get("/").text
