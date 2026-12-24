"""维护脚本的测试：开课 Excel 导入、问卷导出。网站本身的测试在 web/test/。"""
import csv
import json
from pathlib import Path

import export_feedback
import pytest
from import_offerings import Sheet, build_semester, import_directory, parse_meetings, parse_weeks, semester_of

ROOT = Path(__file__).resolve().parents[1]


def test_parse_weeks_and_meetings():
    assert parse_weeks("1-3,9,11-12") == [1, 2, 3, 9, 11, 12]
    # 周次和时间一一对应；同一时间地点的两段周次合并
    meetings = parse_meetings("15周 ,9-14,16周 ,15周 ", "星期二 0102节,星期二 0102节,星期一 0102节")
    assert meetings == [
        {"weeks": list(range(9, 17)), "day": 2, "periods": [1, 2]},
        {"weeks": [15], "day": 1, "periods": [1, 2]},
    ]
    # 补退选表：周次写在时间里
    assert parse_meetings("", "5-12周 星期天 1011节") == [{"weeks": list(range(5, 13)), "day": 7, "periods": [10, 11]}]
    # 单双周与地点
    m = parse_meetings("4-14周 ,5,7,9周 ", "星期二 0102节,星期五 0809节", "文泰101,文泰102")
    assert m[1] == {"weeks": [5, 7, 9], "day": 5, "periods": [8, 9], "location": "文泰102"}


def test_semester_of():
    assert semester_of("2025-2026学年第2学期本科生选课.xlsx") == "2025-2026-2"
    assert semester_of("2024-2025学年第一学期课程一览表.xls") == "2024-2025-1"


def test_build_semester(tmp_path):
    f = tmp_path / "x.xlsx"
    f.write_bytes(b"x")
    main = Sheet(f, "main", "2026-2027-1",
                 ["课程编号", "课序号", "课程名称", "学分", "上课教师", "上课周次", "上课时间", "合班名称", "选课开放", "性别要求", "分组名称"],
                 [["B0300404", "1", "货币金融学", "3", "周奕,张三", "1-16周 ", "星期二 0102节", "数金2401班,金融2401班", "开放", "全部", ""],
                  ["B0300404", "2", "货币金融学", "3", "李四", "1-16周 ", "星期四 0304节", "数金2402班", "关闭", "女", "网球"]])
    adddrop = Sheet(f, "adddrop", "2026-2027-1",
                    ["课程编码", "课程名称", "学分", "上课时间", "选课限制说明", "学习平台", "通选课类别"],
                    [["M1881470", "大语言模型与创意写作", "1", "5-12周 星期天 1011节", "新增Mooc通识选修", "超星", "科学思维与人文精神"]] * 2)
    modules = Sheet(f, "modules", "2026-2027-1",
                    ["序号", "课程编号", "课程名称", "所属模块（适用2022版）", "所属模块（适用2024版）", "课程类别"],
                    [["1", "B0300404", "货币金融学", "A", "大类平台（经法管融通）", "专业教育课程"]])
    data = build_semester("2026-2027-1", [main, adddrop, modules])

    assert [s["seq"] for s in data["sections"]] == ["1", "2", "补1"]  # 重复的补退选行只留一条
    first, second, mooc = data["sections"]
    assert first["teachers"] == ["周奕", "张三"] and first["classes"] == ["数金2401班", "金融2401班"]
    assert "closed" not in first and second["closed"] and second["gender"] == "女" and second["group"] == "网球"
    assert mooc["platform"] == "超星" and mooc["source"] == "adddrop"
    course = data["courses"]["B0300404"]
    assert course["credits"] == 3 and course["modules"]["2024"] == "大类平台（经法管融通）"
    assert data["courses"]["M1881470"]["modules"] == {"default": "科学思维与人文精神"}


def test_import_real_files_matches_site_data(tmp_path):
    """用仓库里的学校 Excel 重新导入，课程和教学班要和网站现在用的数据一样；再导一次，版本不变。"""
    entries = import_directory(ROOT / "src_data", tmp_path)
    assert entries
    for e in entries:
        new, site = (json.loads((d / e["file"]).read_text("utf-8")) for d in (tmp_path, ROOT / "public/static/data/offerings"))
        assert new["courses"] == site["courses"] and new["sections"] == site["sections"]
    assert [e["version"] for e in import_directory(ROOT / "src_data", tmp_path)] == [e["version"] for e in entries]


@pytest.mark.parametrize("kind", ["--d1-json", "--jsonl"])
def test_export_feedback(tmp_path, monkeypatch, kind):
    row = {"id": 7, "created_at": "2026-12-01T00:00:00Z", "grade": "大三", "rating": 5, "useful": "plan,credits", "wish": "=1+1"}
    source, out = tmp_path / "in", tmp_path / "out.csv"
    source.write_text(json.dumps([{"results": [row]}] if kind == "--d1-json" else row) + "\n", encoding="utf-8")
    monkeypatch.setattr("sys.argv", ["export_feedback.py", kind, str(source), "-o", str(out)])
    assert export_feedback.main() == 0
    with out.open(encoding="utf-8-sig", newline="") as f:
        [got] = csv.DictReader(f)
    assert (got["编号"], got["年级"], got["有用的功能"]) == ("7", "大三", "四年规划里拖课排学期、学分进度和「还差多少」")
    assert got["希望改进什么"] == "'=1+1"  # 不会被 Excel 当成公式
