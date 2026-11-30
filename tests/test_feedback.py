from __future__ import annotations

import asyncio
import codecs
import csv
import hashlib
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest

from study_journey import create_app
from study_journey.config import ROOT
from study_journey.models import feedback

MINIMAL = {"grade": "大三", "rating": 5, "would_use": "会"}
NOW = datetime(2026, 11, 29, 8, 30, tzinfo=UTC)


@pytest.fixture
def app(tmp_path):
    return create_app({
        "TESTING": True, "MODE": "demo", "SECRET_KEY": "测试",
        "FEEDBACK_DB": tmp_path / "instance" / "feedback.sqlite3",
    })


@pytest.fixture
def client(app):
    return app.test_client()


def store(app):
    return feedback.SqliteFeedbackStore(app.config["FEEDBACK_DB"])


def handle(payload, now=NOW):
    return feedback.handle(payload, page_fallback="/plan", user_agent="测" * 301,
                           ip="192.0.2.1", secret="测试", mode="local", now=now)


def test_minimal(app, client):
    response = client.post("/feedback", json=MINIMAL)
    assert (response.status_code, response.json) == (201, {"ok": True})
    row, = store(app).rows()
    assert row["id"] == 1 and row["mode"] == "demo"
    assert row["rating"] == 5 and row["grade"] == "大三" and row["would_use"] == "会"
    for field in ("major", "useful", "confusing", "wish", "contact", "page", "client_id"):
        assert row[field] == ""
    assert None not in row.values()


@pytest.mark.parametrize("rating,valid", [
    (0, False), (1, True), (5, True), (6, False), ("4", True), (4.0, False),
    (True, False), (False, False), ("4.5", False), ("abc", False),
])
def test_rating(client, app, rating, valid):
    response = client.post("/feedback", json={**MINIMAL, "rating": rating})
    if valid:
        assert response.status_code == 201
        assert store(app).rows()[0]["rating"] == int(rating)
    else:
        assert response.status_code == 400 and response.json["field"] == "rating"


def test_missing_rating(client):
    response = client.post("/feedback", json={"grade": "大三", "would_use": "会"})
    assert response.status_code == 400 and response.json["field"] == "rating"


@pytest.mark.parametrize("field,value", [
    ("grade", "研一"), ("would_use", []), ("useful", ["unknown"]),
    ("useful", "plan"), ("useful", [{}]), ("major", 3), ("confusing", {}),
    ("wish", False), ("contact", []), ("page", 5), ("client_id", []), ("website", 1),
    ("confusing", "长" * 1001), ("wish", "长" * 1001), ("major", "长" * 41), ("contact", "长" * 61),
])
def test_invalid_fields(client, field, value):
    response = client.post("/feedback", json={**MINIMAL, field: value})
    assert response.status_code == 400 and response.json["field"] == field


def test_validation_order():
    payload = dict.fromkeys(("grade", "rating", "would_use", "useful", "major", "confusing", "wish", "contact"), {})
    for field in payload:
        assert handle(payload)[1]["field"] == field
        payload[field] = {**MINIMAL, "useful": []}.get(field, "")


def test_useful_order_and_nulls(app, client):
    client.post("/feedback", json={**MINIMAL, "useful": ["sections", "plan", "plan"]})
    client.post("/feedback", json={**MINIMAL, "useful": None, "major": None})
    first, second = store(app).rows()
    assert first["useful"] == "plan,sections"
    assert second["useful"] == second["major"] == ""


def test_text_and_metadata():
    status, _, record = handle({
        **MINIMAL, "major": "  数金  ", "wish": "好" * 1000,
        "confusing": "甲\x00乙\r\n丙\t丁\x7f", "page": "/" + "p" * 200, "client_id": "其-A1!" * 41,
    })
    assert status == 201
    assert tuple(record) == feedback.COLUMNS and None not in record.values()
    assert record["major"] == "数金" and record["wish"] == "好" * 1000
    assert record["confusing"] == "甲乙\n丙\t丁" and record["page"] == "/" + "p" * 199
    assert record["client_id"] == ("-A1" * 41)[:40] and record["user_agent"] == "测" * 300
    assert record["ip_hash"] == hashlib.sha256("测试|192.0.2.1".encode()).hexdigest()[:16]
    assert record["created_at"] == "2026-11-29T08:30:00Z"
    assert feedback.since_for(NOW) == "2026-11-29T07:30:00Z"
    assert handle(MINIMAL)[2]["page"] == "/plan"


@pytest.mark.parametrize("body", [b"[]", b'"text"', b"", b"{"])
def test_invalid_body(client, body):
    response = client.post("/feedback", data=body, content_type="application/json")
    assert response.status_code == 400
    assert response.json == {"ok": False, "error": "提交格式不对，请刷新后再试", "field": None}


