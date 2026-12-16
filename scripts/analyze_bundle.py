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
- 增量对比按两边实际分发文件集合取并集，状态分 ADDED/REMOVED/MODIFIED/RENAMED/UNCHANGED；
  Top N 只用于展示，预算检查覆盖全部文件。无效 Git ref 报错退出，不把读取异常伪装成新增。
- 历史输入完整性（§19）：历史读取一律用固定解析后的 commit SHA。清单合法不存在（早于发布链）、
  声明存在但 blob 缺失、git 命令失败、清单解析失败、结构不支持都显式报告「历史分析不完整」，
  缺失文件绝不标记为 ADDED，增量与增长率整体不计（fail-closed）。
- 统计口径（§20）：声明原始总量／实际安全读取总量／跳过条目数／声明压缩总量／实际 ZIP 字节／
  归档开销分开上报；summary.complete=false 或历史不完整时，报告带「统计不完整」标记，
  不得输出看似完整的健康结论。重复条目扫描为线性（dict/Counter，不用 names.count）。
- 资源级归因（§22）：对内嵌 base64 图片/SVG/CSS 与语料类文件按 product/source_path/resource_type
  聚合。解码字节数≠像素内存，独立 DEFLATE 估算≠ZIP 精确贡献。只扫分发清单文件，不扫用户
  会话/配置/凭证/本地数据库。
- 治理建议（§23）：advisories 数组给出可执行建议（预估收益为估算下界，附验证方法与兼容风险）。

用法：
  python3 -B scripts/analyze_bundle.py                       # 工作区当前清单
  python3 -B scripts/analyze_bundle.py --zip 包.zip          # 真实 ZIP 条目（真压缩字节）
  python3 -B scripts/analyze_bundle.py --compare-ref <ref>   # 与历史提交比增量
  python3 -B scripts/analyze_bundle.py --zip 包.zip --release-manifest 清单.json
                                                             # 复用 release_unpack 校验资产声明
  python3 -B scripts/analyze_bundle.py --format json --top 20
  python3 -B scripts/analyze_bundle.py --check-budget        # 触发强制审查/硬限制/历史不完整时退出码 1

退出码：0 正常；1 --check-budget 触发强制审查、硬限制或历史分析不完整；2 用法/环境/输入错误。
"""
import argparse
import ast
import base64
import binascii
import hashlib
import importlib.util
import json
import re
import stat
import subprocess
import sys

sys.dont_write_bytecode = True   # 2.3-②MINOR-1：与 release_tool 同纪律，禁写 pyc
import zipfile
import zlib
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def load_release_tool(root=ROOT):
    path = Path(root) / "release_tool.py"
    if not path.is_file():
        raise OSError(f"缺少 {path}（--root 必须是含 release_tool.py 的仓库根）")
    # 2.3-②MINOR-1：compile 已读字节执行，关闭 __pycache__ 预置读通道
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
        "analyze_bundle_release_tool", path))
    exec(compile(path.read_bytes(), str(path), "exec"), module.__dict__)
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


def collect_entries(files, compressed=None, hard_limits=None, budgets=None, declared=None):
    """files: {name: bytes}（Release 清单口径）；compressed: {name: 真实条目压缩字节}（--zip）。
    declared: {raw, compressed, skipped} ZIP 元数据的声明口径（§20）；缺省视为完整读取。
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
    # §20 统计口径：声明原始总量（ZIP 元数据声明）/ 实际安全读取总量 / 跳过条目数分开上报；
    # 有跳过时 complete=false，报告必须显式标注，不得输出看似完整的健康结论。
    summary = {"file_count": len(rows), "total_raw_bytes": total_raw,
               "total_compressed_bytes": total_comp,
               "compressed_kind": rows[0]["compressed_kind"] if rows else None,
               "declared_raw_bytes": declared["raw"] if declared else total_raw,
               "declared_compressed_bytes": declared["compressed"] if declared else None,
               "skipped_entries": declared["skipped"] if declared else 0,
               "complete": True if declared is None else declared["skipped"] == 0}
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
        # 重复条目计数必须线性（§20）：Counter 一遍统计，不用 names.count 的 O(n²) 循环
        counts = Counter(info.filename for info in infos)
        duplicates = sorted(name for name, count in counts.items() if count > 1)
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


