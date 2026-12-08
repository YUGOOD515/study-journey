"""把 WorkBuddy 分享版的问卷导出成 Excel 能直接打开的 CSV。

数据源是分享版的只读接口 GET /feedback/export?key=...（见 web/publish/server.mjs），
列名和「有用的功能」的中文翻译与 Flask 版 `feedback export` 保持一致。

用法（在仓库根目录）：
    python scripts/export_workbuddy_feedback.py --key <导出密钥>
    python scripts/export_workbuddy_feedback.py --input instance/feedback-workbuddy.jsonl

密钥也可以用环境变量 FEEDBACK_EXPORT_KEY 传，不写进命令行历史。
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_JSONL = ROOT / "instance" / "feedback-workbuddy.jsonl"
DEFAULT_CSV = ROOT / "instance" / "feedback-workbuddy.csv"
SHARE_LINK = "https://study-journey-planner.app.workbuddy.host"
SHARECODE = "Z7RLLACZOE"

# 与 src/study_journey/models/feedback.py 的 EXPORT_HEADERS 一致（分享版没有 id 列）。
EXPORT_HEADERS: dict[str, str] = {
    "created_at": "提交时间（UTC）", "grade": "年级", "major": "专业",
    "rating": "评分", "useful": "有用的功能", "would_use": "会不会再用",
    "confusing": "哪里卡住了", "wish": "希望改进什么", "contact": "联系方式",
    "page": "提交页面", "mode": "运行模式", "client_id": "客户端标识",
    "user_agent": "浏览器信息",
}

USEFUL_OPTIONS: dict[str, str] = {
    "import": "从教务系统一键导入",
    "plan": "四年规划里拖课排学期",
    "credits": "学分进度和「还差多少」",
    "search": "搜课（含培养方案以外的课）",
    "sections": "学期课表里挑教学班",
    "auto": "自动排课",
    "slot": "点课表空格找课",
}


def fetch(key: str) -> str:
    url = f"{SHARE_LINK}/feedback/export?key={key}&sharecode={SHARECODE}"
    with urllib.request.urlopen(url, timeout=30) as response:
        return response.read().decode("utf-8")


def parse(text: str) -> list[dict]:
    rows = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            print(f"跳过坏行：{line[:80]}", file=sys.stderr)
    return rows


def cell(row: dict, column: str):
    value = row.get(column, "")
    if column == "useful":
        return "、".join(USEFUL_OPTIONS[k] for k in str(value).split(",") if k in USEFUL_OPTIONS)
    # Excel 会把以 = + - @ 开头的内容当公式，加单引号按文字显示。
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return f"'{value}"
    return value


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--key", default=os.environ.get("FEEDBACK_EXPORT_KEY", ""), help="导出密钥（也可用环境变量 FEEDBACK_EXPORT_KEY）")
    parser.add_argument("--input", type=Path, help="改读本地 jsonl，不再联网")
    parser.add_argument("-o", "--out", type=Path, default=DEFAULT_CSV, help=f"输出 CSV，默认 {DEFAULT_CSV}")
    parser.add_argument("--jsonl", type=Path, default=DEFAULT_JSONL, help=f"联网时同时存一份原始 jsonl，默认 {DEFAULT_JSONL}")
    args = parser.parse_args()

    if args.input:
        text = args.input.read_text(encoding="utf-8")
    else:
        if not args.key:
            parser.error("没有导出密钥：用 --key 或环境变量 FEEDBACK_EXPORT_KEY，或用 --input 读本地文件")
        try:
            text = fetch(args.key)
        except urllib.error.HTTPError as error:
            print(f"导出失败：HTTP {error.code}（密钥不对会返回 404）", file=sys.stderr)
            return 1
        args.jsonl.parent.mkdir(parents=True, exist_ok=True)
        args.jsonl.write_text(text, encoding="utf-8", newline="\n")
        print(f"原始数据已存到 {args.jsonl}")

    rows = parse(text)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", encoding="utf-8-sig", newline="") as target:
        writer = csv.writer(target)
        writer.writerow(EXPORT_HEADERS.values())
        for row in rows:
            writer.writerow(cell(row, column) for column in EXPORT_HEADERS)
    print(f"已导出 {len(rows)} 条到 {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
