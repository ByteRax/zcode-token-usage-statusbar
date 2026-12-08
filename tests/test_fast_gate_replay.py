# -*- coding: utf-8 -*-
"""fast_gate_replay 的纯逻辑单元测试（聚合归因、候选筛选、失败提取）。
不驱动真实的完整检查——那是 P6 试点批次的事（有独立时间预算），这里只钉判定逻辑。"""
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

replay = load_module("fast_gate_replay_under_test", ROOT / "scripts" / "fast_gate_replay.py")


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
