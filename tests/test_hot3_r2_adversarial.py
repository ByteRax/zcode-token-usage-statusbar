# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：对抗审查与多工作树审查里实测出来的场景（已接受的热修、联合回滚、点名范围部署、取证）。

已接受的外部热修在下一次重组时不再被静默丢掉；对转换产物的 --accept-drift 明确阻断；联合撤销不会把依赖方往前推；
撤销换下的那一代不进可信栈；点名范围部署不会把并发全量部署刚发布的范围外贡献退回去；
热主模块的旧证据不算「已加载」；忙时的非终态回执不当结论；回执里的在用摘要要对得上清单。
"""
import hashlib
import json
import os
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.test_hot3 import DOMAIN_GIT, PY_BASE, Hot3Fixture, _write, deploy_hot, hot3  # noqa: E402


def _om(value):
    return PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % value)


def _alpha(value):
    return PY_BASE.replace(b"ALPHA = 1", b"ALPHA = %d" % value)


def _after_compose(action):
    """包一层 compose：候选组合刚算完、还没进锁，这时让别的发布插队提交（确定性的先后，不靠 sleep）。"""
    real_compose, fired = hot3.compose, {"n": 0}

    def compose_then_peer_commits(*args, **kw):
        outcome = real_compose(*args, **kw)
        if fired["n"] == 0:
            fired["n"] += 1
            action()
        return outcome
    return mock.patch.object(hot3, "compose", compose_then_peer_commits), fired


class Hot3DriftTests(Hot3Fixture):
    def _hand_edit(self):
        _write(self.a, "zusage.py", _om(300))
        self.run_json(self.a, ["--reason", "a", "--files", "zusage.py"])
        _write(self.run, "zusage.py", (self.run / "zusage.py").read_bytes().replace(b"return 'base'", b"return 'hand edit'"))

    def test_accepted_external_bytes_survive_later_recompositions(self):
        self.adopt(self.repo)
        self.a, self.b, self.c = self.wt("wt-a"), self.wt("wt-b"), self.wt("wt-c")
        self._hand_edit()
        _write(self.b, "zusage.py", _alpha(8))
        code, report, out = self.run_json(self.b, ["--reason", "b", "--files", "zusage.py", "--accept-drift", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "zusage.py").read_bytes().count(b"'hand edit'"), 1)
        self.assertEqual(self.status(self.b)["recovery"]["drift"], [], "接受之后盘上字节与权威清单对得上")
        external = self.store()["tasks"][hot3.EXTERNAL_TASK]
        self.assertEqual(external["label"], "external")
        self.assertEqual(self.store()["composition"]["order"][-1], hot3.EXTERNAL_TASK, "「外部字节」排在全部任务之后")
        for step in ([lambda: _write(self.c, "turn-stats.js", b"var TS = 3;\n"),
                      lambda: self.run_json(self.c, ["--reason", "c", "--files", "turn-stats.js"])],
                     [lambda: self.run_json(self.b, ["--suspend", "--reason", "s"])],
                     [lambda: self.run_json(self.b, ["--resume", "--reason", "r"])],
                     [lambda: self.run_json(self.a, ["--rollback", "--reason", "rb"])]):
            for run in step:
                run()
            data = (self.run / "zusage.py").read_bytes()
            self.assertIn(b"'hand edit'", data, "已接受的热修没有在任何一次重组里被丢掉")
            self.assertEqual(self.status(self.c)["recovery"]["drift"], [])
        # 外部字节自己也能停用（= 放弃这份热修）
        code, report, out = self.run_json(self.c, ["--suspend", "external", "--reason", "drop-drift"])
        self.assertEqual(code, 3, out)
        self.assertNotIn(b"'hand edit'", (self.run / "zusage.py").read_bytes())

    def test_accept_drift_on_a_transform_product_is_refused_and_the_external_bytes_stay(self):
        self.adopt(self.repo)
        self.a = self.wt("wt-a")
        _write(self.a, "src/overlay/02-part-b.js", b"// part 02 top\nvar B = 1;\n\n// separator\nfunction keep() { return true; }\n\nvar TAIL = 0;\n")
        external = self.overlay.replace(b"var TAIL = 0;", b"var TAIL = 7;")
        _write(self.run, "overlay.js", external)
        _write(self.a, "turn-stats.js", b"var TS = 41;\n")
        code, report, out = self.run_json(self.a, ["--reason", "a", "--files", "turn-stats.js", "overlay.js",
                                                   "--accept-drift", "overlay.js"])
        self.assertEqual((code, report["outcome"]), (1, "UNVERIFIABLE_PRODUCT"), out)
        self.assertEqual((self.run / "overlay.js").read_bytes(), external, "外部字节原样保留，没有被重建的产物盖掉")
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 1;\n", "什么都没写")
        self.assertNotIn(hot3.EXTERNAL_TASK, self.store()["tasks"])


class Hot3AcceptDriftScopeTests(Hot3Fixture):
    """第一轮审查 R1-01／02／03：--accept-drift 不是「本树有没有增量」的附属品。没有增量也照样固化；等锁期间活动代变了
    要按新清单重新固化；固化不进去的文件明确拒绝；被停用的外部字节再接受一次是重新启用。"""
    HAND = b"    return 'hand edit'"

    def _hand_edit(self):
        _write(self.run, "zusage.py", (self.run / "zusage.py").read_bytes().replace(b"    return 'base'", self.HAND))

    def test_accept_drift_from_a_tree_with_nothing_to_publish_seals_the_hotfix(self):
        self.adopt(self.repo)
        self.a, self.c = self.wt("wt-a"), self.wt("wt-c")
        _write(self.a, "zusage.py", _om(300))
        self.run_json(self.a, ["--reason", "a", "--files", "zusage.py"])
        self._hand_edit()
        code, report, out = self.run_json(self.c, ["--reason", "take", "--accept-drift", "zusage.py"])
        self.assertEqual(code, 3, out)   # 早先：NO_CHANGE、退出码 0，热修没固化
        self.assertIn("只固化了接受的外部字节", report["message"])
        self.assertEqual(self.status(self.c)["recovery"]["drift"], [], "漂移清了")
        self.assertIn(hot3.EXTERNAL_TASK, self.store()["tasks"])
        self.assertIn(self.HAND, (self.run / "zusage.py").read_bytes())
        # 之后不带 --accept-drift 的部署不再被挡
        _write(self.c, "turn-stats.js", b"var TS = 3;\n")
        code, report, out = self.run_json(self.c, ["--reason", "c", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertIn(self.HAND, (self.run / "zusage.py").read_bytes())

    def test_accept_drift_from_a_clean_published_tree_keeps_that_tasks_contribution(self):
        self.adopt(self.repo)
        self.a = self.wt("wt-a")
        _write(self.a, "zusage.py", _om(300))
        self.run_json(self.a, ["--reason", "a", "--files", "zusage.py"])
        _write(self.a, "zusage.py", _om(1))   # 工作树还原到分叉点：本树没有要发布的增量
        self._hand_edit()
        before = self.store()["tasks"][self.task_id(self.a)]["rev"]
        code, report, out = self.run_json(self.a, ["--reason", "take", "--accept-drift", "zusage.py"])
        self.assertEqual(code, 3, out)
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"OMEGA = 300", data, "接受热修不借机把本任务的贡献退掉")
        self.assertIn(self.HAND, data)
        self.assertEqual(self.store()["tasks"][self.task_id(self.a)]["rev"], before)
        self.assertEqual(self.status(self.a)["recovery"]["drift"], [])

    def test_the_accepted_hotfix_is_resealed_after_the_pending_gate_forces_a_rebuild(self):
        self.adopt(self.repo)
        a, b, x = self.wt("wt-a"), self.wt("wt-b"), self.wt("wt-x")
        _write(a, "zusage.py", _om(300))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        _write(x, "turn-stats.js", b"var TS = 7;\n")   # X 的发布写完之后崩溃：事务留在未决、所有者已不在
        code, out = self.cli(x, "--reason", "x", "--files", "turn-stats.js", fault={"activate:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        self.assertEqual(len(self.store()["pending"]), 1)
        self._hand_edit()
        _write(b, "turn-stats.js", b"var TS = 7;\n")
        code, report, out = self.run_json(b, ["--reason", "take-hotfix", "--files", "turn-stats.js", "--accept-drift", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertEqual(self.store()["pending"], [], out)
        self.assertIn(hot3.EXTERNAL_TASK, self.store()["tasks"], "重算之后外部字节仍在向量里：" + report["message"])
        self.assertEqual([d["name"] for d in self.status(b)["recovery"]["drift"]], [], out)
        self.assertIn(self.HAND, (self.run / "zusage.py").read_bytes())
        code, report, out = self.run_json(b, ["--verify"])
        self.assertEqual(report["outcome"], "PASS", out)

    def test_accept_drift_refuses_files_it_cannot_seal_instead_of_doing_nothing(self):
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        _write(self.a, "token_rate.py", b"RATE = 1;\n")   # 任务新增的文件：不在基线里
        self.run_json(self.a, ["--reason", "add", "--files", "token_rate.py"])
        _write(self.run, "token_rate.py", b"RATE = 2  # hand edit\n")
        code, report, out = self.run_json(self.b, ["--reason", "take", "--accept-drift", "token_rate.py"])
        self.assertEqual((code, report["outcome"]), (1, "EXTERNAL_WRITE"), out)   # 早先：退出码 3，热修却没接受
        self.assertIn("任务新增的文件", report["message"])
        self.assertIn("运行目录没有被动过", report["message"])
        self.assertNotIn(hot3.EXTERNAL_TASK, self.store()["tasks"])
        self.assertEqual((self.run / "token_rate.py").read_bytes(), b"RATE = 2  # hand edit\n", "外部字节原样保留")
        # 任务删掉的基线文件被手改：候选里没有它，同样固化不进去
        _write(self.run, "token_rate.py", b"RATE = 1;\n")
        (self.a / "token_rate.py").unlink()
        self.run_json(a := self.a, ["--reason", "drop", "--files", "token_rate.py"])
        _write(self.b, "zusage.py", _om(5))
        _write(self.b, "turn-stats.js", b"var TS = 5;\n")
        (self.b / "turn-stats.js").unlink()   # B 的候选删掉基线文件 turn-stats.js（协议不删盘）
        _write(self.run, "turn-stats.js", b"var TS = 1; // hand edit\n")
        code, report, out = self.run_json(self.b, ["--reason", "b", "--files", "zusage.py", "turn-stats.js",
                                                   "--accept-drift", "turn-stats.js"])
        self.assertEqual((code, report["outcome"]), (1, "EXTERNAL_WRITE"), out)
        self.assertIn("已被任务删除", report["message"])
        self.assertNotIn(b"OMEGA = 5", (self.run / "zusage.py").read_bytes(), "一个字节都没写")

    def test_accepting_the_same_hotfix_again_reactivates_a_suspended_external_party(self):
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        _write(self.a, "zusage.py", _om(300))
        self.run_json(self.a, ["--reason", "a", "--files", "zusage.py"])
        self._hand_edit()
        self.run_json(self.b, ["--reason", "take", "--accept-drift", "zusage.py"])
        self.run_json(self.b, ["--suspend", "external", "--reason", "drop-drift"])   # 盘上回到活动组合：热修没了
        self.assertNotIn(self.HAND, (self.run / "zusage.py").read_bytes())
        self._hand_edit()   # 又有人手工打上同一份热修
        code, report, out = self.run_json(self.b, ["--reason", "take-again", "--accept-drift", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertEqual(self.store()["tasks"][hot3.EXTERNAL_TASK]["state"], "active", "早先：命令成功，外部字节仍是停用")
        self.assertEqual(self.status(self.b)["recovery"]["drift"], [])
        self.assertIn(self.HAND, (self.run / "zusage.py").read_bytes())


class Hot3HerdTests(Hot3Fixture):
    def test_a_deploy_pushed_back_fifteen_times_by_other_publishers_still_lands(self):
        """压力档（二十路并发）暴露：等锁期间别的发布每提交一次，这次就要按新基线重算一次。早先重算 12 次就报 STALE，
        而且每次重算之前指数退避、越睡越久——并发的一群里排在后面的那一个会被饿死。每一次重算都对应别人的一次提交，
        重算次数的上限不该比一群的规模还小，被别人的提交顶掉之后也不该退避。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        pushes, real_compose, state, sleeps = 15, hot3.compose, {"n": 0, "depth": 0}, []
        real_sleep = time.sleep

        def compose_then_a_peer_commits(*args, **kw):
            depth, state["depth"] = state["depth"], state["depth"] + 1
            try:
                outcome = real_compose(*args, **kw)
                if depth == 0 and state["n"] < pushes:   # 外层这次组合刚算完、还没进锁：另一棵树抢在前面提交（它自己的组合不再触发）
                    state["n"] += 1
                    _write(b, "turn-stats.js", b"var TS = %d;\n" % (state["n"] + 1))   # 基线是 var TS = 1：从 2 起，每次都是新内容
                    code, _report, out = self.run_json(b, ["--reason", "peer%d" % state["n"], "--files", "turn-stats.js"])
                    self.assertEqual(code, 3, out)
                return outcome
            finally:
                state["depth"] = depth

        def recording_sleep(seconds):
            sleeps.append(seconds)
            real_sleep(seconds)
        _write(a, "zusage.py", _om(77))
        with mock.patch.object(hot3, "compose", compose_then_a_peer_commits), mock.patch.object(hot3.time, "sleep", recording_sleep):
            code, report, out = self.run_json(a, ["--reason", "mine", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertEqual(state["n"], pushes, "确实被别的发布顶了这么多次")
        self.assertLessEqual(max(sleeps), 0.02, "被别人的提交顶掉之后只让一拍，不指数退避：" + str(sorted(set(sleeps))))
        self.assertIn(b"OMEGA = 77", (self.run / "zusage.py").read_bytes())
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual((report["outcome"], report["recovery"]["problems"]), ("PASS", []), out)


class Hot3JointRollbackTests(Hot3Fixture):
    """依赖方钉着被依赖任务的某个修订时，被依赖任务发不出新修订（规格 §12 的既有口径）。所以联合撤销的合法形态是：
    依赖方先有一版不依赖（或依赖更老修订）的修订，后来的修订才钉住对方。"""

    def _pinned(self, extra=()):
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        _write(self.b, "zusage.py", _om(100))   # B1：还不依赖 A
        self.run_json(self.b, ["--reason", "b1", "--files", "zusage.py"])
        _write(self.a, "zusage.py", _alpha(10))
        self.run_json(self.a, ["--reason", "a1", "--files", "zusage.py"])
        _write(self.a, "zusage.py", _alpha(20))
        self.run_json(self.a, ["--reason", "a2", "--files", "zusage.py"])
        for index, omega in enumerate(extra or (200,)):
            _write(self.b, "zusage.py", _om(omega))   # B2（B3…）：从这一版起依赖 A 的 A20
            code, _report, out = self.run_json(self.b, ["--reason", "b%d" % (index + 2), "--depends", "wt-a", "--files", "zusage.py"])
            self.assertEqual(code, 3, out)

    def test_a_joint_rollback_takes_both_sides_back_to_the_older_compatible_revisions(self):
        self._pinned()
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--with-dependents"])
        self.assertEqual(code, 3, out)
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 10", data)
        self.assertIn(b"OMEGA = 100", data, "依赖方回到它更老的、不依赖 A20 的那一版")
        self.assertEqual(sorted(report["recovery"]["joint"]), sorted([self.task_id(self.a), self.task_id(self.b)]))
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--with-dependents"])
        self.assertEqual(report["outcome"], "NO_PREVIOUS", out)

    def test_a_joint_rollback_never_pushes_a_dependent_forward(self):
        self._pinned((200, 300))
        self.run_json(self.b, ["--rollback", "--reason", "rb-b"])   # B 自己退了一步：B 的 previous 指针现在指着更新的 B300
        self.assertIn(b"OMEGA = 200", (self.run / "zusage.py").read_bytes())
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--with-dependents"])
        self.assertEqual(code, 3, out)
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 10", data)
        self.assertIn(b"OMEGA = 100", data, "依赖方回到更老的那一版，不是被推回它刚退掉的 B300")
        self.assertNotIn(b"OMEGA = 300", data)

    def test_a_dependent_without_a_compatible_older_revision_blocks_the_joint_rollback(self):
        """依赖方生效过的修订都依赖这次要退掉的修订：联合事务不成立，如实说清，什么都不动。"""
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        _write(self.a, "zusage.py", _alpha(10))
        self.run_json(self.a, ["--reason", "a1", "--files", "zusage.py"])
        _write(self.a, "zusage.py", _alpha(20))
        self.run_json(self.a, ["--reason", "a2", "--files", "zusage.py"])
        for index, omega in enumerate((100, 200)):
            _write(self.b, "zusage.py", _om(omega))
            self.run_json(self.b, ["--reason", "b%d" % index, "--depends", "wt-a", "--files", "zusage.py"])
        generation = self.store()["generation"]
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--with-dependents"])
        self.assertEqual((code, report["outcome"]), (1, "BLOCKED_DEPENDENCY"), out)
        self.assertIn("没有与联合结果兼容的更老修订", report["message"], out)
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 20", data)
        self.assertIn(b"OMEGA = 200", data)
        self.assertEqual(self.store()["generation"], generation)

    def test_rollback_does_not_put_the_rejected_generation_on_the_trusted_stack(self):
        self.adopt(self.repo)
        self.a = self.wt("wt-a")
        for value in (61, 62):
            _write(self.a, "zusage.py", _alpha(value))
            self.run_json(self.a, ["--reason", "a%d" % value, "--files", "zusage.py"])
        self.assertEqual([row["generation"] for row in self.store()["trusted"]], [0, 1])
        self.run_json(self.a, ["--rollback", "--reason", "rb"])
        self.assertIn(b"ALPHA = 61", (self.run / "zusage.py").read_bytes())
        self.assertEqual([row["generation"] for row in self.store()["trusted"]], [0, 1], "被否定的第 2 代没有进可信栈")
        generation = self.store()["generation"]
        code, report, out = self.run_json(self.a, ["--undo-last", "--reason", "emergency"])
        self.assertEqual(report["outcome"], "EQUIVALENT", out)
        self.assertIn(b"ALPHA = 61", (self.run / "zusage.py").read_bytes(), "刚被撤销的修订没有借紧急回退复活")
        self.assertEqual(self.store()["generation"], generation, "等效的回退不建代")
        self.assertEqual([row["generation"] for row in self.store()["trusted"]], [0, 1], "什么都没变的回退不消耗可信栈")
        # 停用之后紧急回退：把任务带回来（停用换下的那一代在栈里）
        self.run_json(self.a, ["--suspend", "--reason", "s"])
        self.run_json(self.a, ["--undo-last", "--reason", "emergency"])
        self.assertEqual(self.store()["tasks"][self.task_id(self.a)]["state"], "active")


class Hot3ScopedDeployTests(Hot3Fixture):
    def test_a_scoped_deploy_keeps_what_a_concurrent_full_deploy_published_outside_its_scope(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(31))
        _write(a, "turn-stats.js", b"var TS = 31;\n")
        self.run_json(a, ["--reason", "full", "--files", "zusage.py", "turn-stats.js"])
        _write(a, "zusage.py", _om(32))
        _write(a, "turn-stats.js", b"var TS = 32;\n")

        def full_deploy_commits_first():
            code, _report, out = self.run_json(a, ["--reason", "newer", "--files", "zusage.py", "turn-stats.js"])
            self.assertEqual(code, 3, out)
        patch, fired = _after_compose(full_deploy_commits_first)
        real_seq, seqs = hot3.next_freeze_seq, []

        def newest_intent_first(store, task_id):   # 点名部署 P 是更新的一次发布意图（冻结序号更大）
            seqs.append(task_id)
            return 10 ** 6 if len(seqs) == 1 else real_seq(store, task_id)
        with patch, mock.patch.object(hot3, "next_freeze_seq", newest_intent_first):
            code, report, out = self.run_json(a, ["--reason", "scoped", "--files", "zusage.py"])
        self.assertEqual(fired["n"], 1)
        self.assertIn(report["outcome"], ("EQUIVALENT", "STAGED_OFFLINE"), out)
        self.assertNotEqual(report["outcome"], "SUPERSEDED", out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 32;\n", "并发全量部署刚发布的范围外贡献没有被退回")
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(32))
        rev = self.store()["composition"]["tasks"][self.task_id(a)]
        self.assertEqual(sorted(hot3.Store(self.run).read_rev(self.task_id(a), rev)["delta"]), ["turn-stats.js", "zusage.py"])

    def test_an_older_empty_candidate_cannot_retire_a_newer_active_revision(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(33))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        (a / "zusage.py").write_bytes(PY_BASE)   # 工作树还原到分叉点：空候选（贡献退栈）

        def newer_revision_commits():
            _write(a, "zusage.py", _om(34))
            self.run_json(a, ["--reason", "newer", "--files", "zusage.py"])
        patch, fired = _after_compose(newer_revision_commits)
        with patch:
            code, report, out = self.run_json(a, ["--reason", "older", "--files", "zusage.py"])
        self.assertEqual(fired["n"], 1)
        self.assertEqual(report["outcome"], "SUPERSEDED", out)
        self.assertIn(b"OMEGA = 34", (self.run / "zusage.py").read_bytes())

    def test_undo_last_whose_plan_went_stale_reports_stale_and_writes_nothing(self):
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        _write(self.a, "zusage.py", _alpha(71))
        self.run_json(self.a, ["--reason", "a", "--files", "zusage.py"])
        _write(self.b, "turn-stats.js", b"var TS = 71;\n")
        self.run_json(self.b, ["--reason", "b", "--files", "turn-stats.js"])
        _write(self.b, "zusage.py", _om(72))
        self.run_json(self.b, ["--reason", "b2", "--files", "zusage.py"])

        def another_task_publishes():
            _write(self.b, "turn-stats.js", b"var TS = 73;\n")
            code, _report, out = self.run_json(self.b, ["--reason", "b3", "--files", "turn-stats.js"])
            self.assertEqual(code, 3, out)
        patch, fired = _after_compose(another_task_publishes)
        with patch:
            code, report, out = self.run_json(self.a, ["--undo-last", "--reason", "emergency"])
        self.assertEqual(fired["n"], 1)
        self.assertEqual((code, report["outcome"]), (1, "STALE"), out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 73;\n", "没有回到一个从没可信过的组合")
        self.assertIn(b"ALPHA = 71", (self.run / "zusage.py").read_bytes())


class Hot3EvidenceTests(Hot3Fixture):
    MODULE = "plugin-storage.cjs"

    def _with_host_evidence(self, **patch):
        original = self.sup.evidence

        def evidence(run_dir=None):
            return dict(original(run_dir), **patch)
        return mock.patch.object(self.sup, "evidence", evidence)

    def _digest(self, data):
        return hashlib.sha256(data).hexdigest()

    def test_stale_main_module_evidence_is_not_treated_as_loaded(self):
        """A→B→A：盘上的旧证据恰好等于这次要部署的字节，但它是动盘之前写下的——不算「已加载」。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        first, second = b'"use strict";\nmodule.exports = { v: 1 };\n', b'"use strict";\nmodule.exports = { v: 2 };\n'
        third = b'"use strict";\nmodule.exports = { v: 3 };\n'
        _write(a, self.MODULE, first)
        code, report, out = self.run_json(a, ["--reason", "v1", "--files", self.MODULE])
        self.assertEqual(code, 3, out)
        _write(a, self.MODULE, second)
        stale = {"writtenAt": int(time.time() * 1000) - 3600 * 1000, "loaded": {"hot": {self.MODULE: self._digest(first)}}}
        with self._with_host_evidence(**stale):   # 宿主没换新（或没重写证据）：盘上仍是动盘之前的证据
            code, report, out = self.run_json(a, ["--reason", "v2", "--files", self.MODULE])
            self.assertEqual(report["evidence"]["mainModules"]["state"], "UNVERIFIED", out)
            code, report, out = self.run_json(a, ["--rollback", "--reason", "back"])
            self.assertEqual(report["outcome"], "UNVERIFIED", "回滚到 A：旧证据恰好等于目标字节，但它是动盘之前写下的")
            self.assertEqual(report["evidence"]["mainModules"]["state"], "UNVERIFIED", out)
        self.assertIn(first, (self.run / self.MODULE).read_bytes())
        # 动盘之后写出的证据、摘要对得上：才算已加载
        fresh = {"writtenAt": int(time.time() * 1000) + 1000, "loaded": {"hot": {self.MODULE: self._digest(third)}}}
        with self._with_host_evidence(**fresh):
            _write(a, self.MODULE, third)
            code, report, out = self.run_json(a, ["--reason", "v3", "--files", self.MODULE])
        self.assertEqual(report["evidence"]["mainModules"]["state"], "VERIFIED", out)
        self.assertEqual(report["outcome"], "ACTIVE", out)

    def test_main_modules_are_offline_at_once_when_the_host_is_not_running(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, self.MODULE, b'"use strict";\nmodule.exports = { v: 9 };\n')
        began = time.time()
        with mock.patch.object(deploy_hot, "live_supervisor", lambda run_dir, alive=None: None):
            code, report, out = self.run_json(a, ["--reason", "v", "--files", self.MODULE, "--wait", "3"])
        self.assertLess(time.time() - began, 2.0, "宿主没在跑：不白等取证窗")
        self.assertEqual(report["evidence"]["mainModules"]["state"], "OFFLINE", out)
        self.assertEqual(report["outcome"], "STAGED_OFFLINE", out)

    def _write_receipt(self, tx_id, state, files, digest=None):
        path = self.run / ".main-gen" / "receipts" / (tx_id + ".json")
        path.parent.mkdir(parents=True, exist_ok=True)
        row = {"schema": 1, "group": "git", "transactionId": tx_id, "state": state,
               "at": int(time.time() * 1000), "runtimeInstanceId": self.sup.instance, "epoch": 1}
        if digest:
            row["digest"] = digest
        path.write_text(json.dumps(row), encoding="utf-8")

    def test_a_busy_receipt_is_not_a_conclusion_the_supervisor_rewrites_it(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        self.sup.receipts = False
        real_publish, real_read = self.sup.publish, self.sup.evidence
        polls = {"n": 0}

        def publish(target_dir, group, files, **kw):
            res = real_publish(target_dir, group, files, **kw)   # 监督核其实已经换代……
            self._write_receipt(kw["transaction_id"], "DEFERRED_BUSY", files)   # ……但先落了一张「忙」的回执
            return res

        def read(run_dir=None):
            polls["n"] += 1
            if polls["n"] >= 3:   # 随后的核对里监督核把回执改写成终态
                for path in (self.run / ".main-gen" / "receipts").glob("tx-*.json"):
                    row = json.loads(path.read_text(encoding="utf-8"))
                    if row["state"] == "DEFERRED_BUSY":
                        row["state"] = "ACTIVE"
                        path.write_text(json.dumps(row), encoding="utf-8")
            return real_read(run_dir)
        self.sup.publish = publish
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 91"))
        with mock.patch.object(deploy_hot, "_publish_domain_ready", publish), \
                mock.patch.object(deploy_hot, "_read_gen_evidence", read), \
                mock.patch.object(deploy_hot, "live_supervisor", lambda run_dir, alive=None: read(run_dir)):
            code, report, out = self.run_json(a, ["--reason", "busy", "--files", "domain-git.cjs", "--wait", "2"])
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        self.assertEqual(report["evidence"]["domains"]["git"]["receipt"]["state"], "ACTIVE")

    def test_a_success_receipt_whose_digest_is_not_ours_is_only_unverified(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        real_publish, real_read = self.sup.publish, self.sup.evidence

        def publish(target_dir, group, files, **kw):
            self._write_receipt(kw["transaction_id"], "ACTIVE", files, digest="f" * 64)   # 回执记的在用摘要不是这次清单的
            return real_publish(target_dir, group, files, **kw)
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 92"))
        with mock.patch.object(deploy_hot, "_publish_domain_ready", publish), \
                mock.patch.object(deploy_hot, "_read_gen_evidence", lambda run_dir: real_read(run_dir)), \
                mock.patch.object(deploy_hot, "live_supervisor", lambda run_dir, alive=None: real_read(run_dir)):
            code, report, out = self.run_json(a, ["--reason", "mismatch", "--files", "domain-git.cjs"])
        self.assertEqual((code, report["outcome"]), (3, "UNVERIFIED"), out)
        self.assertIn("digestMismatch", report["evidence"]["domains"]["git"])

    def test_a_receipt_without_a_comparable_host_instance_is_not_strong_evidence(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        real_publish = self.sup.publish

        def publish(target_dir, group, files, **kw):
            self._write_receipt(kw["transaction_id"], "ACTIVE", files)   # 别的宿主实例写的回执
            path = self.run / ".main-gen" / "receipts" / (kw["transaction_id"] + ".json")
            row = json.loads(path.read_text(encoding="utf-8"))
            row["runtimeInstanceId"] = "inst-OTHER"
            path.write_text(json.dumps(row), encoding="utf-8")
            return real_publish(target_dir, group, files, **kw)
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 93"))
        real_read = self.sup.evidence
        with mock.patch.object(deploy_hot, "_publish_domain_ready", publish), \
                mock.patch.object(deploy_hot, "_read_gen_evidence", lambda run_dir: None), \
                mock.patch.object(deploy_hot, "live_supervisor", lambda run_dir, alive=None: real_read(run_dir)):
            code, report, out = self.run_json(a, ["--reason", "noevidence", "--files", "domain-git.cjs"])
        self.assertEqual((code, report["outcome"]), (3, "UNVERIFIED"), out)
        self.assertIn("unverifiedReceipt", report["evidence"]["domains"]["git"])

    def test_active_reports_how_many_windows_have_not_switched_yet(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "src/overlay/02-part-b.js", b"// part 02 top\nvar B = 81;\n\n// separator\nfunction keep() { return true; }\n\nvar TAIL = 0;\n")
        product, _err = deploy_hot.assemble_bundle_from_tree(a, "overlay.js")
        expected = self._digest(product)   # 取证行带的是页面里实际加载的完整摘要

        def renderer(node, port):
            return True, [{"url": "http://host/p1", "digest": expected, "gen": 2},
                          {"url": "http://host/p2", "digest": "000000000000", "gen": 1}]
        code, report, out = self.run_json(a, ["--reason", "win", "--files", "overlay.js"], renderer=renderer)
        self.assertEqual(report["outcome"], "ACTIVE", out)
        self.assertEqual(report["evidence"]["renderer"]["windows"]["pending"], ["http://host/p2"])
        self.assertIn("1 个已换、1 个未换", report["message"], out)


class Hot3RequestRecordTests(Hot3Fixture):
    def _key(self, wt, request_id, operation="deploy"):
        ident = hot3.task_identity(wt) or {}
        return hot3.request_key(target_id=self.store()["targetId"], repo_id=ident.get("repoId"),
                                caller_task_id=ident.get("taskId"), subject_task_id=ident.get("taskId"),
                                operation=operation, request_id=request_id)

    def test_a_request_record_that_points_at_someone_elses_transaction_is_not_trusted(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        store = hot3.Store(self.run)
        _write(a, "turn-stats.js", b"var TS = 91;\n")
        self.run_json(a, ["--reason", "first", "--request-id", "real-1", "--files", "turn-stats.js"])
        tx_id = self.store()["head"]
        # 另一个请求的声明指着别人的事务：对不上号，不拿它当「执行过」的凭据
        key = self._key(a, "forged")
        store.write_request({"schema": hot3.REQUEST_SCHEMA, "requestKey": key, "requestId": "forged", "operation": "deploy",
                             "subjectTaskId": self.task_id(a), "fingerprint": None, "state": "COMMITTED", "txId": tx_id,
                             "result": {"schema_version": "x", "outcome": "ACTIVE", "kind": "ok", "message": "别人的"}})
        _write(a, "turn-stats.js", b"var TS = 92;\n")
        code, report, out = self.run_json(a, ["--reason", "real", "--request-id", "forged", "--files", "turn-stats.js"])
        self.assertFalse(report.get("replayed"), out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 92;\n", "真正的部署照常执行")

    def test_a_request_record_with_a_malformed_result_is_a_stable_error_not_a_crash(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        store = hot3.Store(self.run)
        _write(a, "turn-stats.js", b"var TS = 90;\n")
        self.run_json(a, ["--reason", "first", "--files", "turn-stats.js"])   # 登记任务身份
        key = self._key(a, "broken")
        _write(a, "turn-stats.js", b"var TS = 91;\n")
        for index, result in enumerate(({"outcome": "ACTIVE"}, {"kind": "ok"}, "not a dict")):
            store.write_request({"schema": hot3.REQUEST_SCHEMA, "requestKey": key, "requestId": "broken", "operation": "deploy",
                                 "subjectTaskId": self.task_id(a), "fingerprint": None, "state": "COMMITTED",
                                 "txId": "tx-" + "0" * 24, "result": result})
            code, report, out = self.run_json(a, ["--reason", "x", "--request-id", "broken", "--files", "turn-stats.js"])
            self.assertEqual((code, report["outcome"]), (1, "REQUEST_UNKNOWN"), "第 %d 种坏缓存" % index)
            self.assertNotIn("Traceback", out)
            self.assertFalse(report["replayed"])
            self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 90;\n", "什么都没执行")

    def test_an_invalid_request_id_is_refused_before_anything_is_registered(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        uuid_file = Path(self._git(a, "rev-parse", "--absolute-git-dir")) / hot3.UUID_FILE
        _write(a, "zusage.py", _om(5))
        code, report, out = self.run_json(a, ["--reason", "x", "--request-id", "../../x y", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (1, "ABORTED"), out)
        self.assertFalse(uuid_file.exists(), "非法参数不留任何文件（先于任务登记）")
        self.assertNotIn(hot3.task_identity(a, transient=True)["taskId"], self.store()["tasks"])
        for bad in ("NUL", "con", "Aux.txt", "COM1", "lpt9.log"):   # Windows 的保留设备名：按请求号命名的旧记录文件会落到设备上
            with self.subTest(request_id=bad):
                code, report, out = self.run_json(a, ["--reason", "x", "--request-id", bad, "--files", "zusage.py"])
                self.assertEqual((code, report["outcome"]), (1, "ABORTED"), out)
                self.assertIn("设备名", report["message"], out)
        self.assertFalse(uuid_file.exists())
        self.run_json(a, ["--reason", "ok", "--files", "zusage.py"])
        for argv in (["--rollback", "--reason", "x", "--request-id", "../../x y"],
                     ["--suspend", "--reason", "x", "--request-id", "a" * 65],
                     ["--resume", "--reason", "x", "--request-id", "a" * 65],
                     ["--undo-last", "--reason", "x", "--request-id", "a" * 65]):
            code, report, out = self.run_json(a, argv)
            self.assertEqual((code, report["outcome"]), (1, "ABORTED"), out)

    def test_request_ids_differing_only_by_case_are_distinct_requests(self):
        real = os.path.realpath(str(self.run / "probe-case"))
        _write(self.run, "probe-case", b"x")
        swapped = real.swapcase()
        if not (os.path.exists(swapped) and os.path.samefile(real, swapped)):
            self.skipTest("这个卷区分大小写：不存在同名的歧义")
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "turn-stats.js", b"var TS = 11;\n")
        code, _report, out = self.run_json(a, ["--reason", "a", "--request-id", "Foo", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        _write(a, "turn-stats.js", b"var TS = 22;\n")
        code, report, out = self.run_json(a, ["--reason", "a", "--request-id", "foo", "--files", "turn-stats.js"])
        self.assertFalse(report["replayed"], out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 22;\n")

    def test_a_dry_run_of_an_already_committed_request_says_so(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "turn-stats.js", b"var TS = 33;\n")
        self.run_json(a, ["--reason", "a", "--request-id", "d", "--files", "turn-stats.js"])
        code, report, out = self.run_json(a, ["--request-id", "d", "--files", "turn-stats.js", "--dry-run"])
        self.assertTrue(report["replayed"], out)
        self.assertTrue(report["dry_run"])
        self.assertTrue(report["message"].startswith("干跑（不写盘）：这个 --request-id 已提交过"), out)


if __name__ == "__main__":
    unittest.main()
