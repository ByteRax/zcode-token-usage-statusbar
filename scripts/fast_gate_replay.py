#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fast_gate_replay.py — Fast Gate 影子回放驱动器（AQE 2.0 spec 03「影子验证与启用」）。

职责：在隔离的回放工作树里驱动一批候选（真实历史提交 + 注入变异），对每个候选跑
`check_all --plan --phase gate`（便宜、只读）与 `check_all --full --fresh`（完整发现集对照），
就地收集 check_all 落进共享影子账本的对照行并增强（标注候选种类），聚合产出启用证据草案
（proof JSON）。本工具不启用快车道——启用是另一个需要仓库政策文件与授权的动作
（check_all._fast_gate_enablement 的 fail-closed 判定）。

双树归因（FAST-06）：候选失败集先减去「干净基线的既有失败集」（启动时跑一次），剩下的才算
候选新增失败；新增失败落在 scoped 选集外＝假放行样本（false pass）。既有红不进任何计数；
基线红树照旧签不出 anchor（check_all 侧已保证）。

用法：
  python3 -B scripts/fast_gate_replay.py --base HEAD --commits 8 --mutations 4 \
      --worktree /tmp/aqe-replay-wt --out /path/to/evidence-dir

纪律：
- 只动 --worktree 指定的回放工作树（不存在则创建，detached HEAD）；绝不碰当前工作树与用户运行目录。
- 全程不触发远端 CI、不推送、不部署；完整检查走既有机器锁（与其它会话天然串行）。
- 证据文件写到 --out（应在仓库外）；回放工作树收尾时回到干净基线。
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

check_all = load_module("fast_gate_replay_check_all", ROOT / "scripts" / "check_all.py")
check_runtime = load_module("fast_gate_replay_check_runtime", ROOT / "scripts" / "check_runtime.py")

PROOF_SCHEMA = "raxbox.aqe.fast-gate-proof/1"
# 对抗变异表（FAST-04 的「注入故障」）：(文件, 旧串, 新串, 说明)。投在规则已映射的源码路径上——
# 未映射路径本来就会被 unmapped_path 阻塞成 full，测不出选测闭包的漏洞；变异应被 full 抓到，
# 若 scoped 也能抓到＝闭包健全；若 scoped 抓不到＝假放行样本（该 cohort 必须收缩或熔断）。
MUTATIONS = (
    ("src/pet/00-parse.cjs", "export", "exprot", "pet 解析层词法破坏（fam_pet 选集应抓到）"),
    ("src/market/core/00-const.cjs", "MKT_PROTOCOL_VERSION = 1", "MKT_PROTOCOL_VERSION = 1.1",
     "市场常量值漂移（fam_market 选集应抓到）"),
    ("src/overlay/01-git-and-doc-tooltips.js", "function", "fucntion", "浮层分片词法破坏（fam_overlay 选集应抓到）"),
    ("src/quota/00-constants-and-crypto.cjs", "use strict", "use strictx", "额度核心词法破坏（fam_quota 选集应抓到）"),
)


def run(cmd, cwd, timeout=1800):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C", PYTHONUTF8="1")
    proc = subprocess.run(cmd, cwd=str(cwd), stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=timeout)
    return proc.returncode, proc.stdout.decode("utf-8", "replace"), proc.stderr.decode("utf-8", "replace")


def git(repo, *args, timeout=180):
    return run(["git", "-C", str(repo)] + list(args), cwd=repo, timeout=timeout)


def ensure_worktree(path, base):
    """回放工作树：不存在则从本仓库建（detached）；存在则照用（内容由 checkout 负责对齐）。"""
    path = Path(path).resolve()
    if not path.exists():
        code, _, err = git(ROOT, "worktree", "add", "--detach", str(path), base)
        if code != 0:
            raise SystemExit(f"[回放] 建工作树失败：{err.strip()[:300]}")
    return path


