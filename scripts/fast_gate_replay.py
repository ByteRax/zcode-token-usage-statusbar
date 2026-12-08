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


def rev_parse(repo, ref):
    code, out, _ = git(repo, "rev-parse", ref)
    return out.strip() if code == 0 else None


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
    """候选的 scoped 计划（只读、便宜）。跑候选树自己的 check_all（历史版本）——真实回放。
    返回 (payload 或 None, 秒, 错误)。"""
    report_path = Path(out_dir) / f"plan-{int(time.time() * 1000)}.json"
    began = time.monotonic()
    code, _, err = run([sys.executable, "-B", "scripts/check_all.py",
                        "--plan", "--phase", "gate", "--base", base_ref, "--report-json", str(report_path)], cwd=wt)
    wall = time.monotonic() - began
    if code != 0:
        return None, wall, err.strip()[:200]
    payload = json.loads(report_path.read_text(encoding="utf-8"))
    report_path.unlink(missing_ok=True)
    return payload, wall, None


def gate_full(wt, out_dir):
    """完整检查（对照金标准）：候选树自己的 check_all --full --fresh。
    注意 --full 不接受 --base：全量=完整发现集，与选测基线无关（2026-12-08 首轮回放实测：
    带 --base 全部 exit 2 参数错误）。返回 (report 或 None, 秒, 错误)。"""
    argv = [sys.executable, "-B", "scripts/check_all.py", "--full", "--fresh"]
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


def build_shadow_row(plan_payload, full_report, head_sha, base_sha):
    """从候选自身的 plan/full 报告 JSON 构造影子对照行。

    关键设计：候选跑的是它自己那棵树里的 check_all（历史版本）——真实回放不依赖「新版才有的
    影子账本写入」；本工具自己从两份报告算对照并落自己的证据文件，不污染共享影子账本
    （那是生产 gate 运行写的地方，回放行混进去会算进启用证据）。"""
    plan = plan_payload.get("plan") or {}
    dev = plan.get("dev") or {}
    fg = plan_payload.get("fast_gate") or {}
    # scoped 选集：闭包完整时用 dev 子字典（必要定向子集）；否则该候选本来就不具备快车道资格
    complete = dev.get("complete") is True and not dev.get("blockers")
    scoped_node = sorted(dev.get("selected_node_files") or ()) if complete else []
    scoped_py = sorted(dev.get("selected_python_files") or ()) if complete else []
    scoped_quick = sorted(dev.get("required_quick_ids") or ())
    failed, locatable = failed_files(full_report)
    scoped = set(scoped_node) | set(scoped_py)
    # 预检层失败（如构建一致性 sync_plugin）：full 的预检是完整 34 项；scoped 门禁只跑规则点名
    # 的子集——失败步骤在不在 scoped 预检集里，决定这类候选在快车道上会不会被抓到（2026-12-08
    # 回放实测：源码变异全部被 sync_plugin 秒抓——这正是「生成物必须一致」政策要抓的东西）
    failed_steps = sorted({s.get("id") for s in (full_report or {}).get("steps") or []
                           if s.get("exit_code") not in (0, None) and s.get("id")})
    stage = (full_report or {}).get("failure_stage")
    # 资格按候选自己（历史版本）的影子判定记：只有「有资格走 scoped」的候选，其 scoped_missed
    # 才构成假放行样本——没资格的候选 gate 本来就跑完整检查，不存在快车道放行这回事
    eligible = complete and fg.get("eligible") is True
    return {"kind": "gate-shadow", "generator": "fast_gate_replay/1",
            "at": time.time(), "head_sha": head_sha, "base_sha": base_sha,
            "base_source": plan.get("base_source"),
            "risk_level": plan.get("risk_level"),
            "verdict": (full_report or {}).get("verdict"),
            "decision": plan.get("decision"),
            "eligible_plan": eligible,
            "changed_paths": sorted(item.get("path") for item in plan.get("changed_files") or [] if item.get("path")),
            "scoped_node": scoped_node, "scoped_python": scoped_py, "scoped_quick": scoped_quick,
            "failure_stage": stage,
            "failed_steps": failed_steps,
            "preflight_caught": bool(stage == "preflight" and failed_steps),
            "preflight_covered_by_scoped": bool(stage == "preflight"
                                                and failed_steps
                                                and set(failed_steps).issubset(set(scoped_quick))),
            "failed_files": sorted(failed), "scoped_missed": sorted(f for f in failed if f not in scoped),
            "can_localize": locatable,
            "discovered": (full_report or {}).get("discovered"),
            "selected": (full_report or {}).get("selected"),
            "plan_report_sha256": None, "full_report_verdict": (full_report or {}).get("verdict")}


