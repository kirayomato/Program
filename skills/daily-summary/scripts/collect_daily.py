#!/usr/bin/env python3
"""收集指定日期在 WorkBuddy 中的会话记录与各仓库的产出痕迹。

输出为纯文本报告，供上层汇总使用：会话清单（时间/标题/目录/模型）、
对应仓库当天的 memory 日志、以及当天改动过的文件。
"""

import argparse
import datetime
import os
import sqlite3
import sys
from pathlib import Path

SKIP_DIRS = {
    ".git", "node_modules", "__pycache__", ".venv", "venv", "dist",
    "build", "target", ".idea", ".vscode", "tmp", ".mypy_cache",
    ".pytest_cache", "site-packages",
}
MAX_FILES_PER_REPO = 40
MAX_DEPTH = 4


def default_db_path():
    env = os.environ.get("WORKBUDDY_DB")
    if env:
        return Path(env)
    return Path.home() / ".workbuddy" / "workbuddy.db"


def load_sessions(db_path, day):
    """按本地日期返回会话行。day 为 datetime.date。"""
    if not db_path.exists():
        raise SystemExit(f"找不到会话数据库: {db_path}")

    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    rows = conn.execute(
        "select id, cwd, title, status, created_at, updated_at, model, "
        "is_background_automation from sessions "
        "where deleted_at is null order by created_at"
    ).fetchall()
    conn.close()

    result = []
    for row in rows:
        created = datetime.datetime.fromtimestamp(row["created_at"] / 1000)
        if created.date() != day:
            continue
        updated = datetime.datetime.fromtimestamp(row["updated_at"] / 1000)
        result.append({
            "id": row["id"],
            "cwd": row["cwd"],
            "title": row["title"] or "(未命名)",
            "status": row["status"],
            "model": row["model"] or "-",
            "start": created.strftime("%H:%M"),
            "end": updated.strftime("%H:%M"),
            "duration_min": max(1, round((updated - created).total_seconds() / 60)),
            "automation": bool(row["is_background_automation"]),
        })
    return result


def read_memory(cwd, day):
    """读仓库内的当日 memory 日志，返回 (path, content) 或 None。"""
    if not cwd:
        return None
    path = Path(cwd) / ".workbuddy" / "memory" / f"{day.isoformat()}.md"
    if not path.is_file():
        return None
    try:
        return str(path), path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None


def scan_touched(cwd, day):
    """列出仓库内当天修改过的文件，按时间倒序。"""
    root = Path(cwd)
    if not cwd or not root.is_dir():
        return []
    hits = []
    root_depth = len(root.parts)
    for cur, dirs, files in os.walk(root):
        depth = len(Path(cur).parts) - root_depth
        if depth >= MAX_DEPTH:
            dirs[:] = []
        else:
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            full = Path(cur) / name
            try:
                st = full.stat()
            except OSError:
                continue
            mtime = datetime.datetime.fromtimestamp(st.st_mtime)
            if mtime.date() == day:
                hits.append((mtime, str(full.relative_to(root)), st.st_size))
        if len(hits) > 400:
            break
    hits.sort(reverse=True)
    return hits


def detect_burst(touched, ratio=0.5, minimum=8):
    """同一分钟内集中改动大量文件时，返回 (时刻, 文件数)，否则 None。"""
    buckets = {}
    for mtime, _rel, _size in touched:
        key = mtime.strftime("%H:%M")
        buckets[key] = buckets.get(key, 0) + 1
    if not buckets:
        return None
    key, count = max(buckets.items(), key=lambda kv: kv[1])
    if count >= minimum and count >= len(touched) * ratio:
        return key, count
    return None


def render(day, sessions, show_files):
    lines = [f"# {day.isoformat()} WorkBuddy 会话与产出报告", ""]

    real = [s for s in sessions if not s["automation"]]
    auto = [s for s in sessions if s["automation"]]
    lines.append(f"会话数: {len(sessions)}（交互 {len(real)}，自动化 {len(auto)}）")
    if sessions:
        total = sum(s["duration_min"] for s in sessions)
        lines.append(f"时间跨度合计: {total} 分钟（首条到末条更新时间，不等于实际工时）")
    lines.append("")

    lines.append("## 会话清单")
    for s in sessions:
        flag = " [自动化]" if s["automation"] else ""
        lines.append(
            f"- {s['start']}-{s['end']} (跨度 {s['duration_min']}m) {s['title']}{flag}"
        )
        lines.append(f"  目录: {s['cwd']}  模型: {s['model']}  状态: {s['status']}")
    if not sessions:
        lines.append("- 当天没有会话记录")
    lines.append("")

    repos = {}
    for s in real:
        repos.setdefault(s["cwd"], []).append(s["title"])

    lines.append("## 仓库当日日志")
    if not repos:
        lines.append("- 无")
    for cwd, titles in repos.items():
        lines.append(f"### {cwd}")
        lines.append(f"关联会话: {' / '.join(titles)}")
        mem = read_memory(cwd, day)
        if mem:
            lines.append(f"memory: {mem[0]}")
            lines.append("")
            lines.append(mem[1])
        else:
            lines.append("memory: 无（该仓库当天未沉淀日志，需依赖文件改动推断）")
        if show_files:
            touched = scan_touched(cwd, day)
            if touched:
                lines.append("")
                lines.append(f"当天改动文件（共 {len(touched)} 个，列出前 {min(len(touched), MAX_FILES_PER_REPO)}）:")
                for mtime, rel, size in touched[:MAX_FILES_PER_REPO]:
                    lines.append(f"  {mtime.strftime('%H:%M')} {rel} ({size}B)")
                burst = detect_burst(touched)
                if burst:
                    lines.append(
                        f"  注意: {burst[1]} 个文件集中在 {burst[0]} 同一分钟，"
                        "多半是 git 操作/整体检出导致，不能当作逐个编辑的证据。"
                    )
        lines.append("")

    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser(description="收集指定日期的 WorkBuddy 会话与产出痕迹")
    ap.add_argument("--date", help="日期 YYYY-MM-DD，默认今天")
    ap.add_argument("--db", help="workbuddy.db 路径")
    ap.add_argument("--files", action="store_true", help="同时列出当天改动的文件")
    ap.add_argument("--no-files", action="store_true", help="不列出改动文件")
    ap.add_argument("--out", help="写入文件而不是打印")
    args = ap.parse_args()

    day = (datetime.date.fromisoformat(args.date) if args.date
           else datetime.date.today())
    db_path = Path(args.db) if args.db else default_db_path()

    sessions = load_sessions(db_path, day)
    show_files = args.files and not args.no_files
    text = render(day, sessions, show_files)

    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
        print(f"已写入 {args.out}", file=sys.stderr)
    else:
        print(text)


if __name__ == "__main__":
    main()