def test_honeypot(client, app):
    response = client.post("/feedback", json={"website": "bot"})
    assert response.status_code == 201 and response.json == {"ok": True}
    assert store(app).rows() == []


def test_rate_limit(client, app):
    db = store(app)
    headers = {"CF-Connecting-IP": "192.0.2.1"}
    old = datetime.now(UTC) - timedelta(hours=1, seconds=10)
    for _ in range(10):
        db.save(handle(MINIMAL, old)[2])
    for _ in range(10):
        assert client.post("/feedback", headers=headers, json=MINIMAL).status_code == 201
    response = client.post("/feedback", headers=headers, json=MINIMAL)
    assert response.status_code == 429 and response.json == feedback.error_body(feedback.LIMIT_ERROR)
    assert client.post("/feedback", json=MINIMAL).status_code == 201
    assert len(db.rows()) == 21


def test_concurrent_saves(app):
    db = store(app)
    record = handle(MINIMAL)[2]
    for _ in range(9):
        db.save(record)

    def save_one():
        try:
            db.save(record)
            return True
        except feedback.RateLimitedError:
            return False

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = [pool.submit(save_one) for _ in range(2)]
    assert sorted(f.result() for f in outcomes) == [False, True]
    assert len(db.rows()) == 10


def test_unavailable(client, app):
    app.config["FEEDBACK_DB"] = None
    response = client.post("/feedback", json={"website": "bot"})
    assert response.status_code == 503 and response.json == feedback.error_body(feedback.STORAGE_ERROR)


def test_sqlite_error(client, monkeypatch):
    def fail(self, record):
        raise sqlite3.OperationalError("数据库内部信息")

    monkeypatch.setattr(feedback.SqliteFeedbackStore, "save", fail)
    response = client.post("/feedback", json=MINIMAL)
    assert response.status_code == 500 and response.json == feedback.error_body(feedback.STORAGE_ERROR)


def test_schema_agrees():
    assert (ROOT / "scripts" / "feedback.sql").read_text(encoding="utf-8") == feedback.SCHEMA_SQL


class FakeD1:
    def __init__(self, count=None, changes=1):
        self.calls = []
        self.count = count
        self.changes = changes

    def prepare(self, sql):
        self.calls.append(("prepare", sql))
        return self

    def bind(self, *args):
        self.calls.append(("bind", args))
        return self

    async def first(self, key):
        self.calls.append(("first", key))
        return self.count

    async def run(self):
        self.calls.append(("run",))
        return SimpleNamespace(meta=SimpleNamespace(changes=self.changes))


@pytest.mark.parametrize("value,expected", [(None, 0), ("8", 8)])
def test_d1_count(value, expected):
    db = FakeD1(value)
    since = feedback.since_for(NOW)
    assert asyncio.run(feedback.d1_count_recent(db, "abc", since)) == expected
    assert db.calls == [("prepare", feedback.RECENT_SQL), ("bind", ("abc", since)), ("first", "n")]


def test_d1_save():
    db = FakeD1()
    record = handle(MINIMAL)[2]
    asyncio.run(feedback.d1_save(db, dict(reversed(record.items()))))
    assert db.calls == [
        ("prepare", feedback.INSERT_SQL), ("bind", tuple(record[c] for c in feedback.COLUMNS)), ("run",),
    ]
    with pytest.raises(feedback.RateLimitedError):
        asyncio.run(feedback.d1_save(FakeD1(changes=0), record))


@pytest.mark.parametrize("remote", [True, False])
def test_export(app, tmp_path, remote):
    record = handle({**MINIMAL, "useful": ["sections", "plan"], "wish": '含"引号",\n换行'})[2]
    args = ["feedback", "export"]
    if remote:
        source = tmp_path / "d1.json"
        source.write_text(json.dumps([{"results": [{"id": 1, **record}]}]), encoding="utf-8-sig")
        args.extend(["--d1-json", str(source)])
        app.config["FEEDBACK_DB"] = None
    else:
        store(app).save(record)
    target = tmp_path / "导出" / "问卷.csv"
    result = app.test_cli_runner().invoke(args=[*args, "-o", str(target)])
    assert result.exit_code == 0, result.output
    assert f"已导出 1 条到 {target}" in result.output
    assert target.read_bytes().startswith(codecs.BOM_UTF8)
    with target.open(encoding="utf-8-sig", newline="") as source:
        header, row = csv.reader(source)
    columns = "id created_at grade major rating useful would_use confusing wish contact page mode client_id user_agent".split()
    assert header == [feedback.EXPORT_HEADERS[c] for c in columns]
    assert [row[i] for i in (0, 2, 4, 5, 8)] == ["1", "大三", "5", "四年规划里拖课排学期、学期课表里挑教学班", record["wish"]]
    assert record["ip_hash"] not in row