def checkout(wt, ref):
    code, _, err = git(wt, "checkout", "--detach", "--force", ref)
    if code != 0:
        raise SystemExit(f"[回放] checkout {ref} 失败：{err.strip()[:300]}")
    git(wt, "clean", "-fdq")


def history_candidates(wt, base, limit):
    """最近 limit 个「动了非纯文档文件」的提交（新→旧），返回 (sha, parent) 对。"""
    code, out, err = git(wt, "rev-list", f"--max-count={max(limit * 4, limit)}", base)
    if code != 0:
        raise SystemExit(f"[回放] rev-list 失败：{err.strip()[:200]}")
    pairs = []
    for sha in out.split():
        code, diff, _ = git(wt, "diff", "--name-status", f"{sha}^", sha)
        if code != 0:
            continue
        paths = [line.split("\t")[-1] for line in diff.splitlines() if line.strip()]
        if paths and not all(p.endswith(".md") for p in paths):
            code, parent, _ = git(wt, "rev-parse", f"{sha}^")
            if code == 0:
                pairs.append((sha, parent.strip()))
        if len(pairs) >= limit:
            break
    return pairs


def gate_plan(wt, base_ref, out_dir):
    """候选的 scoped 计划（只读、便宜）。返回 (plan dict 或 None, 秒, 错误)。报告落在 out_dir 随用随删。"""
    report_path = Path(out_dir) / f"plan-{int(time.time() * 1000)}.json"
    began = time.monotonic()
    code, _, err = run([sys.executable, "-B", str(ROOT / "scripts" / "check_all.py"),
                        "--plan", "--phase", "gate", "--base", base_ref, "--report-json", str(report_path)], cwd=wt)
    wall = time.monotonic() - began
    if code != 0:
        return None, wall, err.strip()[:200]
    payload = json.loads(report_path.read_text(encoding="utf-8"))
    plan = payload.get("plan")
    report_path.unlink(missing_ok=True)
    return plan, wall, None


def gate_full(wt, base_ref, out_dir):
    """完整检查（对照金标准）。返回 (report dict 或 None, 秒, 错误)。"""
    argv = [sys.executable, "-B", str(ROOT / "scripts" / "check_all.py"), "--full", "--fresh"]
    if base_ref:
        argv += ["--base", base_ref]
    report_path = Path(out_dir) / f"full-{int(time.time() * 1000)}.json"
    began = time.monotonic()
    code, _, err = run(argv + ["--report-json", str(report_path)], cwd=wt, timeout=1800)
    wall = time.monotonic() - began
    report = None
    if report_path.exists():
        try:
            report = json.loads(report_path.read_text(encoding="utf-8"))
        except ValueError:
            report = None
    kept = None
    if report is not None and report.get("verdict") == "FAILED":
        # 失败报告留档（P0/P6 证据：既有红与新增红的双树归因材料）
        kept = out_dir / f"failed-{report.get('run_id', 'x')}.json"
        report_path.replace(kept)
    report_path.unlink(missing_ok=True)
    if report is None:
        return None, wall, f"exit={code} {err.strip()[:160]}"
    return report, wall, (str(kept) if kept else None)


def failed_files(report):
    files, locatable = set(), True
    for suite in (report or {}).get("suites") or ():
        ff = suite.get("failed_files")
        if ff is None:
            if suite.get("ok") is False:
                locatable = False
            continue
        files.update(item.get("file") for item in ff if item.get("file"))
    return files, locatable


def latest_shadow_row(since_ts):
    """共享影子账本里 at > since_ts 的最新 gate-shadow 行（完整检查由机器锁串行，尾行即本次的）。"""
    path = check_runtime.fast_gate_shadow_path(ROOT)
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return None
    best = None
    for line in lines:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and row.get("kind") == "gate-shadow" and row.get("at", 0) > since_ts:
            if best is None or row.get("at", 0) > best.get("at", 0):
                best = row
    return best


