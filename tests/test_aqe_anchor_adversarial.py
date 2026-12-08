# -*- coding: utf-8 -*-
"""AQE 2.0 anchor / 账本 / 快车道熔断的对抗测试（Q02 反例 + 真实隔离临时 Git 仓库）。

每条对抗线都在一个用完即弃的临时 Git 仓库上走真函数（只桩外部接缝：anchor/账本路径、环境摘要、
Node 探测），不依赖宿主机任何共享状态：
- ANCHOR-01：伪造 JSON、缓存报告冒充、零发现集、缺分片的 anchor 一律不作基线；
- ANCHOR-02：目标分支并行落库（领先 HEAD）、变基/重置成非祖先、同树不同提交，anchor 都不信任；
- ANCHOR-03：规则文件改动（policy digest 变化）、环境变化、时钟回退，anchor 失效；
- ANCHOR-04：anchor→候选 A→候选 B 的累计净差仍被 anchor 覆盖；共享改动被丢弃时覆盖破裂、
  退回目标分支全量；
- ANCHOR-05：overlay.js 单独漂移、构建器脚本改动、删除/重命名测试、未跟踪源码——计划全部回退
  全量；回退候选对快车道永远不可签，anchor 绝不把它降级成 scoped；
- ANCHOR-06：账本撕裂/损坏 fail-closed、并发候选按 anchor 身份隔离计数、预算耗尽退回全量；
- FAST-05：熔断自动落盘 → scoped 停签（enablement 全绿也拦在最后一步）→ 显式清除恢复资格。
"""
import json
import os
import subprocess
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

check_all = load_module("check_all_anchor_adversarial", ROOT / "scripts" / "check_all.py")
check_impact = load_module("check_impact_anchor_adversarial", ROOT / "scripts" / "check_impact.py")

ENV_DIGEST = "e" * 64
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def _git(repo, *args):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C")
    proc = subprocess.run(["git", "-C", str(repo)] + list(args), stdin=subprocess.DEVNULL,
                          capture_output=True, env=env, creationflags=NO_WINDOW)
    if proc.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {proc.stderr.decode('utf-8', 'replace')}")
    return proc.stdout.decode("utf-8", "replace").strip()


def _write(repo, rel, content):
    path = Path(repo) / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def _commit(repo, rel, content, msg):
    _write(repo, rel, content)
    _git(repo, "add", rel)
    _git(repo, "commit", "--quiet", "-m", msg)
    return _git(repo, "rev-parse", "HEAD")


def _init_repo(base_dir):
    """隔离仓库：feat/x 分支上单个基础提交 C0，fork/main 指向 C0。"""
    repo = Path(base_dir) / "repo"
    repo.mkdir(parents=True)
    _git(repo, "init", "--quiet")
    _git(repo, "config", "user.name", "Anchor Adversarial")
    _git(repo, "config", "user.email", "anchor@example.invalid")
    _git(repo, "config", "core.autocrlf", "false")
    _write(repo, "a.py", "value = 1\n")
    _write(repo, "docs.css", "body {}\n")
    _write(repo, "docs/note.md", "# note\n")
    _git(repo, "add", ".")
    _git(repo, "commit", "--quiet", "-m", "base")
    _git(repo, "checkout", "--quiet", "-b", "feat/x")
    _git(repo, "update-ref", "refs/remotes/fork/main", _git(repo, "rev-parse", "HEAD"))
    return repo


def _init_repo_with_surface(base_dir):
    """带 fam_overlay / 单测试 / 文档表面的迷你仓库（规则模式不落空的最小骨架）。"""
    repo = _init_repo(base_dir)
    _write(repo, "overlay.js", "// overlay\n")
    _write(repo, "src/overlay/00-alpha.js", "// alpha\n")
    _write(repo, "tests/overlay-a.test.cjs", "// t\n")
    _write(repo, "tests/overlay-b.test.cjs", "// t\n")
    _write(repo, "tests/js-scan.test.cjs", "// t\n")
    _write(repo, "tests/test_fixture_portability.py", "# t\n")
    _write(repo, "tests/test_test_file_layout.py", "# t\n")
    # 稀释桩：防止小仓库触发占比阈值回退（回退原因要指向具体阻塞项而不是阈值）
    for i in range(30):
        _write(repo, "tests/pad-%02d.test.cjs" % i, "// pad\n")
    for i in range(15):
        _write(repo, "tests/test_pad_%02d.py" % i, "# pad\n")
    _git(repo, "add", ".")
    _git(repo, "commit", "--quiet", "-m", "surface")
    _git(repo, "update-ref", "refs/remotes/fork/main", _git(repo, "rev-parse", "HEAD"))
    return repo, _git(repo, "rev-parse", "HEAD")


