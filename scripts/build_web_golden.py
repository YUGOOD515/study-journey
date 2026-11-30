"""生成 web/test/golden/*.json：用现在的 Python 实现跑固定输入，给 TypeScript 移植当对照答案。

用法（仓库根目录）：uv run python scripts/build_web_golden.py
输入都是仓库里已有的数据：培养方案 program.json、测试样例规划 tests/fixtures/sample_plan.json、
测试里的模拟教务数据、2026-2027-1 开课数据。没有任何个人数据。
"""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "tests")]

from conftest import sample_session  # noqa: E402
from test_jwxt_import import payload  # noqa: E402

from study_journey.models import progress as progress_mod  # noqa: E402
from study_journey.models import timeline as timeline_mod  # noqa: E402
from study_journey.models import timetable as tt  # noqa: E402
from study_journey.models.catalog import course_from_offering, load_catalog  # noqa: E402
from study_journey.models.demo_repository import DemoRepository  # noqa: E402
from study_journey.models.offerings import OfferingStore, Semester, directory_loader  # noqa: E402
from study_journey.models.plan import Calendar  # noqa: E402
from study_journey.services.importers.jwxt import build_plan  # noqa: E402

OUT = ROOT / "web" / "test" / "golden"
CAL = Calendar(2024, 5)
MAJOR = "金融学（数字金融实验班）"
GROUP_NAMES = {
    ("general_education", "required"): "通识教育必修",
    ("general_education", "elective"): "通识教育选修",
    ("major_platform", "required"): "大类平台必修",
    ("major_platform", "elective"): "大类平台选修",
    ("major_platform", "interdisciplinary"): "大类平台经法管融通",
    ("professional_education", "required"): "专业教育必修",
    ("professional_education", "elective"): "专业教育选修",
    ("quality_education", "required"): "素质教育必修",
    ("quality_education", "elective"): "素质教育选修",
    ("practice_education", "required"): "实践教育必修",
}


def ts_course(c) -> dict:
    return {
        "code": c.code, "name": c.name, "category": c.category, "nature": c.nature, "credits": c.credits,
        "offeredTerm": c.offered_term, "subcategory": c.subcategory, "prerequisiteCode": c.prerequisite_code,
        "creditCountTo": c.credit_count_to, "inProgram": c.in_program,
    }


def item(i) -> dict:
    return {"code": i.course.code, "term": i.term, "status": i.status, "score": i.score}