class HistoryIncomplete(ValueError):
    """§19：历史输入不完整。kind ∈ manifest_absent（清单合法不存在）/ blob_missing（声明存在
    但 blob 缺失或不可读）/ git_failure（git 命令失败）/ manifest_parse（清单解析失败）/
    unsupported_structure（不支持的结构）。继承 ValueError 保持「按输入错误处理」的旧契约。"""

    def __init__(self, kind, detail):
        super().__init__(f"{kind}: {detail}")
        self.kind = kind
        self.detail = detail


def resolve_commit(repo_root, ref):
    """无效 ref 是输入错误（退出码 2）；成功后所有历史读取只用返回的固定 SHA（§19）。"""
    done = subprocess.run(["git", "-C", str(repo_root), "rev-parse", "--verify", f"{ref}^{{commit}}"],
                          capture_output=True)
    if done.returncode != 0:
        raise ValueError(f"无效 Git ref: {ref}")
    return done.stdout.decode().strip()


def history_tree_names(repo_root, commit):
    done = subprocess.run(["git", "-C", str(repo_root), "ls-tree", "-r", "--name-only", commit],
                          capture_output=True)
    if done.returncode != 0:
        raise HistoryIncomplete("git_failure",
                                f"读取 {commit[:12]} 的文件树失败: {done.stderr.decode(errors='replace')[:200]}")
    return set(done.stdout.decode("utf-8", errors="replace").splitlines())


def read_history_blob(repo_root, commit, name, tree):
    """读历史 blob。树里没有该路径、或树里有但对象不可读（浅克隆/对象损坏），都按 §19 显式
    报告 blob_missing——绝不静默跳过（静默跳过会把缺失文件伪装成当前侧的 ADDED）。"""
    if name not in tree:
        raise HistoryIncomplete("blob_missing", f"历史树中缺少声明文件: {name}")
    done = subprocess.run(["git", "-C", str(repo_root), "cat-file", "blob", f"{commit}:{name}"],
                          capture_output=True)
    if done.returncode != 0:
        raise HistoryIncomplete(
            "blob_missing",
            f"{name} 在历史树中声明存在但 blob 不可读: {done.stderr.decode(errors='replace')[:200]}")
    return done.stdout


def ref_names(repo_root, ref):
    """从 ref（调用方传入固定 commit SHA）的 release_tool.py 用 AST 提取当时的分发清单
    （PLUGIN/SOURCES/SYNC_FILES），对比按两边实际分发文件集合取并集（§17.3）。
    历史 git/解析/结构失败按 HistoryIncomplete 分类，不再静默或笼统报错（§19）。"""
    tree = history_tree_names(repo_root, ref)
    if "release_tool.py" not in tree:
        raise HistoryIncomplete("manifest_absent", f"{ref[:12]} 无 release_tool.py（早于发布链），无历史清单可比")
    source = read_history_blob(repo_root, ref, "release_tool.py", tree)
    try:
        tree_ast = ast.parse(source.decode("utf-8", errors="replace"))
    except SyntaxError as exc:
        raise HistoryIncomplete("manifest_parse", f"{ref[:12]} 的 release_tool.py 无法解析: {exc}") from None
    literals = {}
    starred = {}
    for node in tree_ast.body:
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
        raise HistoryIncomplete(
            "unsupported_structure", f"{ref[:12]} 的 release_tool.py 缺少可静态求值的 PLUGIN/SOURCES/SYNC_FILES")
    items, expanded = starred["SOURCES"]
    resolved = list(items)
    for ref_name in expanded:
        extra = literals.get(ref_name)
        if not isinstance(extra, (list, tuple)):
            raise HistoryIncomplete(
                "unsupported_structure", f"{ref[:12]} 的 SOURCES 展开名单 {ref_name} 不可静态求值")
        resolved += list(extra)
    prefix = f"plugins/{plugin}/"
    return sorted({"LICENSE", "marketplace.json", *(prefix + p for p in resolved)})


