#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""只读 Git 返工簇复盘信号采集器（吸收自 zcode-prism retro-digest.mjs）。"""
import argparse
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def collect_rework_clusters(days=14, limit=120):
    res = subprocess.run(
        ["git", "log", f"--since={days} days ago", f"-n{limit}", "--name-only", "--pretty=format:__COMMIT__%H %s"],
        cwd=str(ROOT), capture_output=True, text=True, check=False,
    )
    if res.returncode != 0:
        return {"error": res.stderr.strip(), "fixCommits": 0, "hotFiles": []}
    fix_commits = 0
    file_hits = Counter()
    in_fix = False
    for line in res.stdout.splitlines():
        if line.startswith("__COMMIT__"):
            subj = line.split(" ", 1)[1] if " " in line else ""
            in_fix = subj.lower().startswith("fix")
            if in_fix:
                fix_commits += 1
        elif in_fix and line.strip():
            file_hits[line.strip()] += 1
    hot = [{"file": f, "fixHits": c} for f, c in file_hits.most_common(10) if c >= 2]
    return {"days": days, "fixCommits": fix_commits, "hotFiles": hot}


def main():
    ap = argparse.ArgumentParser(description="Read-only git rework cluster digest")
    ap.add_argument("--days", type=int, default=14)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    data = collect_rework_clusters(days=args.days)
    if args.json:
        print(json.dumps(data, ensure_ascii=False, indent=2))
    else:
        print(f"Rework digest (last {data.get('days')}d): {data.get('fixCommits')} fix commits")
        for row in data.get("hotFiles", []):
            print(f"  {row['fixHits']}x  {row['file']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