def dump(name: str, data) -> None:
    (OUT / name).write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    catalog = load_catalog()

    # ---------- 先修关系：课程本身的属性，随前端一起发布（web/src/data/prerequisites.json） ----------
    prereqs = {c.code: c.prerequisite_code for c in catalog.courses.values() if c.prerequisite_code}
    data_dir = ROOT / "web" / "src" / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "prerequisites.json").write_text(json.dumps(prereqs, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")

    # ---------- 1. 教务执行计划 → 培养方案 ----------
    groups, no_of = [], {}
    for n, r in enumerate(catalog.requirements, start=1):
        no = f"{n:02d}"
        no_of[(r.category, r.type)] = no
        groups.append({"no": no, "name": GROUP_NAMES[(r.category, r.type)], "required": r.credits, "earned": 0})
    raw = copy.deepcopy(payload())
    done = {c["code"]: c["done"] for c in raw["program"]["courses"]}
    courses = []
    for c in catalog.courses.values():
        no = no_of[(c.category, "required" if c.is_required else "elective")]
        courses.append({
            "code": c.code, "name": c.name, "group": no, "done": done.get(c.code, ""),
            "nature": c.nature, "attr": "", "credits": str(c.credits), "term": c.offered_term or "",
        })
    raw["student"]["major"] = MAJOR
    raw["program"] = {"groups": groups, "courses": courses}
    dump("jwxt-payload.json", raw)

    program = {
        "name": f"{MAJOR} · 2024 级",
        "enrollmentYear": 2024,
        "categoryNames": dict(catalog.category_names),
        "categoryOrder": list(timeline_mod.CATEGORY_ORDER),
        "requirements": [{"category": r.category, "type": r.type, "name": r.name, "credits": r.credits} for r in catalog.requirements],
        "courses": {code: ts_course(c) for code, c in catalog.courses.items()},
    }
    dump("program-expected.json", program)

    # ---------- 2. 导入规则 ----------
    plan = build_plan(raw, catalog, CAL, lambda code: None, "2024")
    dump("jwxt-expected.json", {
        "term": plan.term,
        "student": plan.student,
        "warnings": plan.warnings,
        "sections": plan.sections,
        "records": sorted(
            ({"code": r.course.code, "term": r.term, "status": r.status, "score": r.score, "note": r.note,
              "course": ts_course(r.course)} for r in plan.records),
            key=lambda r: r["code"],
        ),
    })

    # ---------- 3. 规划状态 → 课程、学分进度、八学期、课程库 ----------
    session = sample_session(CAL)
    repo = DemoRepository(catalog, session, CAL)
    # 自选课：直接用仓库里的 Course（包括 credit_count_to 这类决定学分去向的字段）
    custom = {i.course.code: ts_course(i.course) for i in repo.items() if i.course.code in session["demo_custom"]}
    state = {
        "schema": 1,
        "profile": {"enrollmentYear": 2024, "major": MAJOR, "className": session["demo_class"]},
        "program": program,
        "records": session["demo_moves"],
        "custom": custom,
        "removed": [],
        "sections": {},
        "importedAt": "2026-11-30T00:00:00.000Z",
        "importBackup": None,
    }
    dump("plan-state.json", state)

    items = repo.items()
    p = progress_mod.compute(items, catalog)
    t = timeline_mod.build(items, CAL)
    lib = timeline_mod.library(p)
    dump("plan-expected.json", {
        "items": sorted((item(i) for i in items), key=lambda i: i["code"]),
        "progress": {
            "required": p.required,
            "totals": {k: p.total(k) for k in ("earned", "in_progress", "planned")},
            "overflow": [i.course.code for i in p.overflow],
            "categories": [{
                "code": c.code, "name": c.name, "required": c.required, "earned": c.earned,
                "inProgress": c.in_progress, "planned": c.planned, "missing": c.missing,
                "buckets": [{
                    "type": b.type, "name": b.name, "required": b.required, "earned": b.earned,
                    "inProgress": b.in_progress, "planned": b.planned, "layers": list(b.layers()),
                    "items": sorted(i.course.code for i in b.items),
                } for b in c.buckets],
            } for c in p.categories],
        },
        "timeline": [{
            "term": col.term, "label": col.label, "stage": col.stage, "isCurrent": col.is_current,
            "isPast": col.is_past, "credits": col.credits,
            "cards": [{"code": card.item.course.code, "warning": card.warning} for card in col.cards],
        } for col in t.columns],
        "library": [{
            "category": s.category, "name": s.name, "required": s.required, "counted": s.counted, "missing": s.missing,
            "groups": [{
                "name": g.name, "required": g.required, "counted": g.counted, "missing": g.missing,
                "cards": [c.item.course.code for c in g.cards], "pending": [c.item.course.code for c in g.pending],
            } for g in s.groups],
        } for s in lib],
    })

    # ---------- 4. 学期课表（2026-2027-1 真实开课数据 + 样例规划的大三上） ----------
    store = OfferingStore([directory_loader(ROOT / "public" / "static" / "data" / "offerings")])
    semester: Semester = store.get("2026-2027-1")
    term = 5
    in_term = [i for i in items if i.term == term]
    cls = tt.shift_class(session["demo_class"], 0)
    choices = {}
    for i in in_term:
        mine = [s for s in semester.sections.get(i.course.code, ()) if tt.in_class(s.classes, cls)]
        if mine:
            choices[i.course.code] = mine[0].seq
    table = tt.build(term, CAL_label(term), items, semester, False, choices, cls)
    fixed = {r.item.course.code: r.chosen for r in table.rows if r.chosen}
    cands = {r.item.course.code: r.sections for r in table.unplaced}
    picks = tt.auto_arrange(cands, fixed, table.my_class)

    by_code = {i.course.code: i for i in items}
    finder_cands = {}
    for code, offered in semester.courses.items():
        it = by_code.get(code)
        if it is not None:
            if it.locked or it.term == term or it.course.category == "practice_education":
                continue
            finder_cands[code] = (it.course, f"原计划在{CAL.label(it.term)}" if it.term else "待安排")
        elif code not in catalog.courses:
            finder_cands[code] = (course_from_offering(offered, "2024"), None)
    finder = tt.find_courses(semester, finder_cands, table.chosen, 3, 6, "")
    search = tt.find_courses(semester, finder_cands, table.chosen, None, None, "金融")

    def block(b):
        return {"code": b.code, "day": b.meeting.day, "start": b.start, "end": b.end, "lane": b.lane,
                "lanes": b.lanes, "conflict": b.conflict, "ghost": b.ghost, "seq": b.section.seq}

    dump("timetable-expected.json", {
        "term": term, "semester": "2026-2027-1", "myClass": cls, "defaultChoices": choices,
        "classifiedOfferings": {code: ts_course(course_from_offering(semester.courses[code], "2024"))
                                for code in sorted(semester.courses)[:200]},
        "table": {
            "rows": [{"code": r.item.course.code, "sections": len(r.sections), "chosen": r.chosen.seq if r.chosen else None,
                      "mine": list(r.mine), "conflicts": list(r.conflicts)} for r in table.rows],
            "conflicts": [{"first": c.first, "second": c.second, "when": c.when} for c in table.conflicts],
            "blocks": {str(d): [block(b) for b in table.blocks[d]] for d in table.days},
            "days": list(table.days),
            "unplaced": [r.item.course.code for r in table.unplaced],
            "credits": table.credits,
            "maxWeek": table.max_week,
        },
        "autoArrange": {code: s.seq for code, s in sorted(picks.items())},
        "finderSlot": {"day": 3, "period": 6, "groups": [
            [kind, [{"code": f.course.code, "sections": [s.seq for s in f.sections], "note": f.note} for f in courses]]
            for kind, courses in finder.groups]},
        "finderSearch": {"q": "金融", "groups": [
            [kind, [{"code": f.course.code, "sections": [s.seq for s in f.sections], "note": f.note} for f in courses]]
            for kind, courses in search.groups]},
        "referenceIds": {sid: store.reference_id(sid) for sid in
                         ("2026-2027-1", "2026-2027-2", "2027-2028-1", "2027-2028-2", "2023-2024-1")},
    })
    print("golden written to", OUT)


def CAL_label(term: int) -> str:
    return CAL.label(term)


if __name__ == "__main__":
    main()