def ref_files(repo_root, commit, names):
    """按固定 commit SHA 读取历史清单文件（§19）。任何一个声明文件缺失/不可读都抛
    HistoryIncomplete——调用方据此把增量整体标记为不可信，而不是标 ADDED。"""
    tree = history_tree_names(repo_root, commit)
    return {name: read_history_blob(repo_root, commit, name, tree) for name in names}


def apply_deltas(rows, base_rows):
    """按两边实际文件集合取并集做增量；状态 ADDED/REMOVED/MODIFIED/RENAMED/UNCHANGED（§17.3、§21）。
    新增文件计入总量增长，删除文件反映真实体积收益。§21 重命名治理：base 与当前出现同 SHA
    不同路径（内容相同即重命名，不设相似度阈值），报 RENAMED（净增量 0）而非 ADDED+REMOVED，
    避免把移动文件夸大成「新增一整个文件」。"""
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
    removed_rows = []
    for path, old in base.items():
        if path not in current:
            removed_rows.append({"path": path, "category": categorize(path), "feature": feature_of(path),
                                 "raw_bytes": 0, "compressed_bytes": 0,
                                 "compressed_kind": base_rows[0]["compressed_kind"] if base_rows else None,
                                 "sha256": old["sha256"], "duplicate_group": None,
                                 "status": "REMOVED", "delta_bytes": -old["raw_bytes"],
                                 "delta_percent": None, "budget_status": "OK"})
    # 重命名识别：同内容（同 SHA）的「base 侧移除 + 当前侧新增」配对成 RENAMED
    added_by_sha = {}
    for row in rows:
        if row.get("status") == "ADDED":
            added_by_sha.setdefault(row["sha256"], row)
    kept_removed = []
    for removed in removed_rows:
        added = added_by_sha.get(removed["sha256"])
        if added is not None:
            added_by_sha.pop(removed["sha256"], None)
            added["status"] = "RENAMED"
            added["renamed_from"] = removed["path"]
            added["delta_bytes"] = 0
            added["delta_percent"] = None
        else:
            kept_removed.append(removed)
    rows.extend(kept_removed)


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


def load_release_unpack(root=ROOT):
    """§21.1：复用 release_unpack.py 的协议解析器（release_manifest 已校验清单 schema、资产名、
    大小与 SHA-256 字段格式），本工具不重复实现协议解析。"""
    path = Path(root) / "release_unpack.py"
    if not path.is_file():
        raise OSError(f"缺少 {path}（--release-manifest 需要仓库根的 release_unpack.py）")
    # 2.3-②MINOR-1：compile 已读字节执行，关闭 __pycache__ 预置读通道
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
        "analyze_bundle_release_unpack", path))
    exec(compile(path.read_bytes(), str(path), "exec"), module.__dict__)
    return module


