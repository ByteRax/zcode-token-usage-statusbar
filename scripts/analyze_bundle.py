#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Release 包体分析器（零运行时依赖，纯标准库）：按 Release 文件清单逐项归因体积，
支持历史对比、重复资源扫描与预算检查。只读明确的构建/分发输入，不扫描用户数据。

口径（/goal 构建安全 2.1 §16-§17，修复 F05/F08）：
- 五个体积字段严格区分：raw_bytes（解压后原始字节）／entry_compressed_bytes（ZIP 条目真实
  压缩字节）／zip_file_bytes（ZIP 文件实际字节）／zip_overhead_bytes（ZIP 文件字节−条目压缩
  之和，含中央目录与元数据）／estimated_deflate_bytes（单文件独立 DEFLATE-9 估算）。
  估算值永不冒充真实包体；估算模式下不使用 ZIP 尺度的总量预算线。
- 预算的统计依据：单文件容量＝raw（不是压缩字节——8 MiB+1 的高度可压缩文件也超硬限制）；
  Release ZIP＝ZIP 文件实际字节；解压总量＝全部 raw 之和。硬限制取自 release_tool 的在野
  更新器契约（8 MiB/16 MiB/64 MiB/256 KiB），软预算不能覆盖或放宽硬限制。
- 增量对比按两边实际分发文件集合取并集，状态分 ADDED/REMOVED/MODIFIED/UNCHANGED；
  Top N 只用于展示，预算检查覆盖全部文件。无效 Git ref 报错退出，不把读取异常伪装成新增。

用法：
  python3 -B scripts/analyze_bundle.py                       # 工作区当前清单
  python3 -B scripts/analyze_bundle.py --zip 包.zip          # 真实 ZIP 条目（真压缩字节）
  python3 -B scripts/analyze_bundle.py --compare-ref <ref>   # 与历史提交比增量
  python3 -B scripts/analyze_bundle.py --format json --top 20
  python3 -B scripts/analyze_bundle.py --check-budget        # 触发强制审查/硬限制时退出码 1

