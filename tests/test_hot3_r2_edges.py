# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：补在第二批之后的边角（审查清单里剩下没有专属用例的几条）。

激活历史截断永远留下最老的一条；移除任务新增文件时崩溃后旧代仍完整；运行文件替换前 fsync；请求结果写不成不改变
已提交部署的结局；失败补偿重新发布回滚清单后有界地等监督核结论、等不到如实说「待确认」。
"""
import json
import os
import stat
import subprocess
import sys
import time
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.test_hot3 import DOMAIN_GIT, PY_BASE, Hot3Fixture, _write, coordinator, deploy_hot, hot3  # noqa: E402


def _om(value):
    return PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % value)


class Hot3HistoryEdgeTests(Hot3Fixture):
    def test_activation_history_truncation_keeps_the_oldest_entry(self):
        """发布次数超过历史深度之后：最老那条永远留着——点名回到最老一版再撤销是 NO_PREVIOUS，不会往前跳；
        点名回到被截掉的中段修订时，能证明比它更老的只有留下来的最老那条。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        co = coordinator(self.run, tool_dir=a, wait=0, evidence=lambda n, p: (False, "x"), pids=lambda: None)
        cur = self.store()
        task = "f" * 32
        revs = ["r%016x" % index for index in range(70)]
        for index, rev in enumerate(revs):   # 70 次激活（内存里走真实的清单切换）
            comp = dict(cur["composition"], tasks={task: rev}, order=[task])
            comp["vectorDigest"], comp["contentDigest"] = hot3.composition_digests(comp)
            co._apply_commit(cur, {"txId": "tx-" + ("%024x" % index), "kind": "deploy", "composition": comp,
                                   "vectorChange": {task: {"rev": rev, "state": "active"}}})
        row = cur["tasks"][task]
        history = [item["rev"] for item in row["history"]]
        self.assertEqual(len(history), hot3.HISTORY_KEEP)
        self.assertEqual(history[0], revs[0], "最老的一条留着")
        self.assertEqual(history[-1], revs[69])
        older = co._older_revisions(row)
        self.assertEqual(older[0], revs[68])
        self.assertEqual(older[-1], revs[0])
        self.assertNotIn(revs[1], older, "中段被截掉的修订不在历史上")
        row["rev"] = revs[0]   # 点名 --to 回到最老一版
        self.assertIsNone(co._previous_revision(row))
        row["rev"] = "r" + "0" * 15 + "1"   # 点名回到一个被截掉的中段修订
        self.assertEqual(co._previous_revision(row), revs[0])


    def _legacy_rows(self, a):
        """把任务行剥成旧版形状：没有激活历史、没有修订标记账，previous 指针记的是「刚离开的那一版」。"""
        store = hot3.Store(self.run)
        cur = store.load()
        task = cur["tasks"][self.task_id(a)]
        revs = [item["rev"] for item in task["history"]]
        task.pop("history"), task.pop("activated")
        task["previous"] = revs[-2]
        cur.pop("revMarkers")
        store.save(cur)
        for path in (store.root / "revs").rglob("*.activated"):
            path.unlink()
        return revs

    def test_a_task_from_an_older_manifest_can_still_roll_back_step_by_step(self):
        """第一轮审查 R1-05：旧版清单没有激活历史。第一次撤销按 previous 指针退一步之后，历史里只有这一条，
        更早生效过的修订就只能 --to 点名才到得了。现在旧版任务在新版下第一次提交时按事务日志把历史补齐。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        revs = []
        for value in (10, 20, 30):
            _write(a, "zusage.py", PY_BASE.replace(b"ALPHA = 1", b"ALPHA = %d" % value))
            code, _report, out = self.run_json(a, ["--reason", "a%d" % value, "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
            revs.append(self.store()["tasks"][self.task_id(a)]["rev"])
        self.assertEqual(self._legacy_rows(a), revs)
        for expected in (revs[1], revs[0]):
            code, report, out = self.run_json(a, ["--rollback", "self", "--reason", "rb"])
            self.assertEqual(report["outcome"], "STAGED_OFFLINE", out)
            self.assertEqual(self.store()["tasks"][self.task_id(a)]["rev"], expected, out)
        history = [item["rev"] for item in self.store()["tasks"][self.task_id(a)]["history"]]
        self.assertEqual(history[:3], revs, "历史按生效先后补齐（其后是这一次回到 A10 的激活记录）")
        self.assertEqual(history[3:], [revs[0]])
        code, report, out = self.run_json(a, ["--rollback", "self", "--reason", "rb"])
        self.assertEqual(report["outcome"], "NO_PREVIOUS", out)


class Hot3RevisionIdentityTests(Hot3Fixture):
    """修订号是内容身份：任务、分叉点、增量、依赖、ABI、构建指纹、范围。冻结那一刻的主干顶只作留痕，不进身份。"""

    def test_a_revision_keeps_its_id_when_an_unrelated_commit_lands_on_main(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(41))
        code, _report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        store = hot3.Store(self.run)
        task = self.task_id(a)
        first = self.store()["tasks"][task]["rev"]
        fork_base = store.read_rev(task, first)["fork"]["base"]
        # 主干上有了一个与本任务无关的提交：本工作树的分叉点没变
        _write(self.repo, "docs-unrelated.txt", b"unrelated\n")
        self._git(self.repo, "add", "docs-unrelated.txt")
        self._git(self.repo, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "main moves on")
        code, report, out = self.run_json(a, ["--reason", "again", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (0, "EQUIVALENT"), out)   # 同一个修订、同一份组合：等效，不建代
        row = self.store()["tasks"][task]
        self.assertEqual(row["rev"], first, "同一份增量冻结得到同一个修订号")
        self.assertEqual(len(row["history"]), 1, "没有多出一条激活历史")
        frozen = hot3.freeze_revision(store, deploy_hot, a, task, ["zusage.py"], tool_dir=a)
        self.assertEqual((frozen["rev"], frozen["fork"]["base"]), (first, fork_base))
        self.assertNotIn("main", frozen["fork"], "冻结那一刻的主干顶不再写进修订")

    def test_a_revision_named_by_the_earlier_rule_is_reused_not_duplicated(self):
        """早先的规则把冻结时的主干顶也算进了修订号：内容相同、只是旧规则命名的修订要沿用，不另造一个同内容的新号。"""
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        task = "e" * 32
        body = {"schema": hot3.SCHEMA, "taskId": task, "fork": {"base": "b" * 40, "main": "m" * 40}, "delta": {}, "products": {},
                "depends": {}, "abi": hot3.ABI, "build": {}, "scope": []}
        legacy = "r" + hot3.content_digest(dict(body, frozenAt=1))[:16]   # 旧规则：主干顶也在身份里
        store.write_json(store.rev_path(task, legacy), dict(body, rev=legacy, frozenAt=1))
        self.assertEqual(hot3.revision_name(store, task, dict(body, fork={"base": "b" * 40})), legacy, "新修订不写主干顶，也认得它")
        self.assertEqual(hot3.revision_name(store, task, dict(body, frozenAt=2)), legacy)
        self.assertEqual(hot3.revision_name(store, task, dict(body, frozenAt=3, freezeSeq=7)), legacy)
        self.assertEqual(hot3.revision_name(store, task, dict(body, fork={"base": "b" * 40, "main": "z" * 40})), legacy,
                         "主干顶变了、内容没变：还是同一个修订")
        fresh = dict(body, delta={"zusage.py": {"kind": "plain", "op": "modify", "base": "1" * 64, "new": "2" * 64}})
        self.assertNotEqual(hot3.revision_name(store, task, fresh), legacy)
        self.assertNotIn(hot3.revision_name(store, task, fresh), (None, ""))
        # 盘上已有按现行规则命名的修订：不再扫旧账
        current = hot3.revision_name(store, task, fresh)
        store.write_json(store.rev_path(task, current), dict(fresh, rev=current))
        self.assertEqual(hot3.revision_name(store, task, dict(fresh, fork={"base": "b" * 40, "main": "q" * 40})), current)

    def test_an_adopted_legacy_name_survives_the_refresh_that_reusing_it_causes(self):
        """沿用的旧号真的按这个号落盘之后（复用已有修订时会刷新文件的修改时刻）：再冻结同一份内容，仍然沿用它，
        不另起一个同内容的新号。早先只沿用得了一次：刷新过的文件落到了时刻标记之后，下一次就找不到了。"""
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        task = "d" * 32
        body = {"schema": hot3.SCHEMA, "taskId": task, "fork": {"base": "b" * 40}, "delta": {}, "products": {},
                "depends": {}, "abi": hot3.ABI, "build": {}, "scope": []}
        legacy = "r" + hot3.content_digest(dict(body, frozenAt=1, fork={"base": "b" * 40, "main": "m" * 40}))[:16]
        store.write_json(store.rev_path(task, legacy), dict(body, rev=legacy, frozenAt=1))
        for seq in (21, 22, 23):
            name = hot3.revision_name(store, task, dict(body, frozenAt=100 + seq, freezeSeq=seq))
            self.assertEqual(name, legacy, "第 %d 次冻结同一份内容" % (seq - 20))
            store.put_rev(dict(body, rev=name, frozenAt=100 + seq, freezeSeq=seq))   # freeze_revision 落盘的那一步

    def test_the_timestamp_marker_follows_even_when_its_own_timestamp_cannot_be_changed(self):
        """沿用的旧号被重新冻结复用、标记文件的修改时刻却改不了：原子地换一份新的标记（修改时刻是此刻）。
        留着旧标记的话它早于刷新过的修订，下一次只扫它之前的文件，找不到这一份、另起新号。"""
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        task = "c" * 32
        body = {"schema": hot3.SCHEMA, "taskId": task, "fork": {"base": "b" * 40}, "delta": {}, "products": {},
                "depends": {}, "abi": hot3.ABI, "build": {}, "scope": []}
        legacy = "r" + hot3.content_digest(dict(body, frozenAt=1, fork={"base": "b" * 40, "main": "m" * 40}))[:16]
        store.write_json(store.rev_path(task, legacy), dict(body, rev=legacy, frozenAt=1))
        self.assertEqual(hot3.revision_name(store, task, dict(body, frozenAt=41)), legacy)
        real_utime = os.utime

        def stubborn(path, *args, **kw):
            if str(path).endswith(hot3.LEGACY_FLOOR):
                raise OSError("utime not permitted")
            return real_utime(path, *args, **kw)
        with mock.patch.object(hot3.os, "utime", stubborn):
            store.put_rev(dict(body, rev=legacy, frozenAt=142, freezeSeq=42))   # 冻结落盘的那一步：修订刷新了，标记改不动
        marker = store.root / "revs" / task / hot3.LEGACY_FLOOR
        self.assertTrue(marker.is_file(), "标记还在")
        self.assertGreaterEqual(marker.stat().st_mtime, store.rev_path(task, legacy).stat().st_mtime, "标记不早于刷新过的修订")
        self.assertEqual(hot3.revision_name(store, task, dict(body, frozenAt=243)), legacy, "下一次仍然沿用它")


class Hot3CompositionOrderTests(Hot3Fixture):
    def test_dependency_order_wins_over_fork_ancestry_in_both_directions(self):
        """组合顺序：有依赖关系的任务对不按分叉点换位——依赖方永远在被依赖方之后，哪怕它的分叉点更老
        （只挡一个方向的话，这种情形下依赖方会被挪到前面）。没有依赖关系时，分叉点老的排前面。"""
        revs = {"A": {"depends": {}, "fork": {"base": "c1"}}, "B": {"depends": {"A": "ra"}, "fork": {"base": "c0"}}}
        older = {("c0", "c1")}   # (祖先, 后代)：B 的分叉点 c0 比 A 的分叉点 c1 更老
        host = types.SimpleNamespace(git_is_ancestor=lambda repo, a, b: (a, b) in older)
        order = lambda: [task for task, _ in hot3.ordered_revs(revs, host, "repo")]
        hot3._FORK_ORDER.clear()
        self.assertEqual(order(), ["A", "B"], "B 依赖 A：B 排在 A 之后，分叉点更老也一样")
        revs["B"]["depends"] = {}
        hot3._FORK_ORDER.clear()
        self.assertEqual(order(), ["B", "A"], "没有依赖：分叉点老的 B 排在前面（任务号上 A 更小也不管）")
        revs["B"]["depends"] = {"A": "ra"}
        revs["A"]["fork"]["base"], revs["B"]["fork"]["base"] = "c0", "c1"   # 换成 A 的分叉点更老：依赖方 B 更新
        hot3._FORK_ORDER.clear()
        self.assertEqual(order(), ["A", "B"])
        revs["A"]["depends"], revs["B"]["depends"] = {"B": "rb"}, {}        # 反过来 A 依赖 B：A 排在 B 之后
        hot3._FORK_ORDER.clear()
        self.assertEqual(order(), ["B", "A"], "A 依赖 B 且 A 的分叉点更老：拓扑序保住，不被换到 B 前面")

    def test_a_move_never_jumps_over_a_dependency_hiding_behind_an_unrelated_task(self):
        """三个任务：R 依赖 Q；P 和谁都没有依赖。R 的分叉点比 P 的老，按分叉点它该挪到 P 前面——可是这一挪会越过
        夹在中间的 Q（它和 P 没有直接依赖关系），依赖方 R 就排到了被依赖方 Q 前面。这种情况不挪。"""
        revs = {"P": {"depends": {}, "fork": {"base": "c1"}}, "Q": {"depends": {}, "fork": {"base": "c1"}},
                "R": {"depends": {"Q": "rq"}, "fork": {"base": "c0"}}}
        host = types.SimpleNamespace(git_is_ancestor=lambda repo, a, b: (a, b) == ("c0", "c1"))
        order = lambda: [task for task, _ in hot3.ordered_revs(revs, host, "repo")]
        hot3._FORK_ORDER.clear()
        self.assertEqual(order(), ["P", "Q", "R"], "R 要挪到 P 前面就得越过自己依赖的 Q：不挪")
        revs["R"]["depends"] = {}
        hot3._FORK_ORDER.clear()
        self.assertEqual(order(), ["R", "P", "Q"], "R 不依赖谁了：分叉点最老的它挪到最前面")


class Hot3CrashEdgeTests(Hot3Fixture):
    def test_a_crash_while_removing_a_task_added_file_leaves_the_old_generation_whole(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "token_rate.py", b"RATE = 1;\n")
        code, _report, out = self.run_json(a, ["--reason", "add", "--files", "token_rate.py"])
        self.assertEqual(code, 3, out)
        (a / "token_rate.py").unlink()
        for step in ("write:before", "write:after"):
            with self.subTest(step=step):
                code, out = self.cli(a, "--reason", "drop", "--files", "token_rate.py", fault={step: {"kind": "crash", "code": 70}})
                self.assertEqual(code, 70, out)
                code, report, out = self.run_json(a, ["--recover", "--reason", "re"])
                self.assertEqual(report["recovery"]["pending"], [], out)
                self.assertTrue((self.run / "token_rate.py").is_file(), "崩溃前没提交的移除被撤销：旧代完整")
                code, report, out = self.run_json(a, ["--verify"])
                self.assertEqual((report["outcome"], report["recovery"]["problems"]), ("PASS", []), out)
        code, report, out = self.run_json(a, ["--reason", "drop", "--files", "token_rate.py"])
        self.assertEqual(code, 3, out)
        self.assertFalse((self.run / "token_rate.py").exists())

    def test_activation_markers_and_pruned_logs_are_followed_by_a_directory_fsync(self):
        """第二轮审查 R2-07：协议文件本体一直是「临时文件 → fsync → 原子替换 → 目录 fsync」，生效标记却直写、删修订与
        裁日志之后目录不 fsync。断电后会出现「标记是空的」「记录没了、引用它的还在」。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        dirs, real_fsync = [], os.fsync

        def recording(fd):
            try:
                info = os.fstat(fd)
                if stat.S_ISDIR(info.st_mode):
                    dirs.append(info.st_ino)
            except OSError:
                pass
            return real_fsync(fd)
        with mock.patch("os.fsync", recording), mock.patch.object(hot3, "TX_KEEP", 1), \
                mock.patch.object(hot3, "TX_PRUNE_SLACK", 0):
            for value in (91, 92, 93):
                _write(a, "zusage.py", _om(value))
                code, _report, out = self.run_json(a, ["--reason", "v%d" % value, "--files", "zusage.py"])
                self.assertEqual(code, 3, out)
        task = self.task_id(a)
        root = self.run / ".main-gen" / "hot3"
        self.assertEqual(sorted(p.name for p in (root / "revs" / task).glob("*.activated")),
                         sorted(p.name[:-5] + ".activated" for p in (root / "revs" / task).glob("*.json")), "每个生效过的修订都有标记")
        if os.name != "nt":   # runtime_lock.fsync_dir 在 Windows 上按设计静默跳过（目录不可 fsync）：加固断言只在 POSIX 成立
            self.assertIn(os.stat(root / "revs" / task).st_ino, dirs, "生效标记原子写之后目录 fsync 过")
        self.assertLessEqual(len(list((root / "tx").glob("*.json"))), 2, "日志裁到了保留量")
        if os.name != "nt":
            self.assertIn(os.stat(root / "tx").st_ino, dirs, "裁日志之后目录 fsync 过")
        self.assertEqual(sorted(p.name for p in (root / "revs" / task).iterdir() if p.name.endswith(".tmp")), [], "没有半截的临时文件")

    def test_runtime_files_are_fsynced_before_they_replace_the_live_copy(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        first, second = _om(21), b"var TS = 21;\n"
        _write(a, "zusage.py", first)
        _write(a, "turn-stats.js", second)
        synced, real_fsync = [], os.fsync

        def recording(fd):
            try:
                info = os.fstat(fd)
                if stat.S_ISREG(info.st_mode):
                    synced.append(info.st_size)
            except OSError:
                pass
            return real_fsync(fd)
        with mock.patch("os.fsync", recording):
            code, report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        for data in (first, second):
            self.assertIn(len(data), synced, "写进运行目录的那份字节在替换之前 fsync 过")
        self.assertEqual((self.run / "zusage.py").read_bytes(), first)


    def test_verify_names_a_revision_the_manifest_points_at_but_is_not_on_disk(self):
        """第二轮审查 R2-05：只查盘上有的修订时，清单指向一个不在了的修订照样 PASS。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(81))
        code, report, out = self.run_json(a, ["--reason", "x", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        manifest = self.store()
        task, rev = self.task_id(a), manifest["tasks"][self.task_id(a)]["rev"]
        hot3.Store(self.run).rev_path(task, rev).unlink()
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual((code, report["outcome"]), (1, "CORRUPT"), out)
        self.assertEqual(report["recovery"]["problems"], [{"kind": "MISSING_REVISION", "task": task, "rev": rev}])

    def test_a_manifest_that_cannot_be_saved_is_reported_as_needing_recovery(self):
        """权威清单那一步盘满：事务日志已是终态、盘上是这次的字节、没有回滚。如实报「要人工推进」，
        不是笼统的失败，也不是已回滚；排除故障后 --recover 按日志补齐，原请求重试是重放。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(51))
        code, out = self.cli(a, "--reason", "x", "--request-id", "rid-enospc", "--files", "zusage.py",
                             fault={"manifest:before": {"kind": "error", "errno": "ENOSPC"}})
        self.assertIn("RECOVERY_REQUIRED", out)
        self.assertIn("没有回滚", out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(51), "盘上是这次的字节")
        code, report, out = self.run_json(a, ["--recover", "--reason", "re"])
        self.assertEqual(report["recovery"]["pending"], [], out)
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual((report["outcome"], report["recovery"]["problems"]), ("PASS", []), out)
        code, report, out = self.run_json(a, ["--reason", "x", "--request-id", "rid-enospc", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertEqual(report["revision"], self.store()["tasks"][self.task_id(a)]["rev"])

    def _collect_never_activated(self, task):
        """模拟并发运行的 --gc --gc-apply：收走这个任务从未生效的那一份修订。"""
        for path in (hot3.Store(self.run).root / "revs" / task).glob("*.json"):
            if not path.with_name(path.name[:-5] + ".activated").exists():
                path.unlink()

    def test_a_revision_collected_while_waiting_for_the_deploy_lock_is_never_committed(self):
        """冻结之后、进锁之前隔了一段（等锁）：期间这个任务又冻结了新的候选，上一份不再受保护、过了宽限期，被并发运行的
        回收收走。照常提交的话清单会指向一个不在的修订，之后每次操作都是 CORRUPT。进锁之后、预留之前先核对这次组合用到的
        修订都还在：不在就什么也不写、如实报过期并给出对得上的建议（重新执行即可——同一份内容重新冻结还是同一个修订号）。
        在锁外等得更久、还没走到组合就被收走的，同样报过期——不报「修订清单缺失」的损坏。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(53))
        code, _report, out = self.run_json(a, ["--reason", "first", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        task = self.task_id(a)
        real_lock, real_wait = deploy_hot.deploy_lock, hot3.Coordinator._await_foreign

        def collect_then_lock(run_dir, timeout=30.0):
            self._collect_never_activated(task)   # 组合已算完、正要进锁
            return real_lock(run_dir, timeout=timeout)

        def collect_then_wait(co, *args, **kw):
            waited = real_wait(co, *args, **kw)
            self._collect_never_activated(task)   # 在锁外等了很久，还没走到组合
            return waited
        for value, where, patch in ((54, "进锁时", mock.patch.object(deploy_hot, "deploy_lock", collect_then_lock)),
                                    (55, "走到组合之前", mock.patch.object(hot3.Coordinator, "_await_foreign", collect_then_wait))):
            with self.subTest(收走于=where):
                generation = self.store()["generation"]
                _write(a, "zusage.py", _om(value))
                with patch:
                    code, report, out = self.run_json(a, ["--reason", "second", "--files", "zusage.py"])
                self.assertEqual((code, report["outcome"]), (1, "STALE"), out)
                self.assertIn("被回收收走", report["message"], out)
                self.assertIn("重新执行", report["advice"], out)
                self.assertNotIn("--expect-revision", report["advice"], out)
                self.assertEqual((self.run / "zusage.py").read_bytes(), _om(53), "什么都没写：盘上还是上一代")
                cur = self.store()
                self.assertEqual((cur["generation"], cur["pending"]), (generation, []), out)
                code, report, out = self.run_json(a, ["--verify"])
                self.assertEqual((report["outcome"], report["recovery"]["problems"]), ("PASS", []), out)
                code, report, out = self.run_json(a, ["--reason", "retry", "--files", "zusage.py"])
                self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
                self.assertIn(b"OMEGA = %d" % value, (self.run / "zusage.py").read_bytes())
                _write(a, "zusage.py", _om(53))   # 回到起点：下一个子用例从同一份盘上字节开始
                code, _report, out = self.run_json(a, ["--reason", "back", "--files", "zusage.py"])
                self.assertEqual((code, (self.run / "zusage.py").read_bytes()), (3, _om(53)), out)


class Hot3FaultHookScopeTests(Hot3Fixture):
    """故障钩子只给测试用：测试进程设了环境开关（夹具 setUp 里设、用例结束即清），运行目录里的钩子文件才生效。"""

    def test_the_fault_hook_is_inert_unless_the_process_opted_in(self):
        """真实运行目录里被人放了同名文件，部署不会因此退出、停住或报盘满。放到子进程里试：开关失效时它会以 70 退出，
        在测试进程里直接调会把整个测试进程带走。"""
        self.assertEqual(os.environ.get(hot3.FAULT_ENV), "1", "测试进程自己打开了开关")
        (self.run / "hot3-fault-hook.json").write_text(json.dumps({"reserve:before": {"kind": "crash", "code": 70}}),
                                                       encoding="utf-8")
        code = "import sys; sys.path[:0] = [%r, %r]; import hot3; hot3.fault('reserve', 'before', %r)" % (
            str(ROOT), str(ROOT / "scripts"), str(self.run))
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        env.pop(hot3.FAULT_ENV, None)
        proc = subprocess.run([sys.executable, "-B", "-c", code], env=env, capture_output=True, timeout=60)
        self.assertEqual(proc.returncode, 0, proc.stderr.decode("utf-8", "replace"))

    def test_the_wait_hook_has_an_upper_bound(self):
        """wait 钩子停住时可能正持有部署锁：登记多久都不能没有上限。用假时钟把等待走完，不真等（登记 5 秒、封顶 0.2 秒，
        封顶被改掉时假时钟 250 圈内就走到头）。"""
        (self.run / "hot3-fault-hook.json").write_text(
            json.dumps({"compose:projected": {"kind": "wait", "file": "never-appears", "timeout": 5}}), encoding="utf-8")
        clock = [1000.0]
        with mock.patch.object(hot3, "FAULT_WAIT_MAX_S", 0.2), mock.patch.object(hot3.time, "monotonic", lambda: clock[0]), \
                mock.patch.object(hot3.time, "sleep", lambda seconds: clock.__setitem__(0, clock[0] + seconds)):
            hot3.fault("compose", "projected", self.run)
        waited = clock[0] - 1000.0   # 每 0.02 秒看一次表：停在封顶值与「再看一眼」之间
        self.assertTrue(0.2 - 1e-6 <= waited <= 0.2 + 0.021, waited)


class Hot3CanonicalPathTests(Hot3Fixture):
    """运行目录整条路径都是规范拼写（没有符号链接——真实运行目录就是这样）：部署锁的规范键与旧字面键是同一个文件。
    R2 第二轮审查 R2-01：两把各锁一次是同一个进程自己等自己，等满 30 秒后所有写操作都报「另一个部署正占着部署锁」；
    夹具缺省的 /var/… 带符号链接、两把键恰好不同，所以其余用例全绿也没发现。"""
    CANONICAL = True

    def test_every_write_operation_takes_the_deploy_lock_when_both_keys_name_one_file(self):
        self.assertEqual(len(deploy_hot.deploy_lock_paths(self.run)), 1, "两把键是同一个锁文件：只列一次")
        self.assertEqual(deploy_hot.deploy_lock_path(self.run), deploy_hot._legacy_deploy_lock_path(self.run))
        with deploy_hot.deploy_lock(self.run, timeout=1.0):
            pass
        self.adopt(self.repo)
        a = self.wt("wt-a")
        for value in (71, 72):
            _write(a, "zusage.py", _om(value))
            code, report, out = self.run_json(a, ["--reason", "v%d" % value, "--files", "zusage.py"])
            self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        for argv, expected in ((["--rollback", "--reason", "r"], "STAGED_OFFLINE"),
                               (["--recover", "--reason", "re"], "ACTIVE"),
                               (["--gc", "--gc-apply"], "NO_CHANGE"),
                               (["--suspend", "--reason", "s"], "STAGED_OFFLINE"),
                               (["--resume", "--reason", "back"], "STAGED_OFFLINE"),
                               (["--undo-last", "--reason", "u"], "STAGED_OFFLINE")):
            with self.subTest(argv=argv):
                started = time.monotonic()
                code, report, out = self.run_json(a, argv)
                self.assertNotIn("另一个部署正占着部署锁", out)
                self.assertNotEqual(report.get("outcome"), "PENDING_TX", out)
                self.assertEqual(report.get("outcome"), expected, out)
                self.assertLess(time.monotonic() - started, 20, "没有等锁超时")
                self.assertIn((self.run / "zusage.py").read_bytes(), (_om(71), _om(72), PY_BASE), "盘上始终是完整的一代")
                code, report, out = self.run_json(a, ["--verify"])
                self.assertEqual((report["outcome"], report["recovery"]["problems"]), ("PASS", []), out)
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual((report["outcome"], report["recovery"]["problems"]), ("PASS", []), out)


class Hot3RequestCacheEdgeTests(Hot3Fixture):
    def test_a_result_cache_that_cannot_be_written_does_not_change_a_committed_deploy(self):
        """请求结果只是缓存：它写不成（盘满、或写之前进程没了），部署照常按事务的真实状态报，重试照样重放。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(31))
        for step, spec, expected in (("requestResult:before", {"kind": "error", "errno": "ENOSPC"}, 3),
                                     ("requestResult:after", {"kind": "crash", "code": 70}, 70)):
            with self.subTest(step=step):
                _write(a, "zusage.py", _om(31 + len(step)))
                code, out = self.cli(a, "--reason", "x", "--request-id", "rid-" + step.split(":")[1], "--files", "zusage.py", fault={step: spec})
                self.assertEqual(code, expected, out)
                self.assertNotIn("Traceback", out)
                head = self.store()["head"]
                self.assertEqual((self.run / "zusage.py").read_bytes(), _om(31 + len(step)), "文件已提交生效")
                code, report, out = self.run_json(a, ["--reason", "x", "--request-id", "rid-" + step.split(":")[1],
                                                          "--files", "zusage.py"])
                self.assertEqual(code, 3, out)
                self.assertTrue(report["replayed"], out)
                self.assertEqual(report["tx"]["txId"], head, "重试返回的是已提交的那一个事务")
                # 写之前出错：缓存没写成，按事务日志重建；写之后才崩：缓存已在，直接返回
                self.assertEqual(report["request"]["rebuilt"], step.endswith("before"), out)


class Hot3CompensationEvidenceTests(Hot3Fixture):
    def test_a_rollback_waits_a_little_for_the_supervisor_and_says_so_when_it_is_unconfirmed(self):
        """补偿把回滚清单发出去之后：有界地等监督核的结论；等不到就在结局里说「盘上已回滚、主进程待确认」。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 64"))
        self.sup.reject.add("git")
        real_outcome = deploy_hot.domain_outcome

        def never_answers(run_dir, group, transaction_id, read=None):
            return None if str(transaction_id).startswith("rb-") else real_outcome(run_dir, group, transaction_id)
        with mock.patch.object(deploy_hot, "domain_outcome", never_answers):
            code, report, out = self.run_json(a, ["--reason", "x", "--files", "domain-git.cjs"])
        self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), out)
        self.assertEqual(report["recovery"]["republished"], {"git": "UNCONFIRMED"})
        self.assertIn("监督核尚未确认", report["message"])
        self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT, "盘上回到旧代")
        # 监督核照常回执时：写明确认
        self.sup.reject.add("git")
        _write(a, "domain-git.cjs", DOMAIN_GIT.replace(b"cap: 60", b"cap: 65"))
        code, report, out = self.run_json(a, ["--reason", "y", "--files", "domain-git.cjs"])
        self.assertEqual(report["outcome"], "ROLLED_BACK", out)
        self.assertEqual(report["recovery"]["republished"], {"git": "ACTIVE"})
        self.assertNotIn("尚未确认", report["message"])


class Hot3ConcurrentReadEdgeTests(Hot3Fixture):
    """WDA-544（每日巡检 2026-12-31，#1123 落点回归实测）：另一个进程正在 os.replace 协议文件时，Windows 上的读者会撞上
    瞬时的共享冲突——lstat／open 报 PermissionError（目标被任何句柄打开时替换被拒，读侧同理）。写侧早有
    _replace_retrying，读侧 _read_regular 是它的孪生：Windows 上稍等重试，POSIX 只试一次、语义不变。"""

    def _store_with_probe_file(self):
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        path = store.root / "tx" / "tx-read-probe.json"
        store.write_json(path, {"ok": 1})
        return store, path

    def test_a_read_colliding_with_a_concurrent_replace_is_retried_on_windows(self):
        store, path = self._store_with_probe_file()
        real = Path.read_bytes
        hits = []

        def flaky(target):
            # 只模拟 Windows 的瞬时共享冲突；POSIX 上不抛（rename 不影响并发读者）
            if os.name == "nt" and target == path and len(hits) < 3:
                hits.append(1)
                raise PermissionError(13, "Permission denied (simulated concurrent os.replace)")
            return real(target)

        with mock.patch.object(Path, "read_bytes", flaky):
            self.assertEqual(store.read_json(path), {"ok": 1})
        self.assertEqual(len(hits), 3 if os.name == "nt" else 0)

    def test_a_vanished_file_is_retried_then_reported_as_before(self):
        """读完 lstat 后文件被收走：重试等满仍不在，按原样上抛（与修复前一致），不吞成 None。"""
        store, path = self._store_with_probe_file()
        real = Path.read_bytes
        calls = []

        def vanished(target):
            if target == path:
                calls.append(1)
                raise FileNotFoundError(2, "No such file or directory (simulated retire)")
            return real(target)

        with mock.patch.object(Path, "read_bytes", vanished):
            with self.assertRaises(FileNotFoundError):
                store._read_regular(path)
        self.assertEqual(len(calls), hot3._REPLACE_ATTEMPTS if os.name == "nt" else 1)

    def test_a_permanently_unreadable_file_still_raises(self):
        """永久性拒绝（ACL 一类）：重试等满后原样上抛，不被静默成「读不到」。"""
        store, path = self._store_with_probe_file()
        real = Path.read_bytes

        def denied(target):
            if target == path:
                raise PermissionError(13, "Permission denied (simulated permanent)")
            return real(target)

        with mock.patch.object(Path, "read_bytes", denied):
            with self.assertRaises(PermissionError):
                store._read_regular(path)


if __name__ == "__main__":
    unittest.main()