def check_release_manifest(root, zip_path, manifest_path, zip_file_bytes):
    """§21.1 Manifest 联合检查（自洽模式）：复用 release_unpack.release_manifest 校验清单
    schema/资产名，再把「声明的资产大小与 SHA-256」和被分析 ZIP 的实际字节对账。
    expected_repository/version 取清单自报值（自洽性），发布期的外部期望校验仍归发布链。"""
    unpack = load_release_unpack(root)
    raw = manifest_path.read_bytes()
    if len(raw) > unpack.MAX_JSON:
        raise ValueError(f"Release 清单超过 {unpack.MAX_JSON} B")
    manifest = json.loads(raw.decode("utf-8"))
    if not isinstance(manifest, dict):
        raise ValueError("Release 清单必须是 JSON 对象")
    asset = unpack.release_manifest(raw, zip_path.name,
                                    manifest.get("repository", ""), manifest.get("version", ""))
    digest = hashlib.sha256()
    with open(zip_path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    actual_sha = digest.hexdigest()
    return {"checked": True, "mode": "self-consistency",
            "asset_name": asset["name"], "declared_size": asset["size"],
            "declared_sha256": asset["sha256"], "actual_size": zip_file_bytes,
            "actual_sha256": actual_sha, "match": asset["size"] == zip_file_bytes and
            asset["sha256"] == actual_sha}


# §22 资源级归因：只扫分发清单文件的内嵌资源；不扫用户会话/配置/凭证/本地数据库。
# JSON 配置（marketplace.json/.mcp.json/hooks.json）不参与资源扫描，避免把配置当语料。
RESOURCE_SCAN_SUFFIXES = (".js", ".cjs", ".py")
BASE64_RESOURCE_RE = re.compile(
    rb"data:(image/(?:png|webp|gif|jpeg|svg\+xml)|text/css);base64,([A-Za-z0-9+/=]+)")
INLINE_SVG_RE = re.compile(rb"<svg[\s\S]{0,8000}?</svg>")
INLINE_CSS_RE = re.compile(rb"<style[\s\S]{0,20000}?</style>")
EXACT_CORPUS_NAMES = frozenset(("token_pricing.py",))
CORPUS_NAME_HINTS = ("pricing", "corpus", "glossary", "dict", "词典", "语料")
RESOURCE_TYPE_LABELS = {
    "image/png": "base64 PNG", "image/webp": "base64 WebP", "image/gif": "base64 GIF",
    "image/jpeg": "base64 JPEG", "image/svg+xml": "base64 SVG", "text/css": "内嵌 CSS(base64)",
}


def load_product_specs(root=ROOT):
    """§22：从 scripts/verify_js_transform.py 的 PRODUCT_SPECS（构建登记表）取
    「产物文件 → 分片源目录」映射。登记表不可用时返回空表（product 归因缺失会显式标注，
    不伪造映射）。该模块有 __main__ 守卫，加载只取常量。"""
    path = Path(root) / "scripts" / "verify_js_transform.py"
    if not path.is_file():
        return {}
    try:
        # 2.3-②MINOR-1：compile 已读字节执行，关闭 __pycache__ 预置读通道
        module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
            "analyze_bundle_product_specs", path))
        exec(compile(path.read_bytes(), str(path), "exec"), module.__dict__)
    except (OSError, ValueError):
        return {}
    return {Path(label).name: (label, src_rel)
            for label, _builder, _mode, src_rel in getattr(module, "PRODUCT_SPECS", ())}


def _is_corpus_name(base_name):
    lowered = base_name.lower()
    return lowered in EXACT_CORPUS_NAMES or any(h in lowered for h in CORPUS_NAME_HINTS)


def scan_resource_groups(files):
    """§22 扫描内核：{name: bytes} → {(resource_type, 解码内容SHA): group}。group 含
    count/source_bytes（文件内字面占用）/encoded_bytes（None＝非编码资源）/decoded_bytes/
    compressed_estimate（独立 DEFLATE-9 估算）/origins（出现的文件集合）。"""
    groups = {}

    def accumulate(kind, digest, encoded_len, decoded, literal, origin):
        group = groups.setdefault(
            (kind, digest),
            {"resource_type": kind, "sha256": digest, "count": 0, "source_bytes": 0,
             "encoded_bytes": 0 if encoded_len is not None else None, "decoded_bytes": 0,
             "compressed_estimate": 0, "origins": set()})
        group["count"] += 1
        group["source_bytes"] += literal
        if encoded_len is not None:
            group["encoded_bytes"] += encoded_len
        group["decoded_bytes"] += len(decoded)
        group["compressed_estimate"] += deflate9_estimate(decoded)
        group["origins"].add(origin)

    for name in sorted(files):
        if not name.endswith(RESOURCE_SCAN_SUFFIXES):
            continue
        data = files[name]
        base_name = name.rsplit("/", 1)[-1]
        if _is_corpus_name(base_name):
            accumulate("语料/词典", hashlib.sha256(data).hexdigest(), None, data, len(data), name)
        for match in BASE64_RESOURCE_RE.finditer(data):
            kind = RESOURCE_TYPE_LABELS[match.group(1).decode()]
            try:
                decoded = base64.b64decode(match.group(2), validate=False)
            except (ValueError, binascii.Error):
                continue
            accumulate(kind, hashlib.sha256(decoded).hexdigest(), len(match.group(2)),
                       decoded, len(match.group(0)), name)
        for match in INLINE_SVG_RE.finditer(data):
            accumulate("内嵌 SVG", hashlib.sha256(match.group(0)).hexdigest(), None,
                       match.group(0), len(match.group(0)), name)
        for match in INLINE_CSS_RE.finditer(data):
            accumulate("内嵌 CSS", hashlib.sha256(match.group(0)).hexdigest(), None,
                       match.group(0), len(match.group(0)), name)
    return groups


