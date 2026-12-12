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
  python3 -B scripts/fast_gate_replay.py --base HEAD --commits 8 --mutations 4 --l1 30 \
      --worktree /tmp/aqe-replay-wt --out /path/to/evidence-dir
  # 回放当前未提交的脏树（不要求先提交）：--source-tree <当前工作树路径>

纪律：
- 只动 --worktree 指定的回放工作树（不存在则创建，detached HEAD）；绝不碰当前工作树与用户运行目录。
- 全程不触发远端 CI、不推送、不部署；完整检查走既有机器锁（与其它会话天然串行）。
- 证据文件写到 --out（应在仓库外）；回放工作树收尾时回到干净基线。
"""
import argparse
import hashlib
import json
import os
import shutil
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
# 合成 L1 候选池（FAST-04 扩池）：规则已映射、闭包可证明的低风险面。每项
# (文件, 良性改动, 对抗改动)；改动是 ("append", 模板)（追加进文件尾）或
# ("replace", 旧串, 新串)（就地替换，旧串必须真实存在于文件里，否则该候选被跳过并如实打印），
# None 表示该文件做不了这一类（extra-packs.json 逐字锁：任何字节变化都会红，良性跳过；
# sync_token_pricing.py 没有直接消费它的测试，对抗跳过——硬凑的「不咬合变异」只会虚增 invalid）。
# 良性候选应全绿（scoped 也绿）；对抗候选必须被 scoped 选集内的测试干净击杀（定位到文件、
# can_localize=True、0 假放行）——这正是快车道闭包健全性的直接证据。
# Python 测试的对抗注入是规范的 unittest 用例（不是顶层 assert False：那会炸掉整个模块导入，
# 失败归因不到文件）；Node 测试追加一个必红的 test()（两样 test/assert 在这些文件头部都已导入）。
_L1_BENIGN_PY = "# aqe replay benign touch {tag}\n"
_L1_BENIGN_NODE = "// aqe replay benign touch {tag}\n"
_L1_ADVERSARIAL_PY = ("\n\nclass _AqeReplayAdversarial(unittest.TestCase):\n"
                      "    def test_injected_failure(self):\n"
                      "        self.fail('aqe adversarial mutation {tag}')\n")
_L1_ADVERSARIAL_NODE = ("\ntest('aqe adversarial mutation {tag}', () => {{ assert.fail('aqe adversarial'); }});\n")
L1_POOL = (
    ("tests/test_model_load.py", ("append", _L1_BENIGN_PY), ("append", _L1_ADVERSARIAL_PY)),
    ("tests/test_check_deps.py", ("append", _L1_BENIGN_PY), ("append", _L1_ADVERSARIAL_PY)),
    ("tests/test_deploy_hot.py", ("append", _L1_BENIGN_PY), ("append", _L1_ADVERSARIAL_PY)),
    ("tests/test_impact_rules_contract.py", ("append", _L1_BENIGN_PY), ("append", _L1_ADVERSARIAL_PY)),
    ("tests/test_aqe_defect_ledger.py", ("append", _L1_BENIGN_PY), ("append", _L1_ADVERSARIAL_PY)),
    ("tests/test_fast_gate_replay.py", ("append", _L1_BENIGN_PY), ("append", _L1_ADVERSARIAL_PY)),
    ("tests/test_goal_gate.py", ("append", _L1_BENIGN_PY), ("append", _L1_ADVERSARIAL_PY)),
    ("tests/test_fast_gate.py", ("append", _L1_BENIGN_PY), ("append", _L1_ADVERSARIAL_PY)),
    ("tests/aqe-blackbox-seq.test.cjs", ("append", _L1_BENIGN_NODE), ("append", _L1_ADVERSARIAL_NODE)),
    ("tests/aqe-design-accept.test.cjs", ("append", _L1_BENIGN_NODE), ("append", _L1_ADVERSARIAL_NODE)),
    ("tests/ui-visual-diff.test.cjs", ("append", _L1_BENIGN_NODE), ("append", _L1_ADVERSARIAL_NODE)),
    ("tests/js-scan.test.cjs", ("append", _L1_BENIGN_NODE), ("append", _L1_ADVERSARIAL_NODE)),
    ("scripts/deploy_hot.py", ("append", _L1_BENIGN_PY),
     ("replace", 'COLD_FILES = ("inject-main.cjs", "main-supervisor.cjs"',
      'COLD_FILES = ("inject-main.cjs!", "main-supervisor.cjs"')),
    ("scripts/model_load.py", ("append", _L1_BENIGN_PY),
     ("replace", "CONCURRENT_MIN_REQUESTS = 5", "CONCURRENT_MIN_REQUESTS = 6")),
    ("scripts/ui_visual_accept.cjs", ("append", _L1_BENIGN_NODE),
     ("replace", "const NOISE_MAX_DELTA = 3;", "const NOISE_MAX_DELTA = 4;")),
    ("scripts/sync_token_pricing.py", ("append", _L1_BENIGN_PY), None),
    ("docs/rotator-packs/extra-packs.json", None,
     ("replace", '"format": 1,', '"format": 2,')),
)


def apply_l1_mutation(base_dir, rel, op, tag):
    """把一个 L1 池改动落到回放工作树。返回 False 表示锚串缺失/文件缺席（如实跳过，不硬凑）。
    Python 测试文件追加对抗类时插在 `if __name__ == "__main__":` 之前，保持仓库布局哨兵成立。"""
    target = Path(base_dir) / rel
    if not target.exists():
        return False
    text = target.read_text(encoding="utf-8")
    if op is None:
        return False
    if op[0] == "append":
        snippet = op[1].format(tag=tag)
        main_guard = '\nif __name__ == "__main__":'
        if rel.endswith(".py") and "unittest.TestCase" in snippet and main_guard in text:
            idx = text.rfind(main_guard)
            target.write_text(text[:idx] + snippet + text[idx:], encoding="utf-8")
        else:
            target.write_text(text + snippet, encoding="utf-8")
        return True
    old, new = op[1], op[2]
    if old not in text:
        return False
    target.write_text(text.replace(old, new, 1), encoding="utf-8")
    return True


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
    # 与 check_all._fast_gate_shadow_row 同款：退出码非零，或被终止／没有证据（terminated 不是 None，退出码可能是 0）
    failed_steps = sorted({s.get("id") for s in (full_report or {}).get("steps") or []
                           if s.get("id") and (s.get("exit_code") not in (0, None) or s.get("terminated") is not None)})
    stage = (full_report or {}).get("failure_stage")
    # 资格按候选自己（历史版本）的影子判定记：只有「有资格走 scoped」的候选，其 scoped_missed
    # 才构成假放行样本——没资格的候选 gate 本来就跑完整检查，不存在快车道放行这回事
    eligible = complete and fg.get("eligible") is True
    # cohort 归因（FAST-04）：候选落在哪些依赖组、启用时哪些 cohort 真会给它签 scoped。
    # 证据聚合按 cohort 看覆盖：某一组只出现在 cohorts_tested、从不出现在 eligible_cohorts
    # ＝政策没在册，启用前必须先补 cohort 登记
    groups = sorted({*(dev.get("dependency_groups") or []), *(plan.get("dependency_groups") or [])})
    cohort = fg.get("cohort") if (fg.get("scoped_allowed") is True and isinstance(fg.get("cohort"), dict)) else None
    return {"kind": "gate-shadow", "generator": "fast_gate_replay/1",
            "at": time.time(), "head_sha": head_sha, "base_sha": base_sha,
            "base_source": plan.get("base_source"),
            "risk_level": plan.get("risk_level"),
            "verdict": (full_report or {}).get("verdict"),
            "decision": plan.get("decision"),
            "eligible_plan": eligible,
            "cohorts_tested": groups,
            "eligible_cohorts": sorted(cohort.get("dependency_groups") or []) if cohort else [],
            "changed_paths": sorted(item.get("path") for item in plan.get("changed_files") or [] if item.get("path")),
            "scoped_node": scoped_node, "scoped_python": scoped_py, "scoped_quick": scoped_quick,
            "failure_stage": stage,
            "failed_steps": failed_steps,
            "preflight_caught": bool(stage == "preflight" and failed_steps),
            # 这一项按计划里的原始 scoped 预检集比，不做闭包展开；check_all._fast_gate_shadow_row 会展开，且 node-check-* 都是
            # 常跑步骤。所以同一个预检击杀（比如退出码 0 的语法批失败），影子行记已覆盖，回放行记漏网并进 preflight_risk——
            # 回放行偏严，不会假放行；这是原有写法，没有改（第五轮审查指出）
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
    synthetic_candidates, real_candidates = 0, 0
    preflight_risk = []
    flake_hits = []
    cohorts_tested, eligible_cohorts = set(), set()
    for row in enriched:
        if row.get("candidate_kind") == "base":
            continue
        cohorts_tested.update(row.get("cohorts_tested") or ())
        eligible_cohorts.update(row.get("eligible_cohorts") or ())
        cid = row.get("candidate_id")
        kind = row.get("candidate_kind")
        paths_key = tuple(row.get("changed_paths") or ())
        # Q02b MAJOR-6 防刷行：合成候选按 (kind, changed_paths) 去重——禁止同一测试文件反复轮转凑满 30/20/10
        if kind in ("l1", "mutation-l1") and paths_key:
            key = ("synthetic", kind, paths_key)
        else:
            key = cid if cid else (row.get("head_sha"), paths_key)
        if key in seen:
            continue
        seen.add(key)
        if kind in ("l1", "mutation-l1"):
            synthetic_candidates += 1
        else:
            real_candidates += 1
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
            "synthetic_candidates": synthetic_candidates, "real_candidates": real_candidates,
            "invalid_mutations": invalid_mutations, "false_passes": false_passes,
            "cohorts_tested": sorted(cohorts_tested), "eligible_cohorts": sorted(eligible_cohorts),
            "preflight_risk": [{"head_sha": r.get("head_sha"), "failed_steps": r.get("failed_steps")}
                               for r in preflight_risk],
            "flake_attributed": flake_hits,
            "out_of_budget": out_of_budget, "base_locatable": base_locatable}


def mirror_source_tree(wt, source):
    """把 --source-tree 的工作树内容（含未跟踪/脏改动）镜像进回放工作树：复制文件、删除多余文件，
    跳过 `.git`（含目录及 linked worktree 的 `.git` 指针文件！）和 `.worktrees`。
    严禁覆盖回放工作树自身的 `.git`——否则后续 snapshot_commit 会误提交到 source 分支上！"""
    src = Path(source).resolve()
    if not src.is_dir():
        raise SystemExit(f"[回放] --source-tree 不是目录：{src}")
    dst = Path(wt).resolve()
    if src == dst:
        raise SystemExit(f"[回放] --source-tree 不能等于 --worktree：{src}")
    src_files = {}
    for dirpath, dirnames, filenames in os.walk(src):
        dirnames[:] = [d for d in dirnames if d not in (".git", ".worktrees")]
        for name in filenames:
            if name == ".git":
                continue   # linked worktree 的 .git 是文件！绝不能拷进回放工作树覆盖其 gitdir 指针
            path = Path(dirpath) / name
            src_files[path.relative_to(src).as_posix()] = path
    copied = 0
    for rel, path in sorted(src_files.items()):
        if rel == ".git" or rel.startswith(".git/"):
            continue
        target = dst / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, target)
        copied += 1
    for dirpath, dirnames, filenames in os.walk(dst):
        dirnames[:] = [d for d in dirnames if d not in (".git", ".worktrees")]
        for name in filenames:
            if name == ".git":
                continue
            path = Path(dirpath) / name
            rel = path.relative_to(dst).as_posix()
            if rel not in src_files:
                path.unlink()
    return copied


def snapshot_commit(wt, base, label):
    """把回放工作树当前内容做成临时提交（复用 --base 的树当父提交），返回提交 SHA。"""
    git(wt, "add", "-A")
    code, _, err = git(wt, "-c", "user.name=aqe-replay", "-c", "user.email=aqe-replay@example.invalid",
                       "commit", "-m", f"aqe replay snapshot: {label}")
    if code != 0:
        raise SystemExit(f"[回放] --source-tree 临时提交失败：{err.strip()[:300]}")
    sha = rev_parse(wt, "HEAD")
    if not sha:
        raise SystemExit("[回放] --source-tree 临时提交后拿不到 HEAD")
    return sha


def main(argv=None):
    ap = argparse.ArgumentParser(description="Fast Gate shadow replay driver (no enablement, no remote calls)")
    ap.add_argument("--base", default="HEAD", help="候选来源与变异基线（默认 HEAD）")
    ap.add_argument("--source-tree", default=None,
                    help="回放一棵未提交的脏树：把该工作树内容镜像进回放工作树做成临时提交当基线"
                         "（用于回放还没落到任何提交的新规则/新脚本）")
    ap.add_argument("--commits", type=int, default=6, help="回放的真实历史候选数")
    ap.add_argument("--mutations", type=int, default=2, help="注入的对抗变异候选数（源码）")
    ap.add_argument("--l1", type=int, default=0,
                    help="合成低风险候选数（约 2/3 良性 + 1/3 测试内对抗；--l1 30 可独立喂饱启用阈值）")
    ap.add_argument("--flaky", default="", help="已知负载 flaky 文件（逗号分隔；须有第三树隔离复跑归因证据）")
    ap.add_argument("--worktree", required=True, help="回放工作树（只动这一个）")
    ap.add_argument("--out", required=True, help="证据输出目录（应在仓库外）")
    ap.add_argument("--max-full-minutes", type=float, default=75.0,
                    help="完整检查总时间预算（分钟）；到预算即收尾并如实报告")
    args = ap.parse_args(argv)
    out_dir = Path(args.out).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    wt = ensure_worktree(args.worktree, args.base)
    effective_base = args.base
    if args.source_tree:
        checkout(wt, args.base)
        copied = mirror_source_tree(wt, args.source_tree)
        effective_base = snapshot_commit(wt, args.base, f"source-tree {Path(args.source_tree).name}")
        print(f"[基线] --source-tree 镜像 {copied} 个文件 → 临时提交 {effective_base[:10]}（收尾时丢弃）")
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
    checkout(wt, effective_base)
    base_failed, base_locatable = set(), True
    if afford_full():
        base_sha_full = (rev_parse(wt, "HEAD") or effective_base)
        report, wall, kept = gate_full(wt, out_dir)
        base_failed, base_locatable = failed_files(report)
        collect("base", str(effective_base)[:10], base_sha_full, "(root)", None, report, 0.0, wall, kept)
        print(f"[基线] 既有失败 {len(base_failed)} 个文件（locatable={base_locatable}）")
    else:
        print("[基线] 时间预算不足：跳过基线参照，归因不可靠——本轮不产出证明性证据")

    # 1) 真实历史候选
    for sha, parent in history_candidates(wt, effective_base, args.commits):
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
        checkout(wt, effective_base)
        target = Path(wt) / rel
        if not target.exists():
            print(f"[mutation] 跳过（文件不存在）：{rel}")
            continue
        text = target.read_text(encoding="utf-8")
        if old not in text:
            print(f"[mutation] 跳过（锚串不存在）：{rel}")
            continue
        target.write_text(text.replace(old, new, 1), encoding="utf-8")
        plan_payload, plan_wall, err = gate_plan(wt, effective_base, out_dir)
        if plan_payload is None:
            print(f"[mutation {rel}] 计划失败：{err}")
            continue
        report, full_wall, kept = gate_full(wt, out_dir)
        collect("mutation", f"{rel}: {note}", rev_parse(wt, "HEAD") or "(dirty)", effective_base,
                plan_payload, report, plan_wall, full_wall, kept)
        applied += 1

    # 3) 合成低风险候选（spec 06：历史不够时用新隔离候选，报告代表性不足）。
    #    真实历史几乎全是 L3（规则表只有单测试/纯文档两档低风险）——合格 cohort 的健全性要靠
    #    这一类补足：良性=追加注释或无行为常数（full 应全绿，scoped 也绿）；对抗=规范注入的必红
    #    用例或被专属测试钉死的常数（full 抓到、失败文件必在 scoped 选集内——闭包健全性直接证据）。
    #    节奏 2 良性 : 1 对抗（--l1 30 → 20 良性 + 10 对抗，恰好喂饱启用阈值）；某文件做不了
    #    当前那一类时落到另一类（不硬凑：凑出来的不咬合变异只会虚增 invalid_mutations）。
    l1_done = 0
    idx = 0
    while l1_done < args.l1 and afford_full():
        rel, benign, adversarial = L1_POOL[idx % len(L1_POOL)]
        idx += 1
        want_adversarial = l1_done % 3 == 2   # 每 3 个里第 3 个是对抗
        kind = "mutation-l1" if want_adversarial else "l1"
        op = adversarial if want_adversarial else benign
        if op is None:   # 该文件做不了这一类：落到另一类，kind 如实跟随
            kind = "l1" if want_adversarial else "mutation-l1"
            op = benign if want_adversarial else adversarial
        checkout(wt, effective_base)
        if not apply_l1_mutation(wt, rel, op, tag=idx):
            print(f"[{kind}] 跳过（{'锚串不存在' if op and op[0] == 'replace' else '文件不存在或无此类改动'}）：{rel}")
            continue
        plan_payload, plan_wall, err = gate_plan(wt, effective_base, out_dir)
        if plan_payload is None:
            print(f"[{kind} {rel}] 计划失败：{err}")
            continue
        report, full_wall, kept = gate_full(wt, out_dir)
        collect(kind, f"{rel}#{idx}", rev_parse(wt, "HEAD") or "(dirty)", effective_base,
                plan_payload, report, plan_wall, full_wall, kept)
        l1_done += 1

    checkout(wt, args.base)   # 收尾：回到干净基线（--source-tree 的临时提交就此丢弃）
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
