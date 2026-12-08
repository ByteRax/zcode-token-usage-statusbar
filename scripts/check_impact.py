#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""保守改动影响范围分析器（只读、Python 3.8+ 纯标准库）。

用于 scripts/check_all.py 的 --changed、--plan 与 --dev（partial=True，见 plan_impact）；--gate 只拿它做影子判定。
核心不变量：
- 仅作开发迭代加速器，最终 full 与 CI 永不依赖映射；
- 所有 Git 调用走参数列表 + `git -C <ROOT>`，NUL 分隔解析，禁止 shell 拼接；
- 缺失基线、Git 异常、冲突、子模块、未知路径、命中空 glob 或选测占比超阈值，一律保守回退 FULL_FALLBACK；
- 绝不修改仓库文件、绝不自动 fetch、绝不猜 origin、绝不读取用户真实配置或凭据。
"""
import fnmatch
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

DEFAULT_RULES_PATH = Path(__file__).resolve().with_name("check_impact_rules.json")
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
_SAFE_REF_RE = re.compile(r"^[A-Za-z0-9._/@^{}~-]+$")

# 浮层族分片细化（specs/dev-loop-speed.md「按分片细化浮层族」）：check_deps.py 缺失或损坏
# 时细化整体降级为不细化（保持既有选择），绝不影响选测主流程
try:
    import check_deps
except (ImportError, SyntaxError):
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import check_deps
    except (ImportError, SyntaxError):   # 语法错误不是 ImportError：坏掉的 check_deps 不能让选测整个崩掉
        check_deps = None

_OVERLAY_PART_PATH_RE = re.compile(r"^src/overlay/([0-9]{2}-[A-Za-z0-9_-]+\.js)$")
_BUILD_OVERLAY_SCRIPT = "scripts/build_overlay.py"
_FAM_OVERLAY_ID = "fam_overlay"


def _normalize_rel(path_str):
    """统一转换为仓库相对 POSIX 路径表达。"""
    text = str(path_str).replace("\\", "/")
    while text.startswith("./"):
        text = text[2:]
    return text


def match_glob(path_str, pattern):
    """支持 `**` 递归通配的 POSIX 路径匹配（兼容 Python 3.8，不依赖 3.13 Path.full_match）。"""
    path = _normalize_rel(path_str)
    pat = _normalize_rel(pattern)
    if "**" not in pat:
        # 不含 ** 时，* 不跨斜杠，与 gitignore/glob 习惯一致
        regex = _glob_segment_to_regex(pat)
        return re.match(regex, path) is not None
    regex = _glob_to_regex(pat)
    return re.match(regex, path) is not None


def _glob_segment_to_regex(pattern):
    parts = pattern.split("/")
    out = []
    for seg in parts:
        out.append(_single_segment_regex(seg))
    return "^" + "/".join(out) + "$"


def _single_segment_regex(seg):
    # 把单个路径段里的 * ? [...] 转成不匹配 '/' 的正则
    i, n = 0, len(seg)
    res = []
    while i < n:
        c = seg[i]
        i += 1
        if c == "*":
            res.append("[^/]*")
        elif c == "?":
            res.append("[^/]")
        elif c == "[":
            j = i
            if j < n and seg[j] == "!":
                j += 1
            if j < n and seg[j] == "]":
                j += 1
            while j < n and seg[j] != "]":
                j += 1
            if j >= n:
                res.append("\\[")
            else:
                stuff = seg[i:j].replace("\\", "\\\\")
                i = j + 1
                if stuff.startswith("!"):
                    stuff = "^" + stuff[1:]
                elif stuff.startswith("^"):
                    stuff = "\\" + stuff
                res.append("[" + stuff + "]")
        else:
            res.append(re.escape(c))
    return "".join(res)


def _glob_to_regex(pattern):
    """把含 `**` 的模式转为精确正则（支持 `a/**/b` 匹配 `a/b` 与 `a/x/y/b`，`a/**` 匹配 `a/...`）。"""
    parts = pattern.split("/")
    i, n = 0, len(parts)
    out = ["^"]
    while i < n:
        seg = parts[i]
        if seg == "**":
            if i == n - 1:
                # 尾部 /** 匹配剩余任意层级（至少一个字符）
                if out[-1] == "/":
                    out.pop()
                    out.append("(?:/.*)?")
                else:
                    out.append(".*")
            else:
                # 中间 /**/ 匹配 0 或多层目录
                if out[-1] == "/":
                    out.pop()
                    out.append("(?:/.*)?/")
                else:
                    out.append("(?:.*/)?")
        else:
            out.append(_single_segment_regex(seg))
            if i < n - 1:
                out.append("/")
        i += 1
    out.append("$")
    return "".join(out)


def _git_run(root, args, timeout=30):
    """只读执行 git -C <root> <args>，禁用交互凭据提示。"""
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C")
    try:
        proc = subprocess.run(
            ["git", "-C", str(root)] + list(args),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            env=env,
            timeout=timeout,
            creationflags=_NO_WINDOW,
        )
        return proc.returncode, proc.stdout, proc.stderr
    except (OSError, subprocess.TimeoutExpired) as exc:
        return -1, b"", str(exc).encode("utf-8", errors="replace")


def resolve_base(root, base_ref=None):
    """安全解析基线提交 SHA 及 merge-base。

    默认仅读本地 refs/remotes/fork/main，绝不自动 fetch、绝不猜 origin。
    返回 dict：{ok, base_ref, base_sha, head_sha, merge_base, error}。
    """
    info = {
        "ok": False,
        "base_ref": base_ref or "refs/remotes/fork/main",
        "base_sha": None,
        "head_sha": None,
        "merge_base": None,
        "error": None,
    }
    if base_ref is not None:
        if not base_ref or base_ref.startswith("-") or not _SAFE_REF_RE.match(base_ref):
            info["error"] = f"invalid_base_ref:{base_ref!r}"
            return info
        target_ref = base_ref
    else:
        target_ref = "refs/remotes/fork/main"

    rc, out, err = _git_run(root, ["rev-parse", "--verify", "--end-of-options", "HEAD^{commit}"])
    if rc != 0:
        info["error"] = "git_head_unavailable:" + err.decode("utf-8", errors="replace").strip()
        return info
    head_sha = out.decode("ascii", errors="replace").strip()
    info["head_sha"] = head_sha

    rc, out, err = _git_run(root, ["rev-parse", "--verify", "--end-of-options", f"{target_ref}^{{commit}}"])
    if rc != 0:
        info["error"] = f"base_ref_missing:{target_ref}"
        return info
    base_sha = out.decode("ascii", errors="replace").strip()
    info["base_sha"] = base_sha

    rc, out, err = _git_run(root, ["merge-base", base_sha, head_sha])
    if rc != 0:
        info["error"] = f"merge_base_failed:{target_ref}"
        return info
    info["merge_base"] = out.decode("ascii", errors="replace").strip()
    info["ok"] = True
    return info


def _parse_name_status_z(data):
    """解析 `git diff --name-status -z` 的 NUL 分隔字节流。

    返回 (entries, error)，其中 entries 为 [(status_code, path_str, extra_old_or_None), ...]。
    rename/copy 同时保留 old 与 new 两路径；unmerged (U) 返回错误标记。
    """
    if not data:
        return [], None
    tokens = data.split(b"\x00")
    if tokens and tokens[-1] == b"":
        tokens.pop()
    entries = []
    i = 0
    n = len(tokens)
    while i < n:
        raw_status = tokens[i]
        i += 1
        try:
            status = raw_status.decode("utf-8")
        except UnicodeDecodeError:
            return [], "git_status_decode_error"
        if not status:
            continue
        code = status[0]
        if code == "U":
            return [], "git_unmerged_conflict"
        if code in ("R", "C"):
            if i + 1 >= n:
                return [], "git_malformed_rename_record"
            try:
                old_p = _normalize_rel(tokens[i].decode("utf-8"))
                new_p = _normalize_rel(tokens[i + 1].decode("utf-8"))
            except UnicodeDecodeError:
                return [], "git_path_decode_error"
            i += 2
            entries.append((code, new_p, old_p))
        else:
            if i >= n:
                return [], "git_malformed_status_record"
            try:
                p = _normalize_rel(tokens[i].decode("utf-8"))
            except UnicodeDecodeError:
                return [], "git_path_decode_error"
            i += 1
            entries.append((code, p, None))
    return entries, None


def collect_changes(root, merge_base):
    """收集 merge_base..HEAD + staged + unstaged + untracked 的完整并集。

    返回 dict：{ok, files: [{path, statuses}], raw_paths: [str], has_unmerged, has_submodule, error}。
    """
    result = {
        "ok": False,
        "files": [],
        "raw_paths": [],
        "has_unmerged": False,
        "has_submodule": False,
        "error": None,
    }
    # 1. 先查 unmerged 冲突（独立可靠检查）
    rc, out, err = _git_run(root, ["diff", "--name-only", "--diff-filter=U", "-z"])
    if rc != 0:
        result["error"] = "git_unmerged_check_failed"
        return result
    if out.strip(b"\x00"):
        result["has_unmerged"] = True
        result["error"] = "git_unmerged_conflict"
        return result

    # 2. 检查 submodule 改动（160000 mode）
    rc_raw, out_raw, _ = _git_run(root, ["diff", "--raw", "-z", f"{merge_base}..HEAD"])
    rc_raw2, out_raw2, _ = _git_run(root, ["diff", "--raw", "-z"])
    rc_raw3, out_raw3, _ = _git_run(root, ["diff", "--cached", "--raw", "-z"])
    if any(r != 0 for r in (rc_raw, rc_raw2, rc_raw3)):
        result["error"] = "git_diff_raw_failed"
        return result
    for raw_blob in (out_raw, out_raw2, out_raw3):
        if b":160000 " in raw_blob or b" 160000 " in raw_blob:
            result["has_submodule"] = True
            result["error"] = "git_submodule_change"
            return result

    path_statuses = {}

    def record(path_str, status_code):
        if "\n" in path_str or "\r" in path_str:
            # 含换行路径：仍记录但触发保守回退，防止后续工具链误解析
            path_statuses.setdefault(path_str, set()).add("NEWLINE_PATH")
        path_statuses.setdefault(path_str, set()).add(status_code)

    # 3. committed + staged + unstaged（NUL 分隔）
    diff_specs = (
        ("committed", ["diff", "--name-status", "-z", "-M", "-C", f"{merge_base}..HEAD"]),
        ("staged", ["diff", "--cached", "--name-status", "-z", "-M", "-C"]),
        ("unstaged", ["diff", "--name-status", "-z", "-M", "-C"]),
    )
    for label, cmd in diff_specs:
        rc, out, err = _git_run(root, cmd)
        if rc != 0:
            result["error"] = f"git_diff_{label}_failed"
            return result
        entries, parse_err = _parse_name_status_z(out)
        if parse_err:
            if parse_err == "git_unmerged_conflict":
                result["has_unmerged"] = True
            result["error"] = parse_err
            return result
        for code, p, old_p in entries:
            record(p, code)
            if old_p is not None:
                record(old_p, code + "_OLD")

    # 4. untracked（排除 .gitignore 的忽略文件）
    rc, out, err = _git_run(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    if rc != 0:
        result["error"] = "git_ls_files_untracked_failed"
        return result
    if out:
        for tok in out.split(b"\x00"):
            if not tok:
                continue
            try:
                p = _normalize_rel(tok.decode("utf-8"))
            except UnicodeDecodeError:
                result["error"] = "git_untracked_decode_error"
                return result
            record(p, "?")

    sorted_paths = sorted(path_statuses.keys())
    result["files"] = [{"path": p, "statuses": sorted(path_statuses[p])} for p in sorted_paths]
    result["raw_paths"] = sorted_paths
    result["ok"] = True
    return result


def snapshot_fingerprint(root, untracked_paths=None):
    """计算被测工作树的轻量确定性指纹（只读，绝不采集用户配置/凭据/ignored 文件）。

    包含：HEAD SHA、index 与工作树 diff 的 SHA-256、以及指定 untracked 文件内容的 SHA-256。
    返回 dict：{ok, head_sha, dirty, digest, error}。
    """
    h = hashlib.sha256()
    rc, head_out, _ = _git_run(root, ["rev-parse", "--verify", "HEAD"])
    if rc != 0:
        return {"ok": False, "head_sha": None, "dirty": None, "digest": None, "error": "git_head_unavailable"}
    head_sha = head_out.decode("ascii", errors="replace").strip()
    h.update(b"HEAD:" + head_sha.encode("ascii") + b"\n")

    rc_s, diff_staged, _ = _git_run(root, ["diff", "--cached", "--binary"])
    rc_u, diff_unstaged, _ = _git_run(root, ["diff", "--binary"])
    rc_un, untracked_raw, _ = _git_run(root, ["ls-files", "--others", "--exclude-standard", "-z"])
    if any(r != 0 for r in (rc_s, rc_u, rc_un)):
        return {"ok": False, "head_sha": head_sha, "dirty": None, "digest": None, "error": "git_fingerprint_failed"}

    h.update(b"STAGED:" + hashlib.sha256(diff_staged).hexdigest().encode("ascii") + b"\n")
    h.update(b"UNSTAGED:" + hashlib.sha256(diff_unstaged).hexdigest().encode("ascii") + b"\n")

    discovered_untracked = []
    for tok in untracked_raw.split(b"\x00"):
        if not tok:
            continue
        try:
            discovered_untracked.append(_normalize_rel(tok.decode("utf-8")))
        except UnicodeDecodeError:
            discovered_untracked.append(repr(tok))
    discovered_untracked.sort()
    extra = sorted(set(discovered_untracked) | set(untracked_paths or ()))
    root_path = Path(root)
    for rel in extra:
        h.update(b"U:" + rel.encode("utf-8", errors="replace") + b":")
        fp = root_path / rel
        try:
            if fp.is_symlink():
                h.update(b"SYM:" + os.readlink(str(fp)).encode("utf-8", errors="replace"))
            elif fp.is_file():
                h.update(hashlib.sha256(fp.read_bytes()).hexdigest().encode("ascii"))
            else:
                h.update(b"MISSING")
        except OSError:
            h.update(b"ERR")
        h.update(b"\n")

    dirty = bool(diff_staged or diff_unstaged or discovered_untracked)
    return {
        "ok": True,
        "head_sha": head_sha,
        "dirty": dirty,
        "untracked_count": len(discovered_untracked),
        "digest": h.hexdigest(),
        "error": None,
    }


def load_rules(rules_path=None):
    path = Path(rules_path) if rules_path is not None else DEFAULT_RULES_PATH
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("schema_version") != 1:
        raise ValueError(f"unsupported impact rules schema: {path}")
    return data


def discover_test_files(root):
    """发现当前仓库全部自动化测试文件（相对 POSIX 路径，排序稳定）。"""
    root_path = Path(root)
    tests_dir = root_path / "tests"
    if not tests_dir.is_dir():
        return [], []
    node_files = sorted(
        "tests/" + p.name
        for p in tests_dir.iterdir()
        if p.is_file() and p.name.endswith(".test.cjs")
    )
    py_files = sorted(
        "tests/" + p.name
        for p in tests_dir.iterdir()
        if p.is_file() and p.name.startswith("test_") and p.name.endswith(".py")
    )
    return node_files, py_files


def _expand_patterns(patterns, discovered, allow_empty):
    """展开测试模式；返回 (命中集合, 空命中模式列表)。"""
    selected = set()
    empty_hits = []
    allow_set = set(allow_empty or ())
    for pat in patterns:
        hits = [f for f in discovered if match_glob(f, pat)]
        if not hits and pat not in allow_set:
            empty_hits.append(pat)
        selected.update(hits)
    return selected, empty_hits


def _is_docs_only_path(path_str, rules_cfg):
    allow = rules_cfg.get("docs_only_allowlist", ())
    deny = rules_cfg.get("docs_only_denylist", ())
    if any(match_glob(path_str, pat) for pat in deny):
        return False
    return any(match_glob(path_str, pat) for pat in allow)


def _is_single_node_test(path_str):
    return path_str.startswith("tests/") and "/" not in path_str[6:] and path_str.endswith(".test.cjs")


def _is_single_py_test(path_str):
    name = path_str[6:] if path_str.startswith("tests/") else ""
    return bool(name) and "/" not in name and name.startswith("test_") and name.endswith(".py")


def _refine_overlay_selection(root_path, rules_cfg, changed_files, overlay_only):
    # type: (Path, dict, list, set) -> tuple
    """按浮层分片细化 fam_overlay 选中的 Node 测试（specs/dev-loop-speed.md）。

    细化前提：改动里有 src/overlay/<分片>.js，且 scripts/build_overlay.py 没变（拼接器
    变了产物变化可能与分片无关）。只对 overlay_only（仅由 fam_overlay 选中的 Node 测试）做依赖
    归类，排除其中不依赖被改分片的 parts 型测试；同时被别的规则、单测试改动或单测试特例选中的
    文件不在这里面——它们要验的是别处的变化，不能因为不依赖这次改的分片就被排除。
    任何异常都降级为不细化。返回 (refine 字典或 None, 被排除文件的排序列表)。
    """
    if check_deps is None:
        return None, []
    changed_paths = [item["path"] for item in changed_files]
    changed_parts = sorted({m.group(1) for p in changed_paths
                            for m in [_OVERLAY_PART_PATH_RE.match(p)] if m})
    if not changed_parts:
        return None, []  # 没有分片变化（含只手改产物）：不细化
    if _BUILD_OVERLAY_SCRIPT in changed_paths:
        return None, []
    fam_rule = next((r for r in rules_cfg.get("rules", ()) if r.get("id") == _FAM_OVERLAY_ID), None)
    if not fam_rule:
        return None, []
    candidates = sorted(
        f for f in overlay_only
        if any(match_glob(f, g) for g in fam_rule.get("node_patterns", ()))
    )
    if not candidates:
        return None, []
    try:
        kept, excluded = check_deps.refine_overlay_tests(root_path, candidates, changed_parts)
    except Exception:
        return None, []
    excluded = sorted(set(candidates) - set(kept))
    if not excluded:
        return None, []
    refine = {
        "changed_parts": changed_parts,
        "selected": len(candidates),
        "excluded": len(excluded),
    }
    return refine, excluded


RISK_LEVELS = ("L0", "L1", "L2", "L3")
DEFAULT_RULE_RISK = "L3"   # 规则没写 risk 就按最高档：没有可信证据时不能降级（specs/dev-loop-speed.md「Dev Loop 2.0」）


def rule_risk(rule):
    """规则声明的风险等级；没写、写错都按 L3。"""
    value = rule.get("risk", DEFAULT_RULE_RISK)
    return value if value in RISK_LEVELS else DEFAULT_RULE_RISK


def _highest_risk(levels):
    known = [level for level in levels if level in RISK_LEVELS]
    return max(known, key=RISK_LEVELS.index) if known else DEFAULT_RULE_RISK


def plan_impact(root, base_ref=None, rules_path=None, partial=False):
    """只读评估改动影响范围，返回可解释、可序列化的完整计划字典。

    旧字段（decision、fallback_reason、selected_*、required_quick_ids、explain …）与 partial 出现之前
    逐项一致，partial=True 也不改它们——只在其旁多给两样东西：
    - risk_level：整个计划的最高风险（L0–L3）。阻塞项恒 L3；否则取命中规则里最高的，单测试改动是 L1，
      纯文档是 L0；
    - dev：新策略（check_all.py --dev）用的子字典。旧语义在第一个阻塞项（高风险路径、未知路径、规则模式落空、
      删掉测试……）就停下回退全量；partial 模式把阻塞项记进 blockers 后继续，于是被挡住的那部分改动按规则
      本来要跑的测试留在 selected_* 里（必要定向子集：每一条都由规则绑到某个改动路径，但不证明覆盖）。
      complete 表示没有任何阻塞项；threshold_exceeded 表示只是选中占比超阈值（性能收益不足，不是覆盖问题）。
    基线、变更集或路径本身不可信时两种模式一样：没有任何可执行的东西。"""
    root_path = Path(root).resolve()
    rules_cfg = load_rules(rules_path)
    discovered_node, discovered_py = discover_test_files(root_path)

    base_info = resolve_base(root_path, base_ref=base_ref)
    plan = {
        "schema_version": 1,
        "decision": "FULL_FALLBACK",
        "fallback_reason": None,
        "base_ref": base_info["base_ref"],
        "base_sha": base_info["base_sha"],
        "merge_base": base_info["merge_base"],
        "head_sha": base_info["head_sha"],
        "changed_files": [],
        "matched_rules": [],
        "dependency_groups": [],
        "required_quick_ids": [],
        "discovered_node_files": discovered_node,
        "discovered_python_files": discovered_py,
        "selected_node_files": list(discovered_node),
        "selected_python_files": list(discovered_py),
        "selection_skipped_node": 0,
        "selection_skipped_python": 0,
        "refined_out_node": [],
        "refine": None,
        "explain": [],
        "risk_level": DEFAULT_RULE_RISK,
        "dev": {
            "complete": False, "threshold_exceeded": False, "blockers": [],
            "selected_node_files": [], "selected_python_files": [],
            "required_quick_ids": [], "dependency_groups": [],
        },
    }

    if not base_info["ok"]:
        plan["fallback_reason"] = base_info["error"] or "base_resolution_failed"
        return plan

    changes = collect_changes(root_path, base_info["merge_base"])
    if not changes["ok"]:
        plan["fallback_reason"] = changes["error"] or "git_collect_failed"
        return plan

    plan["changed_files"] = changes["files"]
    dev = plan["dev"]
    if not changes["files"]:
        plan["decision"] = "NO_CHANGES"
        plan["selected_node_files"] = []
        plan["selected_python_files"] = []
        plan["selection_skipped_node"] = len(discovered_node)
        plan["selection_skipped_python"] = len(discovered_py)
        plan["explain"].append({"path": "*", "rule": "no_changes", "reason": "工作树与基线之间无任何差异"})
        plan["risk_level"] = "L0"
        dev["complete"] = True
        return plan

    # 检查是否存在含换行路径（直接保守回退）
    for item in changes["files"]:
        if "NEWLINE_PATH" in item["statuses"]:
            plan["fallback_reason"] = f"newline_in_path:{item['path']!r}"
            return plan

    full_globs = rules_cfg.get("full_fallback_globs", ())
    rules = rules_cfg.get("rules", ())
    single_specials = rules_cfg.get("single_test_specials", {})

    matched_rule_ids = set()
    dep_groups = set()
    quick_ids = set()
    selected_node = set()
    selected_py = set()
    # 浮层族选中的 Node 测试，与别处（其它规则、单测试改动、单测试特例）选中的分开记：细化只许动前者独占的部分
    overlay_rule_node, other_rule_node = set(), set()
    docs_only_paths = []
    non_docs_paths = []

    dev["explain"] = []

    def note(entry):
        """逐路径的解释。旧语义在第一个阻塞项就停，explain 也只到它为止：partial 模式继续算出来的条目只进
        dev.explain，旧字段照旧。"""
        dev["explain"].append(entry)
        if not partial or not dev["blockers"]:
            plan["explain"].append(entry)

    def block(p, reason, explain=True):
        """命中即 FULL_FALLBACK 的一处。旧语义在第一处就停：回退原因与解释都只到它为止，调用方立即返回；
        partial 模式把它记进 blockers 后返回 False，调用方接着算其余路径。"""
        entry = {"path": p, "rule": "FULL_FALLBACK", "reason": reason}
        if explain:
            note(entry)
        if not dev["blockers"]:
            plan["fallback_reason"] = reason   # 与旧语义同一个原因串
        dev["blockers"].append(entry)
        return not partial

    for item in changes["files"]:
        p = item["path"]
        statuses = set(item["statuses"])

        # 1. 优先检查高风险 FULL_FALLBACK 清单
        hit_full = [g for g in full_globs if match_glob(p, g)]
        if hit_full:
            if block(p, f"high_risk_path:{p} (matched {hit_full[0]})"):
                return plan
            continue

        # 2. 检查是否命中声明式业务规则（严格 union，遍历所有规则）
        path_rules = []
        for rule in rules:
            if any(match_glob(p, g) for g in rule.get("source_globs", ())):
                path_rules.append(rule)

        if path_rules:
            non_docs_paths.append(p)
            for rule in path_rules:
                n_hits, n_empty = _expand_patterns(
                    rule.get("node_patterns", ()), discovered_node, rule.get("allow_empty_patterns")
                )
                p_hits, p_empty = _expand_patterns(
                    rule.get("python_patterns", ()), discovered_py, rule.get("allow_empty_patterns")
                )
                if n_empty or p_empty:
                    missing_pats = n_empty + p_empty
                    if block(p, f"empty_rule_pattern:{rule['id']}:{','.join(missing_pats)}", explain=False):
                        return plan
                    continue   # 这条规则的模式落空：它选不出东西，别的规则照常累加
                matched_rule_ids.add(rule["id"])
                if rule.get("dependency_group"):
                    dep_groups.add(rule["dependency_group"])
                quick_ids.update(rule.get("required_quick", ()))
                selected_node.update(n_hits)
                (overlay_rule_node if rule["id"] == _FAM_OVERLAY_ID else other_rule_node).update(n_hits)
                selected_py.update(p_hits)
                note({
                    "path": p,
                    "rule": rule["id"],
                    "reason": rule.get("reason", rule["id"]),
                })
            continue

        # 3. 单测试文件改动规则（排除 helpers/fixtures，它们由显式规则或 fallback 处理）
        if _is_single_node_test(p) or _is_single_py_test(p):
            non_docs_paths.append(p)
            is_delete_or_rename = bool(statuses & {"D", "R", "R_OLD", "A", "?"})
            if _is_single_node_test(p):
                if p in discovered_node:
                    selected_node.add(p)
                    other_rule_node.add(p)
                elif "D" in statuses or "R_OLD" in statuses:
                    # 删除或重命名旧测试文件：保守升级全量（避免删掉契约守护用例）
                    if block(p, f"deleted_or_renamed_test:{p}", explain=False):
                        return plan
                    continue
                else:
                    if block(p, f"missing_node_test:{p}", explain=False):
                        return plan
                    continue
                # 任何 Node 测试改动必跑可移植性哨兵
                if "tests/test_fixture_portability.py" in discovered_py:
                    selected_py.add("tests/test_fixture_portability.py")
                if is_delete_or_rename and "tests/test_test_file_layout.py" in discovered_py:
                    selected_py.add("tests/test_test_file_layout.py")
                matched_rule_ids.add("fam_single_test")
                dep_groups.add("single_test")   # 单测试改动也是一个依赖组：cohort 政策按组点名（AQE 2.0 FAST-02）
                note({"path": p, "rule": "fam_single_test", "reason": "单 Node 测试改动 + 可移植性哨兵"})
            else:
                if p in discovered_py:
                    selected_py.add(p)
                elif "D" in statuses or "R_OLD" in statuses:
                    if block(p, f"deleted_or_renamed_test:{p}", explain=False):
                        return plan
                    continue
                else:
                    if block(p, f"missing_python_test:{p}", explain=False):
                        return plan
                    continue
                # 任何 Python 测试改动必跑布局哨兵
                if "tests/test_test_file_layout.py" in discovered_py:
                    selected_py.add("tests/test_test_file_layout.py")
                if is_delete_or_rename and "tests/test_fixture_portability.py" in discovered_py:
                    selected_py.add("tests/test_fixture_portability.py")
                matched_rule_ids.add("fam_single_test")
                dep_groups.add("single_test")   # 与 Node 侧同组：单测试改动在 cohort 政策里是一个可点名的组
                note({"path": p, "rule": "fam_single_test", "reason": "单 Python 测试改动 + 布局哨兵"})

            # 单测试特例联动（如 test_statusbar_rate.py -> ui_lab_build）
            special = single_specials.get(p)
            if special:
                n_hits, n_empty = _expand_patterns(special.get("node_patterns", ()), discovered_node, ())
                p_hits, p_empty = _expand_patterns(special.get("python_patterns", ()), discovered_py, ())
                if n_empty or p_empty:
                    if block(p, f"empty_special_pattern:{p}", explain=False):
                        return plan
                    continue
                quick_ids.update(special.get("required_quick", ()))
                selected_node.update(n_hits)
                other_rule_node.update(n_hits)
                selected_py.update(p_hits)
                note({"path": p, "rule": "single_test_special", "reason": special.get("reason", p)})
            continue

        # 4. 纯文档白名单检查
        if _is_docs_only_path(p, rules_cfg):
            docs_only_paths.append(p)
            matched_rule_ids.add("docs_only")
            note({"path": p, "rule": "docs_only", "reason": "已证明无自动化测试消费者的纯文档路径"})
            continue

        # 5. 未知路径一律保守回退 FULL_FALLBACK
        if block(p, f"unmapped_path:{p}"):
            return plan

    # 全部改动均为纯文档白名单
    if docs_only_paths and not non_docs_paths:
        plan["decision"] = "DOCS_ONLY"
        plan["matched_rules"] = sorted(matched_rule_ids)
        plan["selected_node_files"] = []
        plan["selected_python_files"] = []
        plan["selection_skipped_node"] = len(discovered_node)
        plan["selection_skipped_python"] = len(discovered_py)
        plan["risk_level"] = "L0"
        dev["complete"] = True
        return plan

    # 按浮层分片细化 fam_overlay 的 Node 选择（规则并集之后、占比阈值之前；
    # 阈值用细化后的集合算）
    refine, refined_out = _refine_overlay_selection(root_path, rules_cfg, changes["files"],
                                                  overlay_rule_node - other_rule_node)
    if refined_out:
        selected_node.difference_update(refined_out)
        plan["refine"] = refine
        plan["refined_out_node"] = refined_out

    dev["selected_node_files"] = sorted(selected_node)
    dev["selected_python_files"] = sorted(selected_py)
    dev["required_quick_ids"] = sorted(quick_ids)
    dev["dependency_groups"] = sorted(dep_groups)
    dev["complete"] = not dev["blockers"]
    # 单测试改动是 L1（隔离的测试新增/改动）；命中的规则各按自己的 risk，取最高
    plan["risk_level"] = _highest_risk(
        ["L3"] if dev["blockers"] else []
        + (["L1"] if "fam_single_test" in matched_rule_ids else [])
        + [rule_risk(rule) for rule in rules if rule.get("id") in matched_rule_ids]
    )
    if dev["blockers"]:
        # 只有 partial 模式会走到这里（旧语义在第一个阻塞项就返回了）：旧字段照旧是回退全量
        return plan

    # 阈值回退检查：选测占比过高直接走 FULL_FALLBACK（旧语义）；对新策略这只是性能收益不足
    thresholds = rules_cfg.get("full_fallback_thresholds", {})
    total_disc = len(discovered_node) + len(discovered_py)
    total_sel = len(selected_node) + len(selected_py)
    max_total_ratio = float(thresholds.get("max_selected_ratio", 0.72))
    max_node_ratio = float(thresholds.get("max_node_ratio", 0.85))
    max_py_ratio = float(thresholds.get("max_py_ratio", 0.80))

    exceeded = None
    if total_disc > 0 and (total_sel / float(total_disc)) > max_total_ratio:
        exceeded = f"threshold_total_ratio:{total_sel}/{total_disc} ({total_sel / float(total_disc):.2f} > {max_total_ratio:.2f})"
    elif len(discovered_node) > 0 and (len(selected_node) / float(len(discovered_node))) > max_node_ratio:
        exceeded = f"threshold_node_ratio:{len(selected_node)}/{len(discovered_node)} > {max_node_ratio:.2f}"
    elif len(discovered_py) > 0 and (len(selected_py) / float(len(discovered_py))) > max_py_ratio:
        exceeded = f"threshold_python_ratio:{len(selected_py)}/{len(discovered_py)} > {max_py_ratio:.2f}"
    if exceeded:
        plan["fallback_reason"] = exceeded
        dev["threshold_exceeded"] = True
        return plan

    plan["decision"] = "CHANGED"
    plan["matched_rules"] = sorted(matched_rule_ids)
    plan["dependency_groups"] = sorted(dep_groups)
    plan["required_quick_ids"] = sorted(quick_ids)
    plan["selected_node_files"] = sorted(selected_node)
    plan["selected_python_files"] = sorted(selected_py)
    plan["selection_skipped_node"] = len(discovered_node) - len(selected_node)
    plan["selection_skipped_python"] = len(discovered_py) - len(selected_py)
    return plan


def format_plan_summary(plan):
    """生成人类可读的终端计划摘要。"""
    base_short = (plan.get("base_sha") or "unknown")[:8]
    decision = plan.get("decision", "FULL_FALLBACK")
    n_sel = len(plan.get("selected_node_files", ()))
    n_disc = len(plan.get("discovered_node_files", ()))
    p_sel = len(plan.get("selected_python_files", ()))
    p_disc = len(plan.get("discovered_python_files", ()))
    lines = [
        f"[计划] {decision} · BASE={base_short} ({plan.get('base_ref')}) · "
        f"变更 {len(plan.get('changed_files', ()))} 文件 · Node {n_sel}/{n_disc} · Python {p_sel}/{p_disc}"
    ]
    if plan.get("fallback_reason"):
        lines.append(f"[回退] {plan['fallback_reason']}")
    if plan.get("matched_rules"):
        lines.append(f"[规则] {', '.join(plan['matched_rules'])}")
    if plan.get("required_quick_ids"):
        lines.append(f"[预检] 必跑 {', '.join(plan['required_quick_ids'])}")
    refine = plan.get("refine")
    if refine:
        parts_txt = "、".join(refine["changed_parts"])
        lines.append(
            f"[细化] 改动浮层分片 {len(refine['changed_parts'])} 个（{parts_txt}）："
            f"浮层族选中 {refine['selected']} 个 Node 测试，"
            f"排除其中 {refine['excluded']} 个不依赖这些分片的，剩 {refine['selected'] - refine['excluded']} 个"
        )
    for entry in plan.get("explain", ())[:15]:
        lines.append(f"[范围] {entry['path']} -> {entry['rule']}（{entry['reason']}）")
    extra = len(plan.get("explain", ())) - 15
    if extra > 0:
        lines.append(f"[范围] …另有 {extra} 条路径省略")
    return "\n".join(lines)
