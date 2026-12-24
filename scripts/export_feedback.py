"""把线上问卷导出成 Excel 能直接打开的 CSV，默认写到 instance/（不进 Git）。

用法（仓库根目录）：
    # 正式站：先用 wrangler 把 D1 里的问卷存成 JSON（命令见 README「问卷」），再转成 CSV
    python scripts/export_feedback.py --d1-json instance/feedback-d1.json

    # 分享版（WorkBuddy）：从只读接口下载；或者转换已经下载好的 jsonl
    python scripts/export_feedback.py --key <导出密钥> --sharecode <分享码>
    python scripts/export_feedback.py --jsonl instance/feedback-workbuddy.jsonl

密钥和分享码也可以用环境变量 FEEDBACK_EXPORT_KEY、WORKBUDDY_SHARECODE 传，不留在命令行历史里。
仓库是公开的，这两样都不要写进代码。
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

INSTANCE = Path(__file__).resolve().parents[1] / "instance"
SHARE_LINK = "https://study-journey-planner.app.workbuddy.host"

# 分享版的问卷没有编号，那一列留空
HEADERS = {
    "id": "编号", "created_at": "提交时间（UTC）", "grade": "年级", "major": "专业",
    "rating": "评分", "useful": "有用的功能", "would_use": "会不会再用",
    "confusing": "哪里卡住了", "wish": "希望改进什么", "contact": "联系方式",
    "page": "提交页面", "mode": "运行模式", "client_id": "客户端标识", "user_agent": "浏览器信息",
}
# 和 web/src/feedback/survey.ts 的选项保持一致
USEFUL = {
    "import": "从教务系统一键导入",
    "plan": "四年规划里拖课排学期",
    "credits": "学分进度和「还差多少」",
    "search": "搜课（含培养方案以外的课）",
    "sections": "学期课表里挑教学班",
    "auto": "自动排课",
    "slot": "点课表空格找课",
}


def fetch(key: str, sharecode: str) -> str:
    query = urllib.parse.urlencode({"key": key, "sharecode": sharecode})
    with urllib.request.urlopen(f"{SHARE_LINK}/feedback/export?{query}", timeout=30) as response:
        return response.read().decode("utf-8")


def parse_jsonl(text: str) -> list[dict]:
    rows = []
    for line in filter(None, map(str.strip, text.splitlines())):
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError:
            print(f"跳过坏行：{line[:80]}", file=sys.stderr)
    return rows


def cell(row: dict, column: str) -> str | int:
    value = row.get(column, "")
    if column == "useful":
        return "、".join(USEFUL.get(k, k) for k in str(value).split(",") if k)
    # Excel 会把以 = + - @ 开头的内容当公式，加单引号按文字显示
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return f"'{value}"
    return value


def write_csv(rows: list[dict], out: Path) -> None:
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8-sig", newline="") as target:
        writer = csv.writer(target)
        writer.writerow(HEADERS.values())
        writer.writerows([cell(row, column) for column in HEADERS] for row in rows)
    print(f"已导出 {len(rows)} 条到 {out}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--d1-json", type=Path, help="正式站：wrangler 导出的 JSON")
    source.add_argument("--jsonl", type=Path, help="分享版：已经下载好的 jsonl")
    parser.add_argument("--key", default=os.environ.get("FEEDBACK_EXPORT_KEY", ""), help="分享版的导出密钥")
    parser.add_argument("--sharecode", default=os.environ.get("WORKBUDDY_SHARECODE", ""), help="分享版的分享码")
    parser.add_argument("-o", "--out", type=Path, help="输出的 CSV")
    args = parser.parse_args()

    if args.d1_json:
        rows = json.loads(args.d1_json.read_text(encoding="utf-8-sig"))[0]["results"]
        write_csv(rows, args.out or INSTANCE / "feedback-d1.csv")
        return 0
    if args.jsonl:
        text = args.jsonl.read_text(encoding="utf-8")
    else:
        if not (args.key and args.sharecode):
            parser.error("从分享版下载要同时给导出密钥和分享码；转换本地文件用 --d1-json 或 --jsonl")
        try:
            text = fetch(args.key, args.sharecode)
        except urllib.error.HTTPError as error:
            print(f"导出失败：HTTP {error.code}（密钥不对是 404，分享码不对是 403）", file=sys.stderr)
            return 1
        INSTANCE.mkdir(exist_ok=True)
        raw = INSTANCE / "feedback-workbuddy.jsonl"
        raw.write_text(text, encoding="utf-8", newline="\n")
        print(f"原始数据已存到 {raw}")
    write_csv(parse_jsonl(text), args.out or INSTANCE / "feedback-workbuddy.csv")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
