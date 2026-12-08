#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""goal_gate.py — AQE 2.0 薄编排层：plan / verify / status / report / remote。

定位（specs 02）：消费 scripts/check_all.py 的结构化报告，不重复实现任何测试语义、
不新建第二个测试执行器、不改权限、不伪造证据。代码测试的唯一语义权威仍是 check_all.py；
本层只做四件事：
- plan：只读产出可解释的执行计划（风险、选集、远端需求、授权边界、证据键）。
- verify：按计划调用 check_all（--gate 收口），把报告转换成 evidence 记录（evidence.schema.json
  的形状）；候选身份没变且证据有效时复用（EXEC-08：不重复执行有效验证），变了才重跑（DEL-01）。
- status：五条状态轴分列（local/merge/remote/deploy/release，specs 04），不把本地通过冒充合并完成。
- remote：只读解析分支保护/必需检查；UNKNOWN 如实报；绝不 dispatch、绝不 watch（EXEC-01）。
- report：按 DELIVERY_REPORT 模板产出带真实数值的交付报告草案。

零新增依赖、零常驻服务；对 check_all 的调用一律走子进程（隔离与授权边界）。
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

check_all = load_module("goal_gate_check_all", ROOT / "scripts" / "check_all.py")

EVIDENCE_SCHEMA = "raxbox.aqe.evidence/1"
PLAN_SCHEMA = "raxbox.aqe.goal-plan/1"
STATUS_SCHEMA = "raxbox.aqe.status/1"
PASS_VERDICTS = ("FULL_PASS", "GATE_PASS", "SCOPED_GATE_PASS", "DEV_PASS")
HEAVY_LOCK_TIMEOUT_S = 60.0   # specs 04 提案值：重型候选收口等锁上限（经 --lock-timeout 传入）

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


# ---- 证据键（evidence.schema.json 的 input_key）----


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


def input_key(repo, plan_report, contract_sha, node_version):
    """evidence input_key：源码闭包/测试/夹具/合同/环境/构建闭包/工具与政策（specs 03 的依赖键）。"""
    plan = plan_report.get("plan") or {}
    changed = {item["path"]: ",".join(item.get("statuses") or []) for item in plan.get("changed_files") or []}
    tests = sorted((plan.get("dev") or {}).get("selected_node_files") or []) + \
        sorted((plan.get("dev") or {}).get("selected_python_files") or [])
    fixtures = git_list(repo, "tests/fixtures")
    builds = [p for p in git_list(repo, "plugins") if p.endswith("plugin.json")]
    builds += [p for p in git_list(repo, "scripts") if p.startswith(("build_", "sync_plugin.py", "sync_workbuddy_plugin.py"))]
    return {
        "source_closure_hash": digest_of({"changed": changed, "head": plan.get("head_sha"), "base": plan.get("base_sha")}),
        "test_hash": digest_of(blob_hashes(repo, tests)),
        "fixture_hash": digest_of(blob_hashes(repo, fixtures)),
        "contract_hash": contract_sha,
        "environment_hash": check_all._environment_digest(node_version),
        "build_closure_hash": digest_of(blob_hashes(repo, builds)),
        "tool_policy_hash": digest_of(blob_hashes(repo, ["scripts/check_all.py", "scripts/check_impact.py",
                                                         "scripts/check_impact_rules.json"])),
    }


def git_list(repo, subdir):
    code, out, _ = git(repo, "ls-files", subdir)
    return out.split() if code == 0 else []


def candidate_identity(repo, target_ref):
    code, tree, _ = git(repo, "rev-parse", "HEAD^{tree}")
    code2, dirty, _ = git(repo, "status", "--porcelain")
    dirty_paths = sorted(line[3:].strip('"') for line in dirty.splitlines() if line.strip())
    return {"commit": rev_parse(repo, "HEAD"), "tree": tree.strip() if code == 0 else None,
            "target": target_ref, "dirty_paths": dirty_paths,
            "content_hash": sha256_bytes(json.dumps(
                {"tree": tree.strip() if code == 0 else None, "dirty": dirty_paths},
                sort_keys=True).encode("utf-8"))}


def rev_parse(repo, ref):
    code, out, _ = git(repo, "rev-parse", ref)
    return out.strip() if code == 0 else None


# ---- 远端政策（只读；EXEC-01：默认拒绝）----