def _enabled_cfg():
    """enabled 态的仓库政策替身：cohort 点名 single_test，证据与熔断由用例自行控制。"""
    return {"schema": check_all.FAST_GATE_COHORT_SCHEMA, "mode": "enabled",
            "cohorts": [{"dependency_groups": ["single_test"], "max_risk": "L2"}],
            "proof_path": "proof.json", "proof_sha256": "0" * 64}


class AnchorRepoCase(unittest.TestCase):
    """公共夹具：临时仓库 + ROOT/anchor/账本路径钉死 + 环境摘要恒等（个别用例临时停用真摘要函数）。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.repo = _init_repo(self._tmp.name)
        self.anchor_path = Path(self._tmp.name) / "anchor.json"
        self.ledger_path = Path(self._tmp.name) / "ledger.jsonl"
        root_patcher = mock.patch.object(check_all, "ROOT", self.repo)
        root_patcher.start()
        self.addCleanup(root_patcher.stop)
        for name in ("anchor_path", "ledger_path"):
            patcher = mock.patch.object(check_all._runtime, name,
                                        return_value=self.anchor_path if name == "anchor_path" else self.ledger_path)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.env_patcher = mock.patch.object(check_all, "_environment_digest", return_value=ENV_DIGEST)
        self.env_patcher.start()
        self.addCleanup(self.env_patcher.stop)
        node_patcher = mock.patch.object(check_all, "_probe_node_version_cached", return_value="v-test")
        node_patcher.start()
        self.addCleanup(node_patcher.stop)

    def _store_anchor(self, head_sha=None, **over):
        record = {"schema": check_all.ANCHOR_SCHEMA, "branch": "feat/x",
                  "head_sha": head_sha or _git(self.repo, "rev-parse", "HEAD"),
                  "dirty_paths": [], "fingerprint": "fp", "run_id": "r1", "at": time.time(), "kind": "gate",
                  "environment": {"snapshot": {"node": "v-test"}, "digest": ENV_DIGEST},
                  "discovery": {"node": 100, "python": 50, "skipped_live_suites": []}}
        record.update(over)
        check_all._store_anchor(record)
        return record

    @staticmethod
    def _fake_plan(base_ref=None):
        """替身计划：改动 a.py，基线字段跟随传入的 ref（_green_base_covers_tree 靠它判覆盖）。"""
        return {"decision": "CHANGED", "fallback_reason": None, "risk_level": "L1",
                "changed_files": [{"path": "a.py", "statuses": ["M"]}],
                "merge_base": base_ref, "base_sha": base_ref, "base_ref": base_ref, "head_sha": "h" * 40,
                "selected_node_files": [], "selected_python_files": [],
                "discovered_node_files": ["t.cjs"], "discovered_python_files": ["t.py"],
                "dev": {"complete": True, "threshold_exceeded": False, "blockers": [],
                        "selected_node_files": [], "selected_python_files": [],
                        "required_quick_ids": [], "dependency_groups": ["single_test"]}}

    def _plan_impact_stub(self):
        calls = []

        def fake_plan(root, base_ref=None, **kw):
            calls.append(base_ref)
            return self._fake_plan(base_ref)
        patcher = mock.patch.object(check_all._impact, "plan_impact", side_effect=fake_plan)
        patcher.start()
        self.addCleanup(patcher.stop)
        return calls

    def _eligible_plan(self):
        """scoped 可签的理想计划：可信 anchor 基线、single_test 组、L1、闭包完整。"""
        plan = self._fake_plan("h" * 40)
        plan["base_source"] = "trusted_anchor"
        plan["anchor_run_id"] = "r1"
        return plan


class Anchor01RecordQualityTests(AnchorRepoCase):
    """ANCHOR-01：anchor 记录质量——伪造/零发现集/缺分片/缓存报告冒充，一律不作基线。"""

    def test_forged_json_and_missing_shards_are_rejected_on_a_real_repo(self):
        record = self._store_anchor()
        self.assertIsNotNone(check_all._anchor_base(), "完好的 anchor 在真实仓库上可用")
        cases = (
            ("伪造 JSON", "{broken"),
            ("零 Node 发现集", json.dumps(dict(record, discovery={"node": 0, "python": 50}))),
            ("零 Python 发现集", json.dumps(dict(record, discovery={"node": 10, "python": 0}))),
            ("缺 Python 分片键", json.dumps(dict(record, discovery={"node": 10}))),
            ("缓存报告冒充（schema 1）", json.dumps(dict(record, schema=1))),
            ("负数发现集", json.dumps(dict(record, discovery={"node": -3, "python": 5}))),
        )
        for label, payload in cases:
            with self.subTest(label=label):
                self.anchor_path.write_text(payload, encoding="utf-8")
                self.assertIsNone(check_all._anchor_base(), label)

    def test_branch_from_another_worktree_is_not_an_anchor_here(self):
        # 「缓存报告」的真实形态：别的分支/别的机器写下的记录冒充本树的全量
        self._store_anchor(branch="release/other")
        self.assertIsNone(check_all._anchor_base(), "分支身份对不上：不作基线")


class Anchor02TargetBranchTests(AnchorRepoCase):
    """ANCHOR-02：目标分支祖先与并行落库校验（真实 git 图）。"""

    def setUp(self):
        super().setUp()
        self.c1 = _commit(self.repo, "a.py", "value = 2\n", "candidate work")
        self._store_anchor(head_sha=self.c1, dirty_paths=["a.py"])
        _commit(self.repo, "docs/note.md", "# note v2\n", "more candidate work")   # HEAD = C2

    def test_target_at_or_behind_head_keeps_the_anchor(self):
        # fork/main 在 C0（HEAD 的祖先）：目标分支没有领先，anchor 可作基线并带上 target 信息
        calls = self._plan_impact_stub()
        plan = check_all._plan(None, trust_green=False, target_ref="refs/remotes/fork/main")
        self.assertEqual(plan.get("base_source"), "trusted_anchor")
        self.assertEqual(plan.get("anchor_run_id"), "r1")
        self.assertEqual(plan.get("target_sha"), _git(self.repo, "rev-parse", "refs/remotes/fork/main"))
        self.assertEqual(calls, [self.c1], "基线提交取自 anchor")

    def test_parallel_advance_on_target_branch_breaks_the_anchor(self):
        # 目标分支并进了一个 HEAD 没有的提交（别人的 PR 先合了）：anchor 的累计闭包不含它，
        # 不能给候选当基线——计划退回目标分支本身（= 对新基线走完整检查）
        parallel_sha = _git(self.repo, "rev-parse", "refs/remotes/fork/main")
        _git(self.repo, "checkout", "--quiet", "-b", "parallel", parallel_sha)
        landed = _commit(self.repo, "docs.css", "body { color: red }\n", "landed on target first")
        _git(self.repo, "checkout", "--quiet", "feat/x")
        _git(self.repo, "update-ref", "refs/remotes/fork/main", landed)
        calls = self._plan_impact_stub()
        self.assertIsNone(check_all._anchor_base("refs/remotes/fork/main"),
                          "目标分支领先 HEAD：anchor 不作基线")
        plan = check_all._plan(None, trust_green=False, target_ref="refs/remotes/fork/main")
        self.assertNotIn("base_source", plan, "退回目标分支：不是可信 anchor 基线")
        self.assertEqual(calls, ["refs/remotes/fork/main"], "基线退回目标分支 ref（解析交给 plan_impact）")

    def test_rebase_or_reset_making_the_anchor_non_ancestor_is_rejected(self):
        # 变基/重置：anchor 指向的提交被丢出 HEAD 祖先链
        _git(self.repo, "reset", "--hard", _git(self.repo, "rev-parse", "refs/remotes/fork/main"))
        rebased = _commit(self.repo, "a.py", "value = 2\n", "re-done after reset")
        self.assertNotEqual(rebased, self.c1)
        self.assertIsNone(check_all._anchor_base(), "anchor 提交不在 HEAD 祖先链上：不作基线")

    def test_same_tree_different_commit_is_not_an_ancestor(self):
        # HEAD 被重置到 fork/main（C0）后重放出与原 HEAD 完全相同的树（内容逐字节一致、提交不同、
        # 非 anchor 祖先链）：祖先校验必须按提交图，不能按树——同树冒充骗不过
        head_tree = _git(self.repo, "rev-parse", "HEAD^{tree}")
        _git(self.repo, "reset", "--hard", _git(self.repo, "rev-parse", "refs/remotes/fork/main"))
        _write(self.repo, "a.py", "value = 2\n")
        _write(self.repo, "docs/note.md", "# note v2\n")
        _git(self.repo, "add", ".")
        _git(self.repo, "commit", "--quiet", "-m", "replayed identical tree, new sha")
        self.assertEqual(_git(self.repo, "rev-parse", "HEAD^{tree}"), head_tree, "sanity：与原 HEAD 同树")
        self.assertIsNone(check_all._anchor_base(),
                          "anchor 提交已不在 HEAD 祖先链上：同树不同提交不作基线")


class Anchor03PolicyEnvClockTests(AnchorRepoCase):
    """ANCHOR-03：政策/环境/时钟绑定。"""

    def test_policy_change_invalidates_the_anchor(self):
        # 真摘要函数：policy digest 进环境快照。规则表变了＝摘要变了＝旧 anchor 不作基线
        self.env_patcher.stop()
        try:
            with mock.patch.object(check_all, "_policy_rules_digest", return_value="a" * 64):
                snap = check_all._environment_snapshot("v-test")
                self._store_anchor(environment={"snapshot": snap,
                                                "digest": check_all._environment_digest(snap)})
                self.assertIsNotNone(check_all._anchor_base(), "同一政策：anchor 可用")
                with mock.patch.object(check_all, "_policy_rules_digest", return_value="b" * 64):
                    self.assertIsNone(check_all._anchor_base(),
                                      "规则/引擎变了：anchor 失效（ANCHOR-01 的政策绑定）")
        finally:
            self.env_patcher.start()

    def test_unreadable_policy_files_fail_closed(self):
        # 规则文件读不了：摘要 fail-closed 返回空串，与任何已记录摘要都不相等
        self.env_patcher.stop()
        try:
            self._store_anchor(environment={"snapshot": {}, "digest": "d" * 64})
            with mock.patch.object(check_all, "_policy_rules_digest", return_value=""):
                self.assertIsNone(check_all._anchor_base(), "空摘要不与任何记录匹配")
        finally:
            self.env_patcher.start()

    def test_environment_change_invalidates_the_anchor(self):
        self._store_anchor(environment={"snapshot": {"node": "v99"}, "digest": "f" * 64})
        self.assertIsNone(check_all._anchor_base(), "Node/Python/时区变了：不跨环境冒充")

    def test_clock_rollback_invalidates_the_anchor(self):
        self._store_anchor(at=time.time() + check_all.ANCHOR_CLOCK_SKEW_S + 3600)
        self.assertIsNone(check_all._anchor_base(), "anchor 时刻在「未来」＝时钟回退过")
        self._store_anchor(at=time.time() + 10)
        self.assertIsNotNone(check_all._anchor_base(), "秒级抖动在容忍内")


class Anchor04CumulativeCoverageTests(AnchorRepoCase):
    """ANCHOR-04：anchor→候选 A→候选 B 的累计净差仍被覆盖（真实 plan_impact 算覆盖）。"""

    def test_cumulative_net_diff_still_covered_after_two_more_candidates(self):
        # anchor 记录的未提交路径 docs.css 在候选 A 里落库、候选 B 只改文档：
        # 相对 anchor 提交的累计改动仍包含 docs.css → anchor 继续作基线
        c1 = _commit(self.repo, "a.py", "value = 2\n", "candidate A")
        self._store_anchor(head_sha=c1, dirty_paths=["docs.css"])
        _commit(self.repo, "docs.css", "body { margin: 0 }\n", "candidate B")
        _commit(self.repo, "docs/note.md", "# note v3\n", "candidate C")
        plan = check_all._plan(None, trust_green=False)
        self.assertEqual((plan.get("base_source"), plan.get("anchor_run_id")), ("trusted_anchor", "r1"))
        self.assertEqual(plan.get("base_sha"), c1, "仍从 anchor 提交起算累计净差")

    def test_dropping_the_shared_change_breaks_coverage(self):
        # 共享改动被丢弃（候选 B 没带 docs.css 的改动）：anchor 当年覆盖的那条路径不在现在的
        # 累计改动里 → 覆盖破裂，退回缺省基线 fork/main
        c1 = _commit(self.repo, "a.py", "value = 2\n", "candidate A")
        self._store_anchor(head_sha=c1, dirty_paths=["docs.css"])
        _commit(self.repo, "docs/note.md", "# note v3\n", "candidate B without the shared change")
        plan = check_all._plan(None, trust_green=False)
        self.assertNotIn("base_source", plan, "覆盖不住：不作可信基线")
        self.assertEqual(plan.get("base_ref"), "refs/remotes/fork/main", "退回目标分支兜底")


class Anchor05FallbackScenariosTests(unittest.TestCase):
    """ANCHOR-05：漂移/构建器/删测试/未跟踪源码 → 计划回退全量；回退候选绝不签 scoped。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.repo, self.base_sha = _init_repo_with_surface(self._tmp.name)

    def _plan(self):
        return check_impact.plan_impact(self.repo, base_ref="HEAD")

    def _assert_full_fallback(self, plan, fragment):
        self.assertEqual(plan["decision"], "FULL_FALLBACK", plan["fallback_reason"])
        self.assertIn(fragment, plan["fallback_reason"])
        # 回退候选的闭包不完整（或 L3）：快车道资格判定独立于 anchor 在不在——scoped 永不可签
        dev = plan.get("dev") or {}
        self.assertFalse(dev.get("complete"), "回退计划的 dev 闭包不完整")
        self.assertTrue(dev.get("blockers"), "阻塞项如实列出")

    def test_overlay_product_only_drift_falls_back(self):
        # 产物单独漂移（无分片变化、迷你仓库铺不满 fam_overlay 的 Python 模式）：规则模式落空回退
        _write(self.repo, "overlay.js", "// hand-edited drift\n")
        plan = self._plan()
        self.assertEqual(plan["decision"], "FULL_FALLBACK", plan["fallback_reason"])
        self.assertTrue(plan["fallback_reason"].startswith("empty_rule_pattern:fam_overlay"),
                        plan["fallback_reason"])

    def test_builder_script_change_falls_back(self):
        _write(self.repo, "scripts/build_overlay.py", "# changed builder\n")
        self._assert_full_fallback(self._plan(), "high_risk_path:scripts/build_overlay.py")

    def test_deleted_or_renamed_test_falls_back(self):
        _git(self.repo, "rm", "--quiet", "tests/js-scan.test.cjs")
        self._assert_full_fallback(self._plan(), "deleted_or_renamed_test:tests/js-scan.test.cjs")

    def test_untracked_unmapped_source_falls_back(self):
        _write(self.repo, "rogue_brand_new_module.cjs", "// new\n")
        self._assert_full_fallback(self._plan(), "unmapped_path:rogue_brand_new_module.cjs")


