"""站内问卷提交和导出。"""
from __future__ import annotations

import csv
import json
from datetime import UTC, datetime
from pathlib import Path

import click
from flask import Blueprint, current_app, request

from ..config import ROOT
from ..models import feedback

bp = Blueprint("feedback", __name__)


@bp.app_context_processor
def feedback_options() -> dict:
    return {
        "GRADES": feedback.GRADES, "WOULD_USE": feedback.WOULD_USE,
        "USEFUL_OPTIONS": feedback.USEFUL_OPTIONS,
    }


@bp.post("/feedback")
def submit() -> tuple[dict, int]:
    path = current_app.config["FEEDBACK_DB"]
    if path is None:
        return feedback.error_body(feedback.STORAGE_ERROR), 503
    now = datetime.now(UTC)
    status, body, record = feedback.handle(
        request.get_json(silent=True), page_fallback="", user_agent=request.headers.get("User-Agent", ""),
        ip=request.headers.get("CF-Connecting-IP") or request.remote_addr or "",
        secret=current_app.config["SECRET_KEY"], mode=current_app.config["MODE"], now=now,
    )
    if record is not None:
        import sqlite3

        try:
            store = feedback.SqliteFeedbackStore(path)
            if store.count_recent(record["ip_hash"], feedback.since_for(now)) >= feedback.RATE_LIMIT:
                return feedback.error_body(feedback.LIMIT_ERROR), 429
            store.save(record)
        except feedback.RateLimitedError:
            return feedback.error_body(feedback.LIMIT_ERROR), 429
        except (OSError, sqlite3.Error, UnicodeError):
            current_app.logger.exception("问卷保存失败")
            return feedback.error_body(feedback.STORAGE_ERROR), 500
    return body, status


def _export_value(row: dict, column: str) -> str | int:
    value = row[column]
    if column == "useful":
        return "、".join(feedback.USEFUL_OPTIONS[key] for key in value.split(",") if key)
    # Excel 打开 CSV 时，把可能被当成公式的问卷内容按文字显示。
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


@bp.cli.command("export")
@click.option("--d1-json", type=click.Path(exists=True, dir_okay=False, path_type=Path),
              help="读取 Wrangler 导出的 D1 JSON 文件。")
@click.option("-o", "out", type=click.Path(dir_okay=False, path_type=Path),
              default=ROOT / "instance" / "feedback.csv", help="输出 CSV 路径。")
def export_command(d1_json: Path | None, out: Path) -> None:
    """把问卷反馈导出为 Excel 可打开的 CSV。"""
    if d1_json is None:
        path = current_app.config["FEEDBACK_DB"]
        if path is None:
            raise click.ClickException(feedback.STORAGE_ERROR)
        rows = feedback.SqliteFeedbackStore(path).rows()
    else:
        with d1_json.open(encoding="utf-8-sig") as source:
            rows = json.load(source)[0]["results"]
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8-sig", newline="") as target:
        writer = csv.writer(target)
        writer.writerow(feedback.EXPORT_HEADERS.values())
        for row in rows:
            writer.writerow(_export_value(row, column) for column in feedback.EXPORT_HEADERS)
    click.echo(f"已导出 {len(rows)} 条到 {out}")
