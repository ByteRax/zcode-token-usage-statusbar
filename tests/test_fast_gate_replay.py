# -*- coding: utf-8 -*-
"""fast_gate_replay 的纯逻辑单元测试（聚合归因、候选筛选、失败提取、L1 池注入与 cohort 归因）。
不驱动真实的完整检查——那是 P6 试点批次的事（有独立时间预算），这里只钉判定逻辑。"""
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

replay = load_module("fast_gate_replay_under_test", ROOT / "scripts" / "fast_gate_replay.py")
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def _node_like_exe():
    """语法检查用可执行：PATH 上的 node，其次 Windows 本机 ZCode.exe（配合 ELECTRON_RUN_AS_NODE=1）。"""
    node = shutil.which("node")
    if node:
        return Path(node)
    if sys.platform == "win32":
        for root in (Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "ZCode",
                     Path(r"D:\Program Files\ZCode")):
            exe = root / "ZCode.exe"
            if exe.is_file():
                return exe
    return None


def _row(**over):
    row = {"head_sha": "c" * 40, "changed_paths": ["src/pet/00-pet.cjs"], "risk_level": "L1",
           "candidate_kind": "commit", "scoped_node": ["tests/a.test.cjs"], "scoped_python": [],
           "failed_files": [], "verdict": "GATE_PASS", "eligible_plan": True, "can_localize": True}
    row.update(over)
    return row


class AggregateTests(unittest.TestCase):
    def test_clean_replay_has_zero_false_passes(self):
        rows = [_row(), _row(head_sha="d" * 40, candidate_kind="commit", failed_files=["tests/a.test.cjs"])]
        stats = replay.aggregate(rows, base_failed=set())
        self.assertEqual((stats["candidates"], stats["false_passes"]), (2, 0),
                         "scoped 选集内的失败不算假放行")
        self.assertEqual((stats["low_risk"], stats["adversarial"]), (2, 0), "非对抗候选按风险档计低风险")

    def test_new_failure_outside_scoped_is_a_false_pass_only_for_eligible_candidates(self):
        rows = [_row(failed_files=["tests/UNRELATED.test.cjs"], verdict="FAILED", eligible_plan=True)]
        stats = replay.aggregate(rows, base_failed=set())
        self.assertEqual(stats["false_passes"], 1, "有资格走 scoped 的候选：选集外新增失败＝假放行样本")
        rows2 = [_row(failed_files=["tests/UNRELATED.test.cjs"], verdict="FAILED", eligible_plan=False)]
        stats2 = replay.aggregate(rows2, base_failed=set())
        self.assertEqual(stats2["false_passes"], 0,
                         "没资格的候选 gate 本来就跑全量：scoped 空≠快车道放行，不算假放行样本")

    def test_adversarial_requires_eligibility_a_real_kill_and_pools_are_exclusive(self):
        # 审查员 A R2（MAJOR）：对抗阈值是「快车道对抗」证据——只有有资格走 scoped 的候选被 full
        # 抓到才计数；L3/无资格候选恒走完整检查，计入会系统性虚高
        killed = _row(candidate_kind="mutation-l1", verdict="FAILED",
                      failed_files=["tests/a.test.cjs"], eligible_plan=True)
        stats = replay.aggregate([killed], base_failed=set())
        self.assertEqual((stats["adversarial"], stats["invalid_mutations"], stats["low_risk"]),
                         (1, 0, 0), "合格候选被 full 真抓到＝对抗；两池互斥")
        l3 = replay.aggregate([_row(candidate_kind="mutation", verdict="FAILED", risk_level="L3",
                                    failed_files=["tests/UNRELATED.test.cjs"], eligible_plan=False)], base_failed=set())
        self.assertEqual((l3["adversarial"], l3["invalid_mutations"]), (0, 1),
                         "无资格候选的击杀不计对抗（那是 FAST-02 完整拒绝的证据，另有意义但不进此阈值）")
        clean = replay.aggregate([_row(candidate_kind="mutation", verdict="FULL_PASS", risk_level="L3",
                                       eligible_plan=False)], base_failed=set())
        self.assertEqual((clean["adversarial"], clean["invalid_mutations"]), (0, 1),
                         "没咬合的变异＝无效变异，单列不计对抗")

    def test_uncovered_preflight_kill_becomes_preflight_risk_not_adversarial(self):
        # 审查员 A R2：预检击杀但 scoped 预检集不覆盖＝快车道必漏——进 preflight_risk 并使 proof
        # 不达标；被覆盖的预检击杀才算对抗
        covered = _row(candidate_kind="mutation", verdict="FAILED", risk_level="L1", eligible_plan=True,
                       scoped_quick=["sync_plugin"], failed_steps=["sync_plugin"],
                       preflight_caught=True, preflight_covered_by_scoped=True)
        s1 = replay.aggregate([covered], base_failed=set())
        self.assertEqual((s1["adversarial"], s1["preflight_risk"]), (1, []),
                         "scoped 预检集覆盖的预检击杀＝有效对抗")
        uncovered = _row(candidate_kind="mutation", verdict="FAILED", risk_level="L1", eligible_plan=True,
                         scoped_quick=["agent_docs"], failed_steps=["sync_plugin"],
                         preflight_caught=True, preflight_covered_by_scoped=False)
        s2 = replay.aggregate([uncovered], base_failed=set())
        self.assertEqual((s2["adversarial"], len(s2["preflight_risk"])), (0, 1),
                         "scoped 必漏的预检击杀进 preflight_risk（启用即漏，proof 判不达标）")
        self.assertFalse(replay.check_all is None)

    def test_unlocatable_or_reportless_rows_stay_out_of_quality_pools(self):
        rows = [_row(can_localize=False), _row(head_sha="d" * 40, verdict=None)]
        stats = replay.aggregate(rows, base_failed=set())
        self.assertEqual(stats["candidates"], 2, "去重号照占（候选存在）")
        self.assertEqual((stats["low_risk"], stats["adversarial"]), (0, 0), "没有可信发现集：不进质量分母")

    def test_base_reference_row_is_never_a_candidate(self):
        rows = [_row(candidate_kind="base", failed_files=["tests/known.test.cjs"], eligible_plan=False)]
        stats = replay.aggregate(rows, base_failed=set())
        self.assertEqual(stats["candidates"], 0, "基线参照是零差异树：不进候选分母（不是覆盖证据）")

    def test_preexisting_failures_never_count_as_false_passes(self):
        rows = [_row(failed_files=["tests/known-env-red.test.cjs"], verdict="FAILED", eligible_plan=True)]
        stats = replay.aggregate(rows, base_failed={"tests/known-env-red.test.cjs"})
        self.assertEqual(stats["false_passes"], 0, "基线就红的文件不算候选新增（FAST-06 双树归因）")

    def test_same_candidate_replayed_twice_counts_once(self):
        rows = [_row(), _row()]
        stats = replay.aggregate(rows, base_failed=set())
        self.assertEqual(stats["candidates"], 1, "同提交同改动集只算一个候选")

    def test_budget_and_localization_gates(self):
        stats = replay.aggregate([], base_failed=set(), out_of_budget=True, base_locatable=False)
        self.assertEqual((stats["out_of_budget"], stats["base_locatable"]), (True, False),
                         "预算耗尽/定位不了都要如实带出，由阈值判定兜住")


