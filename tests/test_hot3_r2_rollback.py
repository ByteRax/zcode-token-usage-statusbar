# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：回滚一致性（P0-02 过期操作、undo_last、ABA、同任务候选顺序）。

依赖旧状态的操作（撤销、停用、恢复、紧急回退）带一份不可变的操作意图；最终拿到部署锁、重读权威清单之后，
reserve 之前逐个核对受影响的任务——同任务换了修订、联合回滚里任何一个被牵动的任务变了、甚至换了又换回来
（ABA），都返回 STALE，不覆盖更新的成果；不相关任务的变化照常重算保留。
"""
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.test_hot3 import DOMAIN_GIT, PY_BASE, TS_BASE, Hot3Fixture, _write, hot3  # noqa: E402


def _om(value):
    return PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % value)


def _alpha(value):
    return PY_BASE.replace(b"ALPHA = 1", b"ALPHA = %d" % value)


class Hot3IntentTests(Hot3Fixture):
    """compose 之后的钩子：候选组合刚算完、还没进锁，这时让别的发布插队提交。"""

    def _commit_during_compose(self, action):
        real_compose, fired = hot3.compose, {"n": 0}

        def compose_then_peer_commits(*args, **kw):
            outcome = real_compose(*args, **kw)
            if fired["n"] == 0:
                fired["n"] += 1
                action()
            return outcome
        return mock.patch.object(hot3, "compose", compose_then_peer_commits), fired

    def _two_revisions(self):
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        _write(self.a, "zusage.py", _alpha(10))
        self.run_json(self.a, ["--reason", "a1", "--files", "zusage.py"])
        _write(self.a, "zusage.py", _alpha(20))
        self.run_json(self.a, ["--reason", "a2", "--files", "zusage.py"])
        return self.store()["tasks"][self.task_id(self.a)]["rev"]

    def test_a_rollback_that_waited_behind_a_newer_revision_of_its_own_task_is_stale(self):
        """P0-02：回滚等锁期间本任务激活了新修订——旧回滚返回 STALE，新修订保留。"""
        a2 = self._two_revisions()

        def newer_revision_commits():
            _write(self.a, "zusage.py", _alpha(30))
            code, _report, out = self.run_json(self.a, ["--reason", "a3", "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
        patch, fired = self._commit_during_compose(newer_revision_commits)
        with patch:
            code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--expect-revision", a2])
        self.assertEqual(fired["n"], 1)
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "STALE", out)
        self.assertIn(b"ALPHA = 30", (self.run / "zusage.py").read_bytes(), "更新后的修订没有被旧回滚盖掉")
        self.assertEqual(self.store()["generation"], 3, "旧回滚没有再建一代")
        # 没有显式 --expect-revision 也一样：隐式前置条件（活动修订是 A2）同样锁内复核
        _write(self.a, "zusage.py", _alpha(40))
        self.run_json(self.a, ["--reason", "a4", "--files", "zusage.py"])

        def newest_revision_commits():
            _write(self.a, "zusage.py", _alpha(50))
            self.run_json(self.a, ["--reason", "a5", "--files", "zusage.py"])
        patch, fired = self._commit_during_compose(newest_revision_commits)
        with patch:
            code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb"])
        self.assertEqual((code, report["outcome"]), (1, "STALE"), out)
        self.assertIn(b"ALPHA = 50", (self.run / "zusage.py").read_bytes())

    def test_a_rollback_keeps_unrelated_changes_made_while_it_waited(self):
        """A2+B2+C2 撤销 A2，期间 B 更新为 B3：结果是 A1+B3+C2，不是把整个旧组合搬回来。"""
        self._two_revisions()
        _write(self.b, "zusage.py", _om(100))
        self.run_json(self.b, ["--reason", "b2", "--files", "zusage.py"])
        c = self.wt("wt-c")
        _write(c, "turn-stats.js", b"var TS = 2;\n")
        self.run_json(c, ["--reason", "c2", "--files", "turn-stats.js"])

        def peer_updates():
            _write(self.b, "zusage.py", _om(300))
            code, _report, out = self.run_json(self.b, ["--reason", "b3", "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
        patch, fired = self._commit_during_compose(peer_updates)
        with patch:
            code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb"])
        self.assertEqual(fired["n"], 1)
        self.assertEqual(code, 3, out)
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 10", data, "A 退回 A1")
        self.assertIn(b"OMEGA = 300", data, "等待期间 B 的新修订保留，没有被搬回 B2")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 2;\n")
        self.assertEqual(report["recovery"]["joint"], [self.task_id(self.a)])

    def test_a_joint_rollback_checks_every_task_it_moves(self):
        """联合撤销核验所有受影响任务：被牵动的依赖方换了修订，整个联合事务过期。"""
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        _write(self.a, "zusage.py", _alpha(10))
        self.run_json(self.a, ["--reason", "a1", "--files", "zusage.py"])
        _write(self.a, "zusage.py", _alpha(20))
        self.run_json(self.a, ["--reason", "a2", "--files", "zusage.py"])
        _write(self.b, "zusage.py", _om(100))
        self.run_json(self.b, ["--reason", "b1", "--files", "zusage.py"])
        _write(self.b, "zusage.py", _om(200))
        code, _report, out = self.run_json(self.b, ["--reason", "b2", "--depends", "wt-a", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        b_before = self.store()["tasks"][self.task_id(self.b)]["rev"]

        def dependent_updates():
            _write(self.b, "zusage.py", _om(300))
            code, _report, out = self.run_json(self.b, ["--reason", "b3", "--depends", "wt-a", "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
        patch, fired = self._commit_during_compose(dependent_updates)
        with patch:
            code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--with-dependents"])
        self.assertEqual(fired["n"], 1)
        self.assertEqual((code, report["outcome"]), (1, "STALE"), out)
        self.assertIn(b"ALPHA = 20", (self.run / "zusage.py").read_bytes(), "A 没动")
        self.assertIn(b"OMEGA = 300", (self.run / "zusage.py").read_bytes(), "依赖方刚发布的新修订没有被联合回滚卷走")
        self.assertNotEqual(self.store()["tasks"][self.task_id(self.b)]["rev"], b_before, "依赖方保持在它的新修订上")

    def test_a_dependent_that_appeared_while_waiting_blocks_the_rollback(self):
        """等待期间新出现一个依赖方：影响范围超出原授权集合，明确阻断，不擅自扩大联合回滚。"""
        self._two_revisions()

        def new_dependent_appears():
            _write(self.b, "zusage.py", _om(400))
            code, _report, out = self.run_json(self.b, ["--reason", "b", "--depends", "wt-a", "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
        patch, fired = self._commit_during_compose(new_dependent_appears)
        with patch:
            code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb"])
        self.assertEqual(fired["n"], 1)
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "BLOCKED_DEPENDENCY", out)
        self.assertIn(b"ALPHA = 20", (self.run / "zusage.py").read_bytes(), "A 没动，B 也没被降级")
        self.assertIn(b"OMEGA = 400", (self.run / "zusage.py").read_bytes())

    def test_suspend_and_resume_verify_their_implicit_preconditions_in_the_lock(self):
        self._two_revisions()

        def task_moves_on():
            _write(self.a, "zusage.py", _alpha(60))
            self.run_json(self.a, ["--reason", "a3", "--files", "zusage.py"])
        patch, fired = self._commit_during_compose(task_moves_on)
        with patch:
            code, report, out = self.run_json(self.a, ["--suspend", "--reason", "s"])
        self.assertEqual((code, report["outcome"]), (1, "STALE"), out)
        self.assertEqual(self.store()["tasks"][self.task_id(self.a)]["state"], "active", "没有被停用")
        self.run_json(self.a, ["--suspend", "--reason", "s"])
        self.assertEqual(self.store()["tasks"][self.task_id(self.a)]["state"], "suspended")

        def suspended_task_is_resumed_elsewhere():
            self.run_json(self.a, ["--resume", "--reason", "r"])
        patch, fired = self._commit_during_compose(suspended_task_is_resumed_elsewhere)
        with patch:
            code, report, out = self.run_json(self.a, ["--resume", "--reason", "r"])
        self.assertEqual(fired["n"], 1)
        self.assertEqual((code, report["outcome"]), (1, "STALE"), out)
        self.assertEqual(self.store()["tasks"][self.task_id(self.a)]["state"], "active", "保持别人恢复后的状态")

    def test_aba_is_recognized_even_though_revision_and_state_look_unchanged(self):
        """A1 → A2 → A1：修订与状态都回到了原样，等在中间的旧操作仍然过期。"""
        self._two_revisions()
        a2 = self.store()["tasks"][self.task_id(self.a)]["rev"]

        def moves_away_and_back():
            _write(self.a, "zusage.py", _alpha(70))
            code, _report, out = self.run_json(self.a, ["--reason", "a3", "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
            code, _report, out = self.run_json(self.a, ["--rollback", "--reason", "back"])
            self.assertEqual(code, 3, out)
        patch, fired = self._commit_during_compose(moves_away_and_back)
        with patch:
            code, report, out = self.run_json(self.a, ["--suspend", "--reason", "s"])
        self.assertEqual(fired["n"], 1)
        self.assertEqual((code, report["outcome"]), (1, "STALE"), out)
        manifest = self.store()
        self.assertEqual(manifest["tasks"][self.task_id(self.a)]["rev"], a2, "修订确实换回来了")
        self.assertEqual(manifest["tasks"][self.task_id(self.a)]["state"], "active", "中间变过：等在中间的停用过期")
        self.assertIn(b"ALPHA = 20", (self.run / "zusage.py").read_bytes())

    def test_a_deploy_candidate_frozen_before_an_aba_roundtrip_is_superseded_not_replayed(self):
        """D3-ABA（部署侧）：A1→A2→A1 往返后，往返之前冻结的部署候选按「最新发布意图」闸判 SUPERSEDED——
        不倒退、无写入；它不拿「修订号又对上了」当没变过，也不按旧清单重放（suspend／rollback 的 ABA 走
        锁外意图三元组复核判 STALE，见上方用例）。"""
        self._two_revisions()
        a2 = self.store()["tasks"][self.task_id(self.a)]["rev"]

        def moves_away_and_back():
            _write(self.a, "zusage.py", _alpha(70))
            code, _report, out = self.run_json(self.a, ["--reason", "a3", "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
            code, _report, out = self.run_json(self.a, ["--rollback", "--reason", "back"])
            self.assertEqual(code, 3, out)
        patch, fired = self._commit_during_compose(moves_away_and_back)
        with patch:
            code, report, out = self.run_json(self.a, ["--reason", "d", "--files", "zusage.py", "--expect-revision", a2])
        self.assertEqual(fired["n"], 1)
        self.assertEqual((code, report["outcome"]), (3, "SUPERSEDED"), out)
        self.assertIn(b"ALPHA = 20", (self.run / "zusage.py").read_bytes(), "往返后的内容与发起时相同，也没有重放写入")


class Hot3UndoLastTests(Hot3Fixture):
    def _one_task(self):
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        _write(self.a, "zusage.py", _alpha(30))
        self.run_json(self.a, ["--reason", "a", "--files", "zusage.py"])

    def _push_a_generation(self):
        _write(self.b, "turn-stats.js", b"var TS = 5;\n")
        code, _report, out = self.run_json(self.b, ["--reason", "b", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)

    def test_undo_last_that_waited_while_a_new_task_activated_is_stale(self):
        """等锁期间一个从没发布过的任务首次生效：可信栈顶换了（它换下的那一代进栈）。回退的结论按旧清单算的，
        判过期、不写入；重发才按新清单回到新的栈顶——那个新任务不在可信组合里，重发后它是停用的。"""
        self._one_task()
        self._push_a_generation()
        real_compose, fired = hot3.compose, {"n": 0}

        def compose_then_a_newcomer_commits(*args, **kw):
            outcome = real_compose(*args, **kw)
            if fired["n"] == 0:
                fired["n"] += 1
                code, _report, out = self.run_json(self.c, ["--reason", "c", "--files", "domain-git.cjs"])
                self.assertEqual(_report["outcome"], "ACTIVE", out)
            return outcome
        self.c = self.wt("wt-c")
        _write(self.c, "domain-git.cjs", (self.repo / "domain-git.cjs").read_bytes().replace(b"cap: 60", b"cap: 65"))
        with mock.patch.object(hot3, "compose", compose_then_a_newcomer_commits):
            code, report, out = self.run_json(self.a, ["--undo-last", "--reason", "u"])
        self.assertEqual(report["outcome"], "STALE", out)
        self.assertIn(b"ALPHA = 30", (self.run / "zusage.py").read_bytes(), "没有写入")
        self.assertEqual(self.store()["tasks"][self.task_id(self.c)]["state"], "active", "新任务第一次发布没有被别人动")
        code, report, out = self.run_json(self.a, ["--undo-last", "--reason", "u2"])
        self.assertEqual(report["outcome"], "ACTIVE", out)
        self.assertEqual(self.store()["tasks"][self.task_id(self.c)]["state"], "suspended", "重发：它不在可信组合里，停用")
        self.assertIn(b"cap: 60", (self.run / "domain-git.cjs").read_bytes(), "它的贡献退掉了")

    def test_undo_last_reactivates_a_task_suspended_after_the_trusted_generation(self):
        """紧急回退按「当前任务 ∪ 可信组合的任务」重算：可信组合里被暂停的任务重新激活。"""
        self._one_task()
        trusted = (self.run / "zusage.py").read_bytes()
        code, report, out = self.run_json(self.a, ["--suspend", "--reason", "s"])
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE)
        self.assertEqual(len(self.store()["trusted"]), 2, "上一可信组合里仍然有 A")
        code, report, out = self.run_json(self.a, ["--undo-last", "--reason", "emergency"])
        self.assertEqual(code, 3, out)
        self.assertNotEqual(report["outcome"], "EQUIVALENT", out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), trusted, "A 的可信修订重新激活")
        task = self.store()["tasks"][self.task_id(self.a)]
        self.assertEqual(task["state"], "active")
        self.assertEqual(self.store()["composition"]["tasks"][self.task_id(self.a)], task["rev"])

    def test_undo_last_restores_the_trusted_vector_and_only_suspends_what_came_after(self):
        self._one_task()
        self._push_a_generation()
        code, report, out = self.run_json(self.a, ["--undo-last", "--reason", "emergency"])
        self.assertEqual(code, 3, out)
        self.assertIn(b"ALPHA = 30", (self.run / "zusage.py").read_bytes())
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), TS_BASE, "B 不在可信组合里：停用，它的贡献退栈")
        self.assertEqual(self.store()["tasks"][self.task_id(self.b)]["state"], "suspended")
        self.assertEqual(self.store()["tasks"][self.task_id(self.a)]["state"], "active")
        self.assertEqual(report["recovery"]["trusted"]["generation"], 1)

    def test_undo_pops_the_trusted_stack_in_the_same_manifest_write_as_the_commit(self):
        """可信栈的弹出与组合切换是同一次权威清单落盘：提交写到一半崩溃，恢复后弹且只弹一次。"""
        self._one_task()
        self._push_a_generation()
        self.assertEqual(len(self.store()["trusted"]), 2)
        code, out = self.cli(self.a, "--undo-last", "--reason", "emergency", fault={"commit:between": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        self.assertEqual(len(self.store()["pending"]), 1)
        self.cli(self.a, "--recover", "--reason", "re-1")
        manifest = self.store()
        self.assertEqual(manifest["pending"], [])
        self.assertEqual(len(manifest["trusted"]), 1, "恢复把切换与弹栈一起补齐")
        self.assertEqual(manifest["previousGood"], manifest["trusted"][-1])
        self.cli(self.a, "--recover", "--reason", "re-2")
        again = self.store()
        self.assertEqual(len(again["trusted"]), 1, "第二次恢复不再弹")
        self.assertEqual(again["generation"], manifest["generation"])

    def test_undo_last_refuses_to_commit_when_a_trusted_revision_object_is_damaged(self):
        self._one_task()
        self._push_a_generation()
        store = hot3.Store(self.run)
        manifest = self.store()
        rev = store.read_rev(self.task_id(self.a), manifest["tasks"][self.task_id(self.a)]["rev"])
        new_sha = next(iter(rev["delta"].values()))["new"]
        obj = store.object_path(new_sha)
        obj.chmod(0o644)
        data = bytearray(obj.read_bytes())
        data[-1] ^= 0x01
        obj.write_bytes(bytes(data))
        before = (self.run / "zusage.py").read_bytes(), (self.run / "turn-stats.js").read_bytes()
        code, report, out = self.run_json(self.a, ["--undo-last", "--reason", "emergency"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "CORRUPT", out)
        self.assertEqual(((self.run / "zusage.py").read_bytes(), (self.run / "turn-stats.js").read_bytes()), before,
                         "修订对象损坏：明确拒绝，不提交残缺组合")
        self.assertEqual(self.store()["generation"], manifest["generation"])
        self.assertEqual(len(self.store()["trusted"]), 2, "可信栈没有被消耗")

    def test_trusted_entries_say_whether_that_generation_was_ever_verified(self):
        """previousGood 的语义明确：可信栈记「上一代完整提交的组合」，每一代带着它生效时取证有没有全部通过；
        仅落盘、待验证的那一代不算「已通过运行验证」，紧急回退时照实报回到的是哪一种。"""
        self._one_task()                      # 第 1 代：取证通道不可达，只是落盘
        _write(self.b, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 61"))
        code, report, out = self.run_json(self.b, ["--reason", "b", "--files", "domain-git.cjs"])
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)   # 第 2 代：监督核回执通过
        self._push_a_generation()             # 第 3 代：把第 2 代换下、压进可信栈
        self.assertEqual([row.get("verified") for row in self.store()["trusted"]], [False, False, True])
        code, report, out = self.run_json(self.a, ["--undo-last", "--reason", "emergency"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)   # 渲染端通道不可达，只是落盘
        self.assertTrue(report["recovery"]["trusted"]["verified"], "回到的那一代当时是验证过的")
        self.assertEqual(report["recovery"]["trusted"]["generation"], 2)
        self.assertIn(b"cap: 61", (self.run / "domain-git.cjs").read_bytes())
        # 回到没有通过运行验证的那一代时如实说明（业务域回到旧代、监督核回执通过，所以结局是 ACTIVE）
        code, report, out = self.run_json(self.a, ["--undo-last", "--reason", "emergency"])
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        self.assertFalse(report["recovery"]["trusted"]["verified"])
        self.assertIn("没有通过运行验证", report["message"])


class Hot3CandidateOrderTests(Hot3Fixture):
    def _adopt(self):
        self.adopt(self.repo)
        self.a = self.wt("wt-a")

    def _late_candidate(self, clock_offset):
        """先冻结的旧意图（本进程）还在路上，后冻结的新意图已经提交：按冻结先后，旧意图必须 SUPERSEDED。
        整个用例的时钟钉死不动（clock_offset 让新意图冻结时时钟往回走）：两次冻结要么同一毫秒、要么新的反而更早。"""
        real_compose, fired, clock = hot3.compose, {"n": 0}, {"base": hot3.time.time(), "offset": 0.0}

        def fake_time():
            return clock["base"] + clock["offset"]
        _write(self.a, "zusage.py", _om(2))

        def newer_intent_commits():
            clock["offset"] = clock_offset   # 新意图冻结时时钟在往回走／停着不动
            _write(self.a, "zusage.py", _om(3))
            code, _report, out = self.run_json(self.a, ["--reason", "newer", "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
            clock["offset"] = 0.0

        def compose_then_newer_commits(*args, **kw):
            outcome = real_compose(*args, **kw)
            if fired["n"] == 0:
                fired["n"] += 1
                newer_intent_commits()
            return outcome
        with mock.patch.object(hot3.time, "time", fake_time), mock.patch.object(hot3, "compose", compose_then_newer_commits):
            code, report, out = self.run_json(self.a, ["--reason", "older", "--files", "zusage.py"])
        return code, report, out

    def test_candidate_order_follows_the_freeze_sequence_not_the_clock(self):
        """时钟回拨：后冻结的新意图已经激活，先冻结的旧意图晚到——不倒退。"""
        self._adopt()
        code, report, out = self._late_candidate(-1000.0)
        self.assertEqual(report["outcome"], "SUPERSEDED", out)   # 结局码沿用既有分类（待验证类，退出码 3）
        self.assertIn(b"OMEGA = 3", (self.run / "zusage.py").read_bytes())

    def test_candidates_frozen_in_the_same_instant_are_still_ordered(self):
        self._adopt()
        code, report, out = self._late_candidate(0.0)
        self.assertEqual(report["outcome"], "SUPERSEDED", out)
        self.assertIn(b"OMEGA = 3", (self.run / "zusage.py").read_bytes())
        store = hot3.Store(self.run)
        manifest = self.store()
        row = manifest["tasks"][self.task_id(self.a)]
        self.assertGreaterEqual(row["activeSeq"], 2, "任务记着最新一次发布意图的冻结序号")
        self.assertTrue(store.has(manifest["composition"]["files"]["zusage.py"]["sha"]))

    def test_deliberately_publishing_old_content_again_is_a_new_intent(self):
        """用户把工作树改回旧内容再发布：这是新的发布意图，不是晚到的旧候选。"""
        self._adopt()
        _write(self.a, "zusage.py", _om(2))
        code, _report, out = self.run_json(self.a, ["--reason", "v2", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        _write(self.a, "zusage.py", _om(3))
        self.run_json(self.a, ["--reason", "v3", "--files", "zusage.py"])
        _write(self.a, "zusage.py", _om(2))
        code, report, out = self.run_json(self.a, ["--reason", "restore", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertIn(b"OMEGA = 2", (self.run / "zusage.py").read_bytes())


if __name__ == "__main__":
    unittest.main()
