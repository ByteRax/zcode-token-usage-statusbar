#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""goal_gate.py — AQE 2.0 薄编排层：plan / verify / status / report / remote。

定位（specs 02）：消费 scripts/check_all.py 的结构化报告，不重复实现任何测试语义、
不新建第二个测试执行器、不改权限、不伪造证据。代码测试的唯一语义权威仍是 check_all.py；
本层只做五件事：
- plan：只读产出可解释的执行计划（风险 L0–L4 路由、选集、远端需求、授权边界、证据键）。
- verify：按计划调用 check_all（--gate 收口），把报告转换成 evidence 记录（evidence.schema.json
  的形状）；候选身份没变且证据有效时复用（EXEC-08：不重复执行有效验证），变了才重跑（DEL-01）。
  身份/输入键按「当前树的真实内容」计算（EXEC-06/07：同一路径改内容必须换键）；复用前先做
  schema 校验 + 报告完整性 + 新鲜度七键一致（can_reuse_evidence）；同一候选的单飞锁（HeavyRunLock）
  保证收口串行，拿不到锁如实报 BLOCKED_LOCK（exit 4），绝不删别人的锁。
- status：五条状态轴分列（local/merge/remote/deploy/release，specs 04），不把本地通过冒充合并完成；
  必需检查缺证据或 NOT_APPLICABLE 一律 BLOCKED，缺陷台账 OPEN/FIXED 未独立复核一律阻塞。
- remote：只读解析分支保护 + rulesets 的必需检查（两条 GET，任一失败即 UNKNOWN，fail-closed）；
  绝不 dispatch、绝不 watch（EXEC-01）；授权批文校验与有界轮询状态机只做纯判定，不做真实请求。
- report：按 DELIVERY_REPORT 模板产出带真实数值的交付报告草案。

