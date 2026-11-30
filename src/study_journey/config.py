"""运行配置。MODE=local 用本机 SQLite；MODE=demo 是网页版（Cloudflare 上就是这个模式）：
没有演示数据，每位同学导入自己的教务数据，存在自己浏览器的 cookie 里。"""
from __future__ import annotations

import os
from datetime import timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class Config:
    MODE = os.environ.get("STUDY_JOURNEY_MODE", "local")
    SECRET_KEY = os.environ.get("SECRET_KEY", "dev-only-not-secret")
    DATABASE = Path(os.environ.get("STUDY_JOURNEY_DB", ROOT / "instance" / "study_journey.sqlite3"))
    FEEDBACK_DB = Path(os.environ.get("STUDY_JOURNEY_FEEDBACK_DB", ROOT / "instance" / "feedback.sqlite3"))
    ENROLLMENT_YEAR = int(os.environ.get("ENROLLMENT_YEAR", "2024"))
    # 自己的行政班，如「数金2401班」。学期课表会优先选本班的教学班
    CLASS_NAME = os.environ.get("CLASS_NAME") or None
    # 开课数据：先找本机下载/导入的（instance/offerings），再找仓库自带的
    OFFERINGS_DIRS = [ROOT / "instance" / "offerings", ROOT / "public" / "static" / "data" / "offerings"]
    SESSION_COOKIE_SAMESITE = "Lax"
    SESSION_COOKIE_SECURE = MODE == "demo"
    PERMANENT_SESSION_LIFETIME = timedelta(days=180)