def scan_resources(files, product_map=None, base_files=None):
    """§22 资源级归因：按 (resource_type, 解码内容 SHA) 聚合，输出按解码字节降序：
    product（构建登记表产物）/ source_path（分片源目录或文件自身）/ feature / resource_type /
    count / source_bytes（文件内字面占用）/ encoded_bytes（base64 编码字节，非编码资源为
    None）/ decoded_bytes（解码后字节——≠像素内存）/ compressed_estimate（独立 DEFLATE-9
    估算——≠ZIP 精确贡献）/ duplicate_group（同一解码内容出现在多个文件时的组代表）/
    delta_bytes（与完整历史同组对账；无历史或不完整时为 None）。"""
    product_map = product_map or {}
    rows = []
    groups = scan_resource_groups(files)
    base_groups = scan_resource_groups(base_files) if base_files else {}
    for (kind, _digest), group in groups.items():
        representative = min(group["origins"])
        product = product_map.get(representative.rsplit("/", 1)[-1])
        base = base_groups.get((kind, group["sha256"]))
        rows.append({
            "product": product[0] if product else None,
            "source_path": product[1] if product else representative,
            "feature": feature_of(representative),
            "resource_type": kind,
            "count": group["count"],
            "source_bytes": group["source_bytes"],
            "encoded_bytes": group["encoded_bytes"],
            "decoded_bytes": group["decoded_bytes"],
            "compressed_estimate": group["compressed_estimate"],
            "duplicate_group": min(group["origins"]) if len(group["origins"]) > 1 else None,
            "delta_bytes": None if not base_files else
                group["source_bytes"] - (base["source_bytes"] if base else 0),
        })
    rows.sort(key=lambda r: -r["decoded_bytes"])
    return rows