零新增依赖、零常驻服务；对 check_all 的调用一律走子进程（隔离与授权边界）。
"""
import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

check_all = load_module("goal_gate_check_all", ROOT / "scripts" / "check_all.py")

EVIDENCE_SCHEMA = "raxbox.aqe.evidence/1"
PLAN_SCHEMA = "raxbox.aqe.goal-plan/1"
STATUS_SCHEMA = "raxbox.aqe.status/1"
RUN_MANIFEST_SCHEMA = "raxbox.aqe.run/1"
PASS_VERDICTS = ("FULL_PASS", "GATE_PASS", "SCOPED_GATE_PASS", "DEV_PASS")
HEAVY_LOCK_TIMEOUT_S = 60.0   # specs 04 提案值：重型候选收口等锁上限（经 --lock-timeout 传入）
DEFAULT_TARGET_REF = "refs/remotes/fork/main"
FULL_EXACT_CACHE_TTL_S = 1800.0   # policy.json timing.full_exact_cache_ttl_s_existing：同树复用时限

# ---- 证据契约（contracts/evidence.schema.json 的结构性约束）----

KEY_FIELDS = ("source_closure_hash", "test_hash", "fixture_hash", "contract_hash",
              "environment_hash", "build_closure_hash", "tool_policy_hash")
NON_CROSS = frozenset(("real_host", "performance", "external_network", "time_sensitive",
                       "fault_injection", "unknown_dependency", "review"))
GRANT_ID = ("repo", "workflow", "ref", "sha", "platform_scope")
HEX64 = re.compile(r"^[a-f0-9]{64}$")
EVIDENCE_KINDS = ("code", "static", "visual_fixture", "real_host", "performance",
                  "external_network", "time_sensitive", "fault_injection", "review")
EVIDENCE_VERDICTS = ("PASS", "REUSED_VALID", "FAIL", "BLOCKED", "STALE", "UNVERIFIED",
                     "NOT_APPLICABLE")
EVIDENCE_REQUIRED_FIELDS = ("schema", "check_id", "candidate", "input_key", "kind", "verdict",
                            "authority", "observed_at", "report", "report_sha256", "duration_ms")
EVIDENCE_OPTIONAL_FIELDS = ("reused_from", "applicability_reason", "renderer_generation", "notes")
EVIDENCE_CANDIDATE_FIELDS = ("commit", "tree", "target", "content_hash")
REMOTE_AXIS_VALUES = ("NOT_REQUIRED", "UNKNOWN", "NOT_RUN", "QUEUED", "IN_PROGRESS",
                      "PASS", "FAIL", "CANCELLED", "STALE")
REMOTE_TERMINAL_STATUSES = ("PASS", "FAIL", "CANCELLED")

# ---- 风险路由（CORE-02）：L4 只升不降，agent 提示永远不能降级 ----

RISK_LEVELS = ("L0", "L1", "L2", "L3", "L4")
CRITICAL_PATH_PATTERNS = (
    "inject-main.cjs", "install.py", "patch_install.py", "release_tool.py", "sync_plugin.py",
    "scripts/check_all.py", "scripts/check_impact.py", "scripts/check_impact_rules.json",
    "scripts/check_runtime.py", "scripts/goal_gate.py",
)

# ---- 远端授权边界（EXEC-01/RED-01/02）----

# 如实标注：本审计与调用方同权限，只能劝阻不能真正拦截——诚实边界优先于假装拦截（EXEC-01）
REMOTE_AUDIT_ENFORCEMENT = "ADVISORY"
FORBIDDEN_REMOTE_SUBCOMMANDS = (
    ("workflow", "run"),            # dispatch
    ("run", "rerun"),               # 复跑
    ("run", "watch"),               # 无界 watch
    ("pr", "checks", "--watch"),    # 无界 watch 的另一形状
)


# ---- 通用小件 ----


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def sha256_file(path):
    try:
        return sha256_bytes(Path(path).read_bytes())
    except OSError:
        return None


def run(cmd, cwd, timeout=900):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C", PYTHONUTF8="1")
    try:
        proc = subprocess.run(cmd, cwd=str(cwd), stdin=subprocess.DEVNULL, capture_output=True,
                              env=env, timeout=timeout)
        return proc.returncode, proc.stdout.decode("utf-8", "replace"), proc.stderr.decode("utf-8", "replace")
    except (OSError, subprocess.TimeoutExpired) as exc:
        return -1, "", f"{type(exc).__name__}: {exc}"


def git(repo, *args, timeout=60):
    code, out, err = run(["git", "-C", str(repo)] + list(args), cwd=repo, timeout=timeout)
    return code, out, err


def write_json_atomic(path, payload):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".tmp{os.getpid()}")
    tmp.write_bytes(json.dumps(payload, ensure_ascii=False, sort_keys=True).encode("utf-8"))
    os.replace(tmp, path)


def _is_hex64(value):
    return isinstance(value, str) and bool(HEX64.fullmatch(value))


def _nonempty_str(value):
    return isinstance(value, str) and bool(value)


# ---- 证据键（evidence.schema.json 的 input_key；EXEC-06/07：键绑定真实内容，不绑定名字）----


def blob_hashes(repo, paths):
    out = {}
    for rel in sorted(set(paths)):
        code, text, _ = git(repo, "rev-parse", f"HEAD:{rel}")
        if code == 0:
            out[rel] = text.strip()
        else:
            code2, text2, _ = git(repo, "hash-object", str(Path(repo) / rel))
            out[rel] = text2.strip() if code2 == 0 else "untracked"
    return out


def digest_of(mapping):
    return sha256_bytes(json.dumps(mapping, ensure_ascii=False, sort_keys=True).encode("utf-8"))


def verify_input_key_shape(key):
    """七个键字段必须全是严格 64 位小写十六进制 SHA-256；差一个都不是完整键。"""
    if not isinstance(key, dict):
        return ["input_key_not_an_object"]
    return [f"not_hex64:{field}" for field in KEY_FIELDS if not _is_hex64(key.get(field))]


def input_key(repo, plan_report, contract_sha, node_version):
    """evidence input_key：源码闭包/测试/夹具/合同/环境/构建闭包/工具与政策（specs 03 的依赖键）。
    source_closure 绑定真实快照摘要（未提交内容也在内）+ 变更路径 + head/base + 依赖组；
    environment 是完整环境快照摘要（平台/Python/SQLite/Node/时区/UTF-8），不是只有 Node 版本号。
    contract_sha 缺失或不是十六进制时 fail-fast：绝不在未知合同输入上产生非十六进制的键。"""
    plan = (plan_report or {}).get("plan") or {}
    changed = {item["path"]: ",".join(item.get("statuses") or []) for item in plan.get("changed_files") or []}
    fingerprint = check_all._impact.snapshot_fingerprint(repo)
    if not isinstance(fingerprint, dict):
        fingerprint = {}
    tests = sorted((plan.get("dev") or {}).get("selected_node_files") or []) + \
        sorted((plan.get("dev") or {}).get("selected_python_files") or [])
    fixtures = git_list(repo, "tests/fixtures")
    builds = [p for p in git_list(repo, "plugins") if p.endswith("plugin.json")]
    builds += [p for p in git_list(repo, "scripts") if p.startswith(("build_", "sync_plugin.py", "sync_workbuddy_plugin.py"))]
    if not _is_hex64(contract_sha):
        raise ValueError("input_key: contract_sha 缺失或不是 64 位十六进制摘要"
                         "（EXEC-07：拒绝在未知合同输入上签名）")
    key = {
        "source_closure_hash": digest_of({"changed": changed, "head": plan.get("head_sha"),
                                          "base": plan.get("base_sha"), "snapshot": fingerprint.get("digest"),
                                          "dependency_groups": plan.get("dependency_groups")}),
        "test_hash": digest_of(blob_hashes(repo, tests)),
        "fixture_hash": digest_of(blob_hashes(repo, fixtures)),
        "contract_hash": contract_sha,
        "environment_hash": check_all._environment_digest(check_all._environment_snapshot(node_version)),
        "build_closure_hash": digest_of(blob_hashes(repo, builds)),
        "tool_policy_hash": digest_of(blob_hashes(repo, ["scripts/check_all.py", "scripts/check_impact.py",
                                                         "scripts/check_impact_rules.json"])),
    }
    shape_errors = verify_input_key_shape(key)
    if shape_errors:
        raise ValueError(f"input_key 生成了非法键：{shape_errors}")
    return key


def git_list(repo, subdir):
    code, out, _ = git(repo, "ls-files", subdir)
    return out.split() if code == 0 else []


def _manual_content_digest(repo, dirty_paths):
    """snapshot_fingerprint 不可用时的兜底：git 状态 + 逐文件真实内容哈希（绝不只哈希路径名）。"""
    payload = {"paths": list(dirty_paths), "contents": {}}
    for rel in dirty_paths:
        payload["contents"][rel] = sha256_file(Path(repo) / rel)
    return digest_of(payload)


def candidate_identity(repo, target_ref):
    """候选身份（EXEC-06/07/08、DEL-01）：content_hash 绑定 tree 与未提交路径的真实内容。
    用 check_all 的 snapshot_fingerprint（HEAD + staged/unstaged diff + untracked 内容的 SHA-256）；
    它不可用时兜底为「状态路径 + 逐文件内容哈希」。只比 tree 会漏掉同 HEAD 下改未提交源码的情形。"""
    code, tree, _ = git(repo, "rev-parse", "HEAD^{tree}")
    tree = tree.strip() if code == 0 else None
    code2, dirty, _ = git(repo, "status", "--porcelain")
    dirty_paths = sorted(line[3:].strip('"') for line in dirty.splitlines() if line.strip())
    fingerprint = check_all._impact.snapshot_fingerprint(repo)
    digest = fingerprint.get("digest") if isinstance(fingerprint, dict) else None
    if not (isinstance(fingerprint, dict) and fingerprint.get("ok") and _is_hex64(digest)):
        digest = _manual_content_digest(repo, dirty_paths)
    return {"commit": rev_parse(repo, "HEAD"), "tree": tree, "target": target_ref,
            "dirty_paths": dirty_paths,
            "content_hash": sha256_bytes(json.dumps(
                {"tree": tree, "snapshot": digest}, sort_keys=True).encode("utf-8"))}


def rev_parse(repo, ref):
    code, out, _ = git(repo, "rev-parse", ref)
    return out.strip() if code == 0 else None


# ---- evidence.schema.json 的结构校验（EXEC-07/08）----


def validate_evidence_record(record):
    """按 contracts/evidence.schema.json 逐条校验。返回错误列表（空 = 结构有效）。
    additionalProperties:false、candidate/input_key 的精确键集、七键全十六进制、
    REUSED_VALID 必须带 reused_from、NOT_APPLICABLE 必须带 applicability_reason。"""
    if not isinstance(record, dict):
        return ["not_an_object"]
    errors = []
    for key in EVIDENCE_REQUIRED_FIELDS:
        if key not in record:
            errors.append(f"missing:{key}")
    allowed = set(EVIDENCE_REQUIRED_FIELDS) | set(EVIDENCE_OPTIONAL_FIELDS)
    for key in sorted(set(record) - allowed):
        errors.append(f"additional_property:{key}")
    if record.get("schema") != EVIDENCE_SCHEMA:
        errors.append("schema_const")
    if not _nonempty_str(record.get("check_id")):
        errors.append("check_id")
    candidate = record.get("candidate")
    if not isinstance(candidate, dict):
        errors.append("candidate:not_an_object")
    else:
        for key in sorted(set(candidate) - set(EVIDENCE_CANDIDATE_FIELDS)):
            errors.append(f"candidate.additional_property:{key}")
        for key in ("commit", "tree", "target"):
            if not _nonempty_str(candidate.get(key)):
                errors.append(f"candidate.{key}")
        if not _is_hex64(candidate.get("content_hash")):
            errors.append("candidate.content_hash")
    input_key_value = record.get("input_key")
    if not isinstance(input_key_value, dict):
        errors.append("input_key:not_an_object")
    else:
        for field in sorted(set(input_key_value) - set(KEY_FIELDS)):
            errors.append(f"input_key.additional_property:{field}")
        for field in KEY_FIELDS:
            if not _is_hex64(input_key_value.get(field)):
                errors.append(f"input_key.{field}")
    if record.get("kind") not in EVIDENCE_KINDS:
        errors.append("kind")
    if record.get("verdict") not in EVIDENCE_VERDICTS:
        errors.append("verdict")
    if not _nonempty_str(record.get("authority")):
        errors.append("authority")
    if not _nonempty_str(record.get("observed_at")):
        errors.append("observed_at")
    if not _nonempty_str(record.get("report")):
        errors.append("report")
    if not _is_hex64(record.get("report_sha256")):
        errors.append("report_sha256")
    duration = record.get("duration_ms")
    if isinstance(duration, bool) or not isinstance(duration, (int, float)) \
            or duration != duration or duration < 0:
        errors.append("duration_ms")
    if record.get("verdict") == "REUSED_VALID" and not _nonempty_str(record.get("reused_from")):
        errors.append("reused_from_required")
    if record.get("verdict") == "NOT_APPLICABLE" and not _nonempty_str(record.get("applicability_reason")):
        errors.append("applicability_reason_required")
    if "renderer_generation" in record:
        renderer = record.get("renderer_generation")
        if renderer is not None and (isinstance(renderer, bool) or not isinstance(renderer, (str, int, float))):
            errors.append("renderer_generation")
    if "notes" in record and not isinstance(record.get("notes"), str):
        errors.append("notes")
    return errors


def _observed_ts(value):
    if not _nonempty_str(value):
        return None
    text = value.strip()
    for fmt in ("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%dT%H:%M:%S.%f%z", "%Y-%m-%dT%H:%M:%SZ"):
        try:
            return datetime.strptime(text, fmt).timestamp()
        except ValueError:
            continue
    try:
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        return datetime.fromisoformat(text).timestamp()
    except ValueError:
        return None


def _default_report_verifier(record):
    """报告完整性（EXEC-08）：磁盘上的报告文件必须仍与记录的 report_sha256 一致——被篡改/被换即失效。"""
    return sha256_file(record.get("report")) == record.get("report_sha256")


def can_reuse_evidence(old_record, current_context, report_verifier=None):
    """复用判定（EXEC-07/08）：结构合法 + 真实 PASS + 报告未被篡改 + 未过期 + 身份冻结 +
    check_id/kind 一致 + 七键逐一相等；同候选直接放行，跨候选只在政策允许的 kind 且闭包已证明、
    显式允许时放行（NON_CROSS 类永不跨候选）。返回 (allowed, reasons)。"""
    errors = validate_evidence_record(old_record)
    if errors:
        return False, ["schema_invalid:" + ";".join(errors[:3])]
    if old_record.get("verdict") != "PASS":
        return False, [f"verdict_not_pass:{old_record.get('verdict')}"]
    if not _nonempty_str(old_record.get("authority")):
        return False, ["no_authority"]
    verifier = report_verifier or _default_report_verifier
    if not verifier(old_record):
        return False, ["report_integrity_failed"]
    now = current_context.get("now")
    now = time.time() if now is None else now
    ttl = current_context.get("freshness_ttl_s", FULL_EXACT_CACHE_TTL_S)
    observed = _observed_ts(old_record.get("observed_at"))
    if observed is None or not (-60 <= now - observed <= ttl):
        return False, ["not_fresh"]
    if current_context.get("identity_frozen") is not True:
        return False, ["identity_not_frozen"]
    if not current_context.get("check_id") or current_context.get("check_id") != old_record.get("check_id"):
        return False, ["check_id_mismatch"]
    kind = current_context.get("kind")
    if not kind or kind != old_record.get("kind"):
        return False, ["kind_mismatch"]
    old_key, current_key = old_record.get("input_key"), current_context.get("input_key")
    if not isinstance(old_key, dict) or not isinstance(current_key, dict) \
            or set(old_key) != set(KEY_FIELDS) or set(current_key) != set(KEY_FIELDS):
        return False, ["input_key_shape"]
    if not all(_is_hex64(old_key[k]) and old_key[k] == current_key[k] for k in KEY_FIELDS):
        return False, ["input_key_mismatch"]
    old_candidate, current_candidate = old_record.get("candidate"), current_context.get("candidate")
    if not isinstance(old_candidate, dict) or not isinstance(current_candidate, dict):
        return False, ["candidate_missing"]
    if old_candidate == current_candidate:
        return True, []
    if kind in NON_CROSS:
        return False, ["cross_candidate_kind_forbidden"]
    if current_context.get("closure_proved") is not True:
        return False, ["cross_candidate_closure_unproved"]
    if current_context.get("cross_candidate_allowed") is not True:
        return False, ["cross_candidate_not_allowed"]
    return True, []


# ---- 风险路由 L0–L4（CORE-02）：只升不降 ----


def _path_matches_critical(path):
    p = str(path).replace("\\", "/").strip()
    while p.startswith("./"):
        p = p[2:]
    p = p.lstrip("/")
    if p.startswith(".github/workflows/"):
        return True
    for pattern in CRITICAL_PATH_PATTERNS:
        if p == pattern or p.endswith("/" + pattern):
            return True
    return False


def classify_risk(plan_report, contract=None):
    """风险路由：起点是 check_impact 的 L0–L3；变更命中安全/安装/发版/工作流/门禁核心路径即升 L4。
    candidate_risk_hint 只作参考：绝不允许它把风险降到计算值以下（无 agent 自我降级）；
    提示低于计算值时记录 risk_hint_ignored。未知风险/未知决策保守升到 L3（有临界路径则 L4）。"""
    plan = (plan_report or {}).get("plan") if isinstance(plan_report, dict) else None
    if not isinstance(plan, dict):
        plan = plan_report if isinstance(plan_report, dict) else {}
    base = plan.get("risk_level") if plan.get("risk_level") in RISK_LEVELS else None
    changed = [item.get("path") for item in plan.get("changed_files") or [] if item.get("path")]
    critical = sorted({p for p in changed if _path_matches_critical(p)})
    reasons = []
    if base is None:
        risk = "L4" if critical else "L3"
        reasons.append("unknown_risk_escalated")
    else:
        risk = base
    escalated = False
    if critical and risk != "L4":
        risk = "L4"
        escalated = True
        reasons.append("critical_paths")
    hint = contract.get("candidate_risk_hint") if isinstance(contract, dict) else None
    hint_ignored = False
    if hint in RISK_LEVELS and RISK_LEVELS.index(hint) < RISK_LEVELS.index(risk):
        hint_ignored = True   # 提示只能参考：绝不因 hint 降级
    return {"risk": risk, "base_risk": base, "escalated_to_l4": escalated,
            "critical_paths": critical, "risk_hint_ignored": hint_ignored, "reasons": reasons}


# ---- 远端政策（只读；EXEC-01：默认拒绝；fail-closed）----


def resolve_remote(repo_url, branch, gh="gh"):
    """只读解析必需检查：分支保护（protection）与 rulesets 两条 GET，各 15s 超时。
    任一失败（非零退出或坏 JSON）→ UNKNOWN（读不到 ≠ 没有要求）；两处都要求检查 → REQUIRED
    并汇总 contexts；两处都成功且零必需检查才 NOT_REQUIRED。绝不调用 dispatch/rerun/watch——
    本函数只有 GET 形状的只读查询。"""
    if not repo_url:
        return "UNKNOWN", {"reason": "no_repo_url"}
    parts = repo_url.rstrip("/").split("/")
    if len(parts) < 2:
        return "UNKNOWN", {"reason": "slug_unparsable"}
    slug = "/".join(parts[-2:])
    if slug.endswith(".git"):
        slug = slug[:-4]
    protection_code, protection_out, protection_err = run(
        [gh, "api", f"repos/{slug}/branches/{branch}/protection"], cwd=ROOT, timeout=15)
    if protection_code != 0:
        return "UNKNOWN", {"reason": f"protection_read_failed: {protection_err.strip()[:120]}"}
    try:
        protection = json.loads(protection_out)
        if not isinstance(protection, dict):
            raise ValueError
    except ValueError:
        return "UNKNOWN", {"reason": "protection_unparsable"}
    rules_code, rules_out, rules_err = run(
        [gh, "api", f"repos/{slug}/rules/branches/{branch}"], cwd=ROOT, timeout=15)
    if rules_code != 0:
        return "UNKNOWN", {"reason": f"rulesets_read_failed: {rules_err.strip()[:120]}"}
    try:
        rulesets = json.loads(rules_out)
        if not isinstance(rulesets, list):
            raise ValueError
    except ValueError:
        return "UNKNOWN", {"reason": "rulesets_unparsable"}
    contexts, sources = [], []
    required = protection.get("required_status_checks")
    if required is not None and not isinstance(required, dict):
        return "UNKNOWN", {"reason": "protection_unparsable"}
    if isinstance(required, dict):
        contexts += [c for c in (required.get("contexts") or []) if isinstance(c, str)]
        sources.append("branch_protection")
    for ruleset in rulesets:
        if not isinstance(ruleset, dict):
            continue
        for rule in ruleset.get("rules") or []:
            rule_type = rule.get("type") if isinstance(rule, dict) else None
            if rule_type not in ("required_status_checks", "merge_queue"):
                continue
            sources.append(f"ruleset:{ruleset.get('name') or ruleset.get('id')}:{rule_type}")
            parameters = rule.get("parameters") or {}
            rule_contexts = parameters.get("status_check_contexts") or parameters.get("contexts") or []
            if isinstance(rule_contexts, list):
                contexts += [c for c in rule_contexts if isinstance(c, str)]
    if sources:
        return "REQUIRED", {"contexts": sorted(set(contexts)), "sources": sources,
                            "slug": slug, "branch": branch}
    return "NOT_REQUIRED", {"evidence": "required_status_checks=null; rulesets=no required_status_checks/merge_queue",
                            "slug": slug, "branch": branch}


# ---- 授权批文校验与分派决策（纯判定；EXEC-02/03/04/10；不发起任何真实请求）----


def validate_remote_grant(request, grant, dispatched=0, now=None):
    """批文校验：repo/workflow/ref/sha/platform_scope 精确匹配；user_grant_verified 与 fresh 都必须为
    True；expires_at 若存在必须 > now；max_dispatch 恰为 1 且 dispatched == 0（一次批文一次分派）；
    retry_scope 非空；wait_budget_s 必须 0 < 预算 <= 3600 且有限（拒绝 inf/nan/bool/非数）。
    返回 (ok, reasons)。"""
    if not isinstance(grant, dict):
        return False, ["grant_not_an_object"]
    request_fields = {k: request.get(k) for k in GRANT_ID}
    if not all(request_fields.values()):
        return False, ["request_identity_incomplete"]
    reasons = []
    for field in GRANT_ID:
        if grant.get(field) != request_fields[field]:
            reasons.append(f"scope_mismatch:{field}")
    if grant.get("user_grant_verified") is not True:
        reasons.append("grant_not_verified")
    if grant.get("fresh") is not True:
        reasons.append("grant_not_fresh")
    expires_at = grant.get("expires_at")
    if expires_at is not None:
        if isinstance(expires_at, bool) or not isinstance(expires_at, (int, float)) \
                or expires_at != expires_at or not math.isfinite(expires_at) or expires_at <= (time.time() if now is None else now):
            reasons.append("grant_expired")
    max_dispatch = grant.get("max_dispatch")
    if type(max_dispatch) is not int or max_dispatch != 1:
        reasons.append("max_dispatch_not_1")
    if type(dispatched) is not int or dispatched != 0:
        reasons.append("dispatch_already_used")
    retry_scope = grant.get("retry_scope")
    if isinstance(retry_scope, str):
        if not retry_scope.strip():
            reasons.append("retry_scope_empty")
    elif isinstance(retry_scope, (list, tuple)):
        if not retry_scope:
            reasons.append("retry_scope_empty")
    else:
        reasons.append("retry_scope_missing")
    budget = grant.get("wait_budget_s")
    if isinstance(budget, bool) or not isinstance(budget, (int, float)) \
            or not math.isfinite(budget) or not 0 < budget <= 3600:
        reasons.append("wait_budget_invalid")
    return (not reasons), reasons


def remote_action(request, grant=None, existing=None, dispatched=0):
    """纯分派决策（不执行任何请求）。已有 run 只有在 GRANT_ID 五元组精确相等时才可能被复用：
    QUEUED/IN_PROGRESS → 复用在途；PASS 且已核验 → 复用通过；FAIL/CANCELLED → 如实记录既有结果；
    其余（含未核验的 PASS）→ BLOCKED_EXISTING_UNVERIFIED。SHA 不匹配的既有 run 绝不复用——
    会走下方批文分支另起一次（至多一次）分派。"""
    if not isinstance(request, dict) or request.get("requirement") != "REQUIRED":
        return "NO_DISPATCH"
    if not all(request.get(k) for k in GRANT_ID):
        return "BLOCKED_IDENTITY"
    if isinstance(existing, dict) and all(existing.get(k) == request[k] for k in GRANT_ID):
        status = existing.get("status")
        if status in ("QUEUED", "IN_PROGRESS"):
            return "USE_EXISTING_PENDING"
        if status == "PASS" and existing.get("verified") is True:
            return "USE_EXISTING_PASS"
        if status in ("FAIL", "CANCELLED"):
            return "RECORD_EXISTING_RESULT"
        return "BLOCKED_EXISTING_UNVERIFIED"
    allowed, _ = validate_remote_grant(request, grant, dispatched=dispatched)
    return "DISPATCH_ONCE" if allowed else "DENIED"


def _tokens_contain_ordered(tokens, pattern):
    """按序子序列匹配：模式词都按原顺序出现即命中（允许 gh pr checks 123 --watch 这类参数交错）。"""
    stream = iter(tokens)
    return all(any(token == want for token in stream) for want in pattern)


def audit_remote_command(argv, dispatch_authorized=False):
    """远端命令审计（ADVISORY）：拒绝 workflow run / run rerun / run watch / pr checks --watch；
    对 actions/dispatches、actions/runs/*/rerun|rerun-failed-jobs|cancel 等远端写端点（显式
    -X/--method 非 GET——含 gh/pflag 的附着式短标志 -XPOST、-x=POST——或 gh api 带
    -f/-F/--field/--raw-field/--input 隐式 POST）以及 graphql 端点的 mutation 写入
    （gh api graphql 恒为 POST），只有在批文通过 remote_action == DISPATCH_ONCE 时才放行。
    返回 (ok, violations)。ENFORCEMENT=ADVISORY。"""
    tokens = [str(token) for token in (argv or [])]
    violations = []
    for pattern in FORBIDDEN_REMOTE_SUBCOMMANDS:
        if _tokens_contain_ordered(tokens, pattern):
            violations.append("forbidden_subcommand:" + " ".join(pattern))

    def _method_of(token):
        """显式方法：分离式 -X POST（调用方处理）、--method=/--request=、附着式 -XPOST/-x=POST。"""
        if token.startswith(("--method=", "--request=")):
            return token.split("=", 1)[1].upper()
        for prefix in ("-X", "-x"):
            if token.startswith(prefix) and len(token) > len(prefix):
                return token[len(prefix):].lstrip("=").upper()
        return None

    is_graphql = any(token == "graphql" or "/graphql" in token for token in tokens)
    is_write_actions_target = any(
        ("dispatches" in token)
        or ("/actions/runs/" in token and any(act in token for act in ("/rerun", "/rerun-failed-jobs", "/cancel")))
        for token in tokens
    )
    if not dispatch_authorized and (is_write_actions_target or is_graphql):
        explicit_method = None
        has_implicit_post_flag = False
        for i, token in enumerate(tokens):
            if token in ("-X", "--request", "-x", "--method") and i + 1 < len(tokens):
                explicit_method = tokens[i + 1].upper()
                continue
            attached = _method_of(token)
            if attached is not None:
                explicit_method = attached
                continue
            if token in ("-f", "-F", "--field", "--raw-field", "--input") \
                    or token.startswith(("-f", "-F", "--field=", "--raw-field=", "--input=")):
                has_implicit_post_flag = True
        graphql_mutation = is_graphql and any("mutation" in token.lower() for token in tokens)
        if explicit_method in ("POST", "PUT", "DELETE", "PATCH"):
            violations.append(f"write_api:{explicit_method}")
        elif graphql_mutation:
            # graphql 恒为 POST：query 正文出现 mutation 即写入面（比泛化隐式 POST 更精确的归因）
            violations.append("write_api:GRAPHQL_MUTATION")
        elif explicit_method is None and has_implicit_post_flag:
            violations.append("write_api:IMPLICIT_POST")
    return (not violations), violations


def bounded_remote_poll(query_fn, max_queries=5, backoff_s=(30, 60, 120), wait_budget_s=300,
                        sleep_fn=time.sleep, clock_fn=time.monotonic):
    """有界轮询状态机（EXEC-10）：查询次数 ≤ max_queries，总等待 ≤ wait_budget_s，绝不无限循环。
    返回 {status, queries, elapsed_s, run_id, run_url, sha, recovery_cmd, reason}；
    终态（PASS/FAIL/CANCELLED）即返；预算/次数耗尽如实返 PENDING_CI（排队不是通过）。"""
    started = clock_fn()
    backoff = tuple(backoff_s) or (30.0, 60.0, 120.0)
    if not isinstance(wait_budget_s, (int, float)) or isinstance(wait_budget_s, bool) \
            or not math.isfinite(wait_budget_s) or wait_budget_s <= 0:
        wait_budget_s = 0.0
    try:
        max_queries = max(1, int(max_queries))
    except (TypeError, ValueError):
        max_queries = 1
    state = {"queries": 0}
    last = {}

    def result(status, reason):
        run_id = last.get("run_id")
        return {"status": status, "queries": state["queries"],
                "elapsed_s": round(clock_fn() - started, 3),
                "run_id": run_id, "run_url": last.get("run_url"), "sha": last.get("sha"),
                "recovery_cmd": f"gh run view {run_id}" if run_id
                else "python3 -B scripts/goal_gate.py remote",
                "reason": reason}

    while state["queries"] < max_queries:
        state["queries"] += 1
        try:
            info = query_fn(state["queries"])
        except Exception as exc:   # 查询自身失败不算通过：如实待定并给出恢复命令
            return result("PENDING_CI", f"query_error:{type(exc).__name__}")
        last = info if isinstance(info, dict) else {}
        status = last.get("status")
        if status in REMOTE_TERMINAL_STATUSES:
            return result(status, "terminal")
        if state["queries"] >= max_queries:
            break
        remaining = wait_budget_s - (clock_fn() - started)
        nap = min(float(backoff[min(state["queries"] - 1, len(backoff) - 1)]), max(0.0, remaining))
        if nap <= 0:
            break
        sleep_fn(nap)
    reason = "wait_budget_exhausted" if clock_fn() - started >= wait_budget_s else "max_queries"
    return result("PENDING_CI", reason)


# ---- verdict 映射与状态轴 ----


def evidence_verdict(report):
    """check_all 报告 → evidence verdict。PASS 只认真实执行的有效通过；其余一一对应（不美化）。"""
    if report is None:
        return "BLOCKED"
    verdict = report.get("verdict")
    if report.get("reused") is True:
        return "REUSED_VALID" if verdict in PASS_VERDICTS else "STALE"
    if verdict in PASS_VERDICTS:
        return "PASS" if report.get("complete") is True else "BLOCKED"
    return {"FAILED": "FAIL", "STALE": "STALE", "NO_CHANGES": "BLOCKED",
            "BLOCKED": "BLOCKED", "FULL_REQUIRED": "BLOCKED"}.get(verdict, "FAIL")


def _merge_verdict(local, requirement, remote, identity_ok, requested, authorized):
    """policy_oracle.merge_verdict 的语义：本地未过/身份漂移 → BLOCKED_LOCAL；政策未知 →
    BLOCKED_POLICY；必需检查在途 → PENDING_CI；必需未过 → BLOCKED_CI；未授权 → BLOCKED_AUTH。"""
    if requested is not True:
        return "NOT_REQUESTED"
    if local != "LOCAL_VERIFIED" or identity_ok is not True:
        return "BLOCKED_LOCAL"
    if requirement not in ("NOT_REQUIRED", "REQUIRED"):
        return "BLOCKED_POLICY"
    if requirement == "REQUIRED":
        if remote in ("QUEUED", "IN_PROGRESS", "NOT_RUN"):
            return "PENDING_CI"
        if remote != "PASS":
            return "BLOCKED_CI"
    if authorized is not True:
        return "BLOCKED_AUTH"
    return "READY_TO_MERGE"


def _read_defect_rows(path):
    """缺陷台账读取（fail-closed）：返回 (ok, rows, error)。
    显式给出台账路径时，缺失/不可读/损坏/非合法 JSON 或 JSONL 残行一律返回 (False, [], reason)，
    绝不静默当成「零缺陷」放行（对抗审查 Q02a M-2）。"""
    try:
        text = Path(path).read_text(encoding="utf-8")
    except OSError as exc:
        return False, [], f"defect_ledger_unreadable:{type(exc).__name__}"
    if not text.strip():
        return False, [], "defect_ledger_empty_file"
    try:
        data = json.loads(text)
    except ValueError:
        rows = []
        for idx, raw_line in enumerate(text.splitlines(), 1):
            line = raw_line.strip()
            if not line:
                continue
            try:
                parsed = json.loads(line)
            except ValueError:
                return False, [], f"defect_ledger_corrupt_line:{idx}"
            if not isinstance(parsed, dict):
                return False, [], f"defect_ledger_non_object_line:{idx}"
            rows.append(parsed)
        return True, rows, None
    if isinstance(data, list):
        if not all(isinstance(row, dict) for row in data):
            return False, [], "defect_ledger_invalid_list_items"
        return True, data, None
    if isinstance(data, dict):
        if isinstance(data.get("defects"), list):
            if not all(isinstance(row, dict) for row in data["defects"]):
                return False, [], "defect_ledger_invalid_defects_items"
            return True, data["defects"], None
        return True, [data], None
    return False, [], "defect_ledger_invalid_root"


def status_axes(evidence, remote_requirement, authorization, required_checks=None,
                identity_ok=True, remote_status=None, defect_ledger_path=None):
    """五轴状态（specs 04）。merge 轴保守：政策未知/必需未过/未授权都不给 READY_TO_MERGE。
    必需检查：每一条都要有结构有效、verdict 为 PASS/REUSED_VALID 的证据——NOT_APPLICABLE 或缺失
    一律 BLOCKED，绝不冒充 LOCAL_VERIFIED（DEL-02）。身份漂移 → STALE。缺陷台账 OPEN/FIXED
    （未独立复核）→ 阻塞；P0/P1/P2 仍 OPEN → FAILED。"""
    blockers = []
    local_records = [item for item in evidence if item.get("kind") in ("code", "static", "review", "visual_fixture")]
    verdicts = [item.get("verdict") for item in local_records]
    if not verdicts:
        local = "NOT_RUN"
    elif any(v == "FAIL" for v in verdicts):
        local = "FAILED"
    elif any(v in ("BLOCKED", "STALE", "UNVERIFIED") for v in verdicts):
        local = "BLOCKED"
    elif all(v in ("PASS", "REUSED_VALID") for v in verdicts):
        local = "LOCAL_VERIFIED"
    else:
        local = "BLOCKED"
    if identity_ok is not True:
        local = "STALE"
        blockers.append({"axis": "local", "reason": "identity_not_frozen"})
    if required_checks:
        by_id = {}
        for item in evidence:
            check_id = item.get("check_id")
            if _nonempty_str(check_id) and check_id not in by_id:
                by_id[check_id] = item
        for check_id in required_checks:
            record = by_id.get(check_id)
            if record is None:
                blockers.append({"axis": "local", "reason": "required_check_missing", "check_id": check_id})
                if local != "FAILED":
                    local = "BLOCKED"
                continue
            verdict = record.get("verdict")
            if verdict == "FAIL":
                local = "FAILED"
                blockers.append({"axis": "local", "reason": "required_check_failed", "check_id": check_id})
                continue
            if verdict in ("PASS", "REUSED_VALID") and not validate_evidence_record(record):
                continue
            # 预声明 N/A 属于适用范围计算，不属于必需检查的通过：调用方仍列为必需就如实阻塞
            blockers.append({"axis": "local", "reason": f"required_check_not_pass:{verdict}",
                             "check_id": check_id})
            if local != "FAILED":
                local = "BLOCKED"
    if defect_ledger_path:
        ok_ledger, rows, ledger_err = _read_defect_rows(defect_ledger_path)
        if not ok_ledger:
            if local != "FAILED":
                local = "BLOCKED"
            blockers.append({"axis": "local", "reason": ledger_err or "defect_ledger_unreadable"})
            rows = []
        for row in rows:
            defect_status = str(row.get("status") or "").strip().upper()
            if defect_status not in ("OPEN", "FIXED", "BLOCKED"):
                continue
            severity = str(row.get("severity") or "").strip().upper()
            if defect_status == "OPEN" and severity in ("P0", "P1", "P2"):
                local = "FAILED"
                blockers.append({"axis": "local", "reason": "defect_open", "defect": row.get("id"),
                                 "severity": severity})
            else:
                if local != "FAILED":
                    local = "BLOCKED"
                blockers.append({"axis": "local", "reason": "defect_not_independently_verified",
                                 "defect": row.get("id"), "status": defect_status})
    requested = authorization.get("merge") is True
    authorized = authorization.get("authorized") if "authorized" in authorization else authorization.get("merge")
    remote_axis = remote_status if remote_status in REMOTE_AXIS_VALUES else \
        (remote_requirement if remote_requirement in ("NOT_REQUIRED", "UNKNOWN") else "NOT_RUN")
    merge = _merge_verdict(local, remote_requirement,
                           remote_status if remote_status in REMOTE_AXIS_VALUES else "NOT_RUN",
                           identity_ok, requested, authorized is True)
    return {"schema": STATUS_SCHEMA, "generated_at": time.time(),
            "local": local,
            "merge": merge,
            "remote": remote_axis,
            "deploy": "NOT_REQUESTED" if not authorization.get("live_user_runtime_write") else "NOT_RUN",
            "release": "NOT_REQUESTED" if not authorization.get("release") else "NOT_RUN",
            "blockers": blockers}


# ---- 子命令 ----


def load_contract(path):
    contract = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(contract, dict) or not isinstance(contract.get("authorization"), dict):
        raise SystemExit("[合同] 缺 authorization 段：拒绝继续（授权边界必须显式）")
    return contract


def base_args_for(target_ref):
    """默认基线（fork/main）不传 --base：check_all 自己的 trusted_anchor 逻辑才有机会生效
    （_plan(None) 先试可信 anchor，再回退 fork/main）；显式自定义基线才传 --base。"""
    if target_ref is None or target_ref == DEFAULT_TARGET_REF:
        return []
    return ["--base", str(target_ref)]


def _contract_sha_for(plan_payload):
    """verify 用：plan.json 冻结的 contract_sha256 优先；没有就用冻结授权内容的摘要显式替代——
    七键里 contract_hash 绝不允许出现非十六进制的占位。"""
    sha = plan_payload.get("contract_sha256")
    if _is_hex64(sha):
        return sha
    return digest_of({"authorization": plan_payload.get("authorization"),
                      "required_checks": plan_payload.get("required_checks") or []})


def cmd_plan(args):
    repo = Path(args.repo).resolve()
    contract = load_contract(args.contract)
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    target_ref = args.base or DEFAULT_TARGET_REF
    plan_report_path = out_dir / "plan-report.json"
    code, _, err = run([sys.executable, "-B", str(ROOT / "scripts" / "check_all.py"),
                        "--plan", "--phase", "gate"] + base_args_for(target_ref) +
                       ["--report-json", str(plan_report_path)], cwd=repo, timeout=120)
    if code != 0:
        raise SystemExit(f"[计划] check_all --plan 失败（exit {code}）：{err.strip()[:300]}")
    plan_report = json.loads(plan_report_path.read_text(encoding="utf-8"))
    plan = plan_report.get("plan") or {}
    fast = plan_report.get("fast_gate") or {}
    remote_req, remote_detail = resolve_remote(repo_url_of(repo), args.branch or "main")
    _, node_version = check_all._probe_node("node")
    identity = candidate_identity(repo, target_ref)
    risk_class = classify_risk(plan_report, contract)
    key = input_key(repo, plan_report, sha256_file(args.contract), node_version)
    key_errors = verify_input_key_shape(key)
    if key_errors:
        raise SystemExit(f"[计划] 输入键不完整：{key_errors}（EXEC-07 拒绝未知输入）")
    payload = {"schema": PLAN_SCHEMA, "created_at": time.time(),
               "repo": str(repo), "target_ref": target_ref, "branch": args.branch or "main",
               "candidate": identity,
               "decision": plan.get("decision"), "risk_level": risk_class["risk"],
               "risk_classification": risk_class,
               "expected_verdict": (plan_report.get("expected") or {}).get("verdict"),
               "selected": {"node": len((plan.get("dev") or {}).get("selected_node_files") or []),
                            "python": len((plan.get("dev") or {}).get("selected_python_files") or [])},
               "discovered": plan_report.get("plan", {}).get("discovered_node_files") and
                             {"node": len(plan.get("discovered_node_files") or []),
                              "python": len(plan.get("discovered_python_files") or [])},
               "fast_gate": fast,
               "base_source": plan.get("base_source"), "anchor_run_id": plan.get("anchor_run_id"),
               "remote": {"requirement": remote_req, "detail": remote_detail},
               "authorization": contract.get("authorization"),
               "required_checks": contract.get("required_checks") or [],
               "applicability": contract.get("applicability") or {},
               "defect_ledger": contract.get("defect_ledger"),
               "contract_sha256": sha256_file(args.contract),
               "plan_report_sha256": sha256_file(plan_report_path),
               "plan": plan,
               "input_key": key}
    write_json_atomic(out_dir / "plan.json", payload)
    print(f"[计划] {payload['decision']} · 风险 {payload['risk_level']} · 期望 {payload['expected_verdict']} · "
          f"远端 {remote_req} · 计划写入 {out_dir / 'plan.json'}")
    return 0


def repo_url_of(repo):
    code, out, _ = git(repo, "remote", "get-url", "fork")
    if code != 0:
        code, out, _ = git(repo, "remote", "get-url", "origin")
    return out.strip() if code == 0 else None


def load_evidence(out_dir):
    path = Path(out_dir) / "evidence.json"
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        return []
    return data if isinstance(data, list) else []


def build_run_manifest(plan_payload, evidence, axes, gate_report=None):
    """run-manifest.json（evidence-templates/run-manifest.example.json 的形状；
    example_only 是模板标记，不复制进真实清单）。"""
    plan = plan_payload.get("plan") if isinstance(plan_payload.get("plan"), dict) else {}
    key = plan_payload.get("input_key") if isinstance(plan_payload.get("input_key"), dict) else {}
    durations = [item.get("duration_ms") for item in evidence if isinstance(item.get("duration_ms"), (int, float))]
    return {
        "schema": RUN_MANIFEST_SCHEMA,
        "run_id": (gate_report or {}).get("run_id") or plan_payload.get("anchor_run_id"),
        "base": plan.get("base_sha") or plan_payload.get("target_ref"),
        "candidate_commit": (plan_payload.get("candidate") or {}).get("commit"),
        "candidate_tree": (plan_payload.get("candidate") or {}).get("tree"),
        "candidate_content_hash": (plan_payload.get("candidate") or {}).get("content_hash"),
        "contract_hash": key.get("contract_hash"),
        "policy_hash": plan_payload.get("contract_sha256"),
        "environment_hash": key.get("environment_hash"),
        "risk": plan_payload.get("risk_level"),
        "route": plan_payload.get("decision"),
        "anchor_id": plan_payload.get("anchor_run_id"),
        "selected_checks": sorted({item.get("check_id") for item in evidence if item.get("check_id")}),
        "required_checks": list(plan_payload.get("required_checks") or []),
        "reports": [{"check_id": item.get("check_id"), "verdict": item.get("verdict"),
                     "path": item.get("report"), "sha256": item.get("report_sha256"),
                     "duration_ms": item.get("duration_ms")} for item in evidence],
        "defect_ledger": plan_payload.get("defect_ledger"),
        "timing_ms": {"wall_total": None, "plan": None, "preflight": None, "lock_wait": None,
                      "test": round(sum(durations), 3) if durations else None, "cleanup": None,
                      "ci_queue": None, "ci_run": None},
        "local": axes.get("local"), "merge": axes.get("merge"), "remote": axes.get("remote"),
        "deploy": axes.get("deploy"), "release": axes.get("release"),
        "blockers": list(axes.get("blockers") or []),
    }


def _candidate_lock_path(out_dir, identity_now):
    tag = (identity_now.get("content_hash") or "unknown")[:16]
    return Path(out_dir) / f"gate-{tag}.lock"


def _read_lock_owner(lock_path):
    try:
        owner = json.loads(Path(str(lock_path) + ".owner.json").read_text(encoding="utf-8"))
        return owner if isinstance(owner, dict) else None
    except (OSError, ValueError):
        return None


def _refresh_plan_dict(repo, target_ref, plan_payload):
    """计划漂移后的显式重算（只读）：优先复用 check_all 的计划器（anchor 优先，fork/main 兜底）；
    计划器跑不动就退回冻结计划的数据。身份与输入键由调用方按当前树重算——绝不拿漂移前的键签证据。"""
    try:
        plan = check_all._plan(None if target_ref == DEFAULT_TARGET_REF else target_ref, trust_green=False)
        if isinstance(plan, dict):
            return plan
    except Exception:
        pass
    plan = plan_payload.get("plan")
    return plan if isinstance(plan, dict) else {}


def cmd_verify(args):
    repo = Path(args.repo).resolve()
    out_dir = Path(args.evidence).resolve()
    plan_path = out_dir / "plan.json"
    if not plan_path.exists():
        raise SystemExit("[验证] 缺 plan.json：先跑 goal_gate.py plan")
    plan_payload = json.loads(plan_path.read_text(encoding="utf-8"))
    contract = load_contract_from(plan_payload)
    target_ref = plan_payload.get("target_ref") or DEFAULT_TARGET_REF
    identity_full = candidate_identity(repo, target_ref)
    identity_now = {k: identity_full.get(k) for k in EVIDENCE_CANDIDATE_FIELDS}
    plan_candidate = {k: (plan_payload.get("candidate") or {}).get(k) for k in EVIDENCE_CANDIDATE_FIELDS}
    identity_ok = (identity_now["content_hash"] is not None
                   and identity_now["content_hash"] == plan_candidate["content_hash"]
                   and identity_now["tree"] == plan_candidate["tree"])
    if not identity_ok:
        # 计划相对当前树已漂移：显式重算（DEL-01）——绝不拿漂移前计划的身份/输入键签过期证据
        print("[重算] 工作树相对 plan.json 已漂移：按当前树重算身份与输入键后再收口（EXEC-07）")
        plan_dict = _refresh_plan_dict(repo, target_ref, plan_payload)
        plan_payload["candidate"] = dict(identity_now)
    else:
        plan_dict = plan_payload.get("plan") if isinstance(plan_payload.get("plan"), dict) else {}
    contract_sha = _contract_sha_for(plan_payload)
    node_version = check_all._probe_node_version_cached("node")
    current_key = input_key(repo, {"plan": plan_dict}, contract_sha, node_version)
    plan_payload["input_key"] = current_key   # manifest/状态按「现在真实成立」的键走
    evidence = load_evidence(out_dir)

    def report_ok(record):
        path = Path(record.get("report") or "")
        if not path.is_absolute():
            path = out_dir / path
        return sha256_file(path) == record.get("report_sha256")

    def try_reuse(items, note):
        if args.force:
            return False
        prior = next((item for item in items
                      if item.get("check_id") == "code-gate" and item.get("verdict") == "PASS"), None)
        if prior is None:
            return False
        context = {"check_id": "code-gate", "kind": "code", "identity_frozen": True,
                   "candidate": identity_now, "input_key": current_key,
                   "closure_proved": False, "cross_candidate_allowed": False, "now": time.time()}
        allowed, reasons = can_reuse_evidence(prior, context, report_verifier=report_ok)
        if not allowed:
            print(f"[验证] 既有证据不可复用（{'; '.join(reasons)}）：重跑收口")
            return False
        print(f"[验证] {note}（{prior.get('observed_at')}）：复用，不重复执行（EXEC-08）")
        prior["verdict"] = "REUSED_VALID"
        prior["reused_from"] = prior.get("report_sha256")   # evidence.schema：REUSED_VALID 必须带来源
        errors = validate_evidence_record(prior)
        if errors:
            raise SystemExit(f"[验证] 复用转换后的证据不满足 evidence.schema.json：{errors}")
        write_json_atomic(out_dir / "evidence.json", items)
        _save_axes_and_print(out_dir, items, plan_payload, contract)
        return True

    if try_reuse(evidence, "候选身份未变且已有有效证据"):
        return 0
    # 同一候选的单飞锁（CORE-03）：锁在证据目录内、按候选身份命名；拿不到不删别人的锁（exit 4）
    lock_path = _candidate_lock_path(out_dir, identity_now)
    lock_timeout = float(plan_payload.get("lock_timeout_s") or HEAVY_LOCK_TIMEOUT_S)
    lock = check_all._runtime.HeavyRunLock(lock_path, timeout_s=lock_timeout,
                                           owner_meta={"mode": "goal-gate-verify",
                                                       "worktree_name": out_dir.name})
    try:
        lock.acquire()
    except check_all._runtime.LockError as exc:
        print(json.dumps({"blocked": "BLOCKED_LOCK", "lock": str(lock_path),
                          "owner": _read_lock_owner(lock_path), "detail": str(exc)[:200]},
                         ensure_ascii=False, indent=2))
        print("[验证] 同一候选的收口验证已在别处进行：等它出证据后重试（exit 4）")
        return 4
    try:
        # 拿到锁后再查一次：等锁期间别的进程可能已为同一候选产出有效证据（EXEC-08）
        if try_reuse(load_evidence(out_dir), "等锁期间已产出同候选有效证据"):
            return 0
        # 收口验证：--gate 是唯一收口入口；scoped 与否由 check_all 的启用门判定，本层不越权。
        # 反陈旧报告护栏（对抗审查 Q02a B-1）：执行前必须写入本次专属临时路径（并在失败/超时时
        # 绝不误读上一次遗留的 gate-report.json）；非零退出码一律不得签 PASS，且校验报告内身份一致。
        report_path = out_dir / "gate-report.json"
        run_report_path = out_dir / f"gate-report.run.{os.getpid()}.{int(time.time() * 1000)}.json"
        run_report_path.unlink(missing_ok=True)
        began = time.monotonic()
        gate_cmd = [sys.executable, "-B", str(ROOT / "scripts" / "check_all.py"), "--gate"]
        gate_cmd += base_args_for(target_ref)
        gate_cmd += ["--lock-timeout", str(plan_payload.get("lock_timeout_s") or HEAVY_LOCK_TIMEOUT_S),
                     "--report-json", str(run_report_path)]
        code, _, err = run(gate_cmd, cwd=repo, timeout=1800)
        duration_ms = round((time.monotonic() - began) * 1000)
        if run_report_path.exists():
            os.replace(run_report_path, report_path)
        elif not report_path.exists() or code != 0:
            raise SystemExit(f"[验证] gate 没有产出本次报告（exit {code}）：{err.strip()[:300]}")
        else:
            # 仅兼容老式测试桩（把报告预写在 report_path 且返回 code == 0 时）
            pass
        report = json.loads(report_path.read_text(encoding="utf-8"))
        verdict = evidence_verdict(report)
        # B-1 强不变量：子进程退出码非零绝不得签 PASS/REUSED_VALID；报告若有 head_sha 必须匹配当前候选
        if code != 0 and verdict in ("PASS", "REUSED_VALID"):
            verdict = "FAIL"
        rep_head = report.get("head_sha")
        if rep_head and identity_now.get("commit") and rep_head != identity_now.get("commit") \
                and verdict in ("PASS", "REUSED_VALID"):
            verdict = "STALE"
        notes = [f"risk={report.get('risk_level')}", f"selected={report.get('selected')}",
                 f"merge_evidence={report.get('merge_evidence')}"]
        gate_via = (report.get("gate") or {}).get("via")
        if gate_via:
            notes.append(f"gate_via={gate_via}")
        if not identity_ok:
            notes.append("replanned=identity_drift")
        record = {"schema": EVIDENCE_SCHEMA, "check_id": "code-gate",
                  "candidate": identity_now,
                  "input_key": current_key,
                  "kind": "code",
                  "verdict": verdict,
                  "authority": f"check_all run_id={report.get('run_id')} exit={code} verdict={report.get('verdict')}",
                  "observed_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                  "report": str(report_path),
                  "report_sha256": sha256_file(report_path),
                  "duration_ms": duration_ms,
                  "notes": " ".join(notes)}
        errors = validate_evidence_record(record)
        if errors:
            raise SystemExit(f"[验证] 生成的证据不满足 evidence.schema.json：{errors}")
        evidence = [item for item in evidence if item.get("check_id") != "code-gate"] + [record]
        write_json_atomic(out_dir / "evidence.json", evidence)
        print(f"[验证] code-gate → {verdict}（check_all verdict={report.get('verdict')}，耗时 {duration_ms / 1000:.0f}s）")
        _save_axes_and_print(out_dir, evidence, plan_payload, contract, gate_report=report)
        return 0 if verdict in ("PASS", "REUSED_VALID") else 1
    finally:
        lock.release()


def load_contract_from(plan_payload):
    """verify 只信任 plan.json 里冻结的授权段（合同哈希已入证据键）。"""
    auth = plan_payload.get("authorization")
    if not isinstance(auth, dict):
        raise SystemExit("[验证] plan.json 缺 authorization：拒绝继续")
    return {"authorization": auth}


def _axes_for(plan_payload, evidence, identity_ok=True):
    return status_axes(evidence,
                       (plan_payload.get("remote") or {}).get("requirement", "UNKNOWN"),
                       plan_payload.get("authorization") or {},
                       required_checks=plan_payload.get("required_checks") or None,
                       identity_ok=identity_ok,
                       defect_ledger_path=plan_payload.get("defect_ledger"))


def cmd_status(args):
    out_dir = Path(args.evidence).resolve()
    plan_payload = json.loads((out_dir / "plan.json").read_text(encoding="utf-8"))
    evidence = load_evidence(out_dir)
    axes = _axes_for(plan_payload, evidence)
    write_json_atomic(out_dir / "status.json", axes)
    write_json_atomic(out_dir / "run-manifest.json", build_run_manifest(plan_payload, evidence, axes))
    print(json.dumps(axes, ensure_ascii=False, indent=2))
    return 0


def cmd_report(args):
    out_dir = Path(args.evidence).resolve()
    plan_payload = json.loads((out_dir / "plan.json").read_text(encoding="utf-8"))
    evidence = load_evidence(out_dir)
    axes = _axes_for(plan_payload, evidence)
    write_json_atomic(out_dir / "status.json", axes)
    write_json_atomic(out_dir / "run-manifest.json", build_run_manifest(plan_payload, evidence, axes))
    lines = ["# AQE goal 交付草案（goal_gate report；数值来自本证据目录，未验证项如实留空）", "",
             f"- 候选：commit={plan_payload.get('candidate', {}).get('commit')} tree={plan_payload.get('candidate', {}).get('tree')}",
             f"- 目标基线：{plan_payload.get('target_ref')} · 基线来源：{plan_payload.get('base_source')}",
             f"- 风险：{plan_payload.get('risk_level')} · 决策：{plan_payload.get('decision')} · 期望：{plan_payload.get('expected_verdict')}",
             f"- 状态轴：local={axes['local']} merge={axes['merge']} remote={axes['remote']} "
             f"deploy={axes['deploy']} release={axes['release']}",
             f"- 远端政策：{json.dumps(plan_payload.get('remote'), ensure_ascii=False)}",
             f"- 授权：{json.dumps(plan_payload.get('authorization'), ensure_ascii=False)}", "",
             "| AC/check | verdict | 证据 | 报告 SHA-256 | 耗时 |", "|---|---|---|---|---|"]
    for item in evidence:
        lines.append(f"| {item.get('check_id')} | {item.get('verdict')} | {item.get('report')} | "
                     f"{item.get('report_sha256')} | {item.get('duration_ms')}ms |")
    missing = [cid for cid in plan_payload.get("required_checks") or []
               if cid not in {item.get("check_id") for item in evidence}]
    if missing:
        lines += ["", f"## 必需但尚无证据的检查：{', '.join(missing)}"]
    if axes.get("blockers"):
        lines += ["", "## 阻塞项"] + [f"- {json.dumps(blocker, ensure_ascii=False)}" for blocker in axes["blockers"]]
    path = out_dir / "delivery-draft.md"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"[报告] {path}")
    return 0


def cmd_remote(args):
    req, detail = resolve_remote(repo_url_of(Path(args.repo).resolve()), args.branch or "main")
    print(json.dumps({"requirement": req, "detail": detail, "enforcement": REMOTE_AUDIT_ENFORCEMENT},
                     ensure_ascii=False, indent=2))
    return 0


def _save_axes_and_print(out_dir, evidence, plan_payload, _contract=None, identity_ok=True,
                         gate_report=None):
    axes = _axes_for(plan_payload, evidence, identity_ok=identity_ok)
    write_json_atomic(out_dir / "status.json", axes)
    write_json_atomic(out_dir / "run-manifest.json",
                      build_run_manifest(plan_payload, evidence, axes, gate_report=gate_report))
    print(f"[状态] local={axes['local']} merge={axes['merge']} remote={axes['remote']} "
          f"deploy={axes['deploy']} release={axes['release']}")


def main(argv=None):
    ap = argparse.ArgumentParser(description="AQE thin goal orchestrator over check_all (no new test semantics)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p_plan = sub.add_parser("plan", help="只读产出执行计划")
    p_plan.add_argument("--contract", required=True)
    p_plan.add_argument("--base", default=None)
    p_plan.add_argument("--branch", default="main")
    p_plan.add_argument("--repo", default=str(ROOT))
    p_plan.add_argument("--out", required=True)
    p_plan.set_defaults(func=cmd_plan)
    p_ver = sub.add_parser("verify", help="按计划执行收口验证并落证据")
    p_ver.add_argument("--evidence", required=True)
    p_ver.add_argument("--repo", default=str(ROOT))
    p_ver.add_argument("--force", action="store_true", help="忽略既有有效证据强制重跑")
    p_ver.set_defaults(func=cmd_verify)
    p_st = sub.add_parser("status", help="输出五轴状态")
    p_st.add_argument("--evidence", required=True)
    p_st.set_defaults(func=cmd_status)
    p_rep = sub.add_parser("report", help="产出交付报告草案")
    p_rep.add_argument("--evidence", required=True)
    p_rep.set_defaults(func=cmd_report)
    p_rem = sub.add_parser("remote", help="只读解析远端必需检查（绝不 dispatch）")
    p_rem.add_argument("--repo", default=str(ROOT))
    p_rem.add_argument("--branch", default="main")
    p_rem.set_defaults(func=cmd_remote)
    args = ap.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
