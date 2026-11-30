from conftest import seed

from study_journey import create_app


def client(tmp_path, mode):
    app = create_app({"MODE": mode, "DATABASE": tmp_path / "t.sqlite3", "TESTING": True})
    return app.test_client()


def test_web_first_visit_shows_import_guide(tmp_path):
    """网页版没有演示数据：第一次来只有导入引导，顶栏没有页面标签，课表页也回到首页。"""
    c = client(tmp_path, "demo")
    r = c.get("/")
    assert r.status_code == 200 and "排明白" in r.text and 'href="javascript:' in r.text
    assert 'aria-label="主要页面"' not in r.text and "课程库" not in r.text and "演示" not in r.text
    r = c.get("/timetable")
    assert r.status_code == 302 and r.headers["Location"].endswith("/")


def test_web_page_and_move(tmp_path):
    c = client(tmp_path, "demo")
    seed(c)
    r = c.get("/")
    assert r.status_code == 200 and "从教务系统导入的数据" in r.text and "已修" in r.text and "清除我的数据" in r.text
    r = c.post("/plan/move", json={"code": "B0300350", "term": 6})
    assert r.status_code == 200 and 'id="workspace"' in r.text
    r = c.post("/plan/move", json={"code": "B0200193", "term": 2})  # 编辑模式可以改历史学期
    assert r.status_code == 200
    r = c.post("/plan/record", json={"code": "B0200193", "term": 2, "status": "已修读", "score": "abc"})
    assert r.status_code == 409 and "0–100" in r.text
    r = c.post("/plan/record", json={"code": "B0200193", "term": 2, "status": "未通过", "score": 52})
    assert r.status_code == 200
    c.post("/plan/reset")  # 清除我的数据 → 回到导入引导
    assert "排明白" in c.get("/").text


def test_local_page(tmp_path):
    c = client(tmp_path, "local")
    r = c.get("/")
    assert r.status_code == 200 and "课程库" in r.text and "清除我的数据" not in r.text


def test_old_react_urls_redirect(tmp_path):
    c = client(tmp_path, "demo")
    for old, new in [("/timeline", "/"), ("/demo", "/"), ("/journey", "/"), ("/schedule", "/timetable")]:
        r = c.get(old)
        assert r.status_code == 301 and r.headers["Location"].endswith(new)