def build_advisories(rows, resources, budgets, product_map=None):
    """§23 治理建议：只对可确证的高收益点给建议，预估收益是估算下界；每项带验证方法与兼容
    风险。benefit_bytes 可为 None（收益需内容审计，报告不虚构数字）。"""
    product_map = product_map or {}
    advisories = []

    def contract_mandated(path):
        # 发布契约要求逐字节一致的双份清单（.zcode-plugin/.claude-plugin/plugin.json）与
        # LICENSE/marketplace.json 的「重复」是 identities 校验的前提，不作为去重收益
        base = path.rsplit("/", 1)[-1]
        return base in ("LICENSE", "marketplace.json") or \
            (base == "plugin.json" and "/." in path)

    # 可去重：文件级重复组（同一 SHA 多路径），排除契约强制的成对清单；
    # 收益只计正本之外的副本（members 含正本，duplicate_group 同时标在正本与副本上）
    dup_groups = {}
    for row in rows:
        if row.get("duplicate_group") and not contract_mandated(row["path"]):
            dup_groups.setdefault(row["duplicate_group"], []).append(row)
    for canon, members in sorted(dup_groups.items()):
        if contract_mandated(canon):
            continue
        others = [m for m in members if m["path"] != canon]
        if not others:
            continue
        advisories.append({
            "kind": "可去重", "target": f"{canon}（另有 {len(others)} 份同内容副本）",
            "benefit_bytes": sum(m["raw_bytes"] for m in others),
            "method": "合并为共享模块/单一资源并复用引用；重建后跑 python3 -B scripts/verify_js_transform.py 定向验证",
            "risk": "引用点需同步替换，遗漏会在运行期缺失；构建产物手改会被 preflight 拒绝，应改分片源码"})
    # 可无损精简：base64 内嵌图片改独立二进制资产，回收 4/3 编码膨胀（下界＝encoded−decoded）
    for resource in resources:
        if resource["resource_type"].startswith("base64") and \
                resource["encoded_bytes"] is not None and \
                resource["encoded_bytes"] - resource["decoded_bytes"] >= 1024:
            advisories.append({
                "kind": "可无损精简",
                "target": f"{resource['source_path']} 的 {resource['resource_type']}×{resource['count']}",
                "benefit_bytes": resource["encoded_bytes"] - resource["decoded_bytes"],
                "method": "改为独立二进制资产并按需加载（收益为 base64 膨胀回收下界；独立压缩≠ZIP 精确贡献）",
                "risk": "加载路径变化需覆盖离线/打包场景；解码大小≠像素内存，运行期内存不变"})
    # 可共享图集：同一来源 ≥3 个同类型不同内容位图/SVG（CSS 不属图集）→ 合并图集，
    # 收益≈被并入资源的解码字节（各自文件头/元数据开销的粗估下界）
    atlas_kinds = ("base64 PNG", "base64 WebP", "base64 GIF", "base64 JPEG", "内嵌 SVG")
    by_origin = {}
    for resource in resources:
        if resource["decoded_bytes"] and resource["duplicate_group"] is None \
                and resource["resource_type"] in atlas_kinds:
            by_origin.setdefault((resource["source_path"], resource["resource_type"]), []).append(resource)
    for (origin, kind), members in sorted(by_origin.items()):
        if len(members) >= 3 and sum(m["decoded_bytes"] for m in members) >= 4096:
            advisories.append({
                "kind": "可共享图集", "target": f"{origin} 的 {kind}×{len(members)}",
                "benefit_bytes": sum(m["decoded_bytes"] for m in members) - max(
                    m["decoded_bytes"] for m in members),
                "method": "合并为单一图集/雪碧图，运行期按坐标取图；收益为被并入图的解码字节粗估",
                "risk": "需要渲染侧配合改坐标寻址；图集生成必须进构建登记表，否则 preflight 一致性失败"})
    # 可裁剪：语料/词典类大文件——收益需内容审计，不虚构数字
    for resource in resources:
        if resource["resource_type"] == "语料/词典" and resource["decoded_bytes"] >= 128 * 1024:
            advisories.append({
                "kind": "可裁剪", "target": resource["source_path"],
                "benefit_bytes": None,
                "method": "按使用频率审计词条/条目后裁剪重建，跑项目对应语料定向检查",
                "risk": "语料消费方（定价/分词）行为会变，需业务回归"})
    # 不建议改：已进构建登记表且逼近软预算的产物——改产物必被 preflight 拒绝
    warn = budgets["file_warn_bytes"]
    for row in rows:
        if row["raw_bytes"] >= warn and product_map.get(row["path"].rsplit("/", 1)[-1]):
            advisories.append({
                "kind": "不建议改", "target": row["path"],
                "benefit_bytes": 0,
                "method": "产物由构建链现建并逐字节绑定验证，直接修改无效；应改分片源码并重跑构建与 verify_js_transform",
                "risk": "无——此为流程提醒"})
    advisories.sort(key=lambda a: (a["benefit_bytes"] is None, -(a["benefit_bytes"] or 0)))
    return advisories[:12]


def render_resource_lines(resources, product_map, top=15):
    """§22 人类可读输出：按解码字节降序的资源归因行（措辞自带口径警示）。"""
    if not resources:
        return []
    lines = [f"[资源归因] 共 {len(resources)} 组（解码字节≠像素内存；compressed_estimate＝独立 "
             f"DEFLATE-9 估算，≠ZIP 精确贡献）" +
             ("" if product_map else "；构建登记表不可用，product 归因缺失")]
    for resource in (resources if top <= 0 else resources[:top]):
        dup = f" dup←{resource['duplicate_group'].rsplit('/', 1)[-1]}" if resource["duplicate_group"] else ""
        delta = "" if resource["delta_bytes"] is None else f" Δ{resource['delta_bytes']:+d}B"
        product = resource["product"] or "-"
        lines.append(f"  {resource['resource_type']:<18} ×{resource['count']:<3} "
                     f"src={resource['source_bytes']:>8}B enc={resource['encoded_bytes'] or 0:>8}B "
                     f"dec={resource['decoded_bytes']:>8}B est={resource['compressed_estimate']:>8}B "
                     f"[{product}] {resource['source_path']}{dup}{delta}")
    return lines