class L1PoolTests(unittest.TestCase):
    """L1 池的注入器：良性/对抗改动的落盘形状与锚串缺失的诚实跳过。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = Path(self._tmp.name)

    def _write(self, rel, text):
        target = self.dir / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        return target

    def test_python_adversarial_injection_is_a_proper_unittest_case(self):
        # 顶层 assert False 会炸掉模块导入，失败归因不到文件：对抗注入必须是规范的 unittest 用例，
        # 失败由 failed_files 定位到这个文件本身（scoped 选集内 = 闭包健全性证据）
        target = self._write("tests/test_x.py", "import unittest\n")
        self.assertTrue(replay.apply_l1_mutation(self.dir, "tests/test_x.py",
                                                 ("append", replay._L1_ADVERSARIAL_PY), tag=7))
        text = target.read_text(encoding="utf-8")
        self.assertIn("class _AqeReplayAdversarial(unittest.TestCase):", text)
        self.assertIn("self.fail('aqe adversarial mutation 7')", text)
        self.assertNotIn("assert False", text, "绝不能用顶层 assert False（那是导入崩溃，不是测试失败）")

    def test_node_adversarial_injection_uses_the_imported_test_and_assert(self):
        target = self._write("tests/a.test.cjs", "const test = require('node:test');\nconst assert = require('node:assert');\n")
        self.assertTrue(replay.apply_l1_mutation(self.dir, "tests/a.test.cjs",
                                                 ("append", replay._L1_ADVERSARIAL_NODE), tag=1))
        text = target.read_text(encoding="utf-8")
        self.assertIn("test('aqe adversarial mutation 1', () => { assert.fail('aqe adversarial'); });", text)

    def test_replace_mutation_requires_the_anchor_string(self):
        target = self._write("scripts/s.py", "VALUE = 1\n")
        self.assertTrue(replay.apply_l1_mutation(self.dir, "scripts/s.py",
                                                 ("replace", "VALUE = 1", "VALUE = 2"), tag=1))
        self.assertEqual(target.read_text(encoding="utf-8"), "VALUE = 2\n", "替换只动第一处锚串")
        target.write_text("VALUE = 3\n", encoding="utf-8")
        self.assertFalse(replay.apply_l1_mutation(self.dir, "scripts/s.py",
                                                  ("replace", "VALUE = 1", "VALUE = 2"), tag=1),
                         "锚串不存在：如实跳过，不硬凑变异")
        self.assertFalse(replay.apply_l1_mutation(self.dir, "scripts/absent.py",
                                                  ("append", "x"), tag=1), "文件缺席：跳过")

    def test_pool_has_enough_distinct_capable_entries_for_the_thresholds(self):
        # 启用阈值（≥20 低风险 + ≥10 对抗）靠 --l1 30 的 2:1 节奏喂饱：池里的良性/对抗能力都要够覆盖
        benign = [rel for rel, benign, _ in replay.L1_POOL if benign is not None]
        adversarial = [rel for rel, _, adv in replay.L1_POOL if adv is not None]
        self.assertGreaterEqual(len(benign), 16)
        self.assertGreaterEqual(len(adversarial), 12)
        self.assertEqual(len(benign) + len(set(benign)), 2 * len(benign), "良性条目无重复文件")
        self.assertEqual(len(adversarial) + len(set(adversarial)), 2 * len(adversarial), "对抗条目无重复文件")
        # 对抗锚串必须真实存在于仓库目标文件里（锚串漂了=变异静默跳过=证据悄悄变薄）
        root = Path(replay.ROOT)
        for rel, _, adv in replay.L1_POOL:
            if adv is not None and adv[0] == "replace":
                self.assertIn(adv[1], (root / rel).read_text(encoding="utf-8"),
                              f"{rel} 的对抗锚串不存在：修锚串，别让变异静默失效")

    def test_pool_adversarial_mutations_are_killed_by_their_dedicated_tests(self):
        # 真·咬合验证：每个 replace 型对抗改动落到临时仓库里后，专属测试都红（锚串漂移在这里当场爆）
        root = Path(replay.ROOT)
        for rel, _, adv in replay.L1_POOL:
            if adv is None or adv[0] != "replace":
                continue
            self._tmp2 = tempfile.TemporaryDirectory()
            self.addCleanup(self._tmp2.cleanup)
            work = Path(self._tmp2.name)
            text = (root / rel).read_text(encoding="utf-8")
            target = work / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text.replace(adv[1], adv[2], 1), encoding="utf-8")
            # 变异后的文件必须是合法语法（变异要被测试干净杀死，不能是解析崩溃）
            if rel.endswith(".py"):
                compile(target.read_text(encoding="utf-8"), rel, "exec")
            elif rel.endswith(".json"):
                import json as _json
                _json.loads(target.read_text(encoding="utf-8"))
            else:
                import subprocess as sp
                node_exe = _node_like_exe()
                if node_exe is None:
                    self.skipTest(f"需要 Node（或 ZCode.exe 当 node）校验 {rel} 语法")
                # 必须带 ELECTRON_RUN_AS_NODE=1：缺该变量时 Electron 会忽略 --check 静默退出 0，失去语法校验作用
                proc = sp.run([str(node_exe), "--check", str(target)], stdin=sp.DEVNULL,
                              capture_output=True, env=dict(os.environ, ELECTRON_RUN_AS_NODE="1"),
                              creationflags=_NO_WINDOW)
                self.assertEqual(proc.returncode, 0,
                                 f"{rel} 变异后不是合法 JS: {proc.stderr.decode('utf-8', 'replace')}")


class CohortAttributionTests(unittest.TestCase):
    """影子行的 cohort 归因（FAST-04）：候选落在哪些依赖组、启用时哪些 cohort 真会给它签。"""

    def _plan_payload(self, groups=("fam_pet",), scoped=False, cohort_groups=("fam_pet",)):
        plan = {"decision": "CHANGED", "risk_level": "L1", "base_source": "trusted_anchor",
                "changed_files": [], "dependency_groups": list(groups),
                "dev": {"complete": True, "blockers": [], "selected_node_files": ["tests/a.test.cjs"],
                        "selected_python_files": [], "required_quick_ids": [], "dependency_groups": list(groups)}}
        fg = {"eligible": True, "scoped_allowed": scoped}
        if scoped:
            fg["cohort"] = {"dependency_groups": list(cohort_groups), "max_risk": "L2"}
        return {"plan": plan, "fast_gate": fg}

    def test_row_records_cohorts_tested_and_eligible_cohorts(self):
        row = replay.build_shadow_row(self._plan_payload(scoped=True, cohort_groups=("fam_pet",)),
                                      {"verdict": "GATE_PASS", "suites": []}, "c" * 40, "b" * 40)
        self.assertEqual(row["cohorts_tested"], ["fam_pet"])
        self.assertEqual(row["eligible_cohorts"], ["fam_pet"])
        row2 = replay.build_shadow_row(self._plan_payload(groups=("fam_aqe_tools",), scoped=False),
                                       {"verdict": "GATE_PASS", "suites": []}, "d" * 40, "b" * 40)
        self.assertEqual(row2["cohorts_tested"], ["fam_aqe_tools"])
        self.assertEqual(row2["eligible_cohorts"], [], "scoped 没签：没有可归因的 eligible cohort")

    def test_step_that_failed_with_exit_code_zero_counts_as_a_failed_precheck_step(self):
        # 与 check_all._fast_gate_shadow_row 同款：退出码 0 但被终止／没有证据的预检步骤也算失败（合并语法检查
        # 「没有给出逐文件结果」的失败就是这个形状），否则这类击杀不进 failed_steps，也不进 preflight_risk
        report = {"verdict": "FAILED", "failure_stage": "preflight", "suites": [],
                  "steps": [{"id": "sync_plugin", "exit_code": 0, "terminated": None},
                            {"id": "agent_docs", "exit_code": 0, "terminated": ""},
                            {"id": "node-check-overlay.js", "exit_code": 0, "terminated": "合并进程结束时没有给出逐文件的语法检查结果"}]}
        row = replay.build_shadow_row(self._plan_payload(), report, "c" * 40, "b" * 40)
        self.assertEqual(row["failed_steps"], ["agent_docs", "node-check-overlay.js"])
        self.assertTrue(row["preflight_caught"])
        # 这里的 scoped 预检集是空的，回放行按它原样判为未覆盖（不做闭包展开，比影子行严）——只说明回放行的记法，
        # 不等于「快车道上抓不到」：影子行会展开，node-check-* 都是常跑步骤
        self.assertFalse(row["preflight_covered_by_scoped"], "scoped 预检集是空的：回放行按它原样判为未覆盖")
        s = replay.aggregate([dict(row, candidate_kind="mutation", eligible_plan=True)], base_failed=set())
        self.assertEqual((s["adversarial"], len(s["preflight_risk"])), (0, 1), "进 preflight_risk，不算对抗证据")

    def test_aggregate_collects_the_cohort_unions_into_the_proof(self):
        rows = [
            _row(candidate_kind="l1", cohorts_tested=["single_test"], eligible_cohorts=["single_test"]),
            _row(head_sha="d" * 40, candidate_kind="l1", cohorts_tested=["fam_pet"], eligible_cohorts=[]),
            _row(candidate_kind="base", cohorts_tested=["ignored"], eligible_cohorts=["ignored"]),
        ]
        stats = replay.aggregate(rows, base_failed=set())
        self.assertEqual(stats["cohorts_tested"], ["fam_pet", "single_test"], "基线行不计 cohort")
        self.assertEqual(stats["eligible_cohorts"], ["single_test"])

    def test_synthetic_same_file_repeats_are_deduplicated_against_gaming(self):
        # Q02b MAJOR-6：同一测试文件反复跑多遍（不同 candidate_id）不得重复计入候选数或对抗数
        rows = [
            _row(candidate_id="l1#1", candidate_kind="l1", changed_paths=["tests/test_model_load.py"]),
            _row(candidate_id="l1#2", candidate_kind="l1", changed_paths=["tests/test_model_load.py"]),
            _row(candidate_id="mutation-l1#1", candidate_kind="mutation-l1", changed_paths=["tests/test_model_load.py"],
                 verdict="FAILED", failed_files=["tests/test_model_load.py"], scoped_python=["tests/test_model_load.py"]),
            _row(candidate_id="mutation-l1#2", candidate_kind="mutation-l1", changed_paths=["tests/test_model_load.py"],
                 verdict="FAILED", failed_files=["tests/test_model_load.py"], scoped_python=["tests/test_model_load.py"]),
        ]
        stats = replay.aggregate(rows, base_failed=set())
        self.assertEqual(stats["candidates"], 2, "同文件良性/对抗各只计 1 次，防轮转刷数")
        self.assertEqual((stats["low_risk"], stats["adversarial"]), (1, 1))
        self.assertEqual((stats["synthetic_candidates"], stats["real_candidates"]), (2, 0))

    def test_mirror_source_tree_never_overwrites_linked_worktree_dotgit_file(self):
        # 2026-12-08 真实回放事故回归钉：linked worktree 里的 .git 是文件而不是目录！
        # mirror_source_tree 必须跳过 .git 文件，绝不能覆盖回放工作树自己的 .git 指针
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src-wt"
            dst = Path(tmp) / "replay-wt"
            src.mkdir()
            dst.mkdir()
            (src / ".git").write_text("gitdir: /real/repo/.git/worktrees/src-wt\n", encoding="utf-8")
            (src / "a.py").write_text("x = 2\n", encoding="utf-8")
            (dst / ".git").write_text("gitdir: /real/repo/.git/worktrees/replay-wt\n", encoding="utf-8")
            (dst / "stale.py").write_text("old\n", encoding="utf-8")
            copied = replay.mirror_source_tree(dst, src)
            self.assertEqual(copied, 1, "只镜像源码文件，不计数 .git 文件")
            self.assertEqual((dst / ".git").read_text(encoding="utf-8"),
                             "gitdir: /real/repo/.git/worktrees/replay-wt\n",
                             "回放工作树自身的 .git 文件绝不能被源树 .git 覆盖")
            self.assertEqual((dst / "a.py").read_text(encoding="utf-8"), "x = 2\n")
            self.assertFalse((dst / "stale.py").exists(), "多余旧文件被清理")

    def test_apply_l1_mutation_inserts_adversarial_class_before_main_guard(self):
        # Python 对抗注入须插在 if __name__ == "__main__": 之前，避免误触 test_test_file_layout 哨兵
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            tfile = Path(tmp) / "t.py"
            tfile.write_text('import unittest\n\nif __name__ == "__main__":\n    unittest.main()\n', encoding="utf-8")
            ok = replay.apply_l1_mutation(tmp, "t.py", replay.L1_POOL[0][2], tag=7)
            self.assertTrue(ok)
            out = tfile.read_text(encoding="utf-8")
            self.assertLess(out.index("_AqeReplayAdversarial"), out.index('if __name__ == "__main__":'))


class FailedFilesTests(unittest.TestCase):
    def test_unlocalizable_failures_are_honest(self):
        files, locatable = replay.failed_files({"suites": [{"ok": False, "failed_files": None}]})
        self.assertEqual((files, locatable), (set(), False))
        files2, locatable2 = replay.failed_files(
            {"suites": [{"ok": False, "failed_files": [{"file": "a.test.cjs", "failures": 1}]},
                        {"ok": True, "failed_files": []}]})
        self.assertEqual((files2, locatable2), ({"a.test.cjs"}, True))


class HistoryCandidateFilterTests(unittest.TestCase):
    def test_docs_only_commits_are_skipped_and_others_kept(self):
        # 用假 git 输出驱动筛选逻辑：纯 .md 提交跳过，源码提交保留
        calls = {"diff": 0}

        def fake_run(cmd, cwd, timeout=1800):
            sub = cmd[3:4]   # git -C <repo> <subcommand> …
            if sub == ["rev-list"]:
                return 0, "aaaa\nbbbb\n", ""
            if sub == ["diff"]:
                calls["diff"] += 1
                if calls["diff"] == 1:   # aaaa：纯文档
                    return 0, "M\tdocs/x.md\nM\tREADME.md\n", ""
                return 0, "M\tsrc/pet/00-pet.cjs\n", ""   # bbbb：源码
            if sub == ["rev-parse"]:
                return 0, "p1\n" if "aaaa^" in cmd else "p2\n", ""
            raise AssertionError(cmd)

        orig = replay.run
        replay.run = fake_run
        try:
            pairs = replay.history_candidates(Path("/tmp/nowhere"), "HEAD", 5)
        finally:
            replay.run = orig
        self.assertEqual([sha[:4] for sha, _ in pairs], ["bbbb"], "纯文档提交不作回放候选")


if __name__ == "__main__":
    unittest.main()
