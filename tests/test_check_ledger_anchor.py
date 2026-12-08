# -*- coding: utf-8 -*-
"""可信 anchor 与累计账本的契约测试（S5 ＋ AQE 2.0 v2 扩展）。

anchor：真实（非复用）FULL_PASS/GATE_PASS 时写的共享记录（分支+提交+当时未提交路径+环境摘要+发现集规模），
--dev/--gate/--plan 在「分支对得上、提交是 HEAD 祖先、覆盖检查通过」三验外，v2 还要过时限/时钟回退/
环境一致/发现集非零/累计预算五道校验才作计划基线（_plan 的 trusted_anchor 路径）。
账本：真实执行的完整检查终局逐行追加（通过与否都记），v2 行在锁下编序并带候选身份绑定；统计进报告并
如实报告卫生计数（v2/legacy/残行）。两条都写不进/读不出就静默退回 fork/main 兜底——基础设施故障不得让
检查本身失败。
"""
import json
import sys
import tempfile
import threading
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

ENV_DIGEST = "e" * 64
GOOD_RECORD = {"schema": check_all.ANCHOR_SCHEMA, "branch": "feat/x", "head_sha": "a" * 40,
               "dirty_paths": ["a.py"], "fingerprint": "fp", "run_id": "r1", "at": time.time(), "kind": "gate",
               "environment": {"snapshot": {"node": "v0"}, "digest": ENV_DIGEST},
               "discovery": {"node": 100, "python": 50, "skipped_live_suites": []}}


def _patch_env(case):
    """环境摘要钉成固定值：anchor 的环境校验在用例里恒等。"""
    patcher = mock.patch.object(check_all, "_environment_digest", return_value=ENV_DIGEST)
    patcher.start()
    case.addCleanup(patcher.stop)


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
        self.assertNotEqual(check_runtime.ledger_path(ROOT), Path(str(check_runtime.ledger_path(ROOT)) + ".lock"),
                            "账本锁文件与账本本体不同名")


class AnchorTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "anchor.json"
        patcher = mock.patch.object(check_all._runtime, "anchor_path", return_value=self.path)
        patcher.start()
        self.addCleanup(patcher.stop)
        _patch_env(self)

    def test_roundtrip_and_rejection_of_malformed_records(self):
        check_all._store_anchor(GOOD_RECORD)
        self.assertEqual(check_all._anchor_record(), GOOD_RECORD)
        self.path.write_text("{broken", encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "坏 JSON：静默当作没有 anchor")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, schema=99)), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "schema 不认：静默跳过")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, schema=1)), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "v1 旧记录没有环境/发现集绑定：不作基线（重建即可）")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, head_sha="zz")), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "sha 形状坏了不作候选")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, dirty_paths="a.py")), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "dirty_paths 不是列表不作候选")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, environment={"digest": ""})), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "环境摘要缺失不作候选（spec ANCHOR-03）")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, discovery={"node": 0, "python": 50})), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "Node 发现集为零不作候选（spec ANCHOR-01）")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, discovery={"node": 100, "python": 0})), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "Python 发现集为零不作候选：零分片不是完整验证")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, discovery={"node": True, "python": 50})), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "发现集不是整数不作候选")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, at="yesterday")), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(), "时刻不是数字不作候选")
        self.path.write_text('{"schema": %d, "branch": "b", "head_sha": "%s", "dirty_paths": [], '
                             '"at": NaN, "run_id": "r1", "environment": {"digest": "%s"}, '
                             '"discovery": {"node": 1, "python": 1}}'
                             % (check_all.ANCHOR_SCHEMA, "a" * 40, ENV_DIGEST), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(),
                          "at=NaN（json 默认容忍）不作候选：NaN 让时限比较恒 False=永不过期。"
                          "夹具必须带合法 run_id——否则 run_id 校验先拦住，NaN 守卫实际没被钉住"
                          "（变异审查 2026-12-08 MAJOR-1：本用例曾因此假覆盖）")
        self.path.write_text(json.dumps(dict(GOOD_RECORD, run_id=None)), encoding="utf-8")
        self.assertIsNone(check_all._anchor_record(),
                          "run_id 形状不对不作候选：累计预算按它绑定计数（审查员 A）")

    def test_usable_requires_same_branch_and_ancestor(self):
        check_all._store_anchor(GOOD_RECORD)
        with mock.patch.object(check_all._impact, "_git_run", side_effect=self._git):
            self.assertEqual(check_all._anchor_base(),
                             {"head_sha": GOOD_RECORD["head_sha"], "dirty_paths": ["a.py"], "run_id": "r1"})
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

    def test_current_branch_decodes_git_bytes_output(self):
        # 回归钉（AQE P1 实测）：_git_run 生产返回原始 bytes——分支名必须解码成 str，否则 anchor 记录
        # 的 json 序列化失败被 _store_anchor 静默吞掉，v1 anchor 在真实运行中从未落盘（mock 替身返回
        # str 才让单测全绿：替身与真实接缝不一致的经典假绿）
        with mock.patch.object(check_all._impact, "_git_run", return_value=(0, b"feat/x\n", b"")):
            self.assertEqual(check_all._current_branch(), "feat/x")
        with mock.patch.object(check_all._impact, "_git_run", return_value=(0, b"HEAD\n", b"")):
            self.assertIsNone(check_all._current_branch(), "detached HEAD 没有分支身份")
        with mock.patch.object(check_all._impact, "_git_run", return_value=(0, "feat/str\n", "")):
            self.assertEqual(check_all._current_branch(), "feat/str", "str 输出（替身形状）也要容忍")

    def test_expired_future_and_foreign_environment_anchors_are_rejected(self):
        # 过了 24h 有效期
        check_all._store_anchor(dict(GOOD_RECORD, at=time.time() - check_all.ANCHOR_MAX_AGE_S - 60))
        self.assertIsNone(check_all._anchor_base(), "隔天的 anchor 不再作基线")
        # 时钟回退：anchor 时刻在「未来」超过容忍偏差
        check_all._store_anchor(dict(GOOD_RECORD, at=time.time() + check_all.ANCHOR_CLOCK_SKEW_S + 3600))
        self.assertIsNone(check_all._anchor_base(), "时刻在未来＝时钟回退过，时限没法算")
        # 未来但在容忍偏差内（±60s 内的正常时钟抖动）仍可用
        check_all._store_anchor(dict(GOOD_RECORD, at=time.time() + 10))
        with mock.patch.object(check_all._impact, "_git_run", side_effect=self._git):
            self.assertIsNotNone(check_all._anchor_base(), "秒级时钟抖动不误杀")
        # 环境摘要不一致（Node/Python/时区变了）
        check_all._store_anchor(dict(GOOD_RECORD, environment={"snapshot": {"node": "v99"}, "digest": "f" * 64}))
        self.assertIsNone(check_all._anchor_base(), "环境不同的 anchor 不跨环境冒充")

    def test_budget_exhaustion_comes_from_identity_bound_ledger_rows(self):
        ledger = Path(self.tmp.name) / "ledger.jsonl"
        with mock.patch.object(check_all._runtime, "ledger_path", return_value=ledger):
            rows = []
            for i in range(check_all.ANCHOR_MAX_CANDIDATES):
                rows.append({"v": check_all.LEDGER_ROW_VERSION, "anchor_run_id": "r1",
                             "head_sha": "%040d" % i, "fingerprint": "fp-%d" % i, "verdict": "GATE_PASS"})
            rows.append({"v": 1, "anchor_run_id": "r1", "head_sha": "legacy", "verdict": "GATE_PASS"})   # v1 行不计数
            rows.append({"v": check_all.LEDGER_ROW_VERSION, "anchor_run_id": "other", "head_sha": "zz",
                         "fingerprint": "zz", "verdict": "GATE_PASS"})   # 别的 anchor 不计数
            rows.append({"v": check_all.LEDGER_ROW_VERSION, "anchor_run_id": "r1",
                         "head_sha": "%040d" % 0, "fingerprint": "fp-0", "verdict": "FAILED"})   # 同候选重复行不重复计数
            ledger.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
            self.assertTrue(check_all._anchor_budget_exhausted(GOOD_RECORD),
                            "满 20 个不同候选后预算耗尽")
            check_all._store_anchor(dict(GOOD_RECORD, run_id="r2"))
            self.assertFalse(check_all._anchor_budget_exhausted(GOOD_RECORD | {"run_id": "r2"}),
                             "别的 anchor 的预算独立计数")
        # 恰好 19 个：还有余量
        ledger.write_text("\n".join(json.dumps({"v": 2, "anchor_run_id": "r1", "head_sha": "%040d" % i,
                                                "fingerprint": "fp-%d" % i}) for i in range(19)) + "\n",
                          encoding="utf-8")
        self.assertFalse(check_all._anchor_budget_exhausted(GOOD_RECORD), "19 个候选未超预算")
        # 账本读不了：按「没超」处理（预算是收益护栏，正确性另有三验把守）
        with mock.patch.object(check_all._runtime, "ledger_path", return_value=Path(self.tmp.name) / "nope.jsonl"):
            self.assertFalse(check_all._anchor_budget_exhausted(GOOD_RECORD), "账本缺席不误杀 anchor")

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

        anchor = {"head_sha": "b" * 40, "dirty_paths": ["a.py"], "run_id": "r1"}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "anchor.json"
            path.write_text(json.dumps(dict(GOOD_RECORD, head_sha=anchor["head_sha"])), encoding="utf-8")
            with mock.patch.object(check_all, "ROOT", Path(tmp)), \
                 mock.patch.object(check_all._runtime, "anchor_path", return_value=path), \
                 mock.patch.object(check_all, "_environment_digest", return_value=ENV_DIGEST), \
                 mock.patch.object(check_all, "_anchor_base", return_value=anchor), \
                 mock.patch.object(check_all._impact, "plan_impact", side_effect=fake_plan), \
                 mock.patch.object(check_all, "_green_bases", side_effect=AssertionError("anchor 可用时不应再问绿基线")):
                plan = check_all._plan(None, trust_green=False)
                self.assertEqual(plan["base_source"], "trusted_anchor")
                self.assertEqual(plan["anchor_run_id"], "r1", "计划带上 anchor 身份：账本累计预算按它计数")
                self.assertEqual(made, [anchor["head_sha"]], "基线提交取自 anchor")
                # 覆盖不住（anchor 时代的改动已被丢弃）：顺延兜底
                made.clear()
                with mock.patch.object(check_all, "_green_base_covers_tree", return_value=False):
                    plan2 = check_all._plan(None, trust_green=False)
                self.assertNotIn("base_source", plan2)
                self.assertNotIn("anchor_run_id", plan2)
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
        self.assertEqual(check_all._ledger_stats(),
                         {"total": 0, "passes": 0, "gate_passes": 0, "last_pass_at": None,
                          "v2_rows": 0, "legacy_rows": 0, "torn_lines": 0},
                         "没有账本时如实报零")
        now = time.time()
        check_all._ledger_append({"at": now - 30, "kind": "gate", "verdict": "GATE_PASS"})
        check_all._ledger_append({"at": now - 20, "kind": "full", "verdict": "FAILED"})
        check_all._ledger_append(dict({"at": now - 10, "kind": "full", "verdict": "FULL_PASS"}, v=1))
        self.path.write_text(self.path.read_text(encoding="utf-8") + "not-json\n", encoding="utf-8")
        stats = check_all._ledger_stats()
        self.assertEqual(stats["total"], 3, "坏行跳过不计")
        self.assertEqual(stats["passes"], 2)
        self.assertEqual(stats["gate_passes"], 1)
        self.assertEqual(stats["last_pass_at"], now - 10, "最近一次通过的时间")
        self.assertEqual(stats["v2_rows"], 2, "v2 行如实计数")
        self.assertEqual(stats["legacy_rows"], 1, "legacy 行如实计数（含历史合成污染）")
        self.assertEqual(stats["torn_lines"], 1, "残行计数不静默")

    def test_append_rows_are_sequence_numbered_under_the_lock(self):
        first = check_all._ledger_append({"at": 1.0, "verdict": "GATE_PASS"})
        second = check_all._ledger_append({"at": 2.0, "verdict": "GATE_PASS"})
        self.assertEqual(first, 1, "首行 seq=1（append_ledger_row 在锁下编序）")
        self.assertEqual(second, 2, "次行 seq=2")
        rows = [json.loads(line) for line in self.path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([r["seq"] for r in rows], [1, 2], "seq 写进行内")
        self.assertEqual({r.get("v") for r in rows}, {check_all.LEDGER_ROW_VERSION}, "缺省补 v2 版本号")

    def test_append_silently_gives_up_when_the_ledger_lock_is_held(self):
        # 别人握着账本锁：追加放弃（返回 None），账本内容不动，绝不阻塞检查
        lock = check_runtime.HeavyRunLock(Path(str(self.path) + ".lock"), timeout_s=0.2,
                                          owner_meta={"mode": "holder"})
        lock.acquire()
        try:
            self.assertIsNone(check_all._ledger_append({"at": 1.0, "verdict": "GATE_PASS"}),
                              "锁被占：追加静默放弃（账本缺席只少统计）")
        finally:
            lock.release()
        self.assertEqual(self.path.exists() and self.path.read_text(encoding="utf-8").strip() or "", "",
                         "放弃时没有写进半行")
        # 释放后恢复可用
        self.assertEqual(check_all._ledger_append({"at": 2.0, "verdict": "GATE_PASS"}), 1, "锁释放后照常追加")

    def test_concurrent_appenders_do_not_interleave_or_duplicate_seq(self):
        errs = []

        def worker():
            try:
                for _ in range(8):
                    check_all._ledger_append({"at": time.time(), "verdict": "GATE_PASS"})
            except Exception as exc:   # pragma: no cover - 失败要显式报出来
                errs.append(exc)

        threads = [threading.Thread(target=worker) for _ in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(30)
        self.assertEqual(errs, [], "并发追加不允许异常外泄")
        rows = [json.loads(line) for line in self.path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(rows), 32, "32 次追加 32 行完整落盘")
        self.assertEqual(sorted(r["seq"] for r in rows), list(range(1, 33)), "seq 无重复无缺口")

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