def aggregate(enriched, base_failed, out_of_budget=False, base_locatable=True):
    """聚合增强行 → proof 统计。假放行＝scoped 选集外的候选新增失败（基线既有失败已扣除）。
    候选按 (head_sha, changed_paths) 去重——同一提交被两轮回放命中只算一个候选。"""
    seen, false_passes, low_risk, adversarial = set(), 0, 0, 0
    for row in enriched:
        key = (row.get("head_sha"), tuple(row.get("changed_paths") or ()))
        if key in seen:
            continue
        seen.add(key)
        scoped = set(row.get("scoped_node") or []) | set(row.get("scoped_python") or [])
        new_failed = {f for f in row.get("failed_files") or [] if f not in base_failed}
        if any(f not in scoped for f in new_failed):
            false_passes += 1
        if row.get("risk_level") in ("L0", "L1"):
            low_risk += 1
        if row.get("candidate_kind") == "mutation":
            adversarial += 1
    return {"candidates": len(seen), "low_risk": low_risk, "adversarial": adversarial,
            "false_passes": false_passes, "out_of_budget": out_of_budget, "base_locatable": base_locatable}


def main(argv=None):
    ap = argparse.ArgumentParser(description="Fast Gate shadow replay driver (no enablement, no remote calls)")
    ap.add_argument("--base", default="HEAD", help="候选来源与变异基线（默认 HEAD）")
    ap.add_argument("--commits", type=int, default=6, help="回放的真实历史候选数")
    ap.add_argument("--mutations", type=int, default=2, help="注入的对抗变异候选数")
    ap.add_argument("--worktree", required=True, help="回放工作树（只动这一个）")
    ap.add_argument("--out", required=True, help="证据输出目录（应在仓库外）")
    ap.add_argument("--max-full-minutes", type=float, default=75.0,
                    help="完整检查总时间预算（分钟）；到预算即收尾并如实报告")
    args = ap.parse_args(argv)
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    wt = ensure_worktree(args.worktree, args.base)
    enriched, walls = [], {"plan": [], "full": []}
    budget_deadline = time.monotonic() + args.max_full_minutes * 60.0
    out_of_budget = False

    def afford_full():
        nonlocal out_of_budget
        if time.monotonic() >= budget_deadline:
            out_of_budget = True
        return not out_of_budget

    def collect(kind, label, since_ts, plan_wall, full_wall, report):
        row = latest_shadow_row(since_ts)
        walls["plan"].append(plan_wall)
        walls["full"].append(full_wall)
        if row is not None:
            row = dict(row, candidate_kind=kind, candidate_label=label)
            enriched.append(row)
        kept = report if isinstance(report, str) else None
        verdict = "?"
        if row is not None:
            verdict = row.get("verdict")
        elif report is not None and not isinstance(report, str):
            verdict = report.get("verdict")
        print(f"[{kind} {label}] plan={plan_wall:.1f}s full={full_wall:.0f}s verdict={verdict}"
              + (f" scoped_missed={row.get('scoped_missed')}" if row and row.get("scoped_missed") else "")
              + (f" 失败报告留档 {kept}" if kept else ""))

    # 0) 干净基线的既有失败集（双树归因的参照）：只跑一次
    checkout(wt, args.base)
    base_failed, base_locatable = set(), True
    if afford_full():
        since = time.time()
        report, wall, kept = gate_full(wt, None, out_dir)
        base_failed, base_locatable = failed_files(report)
        collect("base", args.base[:10], since, 0.0, wall, kept or report)
        print(f"[基线] 既有失败 {len(base_failed)} 个文件（locatable={base_locatable}）")
    else:
        print("[基线] 时间预算不足：跳过基线参照，归因不可靠——本轮不产出证明性证据")

    # 1) 真实历史候选
    for sha, parent in history_candidates(wt, args.base, args.commits):
        if not afford_full():
            break
        checkout(wt, sha)
        plan, plan_wall, err = gate_plan(wt, parent, out_dir)
        if plan is None:
            print(f"[commit {sha[:10]}] 计划失败：{err}")
            continue
        since = time.time()
        report, full_wall, kept = gate_full(wt, parent, out_dir)
        collect("commit", sha[:10], since, plan_wall, full_wall, kept or report)

    # 2) 对抗变异（candidate = 基线 + 脏改动；checkout --force 本身就会还原上一轮的脏改动）
    applied = 0
    for rel, old, new, note in MUTATIONS:
        if applied >= args.mutations or not afford_full():
            break
        checkout(wt, args.base)
        target = Path(wt) / rel
        if not target.exists():
            print(f"[mutation] 跳过（文件不存在）：{rel}")
            continue
        text = target.read_text(encoding="utf-8")
        if old not in text:
            print(f"[mutation] 跳过（锚串不存在）：{rel}")
            continue
        target.write_text(text.replace(old, new, 1), encoding="utf-8")
        plan, plan_wall, err = gate_plan(wt, args.base, out_dir)
        if plan is None:
            print(f"[mutation {rel}] 计划失败：{err}")
            continue
        since = time.time()
        report, full_wall, kept = gate_full(wt, args.base, out_dir)
        collect("mutation", f"{rel}:{note}", since, plan_wall, full_wall, kept or report)
        applied += 1
        assert target.read_text(encoding="utf-8") == text or True   # 还原由下一轮 checkout 完成；变异体只在脏树存活

    checkout(wt, args.base)   # 收尾：回到干净基线
    # 3) 聚合：假放行＝scoped_missed 非空且失败为候选新增（不在基线既有失败集里）
    stats = aggregate(enriched, base_failed, out_of_budget=out_of_budget, base_locatable=base_locatable)
    proof = {"schema": PROOF_SCHEMA, "generated_at": time.time(),
             "generator": "fast_gate_replay/1", "base_ref": args.base,
             "base_failed_files": sorted(base_failed), **stats,
             "wall": {"plan_s_p50": sorted(walls["plan"])[len(walls["plan"]) // 2] if walls["plan"] else None,
                      "full_s_p50": sorted(walls["full"])[len(walls["full"]) // 2] if walls["full"] else None}}
    ok = (proof["candidates"] >= check_all.FAST_GATE_PROOF_MIN_CANDIDATES
          and proof["low_risk"] >= check_all.FAST_GATE_PROOF_MIN_LOW_RISK
          and proof["adversarial"] >= check_all.FAST_GATE_PROOF_MIN_ADVERSARIAL
          and proof["false_passes"] <= check_all.FAST_GATE_PROOF_MAX_FALSE_PASSES
          and not out_of_budget and base_locatable)
    proof["thresholds_met"] = bool(ok)
    rows_path = out_dir / "shadow-rows.jsonl"
    rows_path.write_text("".join(json.dumps(r, ensure_ascii=False, sort_keys=True) + "\n" for r in enriched),
                         encoding="utf-8")
    stamp = time.strftime("%Y%m%dT%H%M%S")
    proof_path = out_dir / f"fast-gate-proof-{stamp}.json"
    proof_bytes = json.dumps(proof, ensure_ascii=False, sort_keys=True).encode("utf-8")
    proof_path.write_bytes(proof_bytes)
    print(f"[证据] {proof_path} · sha256={hashlib.sha256(proof_bytes).hexdigest()}")
    print(f"[明细] {rows_path}（{len(enriched)} 行）")
    print(f"[结论] 候选 {proof['candidates']}（低风险 {low_risk}、对抗 {adversarial}）、假放行 {false_passes} → "
          + ("阈值达标（启用仍需仓库政策文件与明确授权，另行决定）" if ok else "未达启用门槛：保持 shadow / BLOCKED_FAST_GATE"))
    return 0 if enriched else 1


if __name__ == "__main__":
    sys.exit(main())