def aggregate(enriched, base_failed, out_of_budget=False, base_locatable=True, flake_files=()):
    """聚合增强行 → proof 统计（对抗审查 2026-12-08 收紧后的口径）。

    - 基线参照行不是候选；full 无报告/失败定位不了（can_localize=False）的行不作数——
      没有可信的完整发现集就没有对照可言，宁可少计不可虚计。
    - 假放行样本只对「有资格走 scoped」的候选成立，且要求失败可定位。
    - flake_files：已做第三树隔离复跑归因的已知负载 flaky 文件（隔离必绿满载必红）——
      回放背靠背满载会触发它们冒充候选回归（2026-12-08 实测 extension-phase1），扣除并留痕。
    - 对抗候选必须「真被 full 抓到」（测试层新增失败或预检层击杀）才计入——
      没咬合的变异是无效变异，单列入 invalid。
    - 候选按 candidate_id（每候选一行一 ID）去重；缺 ID 的旧行退回 (head_sha, changed_paths)。"""
    seen, false_passes, low_risk, adversarial, invalid_mutations = set(), 0, 0, 0, 0
    preflight_risk = []
    flake_hits = []
    for row in enriched:
        if row.get("candidate_kind") == "base":
            continue
        cid = row.get("candidate_id")
        key = cid if cid else (row.get("head_sha"), tuple(row.get("changed_paths") or ()))
        if key in seen:
            continue
        seen.add(key)
        scoped = set(row.get("scoped_node") or []) | set(row.get("scoped_python") or [])
        new_failed = {f for f in row.get("failed_files") or [] if f not in base_failed}
        flaked = {f for f in new_failed if f in flake_files}
        if flaked:
            flake_hits.append({"candidate": row.get("candidate_label") or cid, "files": sorted(flaked)})
            new_failed -= flaked
        locatable = row.get("can_localize") is True
        if row.get("eligible_plan") is True and locatable and any(f not in scoped for f in new_failed):
            false_passes += 1
        if not locatable or row.get("verdict") is None:
            continue   # 没有可信发现集的行：只占去重号，不进任何质量分母
        is_adversarial_kind = row.get("candidate_kind") in ("mutation", "mutation-l1")
        # 「full 真抓到」的两种形态：测试层（新增失败文件）与预检层（构建一致性等，2026-12-08 回放
        # 实测源码变异全部被 sync_plugin 秒抓）。预检层还要求失败步骤 ⊆ scoped 预检集——否则快车道
        # 上这个变异可能漏网（记 preflight_risk，启用前必须把该步骤纳入 cohort 的 required_quick）
        if row.get("preflight_caught") and not row.get("preflight_covered_by_scoped") \
                and row.get("eligible_plan") is True:
            preflight_risk.append(row)
        # 对抗计数的资格（审查员 A 2026-12-08 R2，MAJOR）：只有「有资格走 scoped」的候选被 full 抓到
        # 才构成快车道对抗证据——L3/无资格候选本来就恒走完整检查，把它们计入 ≥10 阈值会系统性虚高；
        # 预检层击杀还必须被 scoped 预检覆盖（preflight_covered_by_scoped），否则就是 scoped 必漏
        if is_adversarial_kind and row.get("eligible_plan") is True and row.get("verdict") == "FAILED" \
                and (new_failed or (row.get("preflight_caught") and row.get("preflight_covered_by_scoped"))):
            adversarial += 1
        elif is_adversarial_kind:
            invalid_mutations += 1   # 没咬合/无资格/预检未覆盖的变异不计对抗，如实单列
        if row.get("risk_level") in ("L0", "L1", "L2") and not is_adversarial_kind:
            low_risk += 1   # 低风险池只收非对抗候选：两池互斥，不能靠堆 --l1 同时喂饱
    return {"candidates": len(seen), "low_risk": low_risk, "adversarial": adversarial,
            "invalid_mutations": invalid_mutations, "false_passes": false_passes,
            "preflight_risk": [{"head_sha": r.get("head_sha"), "failed_steps": r.get("failed_steps")}
                               for r in preflight_risk],
            "flake_attributed": flake_hits,
            "out_of_budget": out_of_budget, "base_locatable": base_locatable}


