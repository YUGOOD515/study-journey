"""教务系统（jwxt.zuel.edu.cn，强智 jsxsd）数据 → 学旅的修读记录。

数据由书签脚本（src/study_journey/data/jwxt-bookmarklet.js.txt）在同学自己已登录的教务页面里读出来，
只做「把表格变成行」；这里负责校验和全部业务规则，所以本地版、演示版共用。学旅从头到尾拿不到登录凭据。

用到的教务页面（都只读）：
  培养方案执行表  /jsxsd/pyfa/topyfamx 里的 #mxh：分组应修/已修 + 每门方案课的完成情况
  全部成绩        /jsxsd/kscj/cjcx_list：学期、成绩、补考、缺考、课程属性、通选课类别
  学业完成情况    /jsxsd/xxwcqk/xxwcqkOnkcxz.do：「修读中」= 本学期在修；也有成绩页漏掉的免修/认定课
  本学期课表      /jsxsd/xskb/xskb_list.do：课序号
  学籍卡片        /jsxsd/grxx/xsxx：只取年级、专业、班级
"""
from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field

from ...models.catalog import TERMS, Catalog, Course, course_from_offering
from ...models.plan import Calendar, stage

SCHEMA_VERSION = 1
PASS_WORDS = ("优秀", "良好", "中等", "及格", "合格", "通过")
MAX_ROWS = 400


class JwxtImportError(ValueError):
    """数据对不上，没法导入（给用户看的中文说明）。"""


@dataclass(frozen=True)
class ImportedRecord:
    course: Course
    term: int
    status: str  # 已修读 / 未通过 / 正在修读
    score: float | None = None
    note: str | None = None


@dataclass
class ImportPlan:
    records: list[ImportedRecord]
    sections: dict[str, str]  # 本学期 {课程号: 课序号}
    term: int  # 本学期序号
    student: dict
    warnings: list[str] = field(default_factory=list)

    def count(self, status: str) -> int:
        return sum(r.status == status for r in self.records)

    @property
    def custom(self) -> list[ImportedRecord]:
        return [r for r in self.records if not r.course.in_program]

    def by_term(self) -> list[tuple[int, list[ImportedRecord]]]:
        terms: dict[int, list[ImportedRecord]] = {}
        for r in sorted(self.records, key=lambda r: (r.term, r.course.code)):
            terms.setdefault(r.term, []).append(r)
        return sorted(terms.items())


# ---------- 校验与小工具 ----------
def _text(value, limit: int = 120) -> str:
    return str(value if value is not None else "").strip()[:limit]


def _rows(raw, key: str) -> list[dict]:
    rows = raw.get(key) if isinstance(raw, dict) else None
    if not isinstance(rows, list) or len(rows) > MAX_ROWS or not all(isinstance(r, dict) for r in rows):
        raise JwxtImportError("教务数据格式不对，请回到教务页面重新点一次书签。")
    return rows


def _num(value) -> float | None:
    try:
        return float(str(value).strip())
    except (TypeError, ValueError):
        return None


def score_of(text) -> tuple[float | None, bool]:
    """'84' → (84, 及格)；'合格' → (None, 及格)；'0' / '不及格' → 不及格。"""
    s = _text(text, 20)
    n = _num(s)
    if n is not None:
        return (n if 0 <= n <= 100 else None), n >= 60
    return None, any(w in s for w in PASS_WORDS) and "不" not in s


def semester_term(semester: str, enrollment_year: int) -> int | None:
    m = re.fullmatch(r"(\d{4})-(\d{4})-([12])", _text(semester, 20))
    return (int(m[1]) - enrollment_year) * 2 + int(m[3]) if m else None


CODE = re.compile(r"^[A-Z]\d{6,8}$")