def render_advisory_lines(advisories):
    """§23 人类可读输出：治理建议尾节（预估收益/验证方法/兼容风险）。"""
    if not advisories:
        return []
    lines = ["[治理建议] 预估收益为估算下界；实施前按验证方法定向核对"]
    for advisory in advisories:
        benefit = "需审计" if advisory["benefit_bytes"] is None else f"{advisory['benefit_bytes']}B"
        lines.append(f"  [{advisory['kind']}] {advisory['target']} 收益≈{benefit}｜"
                     f"验证: {advisory['method']}｜风险: {advisory['risk']}")
    return lines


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
    if not summary.get("complete", True):
        # §20：统计不完整时不得输出看似完整的健康结论——显式打断「合计」行后的阅读
        lines.append(f"[统计不完整] 跳过条目 {summary['skipped_entries']} 个：声明原始总量 "
                     f"{summary['declared_raw_bytes']} B ≠ 实际安全读取 {summary['total_raw_bytes']} B，"
                     f"体积与健康结论不完整")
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
    parser.add_argument("--release-manifest", type=Path,
                        help="复用 release_unpack 校验 Release 清单并与 --zip 的实际字节对账（需 --zip）")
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
        raw_budgets = (json.loads(args.budget_json.read_text(encoding="utf-8"))
                       if args.budget_json else {})
        if not isinstance(raw_budgets, dict):
            raise ValueError("--budget-json 的 JSON 顶层必须是对象（键值表）")
        budgets = validate_budgets(dict(DEFAULT_BUDGETS, **raw_budgets))
    except (OSError, ValueError, TypeError, json.JSONDecodeError) as exc:
        print(f"analyze_bundle: 预算配置无效: {exc}", file=sys.stderr)
        return 2
    zip_mode = args.zip is not None
    if args.release_manifest is not None and not zip_mode:
        print("analyze_bundle: --release-manifest 需要 --zip（清单对账的对象是 ZIP 实际字节）", file=sys.stderr)
        return 2
    findings, zip_file_bytes, compressed, zip_skipped = [], None, None, None
    declared = None
    if zip_mode:
        # 2.3-A7：坏 ZIP（加密/BZIP2/截断/坏 CRC/总量超限）按「输入错误」收口为退出码 2，
        # 不让 traceback 冒出来与 --check-budget 的退出码 1 混淆
        try:
            files, compressed, zip_file_bytes, zip_findings, zip_skipped = zip_entries(args.zip, hard_limits)
            findings += zip_findings
            # §20 声明口径：ZIP 元数据声明的总量（含被跳过条目）与实际安全读取分开上报；
            # 二次 open 收进同一 try——中间被换 ZIP 与坏输入同口径退出 2（2.3-③MINOR6）
            with zipfile.ZipFile(args.zip) as archive:
                infos = archive.infolist()
            declared = {"raw": sum(info.file_size for info in infos),
                        "compressed": sum(info.compress_size for info in infos),
                        "skipped": zip_skipped}
        except (zipfile.BadZipFile, zlib.error, ValueError, OSError) as exc:
            print(f"analyze_bundle: ZIP 输入无效: {exc}", file=sys.stderr)
            return 2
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
                                                    hard_limits=hard_limits, budgets=budgets,
                                                    declared=declared)
    findings += entry_findings
    manifest_check = None
    if args.release_manifest is not None:
        # §21.1：复用 release_unpack 的协议解析器做联合检查；声明与实际不符 → HARD finding
        try:
            manifest_check = check_release_manifest(args.root, args.zip, args.release_manifest,
                                                    zip_file_bytes)
        except (OSError, ValueError, KeyError, json.JSONDecodeError, binascii.Error) as exc:
            print(f"analyze_bundle: Release 清单检查失败: {exc}", file=sys.stderr)
            return 2
        if manifest_check["match"]:
            print(f"[Manifest] 资产校验一致: {manifest_check['asset_name']} "
                  f"size={manifest_check['actual_size']}B sha256={manifest_check['actual_sha256'][:12]}…",
                  file=sys.stderr)
        else:
            findings.append("HARD: Manifest 声明的资产大小/SHA-256 与实际 ZIP 不符"
                            f"（声明 {manifest_check['declared_size']}B/"
                            f"{manifest_check['declared_sha256'][:12]}…，实际 "
                            f"{manifest_check['actual_size']}B/{manifest_check['actual_sha256'][:12]}…）")
    base_rows, base_files, totals = None, None, None
    history = None
    if args.compare_ref:
        # §19：无效 ref 是输入错误退出 2；成功后所有历史读取只用固定 commit SHA
        try:
            commit = resolve_commit(args.root, args.compare_ref)
        except ValueError as exc:
            print(f"analyze_bundle: {exc}", file=sys.stderr)
            return 2
        history = {"ref": args.compare_ref, "commit": commit, "complete": True, "reason": None}
        try:
            base_names = ref_names(args.root, commit)
            base_files = ref_files(args.root, commit, base_names)
            base_rows, _, _ = collect_entries(base_files, hard_limits=hard_limits, budgets=budgets)
            apply_deltas(rows, base_rows)
            totals = totals_summary(rows, base_rows, zip_file_bytes=zip_file_bytes)
            findings += growth_findings(rows, budgets)
        except HistoryIncomplete as exc:
            # §19：历史分析不完整——显式 finding；缺失文件绝不标 ADDED，增量与增长率整体不计
            history["complete"], history["reason"] = False, exc.kind
            findings.append(f"INCOMPLETE: 历史分析不完整[{exc.kind}]: {exc.detail}；"
                            f"缺失文件未标记 ADDED，增量与增长率未计算")
        except (ValueError, TypeError, OSError) as exc:
            print(f"analyze_bundle: 历史对比输入错误: {exc}", file=sys.stderr)
            return 2
    # §22 资源级归因 + §23 治理建议（报告新增 section；delta 只在历史读取完整时对账）
    product_map = load_product_specs(args.root)
    resources = scan_resources(files, product_map=product_map,
                               base_files=base_files if history and history["complete"] else None)
    advisories = build_advisories(rows, resources, budgets, product_map=product_map)
    shown = sorted(rows, key=lambda r: -r["raw_bytes"])
    if args.format == "json":
        print(json.dumps({"summary": summary, "totals": totals, "rows": rows,
                          "budget_findings": findings, "budgets": budgets,
                          "hard_limits": hard_limits, "zip_file_bytes": zip_file_bytes,
                          "zip_skipped_entries": zip_skipped if zip_mode else None,
                          "zip_overhead_bytes": (zip_file_bytes - summary["total_compressed_bytes"])
                          if zip_mode else None, "history": history,
                          "manifest_check": manifest_check, "resources": resources,
                          "advisories": advisories,
                          "product_map_available": bool(product_map)},
                         indent=2, sort_keys=True))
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
            if not summary.get("complete", True):
                lines.append(f"[统计不完整] 跳过条目 {summary['skipped_entries']} 个（声明 "
                             f"{summary['declared_raw_bytes']} B ≠ 实际读取 "
                             f"{summary['total_raw_bytes']} B），健康结论不完整")
            lines.extend(f"[预算] {finding}" for finding in findings)
            lines.extend(render_resource_lines(resources, product_map, args.top))
            lines.extend(render_advisory_lines(advisories))
            print("\n".join(lines))
        else:
            print(render_table(head, summary, findings, totals))
            for line in render_resource_lines(resources, product_map, args.top):
                print(line)
            for line in render_advisory_lines(advisories):
                print(line)
            if history and not history["complete"]:
                print(f"[历史] 增量对比不可用[{history['reason']}]：ref {history['ref']}"
                      f"（{history['commit'][:12]}）历史读取不完整，本报告无完整健康结论")
    blocking = [f for f in findings if f.startswith("HARD") or f.startswith("REVIEW")
                or f.startswith("INCOMPLETE")]
    if args.check_budget:
        for finding in findings:
            print(f"[预算] {finding}", file=sys.stderr)
        return 1 if blocking else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