def resolve_remote(repo_url, branch, gh="gh"):
    """只读解析必需检查。返回 (requirement, detail)。UNKNOWN 严格保守：读不到≠没有要求。
    绝不调用任何 dispatch/rerun/watch——本函数只有 GET 形状的只读查询。"""
    if not repo_url:
        return "UNKNOWN", {"reason": "no_repo_url"}
    parts = repo_url.rstrip("/").split("/")
    if len(parts) < 2:
        return "UNKNOWN", {"reason": "slug_unparsable"}
    slug = "/".join(parts[-2:])
    if slug.endswith(".git"):
        slug = slug[:-4]
    code, out, err = run([gh, "api", f"repos/{slug}/branches/{branch}/protection"], cwd=ROOT, timeout=15)
    if code != 0:
        return "UNKNOWN", {"reason": f"protection_read_failed: {err.strip()[:120]}"}
    try:
        protection = json.loads(out)
    except ValueError:
        return "UNKNOWN", {"reason": "protection_unparsable"}
    required = protection.get("required_status_checks")
    if required is None:
        return "NOT_REQUIRED", {"evidence": "required_status_checks=null", "slug": slug, "branch": branch}
    contexts = required.get("contexts") or []
    return "REQUIRED", {"contexts": contexts, "strict": required.get("strict"), "slug": slug, "branch": branch}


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


def status_axes(evidence, remote_requirement, authorization):
    """五轴状态（specs 04）。merge 轴保守：政策未知/必需未过/未授权都不给 READY_TO_MERGE。"""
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
    merge = "NOT_REQUESTED"
    if authorization.get("merge") is True:
        if local != "LOCAL_VERIFIED":
            merge = "BLOCKED_LOCAL"
        elif remote_requirement == "UNKNOWN":
            merge = "BLOCKED_POLICY"
        elif remote_requirement == "REQUIRED":
            merge = "PENDING_CI"
        elif remote_requirement == "NOT_REQUIRED":
            merge = "READY_TO_MERGE"
        else:
            merge = "BLOCKED_POLICY"
    return {"schema": STATUS_SCHEMA, "generated_at": time.time(),
            "local": local,
            "merge": merge,
            "remote": remote_requirement if remote_requirement in ("NOT_REQUIRED", "UNKNOWN") else "NOT_RUN",
            "deploy": "NOT_REQUESTED" if not authorization.get("live_user_runtime_write") else "NOT_RUN",
            "release": "NOT_REQUESTED" if not authorization.get("release") else "NOT_RUN"}


# ---- 子命令 ----


def load_contract(path):
    contract = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(contract, dict) or not isinstance(contract.get("authorization"), dict):
        raise SystemExit("[合同] 缺 authorization 段：拒绝继续（授权边界必须显式）")
    return contract


def cmd_plan(args):
    repo = Path(args.repo).resolve()
    contract = load_contract(args.contract)
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    target_ref = args.base or "refs/remotes/fork/main"
    plan_report_path = out_dir / "plan-report.json"
    code, _, err = run([sys.executable, "-B", str(ROOT / "scripts" / "check_all.py"),
                        "--plan", "--phase", "gate", "--base", target_ref,
                        "--report-json", str(plan_report_path)], cwd=repo, timeout=120)
    if code != 0:
        raise SystemExit(f"[计划] check_all --plan 失败（exit {code}）：{err.strip()[:300]}")
    plan_report = json.loads(plan_report_path.read_text(encoding="utf-8"))
    plan = plan_report.get("plan") or {}
    fast = plan_report.get("fast_gate") or {}
    remote_req, remote_detail = resolve_remote(repo_url_of(repo), args.branch or "main")
    _, node_version = check_all._probe_node("node")
    identity = candidate_identity(repo, target_ref)
    payload = {"schema": PLAN_SCHEMA, "created_at": time.time(),
               "repo": str(repo), "target_ref": target_ref, "branch": args.branch or "main",
               "candidate": identity,
               "decision": plan.get("decision"), "risk_level": plan.get("risk_level"),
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
               "contract_sha256": sha256_file(args.contract),
               "plan_report_sha256": sha256_file(plan_report_path),
               "input_key": input_key(repo, plan_report, sha256_file(args.contract), node_version)}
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