# ---------- 主流程 ----------
def build_plan(
    raw: dict,
    catalog: Catalog,
    calendar: Calendar,
    find_offered: Callable[[str], object | None],
    module_version: str,
) -> ImportPlan:
    if not isinstance(raw, dict) or raw.get("v") != SCHEMA_VERSION:
        raise JwxtImportError("书签版本太旧了：请回到学旅的导入页，重新把「导入教务数据」拖到书签栏。")
    student = raw.get("student") if isinstance(raw.get("student"), dict) else {}
    year = student.get("enrollment_year")
    if not isinstance(year, int):
        raise JwxtImportError("没读到你的年级，请确认教务系统已经登录。")
    if year != calendar.enrollment_year:
        raise JwxtImportError(f"你是 {year} 级，学旅目前按 {calendar.enrollment_year} 级的培养方案运行，暂时不能导入。")

    program = raw.get("program") if isinstance(raw.get("program"), dict) else {}
    program_rows = _rows(program, "courses")
    school_codes = {_text(r.get("code"), 12) for r in program_rows}
    ours = set(catalog.courses)
    if not school_codes or len(school_codes & ours) < 0.8 * len(ours):
        raise JwxtImportError(f"你的培养方案和学旅里的「{catalog.program}」对不上，目前只支持这个专业年级。")

    warnings: list[str] = []
    current = calendar.current_term
    school_term = semester_term(raw.get("semester", ""), year)
    if school_term is not None and school_term != current:
        warnings.append(f"教务系统的当前学期是{stage(school_term)}，学旅按{stage(current)}处理。")

    # 1. 成绩：同一门课多次（补考、重修）合在一起，取最高分；及格算已修读
    attempts: dict[str, list[dict]] = {}
    names: dict[str, tuple[str, float | None, str, str]] = {}
    for g in _rows(raw, "grades"):
        code = _text(g.get("code"), 12)
        term = semester_term(g.get("semester", ""), year)
        if not CODE.match(code) or term is None:
            continue
        attempts.setdefault(code, []).append({**g, "_term": term})
        names[code] = (_text(g.get("name")), _num(g.get("credits")), _text(g.get("attr"), 10), _text(g.get("type"), 40))

    found: dict[str, dict] = {}
    for code, tries in attempts.items():
        tries.sort(key=lambda t: t["_term"])
        scores = [score_of(t.get("score")) for t in tries]
        passing = [t for t, (_, ok) in zip(tries, scores) if ok]
        best = max((s for s, _ in scores if s is not None), default=None)
        # 及格了记在第一次及格的学期（重修通过就是重修那学期），没及格记在最后一次
        term = passing[0]["_term"] if passing else tries[-1]["_term"]
        found[code] = {"term": term, "status": "已修读" if passing else "未通过", "score": best}

    # 2. 本学期在修（覆盖以前的「未通过」，就是在重修）
    completion = _rows(raw, "completion")
    for c in completion:
        code = _text(c.get("code"), 12)
        if not CODE.match(code):
            continue
        names.setdefault(code, (_text(c.get("name")), _num(c.get("credits")), _text(c.get("attr"), 10), ""))
        if "修读中" in _text(c.get("score"), 20):
            found[code] = {"term": current, "status": "正在修读", "score": None}

    # 执行表 / 完成情况里学校算已修的课（含成绩）
    done_elsewhere: dict[str, tuple[float | None, str | None]] = {}
    for r in program_rows:
        m = re.match(r"已修\(\s*([\d.]+)?\s*\)", _text(r.get("done"), 30).replace(" ", ""))
        if m:
            done_elsewhere[_text(r.get("code"), 12)] = (_num(m[1]), _text(r.get("term"), 10))
    for c in completion:
        s, ok = score_of(c.get("score"))
        if ok:
            done_elsewhere.setdefault(_text(c.get("code"), 12), (s, None))
    # 本学期课表里的课也是在修（重修的课在完成情况页上不一定标「修读中」）
    section_rows = _rows(raw, "sections")
    for p in section_rows:
        code = _text(p.get("code"), 12)
        if CODE.match(code) and found.get(code, {}).get("status") != "正在修读":
            names.setdefault(code, (_text(p.get("name")), None, "", ""))
            found[code] = {"term": current, "status": "正在修读", "score": None}
            if code in done_elsewhere:  # 前八周的课：本学期还没结束，成绩已经出了
                score = done_elsewhere[code][0]
                found[code]["note"] = f"成绩已出（{score:g}），学期结束后会算进已修" if score is not None else "成绩已出，学期结束后会算进已修"

    # 3. 成绩页没有、也不在本学期课表里、但学校算已修的课（免修、学分认定）：学期按培养方案建议学期估
    for code, (score, offered) in done_elsewhere.items():
        if code in found or not CODE.match(code):
            continue
        course = catalog.courses.get(code)
        terms = course.allowed_terms if course else []
        guess = min(terms[0] if course and len(terms) < 8 else current - 1, current - 1)
        if guess < 1:
            continue
        found[code] = {"term": guess, "status": "已修读", "score": score,
                       "note": "成绩单和每学期课表里都没有这门课（可能是免修或学分认定），学期按培养方案估的"}

    # 4. 变成学旅的课程 + 修读记录
    records: list[ImportedRecord] = []
    for code, f in found.items():
        term, status = f["term"], f["status"]
        if term not in TERMS or term > current:
            warnings.append(f"{code} 的学期对不上，跳过了。")
            continue
        course = catalog.courses.get(code) or _custom_course(code, names.get(code), find_offered, module_version)
        if course is None:
            continue
        score = f["score"]
        if term == current and status != "正在修读":
            # 学旅里本学期的课只能是「正在修读」：成绩已出但学期还没切换（比如 1 月）
            warnings.append(f"「{course.name}」本学期成绩已出，先记为正在修读，下学期会自动算进已修。")
            status, score = "正在修读", None
        if status == "正在修读":
            score = None
        records.append(ImportedRecord(course, term, status, score, f.get("note")))

    sections = {}
    in_current = {r.course.code for r in records if r.term == current}
    for p in section_rows:
        code, seq = _text(p.get("code"), 12), _text(p.get("seq"), 10)
        if code in in_current and seq:
            sections[code] = seq
    return ImportPlan(
        records=records, sections=sections, term=current, warnings=warnings,
        student={"enrollment_year": year, "major": _text(student.get("major"), 40), "class": _text(student.get("class"), 20)},
    )


def _custom_course(code, info, find_offered, module_version) -> Course | None:
    """培养方案以外的课：先在开课表里找分类（和「加课」同一套规则），找不到再按教务的课程属性归类。"""
    name, credits, attr, kind = info or ("", None, "", "")
    offered = find_offered(code)
    if offered is not None and offered.credits:
        return course_from_offering(offered, module_version)
    if not credits:
        return None  # 0 学分（班级导师评价之类）或者查不到学分的课不进规划
    if "经法管融通" in kind:
        category, nature = "major_platform", "经法管融通"
    elif attr == "通选":
        category, nature = "general_education", "选修"
    else:
        category, nature = "general_education", "跨专业"
    return Course(code=code, name=name or code, category=category, nature=nature, credits=credits, in_program=False)
