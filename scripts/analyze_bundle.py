#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Release 包体分析器（零运行时依赖，纯标准库）：按 Release 文件清单逐项归因体积，
支持历史对比、重复资源扫描与包体预算检查。只读明确的构建/分发输入，不扫描用户数据。

口径（/goal 构建安全 2.0 §19-§21）：
- compressed 字段分两种且必须区分：--zip 模式读真实 ZIP 条目的 compress_size（打包机事实）；
  其余模式给「单文件独立 DEFLATE-9 估算」，与真实 ZIP 大小不可相加互替（ZIP 里相邻可压缩条目
  互相独立，估算总和通常偏小）。
- 预算分「预警 / 强制审查」两级软预算，与 release_tool 的历史硬上限（8 MiB/16 MiB/64 MiB/
  256 KiB，在野更新器契约，不得为超限改协议）分开报告；软预算可被 --budget-json 覆盖。
- 重复资源按内容 SHA-256 分组（same-raw 才算重复）；编码不同内容相同的不猜等价。

用法：
  python3 -B scripts/analyze_bundle.py                       # 工作区当前清单
  python3 -B scripts/analyze_bundle.py --zip 包.zip          # 真实 ZIP 条目（真压缩字节）
  python3 -B scripts/analyze_bundle.py --compare-ref <ref>   # 与历史提交比增量（raw 与估算）
  python3 -B scripts/analyze_bundle.py --format json --top 20
  python3 -B scripts/analyze_bundle.py --check-budget        # 超软预算退出码 1

