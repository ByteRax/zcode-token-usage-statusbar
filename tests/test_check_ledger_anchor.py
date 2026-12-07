# -*- coding: utf-8 -*-
"""可信 anchor 与累计账本的契约测试（S5）。

anchor：真实（非复用）FULL_PASS/GATE_PASS 时写的共享记录（分支+提交+当时未提交路径），--dev/--gate/--plan
在「分支对得上、提交是 HEAD 祖先、覆盖检查通过」三验下拿它当计划基线（_plan 的 trusted_anchor 路径）。
账本：真实执行的完整检查终局逐行追加（通过与否都记），统计进报告。两条都写不进/读不出就静默退回
fork/main 兜底——基础设施故障不得让检查本身失败。
"""
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

check_all = load_module("check_all_ledger_under_test", ROOT / "scripts" / "check_all.py")
check_runtime = load_module("check_runtime_ledger_under_test", ROOT / "scripts" / "check_runtime.py")

GOOD_RECORD = {"schema": 1, "branch": "feat/x", "head_sha": "a" * 40, "dirty_paths": ["a.py"],
               "fingerprint": "fp", "run_id": "r1", "at": 1.0, "kind": "gate"}


class AnchorLedgerPathTests(unittest.TestCase):
    def test_anchor_and_ledger_paths_are_distinct_and_share_the_repo_identity_key(self):
        anchor = check_runtime.anchor_path(ROOT)
        ledger = check_runtime.ledger_path(ROOT)
        results = check_runtime.results_dir_path(ROOT)
        self.assertNotEqual(anchor, ledger)
        self.assertEqual(anchor.parent, ledger.parent, "同一身份键：anchor 与账本跟复用库同目录（多 worktree 共享）")
        self.assertNotEqual(anchor.parent, results, "anchor 是单文件，不复用库的目录")
        self.assertEqual(anchor.suffix, ".json")
        self.assertEqual(ledger.suffix, ".jsonl")


class AnchorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "anchor.json"
        patcher = mock.patch.object(check_all._runtime, "anchor_path", return_value=self.path)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_roundtrip_and_rejection_of_malformed_records(self):
        check_all._store_anchor(GOOD_RECORD)
        self.assertEqual(check_all._anchor_record(), GOOD_RECORD)
        self.path.write_text("{broken", encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "坏 JSON：静默当作没有 anchor")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, schema=99)), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "schema 不认：静默跳过")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, head_sha="zz")), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "sha 形状坏了不作候选")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, dirty_paths="a.py")), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "dirty_paths 不是列表不作候选")

    def test_usable_requires_same_branch_and_ancestor(self):
        check_all._store_anchor(GOOD_RECORD)
        with mock.patch.object(check_all._impact, "_git_run", side_effect=self._git):
            self.assertEqual(check_all._anchor_base(), {"head_sha": GOOD_RECORD["head_sha"], "dirty_paths": ["a.py"]})
        # 分支对不上
        check_all._store_anchor(dict(GOOD_RECORD, branch="feat/other"))
        with mock.patch.object(check_all._impact, "_git_run", side_effect=self._git):
            self.assertIsNone(check_all._anchor_base(), "别的分支的 anchor 不作基线")
        # detached HEAD（rev-parse 回 HEAD）
        check_all._store_anchor(GOOD_RECORD)
        with mock.patch.object(check_all._impact, "_git_run", side_effect=self._git_detached):
            self.assertIsNone(check_all._anchor_base(), "detached HEAD 没有分支身份")
        # 提交不是祖先（被变基掉）
        with mock.patch.object(check_all._impact, "_git_run", side_effect=self._git_not_ancestor):
            self.assertIsNone(check_all._anchor_base(), "不在 HEAD 祖先链上的提交不作基线")
        # git 挂了
        with mock.patch.object(check_all._impact, "_git_run", return_value=(128, "", "err")):
            self.assertIsNone(check_all._anchor_base(), "git 异常按不可用处理")

    def _git(self, root, args):
        if args[:2] == ["rev-parse", "--abbrev-ref"]:
            return 0, "feat/x\n", ""
        if args[:2] == ["merge-base", "--is-ancestor"]:
            return 0, "", ""
        raise AssertionError("意外 git 调用：" + str(args))

    def _git_detached(self, root, args):
        return 0, "HEAD\n", ""

    def _git_not_ancestor(self, root, args):
        if args[:2] == ["rev-parse", "--abbrev-ref"]:
            return 0, "feat/x\n", ""
        return 1, "", ""