class Anchor06LedgerIntegrityTests(AnchorRepoCase):
    """ANCHOR-06：账本完整性 fail-closed、并发候选按 anchor 隔离、预算耗尽。"""

    def setUp(self):
        super().setUp()
        self.c1 = _commit(self.repo, "a.py", "value = 2\n", "candidate")
        self._store_anchor(head_sha=self.c1)

    def test_torn_ledger_fails_the_anchor_closed_on_a_real_repo(self):
        for label, payload in (("撕裂半行", '{"v": 2, "seq": 1}\n{"v": 2, "seq"'),
                               ("非 dict 行", '{"v": 2, "seq": 1}\n42\n'),
                               ("seq 回退", '{"v": 2, "seq": 9}\n{"v": 2, "seq": 3}\n')):
            with self.subTest(label=label):
                self.ledger_path.write_text(payload, encoding="utf-8")
                self.assertIsNone(check_all._anchor_base(), label)
        self.ledger_path.write_text("", encoding="utf-8")
        self.assertIsNotNone(check_all._anchor_base(), "空账本（0 行）不是损坏")

    def test_budget_exhaustion_sends_the_candidate_back_to_full(self):
        rows = [{"v": check_all.LEDGER_ROW_VERSION, "anchor_run_id": "r1", "seq": i + 1,
                 "head_sha": "%040d" % i, "fingerprint": "fp-%d" % i, "verdict": "GATE_PASS"}
                for i in range(check_all.ANCHOR_MAX_CANDIDATES)]
        self.ledger_path.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
        self.assertIsNone(check_all._anchor_base(), "20 个不同候选后预算耗尽：退回全量")
        # 换一个 anchor 身份（run_id 不同）：预算独立，不连坐
        self._store_anchor(head_sha=self.c1, run_id="r2")
        self.assertIsNotNone(check_all._anchor_base(), "别的 anchor 的预算独立计数")

    def test_concurrent_candidates_are_counted_in_isolation(self):
        # 并发追加 32 行（都绑定 r1、同一候选身份）：seq 无重复、账本无撕裂、预算按去重候选计数
        errs = []

        def worker():
            try:
                for _ in range(8):
                    check_all._ledger_append({"at": time.time(), "verdict": "GATE_PASS",
                                              "anchor_run_id": "r1", "head_sha": self.c1,
                                              "fingerprint": "shared"})
            except Exception as exc:   # pragma: no cover - 失败要显式报出来
                errs.append(exc)
        threads = [threading.Thread(target=worker) for _ in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        self.assertEqual(errs, [])
        rows = [json.loads(line) for line in self.ledger_path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(sorted(row["seq"] for row in rows), list(range(1, 33)), "锁下编序无重复")
        self.assertTrue(check_all._ledger_integrity_ok(), "并发追加不产生撕裂")
        self.assertIsNotNone(check_all._anchor_base(),
                             "同一候选身份重复行去重后只有 1 个：远不到预算")

    def test_corrupt_ledger_blocks_scoped_enablement_too(self):
        # 账本损坏不止挡 anchor：scoped 签发同样 fail-closed（reason=ledger_corrupt）
        self.ledger_path.write_text('{"v": 2, "seq": 1}\nnot-json\n', encoding="utf-8")
        with mock.patch.object(check_all, "_fast_gate_config", return_value=_enabled_cfg()), \
                mock.patch.object(check_all, "_fast_gate_proof_ok", return_value=(True, [])):
            out = check_all._fast_gate_enablement(self._eligible_plan())
        self.assertFalse(out["scoped_allowed"])
        self.assertIn("ledger_corrupt", out["reasons"])


class FastGate05BreakerCycleTests(AnchorRepoCase):
    """FAST-05：熔断自动落盘 → scoped 停签 → 显式清除恢复资格。"""

    def _enabled_enablement(self, plan):
        with mock.patch.object(check_all, "_fast_gate_config", return_value=_enabled_cfg()), \
                mock.patch.object(check_all, "_fast_gate_proof_ok", return_value=(True, [])):
            return check_all._fast_gate_enablement(plan)

    def test_trip_block_and_clear_cycle(self):
        plan = self._eligible_plan()
        breaker = Path(self._tmp.name) / "breaker.json"
        with mock.patch.object(check_all._runtime, "fast_gate_breaker_path", return_value=breaker):
            self.assertIsNone(check_all._fast_gate_breaker_active())
            out = self._enabled_enablement(plan)
            self.assertTrue(out["eligible"], "熔断前：资格判定全绿")
            self.assertTrue(out["scoped_allowed"], "熔断前：anchor/cohort/证据/账本全链通过，scoped 可签")
            # 漏测自动熔断：scoped_missed_regression + 现场细节
            self.assertTrue(check_all._fast_gate_trip_breaker(
                "scoped_missed_regression", {"run_id": "run-9", "missed": ["tests/UNRELATED.test.cjs"],
                                             "cohort": {"dependency_groups": ["single_test"]}}))
            state = json.loads(breaker.read_text(encoding="utf-8"))
            self.assertEqual(state["schema"], check_all.FAST_GATE_BREAKER_SCHEMA)
            self.assertEqual(state["reason"], "scoped_missed_regression")
            self.assertEqual(state["details"]["run_id"], "run-9")
            # 熔断在：scoped 停签（原因里点名熔断）
            with mock.patch.object(check_all, "_fast_gate_config", return_value=_enabled_cfg()), \
                    mock.patch.object(check_all, "_fast_gate_proof_ok", return_value=(True, [])):
                blocked = check_all._fast_gate_enablement(plan)
            self.assertFalse(blocked["scoped_allowed"])
            self.assertTrue(any(r.startswith("circuit_breaker:") for r in blocked["reasons"]))
            # 显式再认证：删文件恢复
            self.assertTrue(check_all._fast_gate_clear_breaker())
            self.assertFalse(breaker.exists())
            self.assertIsNone(check_all._fast_gate_breaker_active())
            with mock.patch.object(check_all, "_fast_gate_config", return_value=_enabled_cfg()), \
                    mock.patch.object(check_all, "_fast_gate_proof_ok", return_value=(True, [])):
                restored = check_all._fast_gate_enablement(plan)
            self.assertFalse(any(r.startswith("circuit_breaker:") for r in restored["reasons"]),
                            "清除后熔断原因消失（资格链上只剩证据核验）")

    def test_clear_is_idempotent_and_corrupt_state_stays_conservative(self):
        breaker = Path(self._tmp.name) / "breaker2.json"
        with mock.patch.object(check_all._runtime, "fast_gate_breaker_path", return_value=breaker):
            self.assertTrue(check_all._fast_gate_clear_breaker(), "文件本就不在：幂等成功")
            self.assertTrue(check_all._fast_gate_trip_breaker("scoped_missed_regression", None))
            breaker.write_text("{broken", encoding="utf-8")
            self.assertIsNotNone(check_all._fast_gate_breaker_active(),
                                 "状态文件损坏：保守按「在」处理，熔断绝不因损坏而失效")


class TargetRefAncestorRealExecTests(AnchorRepoCase):
    """R2 审查 F1：_target_ref_is_head_ancestor 函数体的真仓库执行覆盖。

    此前该函数的全部调用点（enablement / 相关单测）都 mock 了它，函数体里的
    --end-of-options 解析、SHA 形状校验与 None 语义从未真实执行过——
    变异 return True 可存活。这里用真 git 图把三个分支各钉一次。"""

    def test_ancestor_true_advanced_false_missing_none(self):
        # C0 = fork/main（HEAD 祖先）→ True
        self.assertIs(check_all._target_ref_is_head_ancestor("refs/remotes/fork/main"), True)
        # HEAD 前进两个提交，fork/main 仍指 C0：仍是祖先 → True
        _commit(self.repo, "a.py", "value = 2\n", "c1")
        _commit(self.repo, "docs/note.md", "# note v2\n", "c2")
        self.assertIs(check_all._target_ref_is_head_ancestor("refs/remotes/fork/main"), True)
        # 目标分支被推进到 HEAD 之后（并行落库未合入）→ False
        _git(self.repo, "checkout", "--quiet", "--detach")
        advanced = _commit(self.repo, "a.py", "value = 3\n", "parallel advance")
        _git(self.repo, "checkout", "--quiet", "feat/x")
        _git(self.repo, "update-ref", "refs/remotes/fork/main", advanced)
        self.assertIs(check_all._target_ref_is_head_ancestor("refs/remotes/fork/main"), False)
        # ref 缺失 → None（解析不了就不冒充结论，由 enablement fail-closed）
        _git(self.repo, "update-ref", "-d", "refs/remotes/fork/main")
        self.assertIsNone(check_all._target_ref_is_head_ancestor("refs/remotes/fork/main"))


if __name__ == "__main__":
    unittest.main()