def main(argv=None):
    ap = argparse.ArgumentParser(description="Fast Gate shadow replay driver (no enablement, no remote calls)")
    ap.add_argument("--base", default="HEAD", help="候选来源与变异基线（默认 HEAD）")
    ap.add_argument("--commits", type=int, default=6, help="回放的真实历史候选数")
    ap.add_argument("--mutations", type=int, default=2, help="注入的对抗变异候选数（源码）")
    ap.add_argument("--l1", type=int, default=0, help="合成低风险候选数（一半良性一半测试内对抗）")
    ap.add_argument("--flaky", default="", help="已知负载 flaky 文件（逗号分隔；须有第三树隔离复跑归因证据）")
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

    seq = [0]

    def collect(kind, label, head_sha, base_sha, plan_payload, full_report, plan_wall, full_wall, kept):
        """从候选自己的两份报告构造影子行并就地增强（candidate_kind/label/candidate_id）。
        full 没跑出报告的候选不入证据行（没有完整发现集就没有对照可言）——如实打印后跳过。"""
        walls["plan"].append(plan_wall)
        walls["full"].append(full_wall)
        if full_report is None:
            print(f"[{kind} {label}] plan={plan_wall:.1f}s full={full_wall:.0f}s ⚠ full 未产出报告——本候选不入证据"
                  + (f"（{kept}）" if kept else ""))
            return
        seq[0] += 1
        row = build_shadow_row(plan_payload or {}, full_report, head_sha, base_sha)
        row["candidate_kind"] = kind
        row["candidate_label"] = label
        row["candidate_id"] = f"{kind}#{seq[0]}"   # 每次回放=一个独立候选：去重按 ID，不按路径（脏候选同路径不同内容）
        enriched.append(row)
        print(f"[{kind} {label}] plan={plan_wall:.1f}s full={full_wall:.0f}s verdict={row['verdict']}"
              + (f" missed={row['scoped_missed']}" if row["scoped_missed"] else "")
              + (f" 失败报告留档 {kept}" if kept else ""))

    # 0) 干净基线的既有失败集（双树归因的参照）：只跑一次
    checkout(wt, args.base)
    base_failed, base_locatable = set(), True
    if afford_full():
        base_sha_full = (rev_parse(wt, "HEAD") or args.base)
        report, wall, kept = gate_full(wt, out_dir)
        base_failed, base_locatable = failed_files(report)
        collect("base", str(args.base)[:10], base_sha_full, "(root)", None, report, 0.0, wall, kept)
        print(f"[基线] 既有失败 {len(base_failed)} 个文件（locatable={base_locatable}）")
    else:
        print("[基线] 时间预算不足：跳过基线参照，归因不可靠——本轮不产出证明性证据")

    # 1) 真实历史候选
    for sha, parent in history_candidates(wt, args.base, args.commits):
        if not afford_full():
            break
        checkout(wt, sha)
        plan_payload, plan_wall, err = gate_plan(wt, parent, out_dir)
        if plan_payload is None:
            print(f"[commit {sha[:10]}] 计划失败：{err}")
            continue
        report, full_wall, kept = gate_full(wt, out_dir)
        collect("commit", sha[:10], sha, parent, plan_payload, report, plan_wall, full_wall, kept)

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
        plan_payload, plan_wall, err = gate_plan(wt, args.base, out_dir)
        if plan_payload is None:
            print(f"[mutation {rel}] 计划失败：{err}")
            continue
        report, full_wall, kept = gate_full(wt, out_dir)
        collect("mutation", f"{rel}: {note}", rev_parse(wt, "HEAD") or "(dirty)", args.base,
                plan_payload, report, plan_wall, full_wall, kept)
        applied += 1

    # 3) 合成低风险候选（spec 06：历史不够时用新隔离候选，报告代表性不足）。
    #    真实历史几乎全是 L3（规则表只有单测试/纯文档两档低风险）——合格 cohort 的健全性要靠
    #    这一类补足：良性=在测试文件追加注释（full 应全绿，scoped 也绿）；对抗=把断言改必红
    #    （full 抓到、且失败文件必在 scoped 选集内——scoped 闭包健全性的直接证据）。
    l1_pool = [
        ("tests/test_model_load.py", "# aqe replay benign touch {i}\n",
         "assert True\nassert False  # aqe replay adversarial mutation {i}\n"),
        ("tests/test_check_deps.py", "# aqe replay benign touch {i}\n",
         "assert True\nassert False  # aqe replay adversarial mutation {i}\n"),
        ("tests/test_deploy_hot.py", "# aqe replay benign touch {i}\n",
         "assert True\nassert False  # aqe replay adversarial mutation {i}\n"),
        ("tests/test_impact_rules_contract.py", "# aqe replay benign touch {i}\n",
         "assert True\nassert False  # aqe replay adversarial mutation {i}\n"),
    ]
    l1_done = 0
    idx = 0
    while l1_done < args.l1 and afford_full():
        rel, benign, adversarial = l1_pool[idx % len(l1_pool)]
        idx += 1
        kind = "l1" if l1_done % 2 == 0 else "mutation-l1"   # 交替：一半良性一半对抗
        checkout(wt, args.base)
        target = Path(wt) / rel
        if not target.exists():
            print(f"[l1] 跳过（文件不存在）：{rel}")
            continue
        text = target.read_text(encoding="utf-8")
        if kind == "l1":
            target.write_text(text + benign.format(i=idx), encoding="utf-8")
        else:
            target.write_text(text + adversarial.format(i=idx), encoding="utf-8")
        plan_payload, plan_wall, err = gate_plan(wt, args.base, out_dir)
        if plan_payload is None:
            print(f"[{kind} {rel}] 计划失败：{err}")
            continue
        report, full_wall, kept = gate_full(wt, out_dir)
        collect(kind, rel, rev_parse(wt, "HEAD") or "(dirty)", args.base,
                plan_payload, report, plan_wall, full_wall, kept)
        l1_done += 1

    checkout(wt, args.base)   # 收尾：回到干净基线
    # 3) 聚合：假放行＝scoped_missed 非空且失败为候选新增（不在基线既有失败集里）
    flake_files = {f.strip() for f in args.flaky.split(",") if f.strip()}
    stats = aggregate(enriched, base_failed, out_of_budget=out_of_budget, base_locatable=base_locatable,
                      flake_files=flake_files)
    proof = {"schema": PROOF_SCHEMA, "generated_at": time.time(),
             "generator": "fast_gate_replay/1", "base_ref": args.base,
             "base_failed_files": sorted(base_failed), **stats,
             "wall": {"plan_s_p50": sorted(walls["plan"])[len(walls["plan"]) // 2] if walls["plan"] else None,
                      "full_s_p50": sorted(walls["full"])[len(walls["full"]) // 2] if walls["full"] else None}}
    ok = (proof["candidates"] >= check_all.FAST_GATE_PROOF_MIN_CANDIDATES
          and proof["low_risk"] >= check_all.FAST_GATE_PROOF_MIN_LOW_RISK
          and proof["adversarial"] >= check_all.FAST_GATE_PROOF_MIN_ADVERSARIAL
          and proof["false_passes"] <= check_all.FAST_GATE_PROOF_MAX_FALSE_PASSES
          and not proof["preflight_risk"]   # 有 scoped 必漏的预检击杀＝启用即漏，直接不达标（审查员 A R2）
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
    print(f"[结论] 候选 {proof['candidates']}（低风险 {proof['low_risk']}、对抗 {proof['adversarial']}"
          f"、无效变异 {proof['invalid_mutations']}）、假放行 {proof['false_passes']} → "
          + ("阈值达标（启用仍需仓库政策文件与明确授权，另行决定）" if ok else "未达启用门槛：保持 shadow / BLOCKED_FAST_GATE"))
    return 0 if enriched else 1


if __name__ == "__main__":
    sys.exit(main())