class PlanAnchorPreferenceTests(unittest.TestCase):
    def test_plan_prefers_a_covering_anchor_and_falls_back_when_coverage_breaks(self):
        made = []

        def fake_plan(root, base_ref=None, **kw):
            made.append(base_ref)
            return {"changed_files": [{"path": "a.py"}], "merge_base": base_ref, "base_sha": base_ref}

        anchor = {"head_sha": "b" * 40, "dirty_paths": ["a.py"]}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "anchor.json"
            path.write_text(json.dumps(dict(GOOD_RECORD, head_sha=anchor["head_sha"])), encoding="utf-8")
            with mock.patch.object(check_all, "ROOT", Path(tmp)), \
                 mock.patch.object(check_all._runtime, "anchor_path", return_value=path), \
                 mock.patch.object(check_all, "_anchor_base", return_value=anchor), \
                 mock.patch.object(check_all._impact, "plan_impact", side_effect=fake_plan), \
                 mock.patch.object(check_all, "_green_bases", side_effect=AssertionError("anchor 可用时不应再问绿基线")):
                plan = check_all._plan(None, trust_green=False)
                self.assertEqual(plan["base_source"], "trusted_anchor")
                self.assertEqual(made, [anchor["head_sha"]], "基线提交取自 anchor")
                # 覆盖不住（anchor 时代的改动已被丢弃）：顺延兜底
                made.clear()
                with mock.patch.object(check_all, "_green_base_covers_tree", return_value=False):
                    plan2 = check_all._plan(None, trust_green=False)
                self.assertNotIn("base_source", plan2)
                self.assertEqual(made, [anchor["head_sha"], None], "覆盖不住就退回缺省基线（fork/main）")


class LedgerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "ledger.jsonl"
        patcher = mock.patch.object(check_all._runtime, "ledger_path", return_value=self.path)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_stats_over_appended_entries_and_tolerates_corruption(self):
        self.assertEqual(check_all._ledger_stats(), {"total": 0, "passes": 0, "gate_passes": 0, "last_pass_at": None},
                         "没有账本时如实报零")
        now = time.time()
        check_all._ledger_append({"at": now - 30, "kind": "gate", "verdict": "GATE_PASS"})
        check_all._ledger_append({"at": now - 20, "kind": "full", "verdict": "FAILED"})
        check_all._ledger_append({"at": now - 10, "kind": "full", "verdict": "FULL_PASS"})
        self.path.write_text(self.path.read_text(encoding="utf-8") + "not-json\n", encoding="utf-8")
        stats = check_all._ledger_stats()
        self.assertEqual(stats["total"], 3, "坏行跳过不计")
        self.assertEqual(stats["passes"], 2)
        self.assertEqual(stats["gate_passes"], 1)
        self.assertEqual(stats["last_pass_at"], now - 10, "最近一次通过的时间")

    def test_stats_only_counts_the_recent_tail(self):
        for i in range(check_all.LEDGER_STATS_MAX_LINES + 5):
            check_all._ledger_append({"at": float(i), "kind": "full", "verdict": "FULL_PASS"})
        stats = check_all._ledger_stats()
        self.assertEqual(stats["total"], check_all.LEDGER_STATS_MAX_LINES, "统计只看最近的尾部")


class CiInvocationTests(unittest.TestCase):
    def test_ci_runs_the_full_check_fresh_and_dispatches_nothing(self):
        text = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        self.assertIn("run: python -B scripts/check_all.py --full --fresh", text,
                      "CI 显式 --full --fresh：完整检查且不复用（S5 契约）")


if __name__ == "__main__":
    unittest.main()