def cmd_verify(args):
    repo = Path(args.repo).resolve()
    out_dir = Path(args.evidence).resolve()
    plan_path = out_dir / "plan.json"
    if not plan_path.exists():
        raise SystemExit("[验证] 缺 plan.json：先跑 goal_gate.py plan")
    plan_payload = json.loads(plan_path.read_text(encoding="utf-8"))
    contract = load_contract_from(plan_payload)
    identity_now = candidate_identity(repo, plan_payload["target_ref"])
    evidence = load_evidence(out_dir)
    prior = next((item for item in evidence
                  if item.get("check_id") == "code-gate" and item.get("candidate", {}).get("content_hash")
                  == plan_payload.get("candidate", {}).get("content_hash")), None)
    # 复用键必须对到「现在的树+未提交内容」：content_hash=tree+dirty 摘要——只比 tree 会漏掉
    # 同 HEAD 下改未提交源码的情形（对抗审查 2026-12-08 R1：那会绕过 check_all 的指纹/快照链整体防护）
    if prior is not None and prior.get("verdict") in ("PASS", "REUSED_VALID") and not args.force \
            and prior.get("candidate", {}).get("content_hash") == identity_now.get("content_hash"):
        print(f"[验证] 候选身份未变且已有有效证据（{prior['observed_at']}）：复用，不重复执行（EXEC-08）")
        if prior["verdict"] == "PASS":
            prior["verdict"] = "REUSED_VALID"
            prior["reused_from"] = prior.get("report_sha256")   # evidence.schema：REUSED_VALID 必须带来源
            write_json_atomic(out_dir / "evidence.json", evidence)
        _save_axes_and_print(out_dir, evidence, plan_payload, contract)
        return 0
    # 收口验证：--gate 是唯一收口入口；scoped 与否由 check_all 的启用门判定，本层不越权
    report_path = out_dir / "gate-report.json"
    began = time.monotonic()
    code, _, err = run([sys.executable, "-B", str(ROOT / "scripts" / "check_all.py"),
                        "--gate", "--base", plan_payload["target_ref"],
                        "--lock-timeout", str(plan_payload.get("lock_timeout_s") or HEAVY_LOCK_TIMEOUT_S),
                        "--report-json", str(report_path)], cwd=repo, timeout=1800)
    duration_ms = round((time.monotonic() - began) * 1000)
    if not report_path.exists():
        raise SystemExit(f"[验证] gate 没有产出报告（exit {code}）：{err.strip()[:300]}")
    report = json.loads(report_path.read_text(encoding="utf-8"))
    verdict = evidence_verdict(report)
    record = {"schema": EVIDENCE_SCHEMA, "check_id": "code-gate",
              "candidate": identity_now,
              "input_key": plan_payload.get("input_key"),
              "kind": "code",
              "verdict": verdict,
              "authority": f"check_all run_id={report.get('run_id')} exit={code} verdict={report.get('verdict')}",
              "observed_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
              "report": str(report_path),
              "report_sha256": sha256_file(report_path),
              "duration_ms": duration_ms,
              "scope_note": (report.get("gate") or {}).get("via"),
              "notes": f"risk={report.get('risk_level')} selected={report.get('selected')} "
                       f"merge_evidence={report.get('merge_evidence')}"}
    evidence = [item for item in evidence if item.get("check_id") != "code-gate"] + [record]
    write_json_atomic(out_dir / "evidence.json", evidence)
    print(f"[验证] code-gate → {verdict}（check_all verdict={report.get('verdict')}，耗时 {duration_ms / 1000:.0f}s）")
    _save_axes_and_print(out_dir, evidence, plan_payload, contract)
    return 0 if verdict in ("PASS", "REUSED_VALID") else 1


def load_contract_from(plan_payload):
    """verify 只信任 plan.json 里冻结的授权段（合同哈希已入证据键）。"""
    auth = plan_payload.get("authorization")
    if not isinstance(auth, dict):
        raise SystemExit("[验证] plan.json 缺 authorization：拒绝继续")
    return {"authorization": auth}


def cmd_status(args):
    out_dir = Path(args.evidence).resolve()
    plan_payload = json.loads((out_dir / "plan.json").read_text(encoding="utf-8"))
    axes = status_axes(load_evidence(out_dir),
                       (plan_payload.get("remote") or {}).get("requirement", "UNKNOWN"),
                       plan_payload.get("authorization") or {})
    write_json_atomic(out_dir / "status.json", axes)
    print(json.dumps(axes, ensure_ascii=False, indent=2))
    return 0


def cmd_report(args):
    out_dir = Path(args.evidence).resolve()
    plan_payload = json.loads((out_dir / "plan.json").read_text(encoding="utf-8"))
    evidence = load_evidence(out_dir)
    axes_path = out_dir / "status.json"
    axes = json.loads(axes_path.read_text(encoding="utf-8")) if axes_path.exists() else \
        status_axes(evidence, (plan_payload.get("remote") or {}).get("requirement", "UNKNOWN"),
                    plan_payload.get("authorization") or {})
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
    path = out_dir / "delivery-draft.md"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"[报告] {path}")
    return 0


def cmd_remote(args):
    req, detail = resolve_remote(repo_url_of(Path(args.repo).resolve()), args.branch or "main")
    print(json.dumps({"requirement": req, "detail": detail}, ensure_ascii=False, indent=2))
    return 0


def _save_axes_and_print(out_dir, evidence, plan_payload, _contract=None):
    axes = status_axes(evidence, (plan_payload.get("remote") or {}).get("requirement", "UNKNOWN"),
                       plan_payload.get("authorization") or {})
    write_json_atomic(out_dir / "status.json", axes)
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