退出码：0 正常；1 --check-budget 触发强制审查或硬限制；2 用法/环境/输入错误。
"""
import argparse
import ast
import hashlib
import importlib.util
import json
import stat
import subprocess
import sys
import zipfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_release_tool(root=ROOT):
    path = Path(root) / "release_tool.py"
    if not path.is_file():
        raise OSError(f"缺少 {path}（--root 必须是含 release_tool.py 的仓库根）")
    spec = importlib.util.spec_from_file_location("analyze_bundle_release_tool", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# 软预算（预警 / 强制审查），可被 --budget-json 覆盖；字段校验见 validate_budgets。
DEFAULT_BUDGETS = {
    "file_warn_bytes": 6 * 1024 * 1024,
    "file_review_bytes": int(6.8 * 1024 * 1024),
    "zip_warn_bytes": 4 * 1024 * 1024,
    "zip_review_bytes": 6 * 1024 * 1024,
    "pr_growth_warn_percent": 3.0,
    "pr_growth_review_percent": 5.0,
}
BUDGET_INT_KEYS = ("file_warn_bytes", "file_review_bytes", "zip_warn_bytes", "zip_review_bytes")
BUDGET_FLOAT_KEYS = ("pr_growth_warn_percent", "pr_growth_review_percent")

# 功能归属：精确名优先于关键字（marketplace.json 不因含 market 归入行情，F08 §17.6）
EXACT_FEATURE = {"LICENSE": "分发契约", "marketplace.json": "分发契约"}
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


def validate_budgets(budgets):
    """软预算配置校验（§17.8）：未知字段、非正数、预警≥审查、类型错误都报错——配置错误
    不得导致预算检查假绿。返回规范化后的配置。"""
    unknown = sorted(set(budgets) - set(DEFAULT_BUDGETS))
    if unknown:
        raise ValueError("未知预算字段: " + ", ".join(unknown))
    validated = dict(DEFAULT_BUDGETS)
    validated.update(budgets)
    for key in BUDGET_INT_KEYS:
        value = validated[key]
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise ValueError(f"预算字段 {key} 必须是正整数: {value!r}")
    for key in BUDGET_FLOAT_KEYS:
        value = validated[key]
        if not isinstance(value, (int, float)) or isinstance(value, bool) or value <= 0:
            raise ValueError(f"预算字段 {key} 必须是正数: {value!r}")
    if validated["file_warn_bytes"] > validated["file_review_bytes"]:
        raise ValueError("file_warn_bytes 不得大于 file_review_bytes")
    if validated["zip_warn_bytes"] > validated["zip_review_bytes"]:
        raise ValueError("zip_warn_bytes 不得大于 zip_review_bytes")
    if validated["pr_growth_warn_percent"] > validated["pr_growth_review_percent"]:
        raise ValueError("pr_growth_warn_percent 不得大于 pr_growth_review_percent")
    return validated


def categorize(path):
    name = path.rsplit("/", 1)[-1]
    if name.endswith((".cjs", ".js")):
        return "js"
    if name.endswith(".py"):
        return "python"
    if name.endswith(".json"):
        return "manifest"
    if name.endswith(".md"):
        return "docs"
    if name.endswith((".png", ".webp", ".gif", ".jpg")):
        return "asset"
    if name == "LICENSE":
        return "license"
    return "other"


def feature_of(path):
    if path in EXACT_FEATURE:
        return EXACT_FEATURE[path]
    lowered = path.lower()
    for key, label in FEATURE_RULES:
        if key in lowered:
            return label
    return "宿主/通用"


def deflate9_estimate(raw):
    compressor = zlib.compressobj(9, zlib.DEFLATED, -15)
    return len(compressor.compress(raw) + compressor.flush())


def budget_levels(raw, compressed, budgets, hard_limits):
    """返回 (软预算级别, 硬限制违规或 None)。软预算与硬限制都按 raw 判——单文件容量＝
    解压后原始字节（goal §16.1 表/F05）；compressed 只是存储侧观测，随行上报不参与判定。"""
    level = "OK"
    if raw >= budgets["file_review_bytes"]:
        level = "REVIEW"
    elif raw >= budgets["file_warn_bytes"]:
        level = "WARN"
    hard = None
    max_file = hard_limits.get("max_file")
    if max_file is not None and raw > max_file:
        hard = f"单文件超过硬限制 {max_file} B"
    return level, hard


def zip_budget_levels(zip_file_bytes, uncompressed_total, budgets, hard_limits):
    level = "OK"
    if zip_file_bytes >= budgets["zip_review_bytes"]:
        level = "REVIEW"
    elif zip_file_bytes >= budgets["zip_warn_bytes"]:
        level = "WARN"
    hard = []
    max_asset, max_total = hard_limits.get("max_asset"), hard_limits.get("max_total")
    if max_asset is not None and zip_file_bytes > max_asset:
        hard.append(f"ZIP 文件超过硬限制 {max_asset} B")
    if max_total is not None and uncompressed_total > max_total:
        hard.append(f"解压总量超过硬限制 {max_total} B")
    return level, hard


def collect_entries(files, compressed=None, hard_limits=None, budgets=None):
    """files: {name: bytes}（Release 清单口径）；compressed: {name: 真实条目压缩字节}（--zip）。
    返回 (逐文件行, 汇总, findings)。缺省压缩口径为单文件独立 DEFLATE-9 估算，永不冒充真实。"""
    hard_limits = hard_limits or {}
    budgets = budgets or DEFAULT_BUDGETS
    rows, seen = [], {}
    findings = []
    total_raw = total_comp = 0
    for name in sorted(files):
        raw = files[name]
        entry = {
            "path": name,
            "category": categorize(name),
            "feature": feature_of(name),
            "raw_bytes": len(raw),
            "compressed_bytes": compressed[name] if compressed is not None else deflate9_estimate(raw),
            "compressed_kind": "zip-entry" if compressed is not None else "estimated_deflate",
        }
        digest = hashlib.sha256(raw).hexdigest()
        entry["sha256"] = digest
        seen.setdefault(digest, []).append(name)
        total_raw += entry["raw_bytes"]
        total_comp += entry["compressed_bytes"]
        rows.append(entry)
    for row in rows:
        group = seen[row["sha256"]]
        row["duplicate_group"] = group[0] if len(group) > 1 else None
    summary = {"file_count": len(rows), "total_raw_bytes": total_raw,
               "total_compressed_bytes": total_comp,
               "compressed_kind": rows[0]["compressed_kind"] if rows else None}
    for row in rows:
        level, hard = budget_levels(row["raw_bytes"], row["compressed_bytes"], budgets, hard_limits)
        row["budget_status"] = level
        if hard:
            findings.append(f"HARD: {row['path']} {hard}（raw={row['raw_bytes']} B）")
        elif level != "OK":
            findings.append(f"{level}: {row['path']} 单文件容量 {row['raw_bytes']} B（软预算线按 raw 口径）")
    return rows, summary, findings


def zip_entries(path, hard_limits):
    """读真实 ZIP：返回 ({name: bytes}, {name: 真实压缩字节}, ZIP 文件字节, findings, 跳过条目数)。
    安全边界（§17.5）：重复条目、目录/非普通文件、加密、不支持的压缩方式、
    单条目与总解压量上限；超限先用元数据识别，不做无界解压。"""
    findings = []
    files, compressed = {}, {}
    total = 0
    with zipfile.ZipFile(path) as archive:
        infos = archive.infolist()
        names = [info.filename for info in infos]
        duplicates = sorted({n for n in names if names.count(n) > 1})
        for info in infos:
            mode = info.external_attr >> 16
            if info.is_dir():
                findings.append(f"HARD: ZIP 条目是目录: {info.filename}")
                continue
            if info.flag_bits & 1:
                raise ValueError(f"ZIP 条目已加密，拒绝分析: {info.filename}")
            if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                raise ValueError(f"ZIP 条目压缩方式不支持: {info.filename}")
            if stat.S_IFMT(mode) not in (0, stat.S_IFREG):
                findings.append(f"HARD: ZIP 条目不是普通文件: {info.filename}")
                continue
            max_file = hard_limits.get("max_file")
            if max_file is not None and info.file_size > max_file:
                findings.append(f"HARD: {info.filename} 解压后 {info.file_size} B 超过单文件硬限制")
                continue   # 超限条目按元数据识别，不做无界解压
            total += info.file_size
            max_total = hard_limits.get("max_total")
            if max_total is not None and total > max_total:
                raise ValueError("ZIP 总解压量超过硬限制，拒绝完整解压")
            data = archive.read(info)
            if len(data) != info.file_size:
                raise ValueError(f"ZIP 条目字节与声明不符: {info.filename}")
            files[info.filename] = data
            compressed[info.filename] = info.compress_size
    if duplicates:
        findings.append(f"HARD: ZIP 存在重复条目: {', '.join(duplicates)}")
    zip_file_bytes = Path(path).stat().st_size
    skipped = len(infos) - len(files)
    return files, compressed, zip_file_bytes, findings, skipped


def ref_names(repo_root, ref):
    """从 ref 的 release_tool.py 用 AST 提取当时的分发清单（PLUGIN/SOURCES/SYNC_FILES），
    对比按两边实际分发文件集合取并集（§17.3）。解析失败/文件缺失按输入错误退出。"""
    done = subprocess.run(["git", "-C", str(repo_root), "cat-file", "blob", f"{ref}:release_tool.py"],
                          capture_output=True)
    if done.returncode != 0:
        raise ValueError(f"读取 {ref}:release_tool.py 失败: {done.stderr.decode(errors='replace')[:200]}")
    tree = ast.parse(done.stdout.decode("utf-8", errors="replace"))
    literals = {}
    starred = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            name = node.targets[0].id
            value = node.value
            if isinstance(value, (ast.List, ast.Tuple)):
                # 元素带 *NAME 展开时按「字面元素 + 被展开名单」记录（SOURCES = (*SYNC_FILES, ...)）
                items, expanded = [], []
                ok = True
                for elt in value.elts:
                    if isinstance(elt, ast.Starred) and isinstance(elt.value, ast.Name):
                        expanded.append(elt.value.id)
                    elif isinstance(elt, ast.Constant):
                        items.append(elt.value)
                    else:
                        ok = False
                        break
                if ok:
                    starred[name] = (items, expanded)
                    if not expanded:
                        literals[name] = tuple(items)   # 纯字面元组同时落 literals，供展开名单解析
                    continue
            try:
                literals[name] = ast.literal_eval(value)
            except (ValueError, SyntaxError):
                continue
    plugin = literals.get("PLUGIN")
    # SYNC_FILES 是纯字面元组时落 literals；无星号展开时也可能落 starred（同一收集器）
    sync_files = literals.get("SYNC_FILES") or (starred.get("SYNC_FILES") or (None,))[0]
    if not (isinstance(plugin, str) and isinstance(sync_files, (list, tuple)) and "SOURCES" in starred):
        raise ValueError(f"{ref} 的 release_tool.py 缺少可静态求值的 PLUGIN/SOURCES/SYNC_FILES")
    items, expanded = starred["SOURCES"]
    resolved = list(items)
    for ref_name in expanded:
        extra = literals.get(ref_name)
        if not isinstance(extra, (list, tuple)):
            raise ValueError(f"{ref} 的 SOURCES 展开名单 {ref_name} 不可静态求值")
        resolved += list(extra)
    prefix = f"plugins/{plugin}/"
    return sorted({"LICENSE", "marketplace.json", *(prefix + p for p in resolved)})


def ref_files(repo_root, ref, names):
    files = {}
    for name in names:
        done = subprocess.run(["git", "-C", str(repo_root), "cat-file", "blob", f"{ref}:{name}"],
                              capture_output=True)
        if done.returncode == 0:
            files[name] = done.stdout
    return files


def apply_deltas(rows, base_rows):
    """按两边实际文件集合取并集做增量；状态 ADDED/REMOVED/MODIFIED/UNCHANGED（§17.3）。
    新增文件计入总量增长，删除文件反映真实体积收益。"""
    base = {row["path"]: row for row in base_rows}
    current = {row["path"]: row for row in rows}
    for row in rows:
        old = base.get(row["path"])
        if old is None:
            row["status"], row["delta_bytes"], row["delta_percent"] = "ADDED", row["raw_bytes"], None
        else:
            delta = row["raw_bytes"] - old["raw_bytes"]
            row["delta_bytes"] = delta
            row["delta_percent"] = None if not old["raw_bytes"] else round(100.0 * delta / old["raw_bytes"], 2)
            row["status"] = "UNCHANGED" if delta == 0 and row["sha256"] == old["sha256"] else "MODIFIED"
    for path, old in base.items():
        if path not in current:
            rows.append({"path": path, "category": categorize(path), "feature": feature_of(path),
                         "raw_bytes": 0, "compressed_bytes": 0,
                         "compressed_kind": base_rows[0]["compressed_kind"] if base_rows else None,
                         "sha256": old["sha256"], "duplicate_group": None,
                         "status": "REMOVED", "delta_bytes": -old["raw_bytes"],
                         "delta_percent": None, "budget_status": "OK"})


def growth_findings(rows, budgets):
    """增量预算检查覆盖全部文件（Top N 只用于展示，F08 §17.1）。"""
    findings = []
    for row in rows:
        delta_percent = row.get("delta_percent")
        delta_bytes = row.get("delta_bytes") or 0
        if row.get("status") == "ADDED" or (delta_percent is None and delta_bytes > 0):
            # ADDED 与「零基线长出来的改动」都没有百分比可算，走绝对字节门（红队三轮 7）
            level = "REVIEW" if delta_bytes >= budgets["file_review_bytes"] else \
                "WARN" if delta_bytes >= budgets["file_warn_bytes"] else None
            if level:
                findings.append(f"{level}: 新增/零基线 {row['path']} (+{delta_bytes} B)")
        elif delta_percent is not None and delta_percent > 0 and delta_bytes > 0:
            level = "REVIEW" if delta_percent >= budgets["pr_growth_review_percent"] else \
                "WARN" if delta_percent >= budgets["pr_growth_warn_percent"] else None
            if level:
                findings.append(f"{level}: {row['path']} 增长 {delta_percent}% (+{delta_bytes} B)")
    return findings


def totals_summary(rows, base_rows, zip_file_bytes=None, base_zip_file_bytes=None):
    """整体变化（§17.2）：原始总量、ZIP 实际总量（两侧可得时）、估算压缩总量与文件状态计数。
    历史口径不同（估算 vs 真实）时如实标注，不算虚假增长率。"""
    summary = {"status_counts": {}}
    for row in rows:
        summary["status_counts"][row["status"]] = summary["status_counts"].get(row["status"], 0) + 1
    summary["total_raw_delta_bytes"] = sum(r.get("delta_bytes") or 0 for r in rows)
    summary["total_compressed_delta_bytes"] = None
    if base_rows and rows and rows[0]["compressed_kind"] == base_rows[0]["compressed_kind"]:
        current_comp = sum(r["compressed_bytes"] for r in rows if r["status"] != "REMOVED")
        base_comp = sum(r["compressed_bytes"] for r in base_rows)
        summary["total_compressed_delta_bytes"] = current_comp - base_comp
    if zip_file_bytes is not None and base_zip_file_bytes is not None:
        summary["zip_file_delta_bytes"] = zip_file_bytes - base_zip_file_bytes
    return summary


def render_table(rows, summary, findings, totals=None):
    lines = [f"{'path':<58} {'cat':<9} {'raw':>9} {'comp':>9} {'delta':>8} {'status':<9} dup",
             "-" * 110]
    for row in rows:
        delta = "" if row.get("delta_bytes") is None else f"{row['delta_bytes']:+d}"
        status = row.get("status", "")
        dup = "" if not row["duplicate_group"] else "dup:" + row["duplicate_group"][:8]
        lines.append(f"{row['path']:<58} {row['category']:<9} {row['raw_bytes']:>9} "
                     f"{row['compressed_bytes']:>9} {delta:>8} {status:<9} {dup}")
    lines.append(f"合计: {summary['file_count']} 文件 raw={summary['total_raw_bytes']} "
                 f"compressed({summary['compressed_kind']})={summary['total_compressed_bytes']}")
    if totals:
        lines.append(f"增量: {totals['status_counts']} rawΔ={totals['total_raw_delta_bytes']}B" +
                     (f" zipΔ={totals['zip_file_delta_bytes']}B" if "zip_file_delta_bytes" in totals else "") +
                     (f" 压缩Δ={totals['total_compressed_delta_bytes']}B"
                      if totals["total_compressed_delta_bytes"] is not None else "（口径不同不计压缩Δ）"))
    for finding in findings:
        lines.append(f"[预算] {finding}")
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--zip", type=Path, help="分析真实 ZIP 的条目与真实压缩字节")
    parser.add_argument("--compare-ref", help="与该 git ref 的分发清单比增量")
    parser.add_argument("--format", choices=("table", "json", "markdown"), default="table")
    parser.add_argument("--top", type=int, default=15, help="table/markdown 只展示前 N 大（预算检查不受限）")
    parser.add_argument("--check-budget", action="store_true", help="触发强制审查或硬限制时退出码 1")
    parser.add_argument("--budget-json", type=Path, help="覆盖软预算（键见 DEFAULT_BUDGETS；有字段校验）")
    args = parser.parse_args(argv)
    try:
        tool = load_release_tool(args.root)
    except (OSError, ImportError) as exc:
        print(f"analyze_bundle: {exc}", file=sys.stderr)
        return 2
    # 本工具可核对的三项硬限制；MAX_MANIFEST 属 release-manifest 检查，不在本分析器口径内
    hard_limits = {"max_file": tool.MAX_FILE, "max_asset": tool.MAX_ASSET, "max_total": tool.MAX_TOTAL}
    try:
        budgets = validate_budgets(dict(DEFAULT_BUDGETS, **(
            json.loads(args.budget_json.read_text(encoding="utf-8")) if args.budget_json else {})))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"analyze_bundle: 预算配置无效: {exc}", file=sys.stderr)
        return 2
    zip_mode = args.zip is not None
    findings, zip_file_bytes, compressed = [], None, None
    if zip_mode:
        files, compressed, zip_file_bytes, zip_findings, zip_skipped = zip_entries(args.zip, hard_limits)
        findings += zip_findings
        uncompressed_total = sum(len(data) for data in files.values())
        zip_level, zip_hard = zip_budget_levels(zip_file_bytes, uncompressed_total, budgets, hard_limits)
        if zip_hard:
            findings += [f"HARD: {h}" for h in zip_hard]
        elif zip_level != "OK":
            findings.append(f"{zip_level}: ZIP 文件实际字节 {zip_file_bytes} B")
    else:
        files = {name: (args.root / name).read_bytes() for name in tool.NAMES
                 if (args.root / name).is_file()}
        missing = [name for name in tool.NAMES if name not in files]
        if missing:
            print(f"analyze_bundle: 分发清单必需文件缺失: {', '.join(missing)}", file=sys.stderr)
            return 2
    rows, summary, entry_findings = collect_entries(files, compressed=compressed if zip_mode else None,
                                                    hard_limits=hard_limits, budgets=budgets)
    findings += entry_findings
    base_rows, totals = None, None
    if args.compare_ref:
        check = subprocess.run(["git", "-C", str(args.root), "rev-parse", "--verify",
                                args.compare_ref + "^{commit}"], capture_output=True)
        if check.returncode != 0:
            print(f"analyze_bundle: 无效 Git ref: {args.compare_ref}", file=sys.stderr)
            return 2
        try:
            base_names = ref_names(args.root, args.compare_ref)
            base_rows, _, _ = collect_entries(ref_files(args.root, args.compare_ref, base_names),
                                              hard_limits=hard_limits, budgets=budgets)
            apply_deltas(rows, base_rows)
            totals = totals_summary(rows, base_rows, zip_file_bytes=zip_file_bytes)
            findings += growth_findings(rows, budgets)
        except (ValueError, TypeError, OSError) as exc:
            print(f"analyze_bundle: 历史对比输入错误: {exc}", file=sys.stderr)
            return 2
    shown = sorted(rows, key=lambda r: -r["raw_bytes"])
    if args.format == "json":
        print(json.dumps({"summary": summary, "totals": totals, "rows": rows,
                          "budget_findings": findings, "budgets": budgets,
                          "hard_limits": hard_limits, "zip_file_bytes": zip_file_bytes,
                          "zip_skipped_entries": zip_skipped if zip_mode else None,
                          "zip_overhead_bytes": (zip_file_bytes - summary["total_compressed_bytes"])
                          if zip_mode else None}, indent=2, sort_keys=True))
    else:
        head = shown if args.top <= 0 else shown[:args.top]
        if args.format == "markdown":
            lines = ["| path | category | feature | raw_bytes | compressed_bytes | delta_bytes | status |",
                     "|---|---|---|---:|---:|---:|---|"]
            for row in head:
                delta = "" if row.get("delta_bytes") is None else f"{row['delta_bytes']:+d}"
                lines.append(f"| {row['path']} | {row['category']} | {row['feature']} | "
                             f"{row['raw_bytes']} | {row['compressed_bytes']} | {delta} | "
                             f"{row.get('status', '')} |")
            lines.append(f"合计 raw={summary['total_raw_bytes']} "
                         f"compressed({summary['compressed_kind']})={summary['total_compressed_bytes']}")
            lines.extend(f"[预算] {finding}" for finding in findings)
            print("\n".join(lines))
        else:
            print(render_table(head, summary, findings, totals))
    blocking = [f for f in findings if f.startswith("HARD") or f.startswith("REVIEW")]
    if args.check_budget:
        for finding in findings:
            print(f"[预算] {finding}", file=sys.stderr)
        return 1 if blocking else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