退出码：0 正常；1 --check-budget 触发强制审查级；2 用法/环境错误。
"""
import argparse
import hashlib
import importlib.util
import io
import json
import subprocess
import sys
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_release_tool():
    spec = importlib.util.spec_from_file_location("analyze_bundle_release_tool", ROOT / "release_tool.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# 软预算（预警 / 强制审查），可被 --budget-json 覆盖；与 release_tool 硬上限分开报告。
DEFAULT_BUDGETS = {
    "file_warn_bytes": 6 * 1024 * 1024,
    "file_review_bytes": int(6.8 * 1024 * 1024),
    "zip_warn_bytes": 4 * 1024 * 1024,
    "zip_review_bytes": 6 * 1024 * 1024,
    "pr_growth_warn_percent": 3.0,
    "pr_growth_review_percent": 5.0,
}

# 功能归属：按文件名的最小可靠映射（新功能接入时在此登记一行）。
FEATURE_RULES = (
    ("overlay", "浮层状态条"),
    ("quota", "额度"),
    ("model-puller", "模型拉取/增强"),
    ("sysmon", "系统资源"),
    ("pet", "桌面伙伴"),
    ("market", "行情"),
    ("mobile", "移动远控"),
    ("account", "账号管家"),
    ("assets", "会话资源中心"),
    ("supporters", "鸣谢"),
)


def categorize(path):
    name = path.rsplit("/", 1)[-1]
    if name.endswith((".cjs", ".js")):
        return "js"
    if name.endswith(".py"):
        return "python"
    if name.endswith((".json",)):
        return "manifest"
    if name.endswith((".md",)):
        return "docs"
    if name.endswith((".png", ".webp", ".gif", ".jpg")):
        return "asset"
    if name == "LICENSE":
        return "license"
    return "other"


def feature_of(path):
    lowered = path.lower()
    for key, label in FEATURE_RULES:
        if key in lowered:
            return label
    if path == "LICENSE" or path == "marketplace.json":
        return "分发契约"
    return "宿主/通用"


def deflate9_estimate(raw):
    compressor = zlib.compressobj(9, zlib.DEFLATED, -15)
    return len(compressor.compress(raw) + compressor.flush())


def budget_status(raw, compressed, budgets, zip_mode=False):
    warn = budgets["zip_warn_bytes"] if zip_mode else budgets["file_warn_bytes"]
    review = budgets["zip_review_bytes"] if zip_mode else budgets["file_review_bytes"]
    if compressed >= review:
        return "REVIEW"
    if compressed >= warn:
        return "WARN"
    return "OK"


def collect_entries(files, compressed=None, zip_mode=False):
    """files: {name: bytes}（Release 清单口径）。compressed: {name: 真实压缩字节}（--zip 模式），
    缺省逐文件给独立 DEFLATE-9 估算——两种口径以 compressed_kind 标记，不可相加互替。
    返回逐文件报告行与汇总。"""
    rows, seen = [], {}
    total_raw = total_comp = 0
    for name in sorted(files):
        raw = files[name]
        entry = {
            "path": name,
            "category": categorize(name),
            "feature": feature_of(name),
            "raw_bytes": len(raw),
            "compressed_bytes": compressed[name] if compressed else deflate9_estimate(raw),
            "compressed_kind": "zip-entry" if zip_mode else "deflate9-estimate",
        }
        digest = hashlib.sha256(raw).hexdigest()
        entry["sha256"] = digest
        seen.setdefault(digest, []).append(name)
        total_raw += len(raw)
        total_comp += entry["compressed_bytes"]
        rows.append(entry)
    for row in rows:
        group = seen[row["sha256"]]
        row["duplicate_group"] = group[0] if len(group) > 1 else None
    summary = {"file_count": len(rows), "total_raw_bytes": total_raw,
               "total_compressed_bytes": total_comp, "compressed_kind": rows[0]["compressed_kind"] if rows else None}
    return rows, summary


def zip_entries(path):
    """读真实 ZIP：返回 ({name: bytes}, {name: 真实压缩字节})。"""
    import zipfile
    files, compressed = {}, {}
    with zipfile.ZipFile(path) as archive:
        for info in archive.infolist():
            files[info.filename] = archive.read(info)
            compressed[info.filename] = info.compress_size
    return files, compressed


def ref_files(repo_root, ref, names):
    files = {}
    for name in names:
        done = subprocess.run(["git", "cat-file", "blob", f"{ref}:{name}"],
                              cwd=repo_root, capture_output=True)
        if done.returncode == 0:
            files[name] = done.stdout
    return files


def apply_deltas(rows, base_rows):
    base = {row["path"]: row for row in base_rows}
    for row in rows:
        old = base.get(row["path"])
        row["delta_bytes"] = None if old is None else row["raw_bytes"] - old["raw_bytes"]
        row["delta_percent"] = None if not old or not old["raw_bytes"] else \
            round(100.0 * row["delta_bytes"] / old["raw_bytes"], 2)


def budget_verdict(summary, rows, budgets, deltas_applied, zip_mode=False):
    """软预算两级判定。总量级（zip_warn/zip_review）只对真实 ZIP 口径生效——估算模式下
    「单文件独立 DEFLATE-9 之和」不可与 ZIP 尺度线互比（2026-12-15 三轮审查口径修正）；
    行级判定统一走 budget_status。"""
    findings = []
    if zip_mode:
        key = "total_compressed_bytes"
        if summary[key] >= budgets["zip_review_bytes"]:
            findings.append(f"REVIEW: 总压缩体积 {summary[key]} ≥ 强制审查线 {budgets['zip_review_bytes']}")
        elif summary[key] >= budgets["zip_warn_bytes"]:
            findings.append(f"WARN: 总压缩体积 {summary[key]} ≥ 预警线 {budgets['zip_warn_bytes']}")
    for row in rows:
        level = budget_status(row["raw_bytes"], row["compressed_bytes"], budgets)
        if level != "OK":
            findings.append(f"{level}: {row['path']} {row['compressed_bytes']} 字节")
    if deltas_applied:
        growth = [row for row in rows if row.get("delta_percent") is not None and row["delta_percent"] > 0]
        for row in sorted(growth, key=lambda r: -r["delta_bytes"])[:5]:
            level = "REVIEW" if row["delta_percent"] >= budgets["pr_growth_review_percent"] else \
                "WARN" if row["delta_percent"] >= budgets["pr_growth_warn_percent"] else None
            if level:
                findings.append(f"{level}: {row['path']} 增长 {row['delta_percent']}% (+{row['delta_bytes']}B)")
    return findings


def render_table(rows, summary, findings):
    lines = [f"{'path':<58} {'cat':<9} {'raw':>9} {'comp':>9} {'delta':>8}  dup",
             "-" * 100]
    for row in rows:
        delta = "" if row.get("delta_bytes") is None else f"{row['delta_bytes']:+d}"
        dup = "" if not row["duplicate_group"] else "dup:" + row["duplicate_group"][:8]
        lines.append(f"{row['path']:<58} {row['category']:<9} {row['raw_bytes']:>9} "
                     f"{row['compressed_bytes']:>9} {delta:>8}  {dup}")
    lines.append(f"合计: {summary['file_count']} 文件 raw={summary['total_raw_bytes']} "
                 f"compressed({summary['compressed_kind']})={summary['total_compressed_bytes']}")
    for finding in findings:
        lines.append(f"[预算] {finding}")
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--zip", type=Path, help="分析真实 ZIP 的条目与真实压缩字节")
    parser.add_argument("--compare-ref", help="与该 git ref 的同名清单文件比增量")
    parser.add_argument("--format", choices=("table", "json", "markdown"), default="table")
    parser.add_argument("--top", type=int, default=15, help="table/markdown 模式只展示前 N 大")
    parser.add_argument("--check-budget", action="store_true", help="超强制审查线时退出码 1")
    parser.add_argument("--budget-json", type=Path, help="覆盖软预算（键见 DEFAULT_BUDGETS）")
    args = parser.parse_args(argv)
    tool = load_release_tool()
    budgets = dict(DEFAULT_BUDGETS)
    if args.budget_json:
        budgets.update(json.loads(args.budget_json.read_text(encoding="utf-8")))
    zip_mode = args.zip is not None
    compressed = None
    if zip_mode:
        files, compressed = zip_entries(args.zip)
    else:
        files = {name: (args.root / name).read_bytes() for name in tool.NAMES
                 if (args.root / name).is_file()}
    rows, summary = collect_entries(files, compressed=compressed, zip_mode=zip_mode)
    base_rows = None
    if args.compare_ref:
        base_rows, _ = collect_entries(ref_files(args.root, args.compare_ref, [r["path"] for r in rows]))
        apply_deltas(rows, base_rows)
    findings = budget_verdict(summary, rows, budgets, deltas_applied=base_rows is not None, zip_mode=zip_mode)
    shown = sorted(rows, key=lambda r: -r["raw_bytes"])
    if args.format == "json":
        print(json.dumps({"summary": summary, "rows": rows, "budget_findings": findings,
                          "budgets": budgets}, indent=2, sort_keys=True))
    else:
        head = shown if args.top <= 0 else shown[:args.top]
        if args.format == "markdown":
            lines = ["| path | category | feature | raw_bytes | compressed_bytes | delta_bytes |",
                     "|---|---|---|---:|---:|---:|"]
            for row in head:
                delta = "" if row.get("delta_bytes") is None else f"{row['delta_bytes']:+d}"
                lines.append(f"| {row['path']} | {row['category']} | {row['feature']} | "
                             f"{row['raw_bytes']} | {row['compressed_bytes']} | {delta} |")
            lines.append(f"合计 raw={summary['total_raw_bytes']} "
                         f"compressed({summary['compressed_kind']})={summary['total_compressed_bytes']}")
            lines.extend(f"[预算] {finding}" for finding in findings)
            print("\n".join(lines))
        else:
            print(render_table(head, summary, findings))
    hard = [f for f in findings if f.startswith("REVIEW")]
    if args.check_budget:
        for finding in findings:
            print(f"[预算] {finding}", file=sys.stderr)
        return 1 if hard else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
