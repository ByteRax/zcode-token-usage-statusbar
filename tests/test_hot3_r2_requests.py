# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：幂等请求与请求隔离（P0-01／P0-03／提交与幂等记录的崩溃一致性）。

同一个 requestId 重复提交只能生效一次——回滚、暂停、恢复、紧急回退与部署一视同仁；请求按
「目标运行目录 × 调用任务 × 目标任务 × 操作 × requestId」隔离，不同工作树的相同 requestId 互不串用；
事务已提交而结果缓存没写成时，重试从持久记录里认出前一个事务，不再执行第二次。
夹具沿用 tests/test_hot3.py（真实 Git 仓库与工作树、临时运行目录、监督核替身）。
"""
import json
import sys
import time
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.test_hot3 import PY_BASE, TS_BASE, Hot3Fixture, _write, hot3  # noqa: E402


def _om(value):
    return PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % value)


def _alpha(value):
    return PY_BASE.replace(b"ALPHA = 1", b"ALPHA = %d" % value)


class Hot3RequestReplayTests(Hot3Fixture):
    def _three(self):
        self.adopt(self.repo)
        self.a = self.wt("wt-a")
        for value in (10, 20, 30):
            _write(self.a, "zusage.py", _alpha(value))
            code, _report, out = self.run_json(self.a, ["--reason", "a%d" % value, "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
        self.assertIn(b"ALPHA = 30", (self.run / "zusage.py").read_bytes())

    def _protocol_state(self):
        """重放前后必须一字不差的持久状态：权威清单、事务日志、请求记录、对象清单、运行目录文件字节。"""
        root = self.run / ".main-gen" / "hot3"
        rows = {str(p.relative_to(root)): p.read_bytes() for folder in ("tx", "requests", "revs", "candidates")
                for p in sorted((root / folder).rglob("*")) if p.is_file()}
        rows["store.json"] = (root / "store.json").read_bytes()
        objects = sorted(str(p.relative_to(root / "objects")) for p in (root / "objects").rglob("*") if p.is_file())
        files = {p.name: p.read_bytes() for p in sorted(self.run.iterdir()) if p.is_file()}
        return rows, objects, files

    def test_rollback_with_the_same_request_id_replays_instead_of_stepping_back_again(self):
        """P0-01：A1=10、A2=20、A3=30；同一 requestId 的回滚提交两次，第二次仍是 20。"""
        self._three()
        code, first, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--request-id", "same-id"])
        self.assertEqual(code, 3, out)
        self.assertFalse(first["replayed"])
        self.assertIn(b"ALPHA = 20", (self.run / "zusage.py").read_bytes())
        before = self._protocol_state()
        # --reason、--wait 是非业务参数：换了也算同一个请求
        code, second, out = self.run_json(self.a, ["--rollback", "--reason", "another-reason", "--request-id", "same-id",
                                                   "--wait", "1"])
        self.assertEqual(code, 3, out)
        self.assertTrue(second["replayed"], out)
        self.assertIn(b"ALPHA = 20", (self.run / "zusage.py").read_bytes(), "重复的回滚没有再退一步")
        self.assertNotIn(b"ALPHA = 10", (self.run / "zusage.py").read_bytes())
        self.assertEqual(second["outcome"], first["outcome"])
        self.assertEqual(second["revision"], first["revision"])
        self.assertEqual(second["tx"]["txId"], first["tx"]["txId"], "返回原始事务号")
        self.assertEqual(second["request"]["requestId"], "same-id")
        self.assertEqual(second["request"]["task"]["taskId"], first["task"]["taskId"], "返回原始任务身份")
        self.assertTrue(second["request"]["stillActive"], "没有别的事务跟上来：原结果此刻仍在生效")
        self.assertEqual(second["request"]["activeGeneration"], first["base"]["generation"] + 1)
        after = self._protocol_state()
        self.assertEqual(before, after, "重复请求不改变代次、向量、head、历史、可信栈、事务、请求记录、对象与运行文件")
        # 换一个 requestId 才是新的回滚：这时才退到 10
        code, third, out = self.run_json(self.a, ["--rollback", "--reason", "rb", "--request-id", "another-id"])
        self.assertEqual((code, third["replayed"]), (3, False), out)
        self.assertIn(b"ALPHA = 10", (self.run / "zusage.py").read_bytes())

    def test_suspend_resume_and_undo_last_honor_the_request_id(self):
        """P0-01：产生状态变化的动作都走同一条幂等通道。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "zusage.py", _alpha(40))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        code, report, out = self.run_json(a, ["--suspend", "--reason", "s", "--request-id", "s1"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), PY_BASE)
        before = self._protocol_state()
        code, report, out = self.run_json(a, ["--suspend", "--reason", "s", "--request-id", "s1"])
        self.assertEqual(code, 3, out)
        self.assertTrue(report["replayed"], out)
        self.assertEqual(self._protocol_state(), before)
        self.run_json(a, ["--resume", "--reason", "r", "--request-id", "r1"])
        self.assertIn(b"ALPHA = 40", (self.run / "zusage.py").read_bytes())
        before = self._protocol_state()
        code, report, out = self.run_json(a, ["--resume", "--reason", "r", "--request-id", "r1"])
        self.assertEqual(code, 3, out)
        self.assertTrue(report["replayed"], out)
        self.assertEqual(self._protocol_state(), before)
        _write(b, "turn-stats.js", b"var TS = 9;\n")
        self.run_json(b, ["--reason", "b", "--files", "turn-stats.js"])
        code, report, out = self.run_json(a, ["--undo-last", "--reason", "u", "--request-id", "u1"])
        self.assertEqual(code, 3, out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), TS_BASE)
        before = self._protocol_state()
        code, report, out = self.run_json(a, ["--undo-last", "--reason", "u", "--request-id", "u1"])
        self.assertEqual(code, 3, out)
        self.assertTrue(report["replayed"], out)
        self.assertEqual(self._protocol_state(), before, "重复的紧急回退没有再弹一层可信栈")

    def test_the_same_request_id_in_two_worktrees_never_shares_a_result(self):
        """P0-03：任务 A 用 common 部署成功；任务 B 用同一个 common 部署自己的文件——必须真的部署。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "zusage.py", _om(300))
        code, report, out = self.run_json(a, ["--reason", "a", "--request-id", "common", "--files", "zusage.py"])
        self.assertEqual((code, report["replayed"]), (3, False), out)
        _write(b, "turn-stats.js", b"var TS = 700;\n")
        code, report, out = self.run_json(b, ["--reason", "b", "--request-id", "common", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        self.assertFalse(report["replayed"], "别的任务的请求没有被当成重复提交")
        self.assertEqual(report["task"]["taskId"], self.task_id(b))
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 700;\n")
        self.assertIn(b"OMEGA = 300", (self.run / "zusage.py").read_bytes(), "A 的贡献照旧在")
        # 同一任务、另一个运行目录：targetId 不同，也是另一个请求
        key_a = report["request"]["requestKey"]
        self.assertEqual(len(key_a), 64)

    def test_one_task_deploy_and_rollback_with_one_request_id_are_two_requests(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _alpha(11))
        self.run_json(a, ["--reason", "a", "--request-id", "x1", "--files", "zusage.py"])
        _write(a, "zusage.py", _alpha(12))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb", "--request-id", "x1"])
        self.assertEqual((code, report["replayed"]), (3, False), out)
        self.assertIn(b"ALPHA = 11", (self.run / "zusage.py").read_bytes(), "回滚没有拿部署的结果来顶替")

    def test_a_retry_that_arrives_while_the_dead_owners_tx_is_pending_replays_from_the_cache_recovery_wrote(self):
        """带请求号的部署在取证之前被杀（事务在未决表里、所有者已不在）；同号重试带 --wait 0 进锁：未决闸接管提交并补写
        结果缓存，随后锁内判定为重放。重放读的就是刚补写的那份：照实报 rebuilt，不把记录再重写一遍。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(7))
        code, out = self.cli(a, "--reason", "c", "--request-id", "rid-pending", "--files", "zusage.py",
                             fault={"evidence:before": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        self.assertEqual(len(self.store()["pending"]), 1)
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid-pending", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertTrue(report["request"]["rebuilt"], out)
        record = hot3.Store(self.run).read_request(report["request"]["requestKey"])
        self.assertEqual((record["state"], record["recovered"]), ("COMMITTED", True))
        self.assertIs(record["result"]["replayed"], False, "锁内重放读的是恢复补写的缓存，没有把重放结果（replayed=True）再写回去")
        self.assertIsNone(record["result"]["request"])
        self.assertEqual(self.store()["pending"], [])

    def test_the_same_request_id_with_different_arguments_is_a_conflict(self):
        """同一请求身份、不同语义参数：明确拒绝，不静默执行成第二个操作，也不错误返回旧结果。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(21))
        _write(a, "turn-stats.js", b"var TS = 21;\n")
        code, _report, out = self.run_json(a, ["--reason", "a", "--request-id", "mix", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        before = self._protocol_state()
        code, report, out = self.run_json(a, ["--reason", "a", "--request-id", "mix", "--files", "turn-stats.js"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "REQUEST_ID_CONFLICT")
        self.assertFalse(report["replayed"])
        self.assertEqual(self._protocol_state(), before, "冲突的请求什么都没写")
        # 显式目标不同也是不同参数
        _write(a, "zusage.py", _om(22))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        self.run_json(a, ["--rollback", "--reason", "rb", "--request-id", "mix2"])
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb", "--request-id", "mix2", "--to",
                                             self.store()["tasks"][self.task_id(a)]["rev"]])
        self.assertEqual(report["outcome"], "REQUEST_ID_CONFLICT", out)
        # 参数顺序不同但语义一致：算同一个请求
        _write(a, "zusage.py", _om(23))
        _write(a, "turn-stats.js", b"var TS = 23;\n")
        self.run_json(a, ["--reason", "a", "--request-id", "order", "--files", "zusage.py", "turn-stats.js"])
        before = self._protocol_state()
        code, report, out = self.run_json(a, ["--reason", "a", "--request-id", "order", "--files", "turn-stats.js", "zusage.py"])
        self.assertEqual((code, report["replayed"]), (3, True), out)
        self.assertEqual(self._protocol_state(), before)

    def test_a_committed_request_whose_result_cache_was_never_written_is_replayed_from_the_tx_log(self):
        """事务已 COMMITTED、权威清单已切换、请求结果还没写就崩溃：重试认出前一个事务，不再执行。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(7))
        code, out = self.cli(a, "--reason", "c", "--request-id", "rid", "--files", "zusage.py",
                             fault={"commit:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        manifest = self.store()
        self.assertEqual(manifest["pending"], [], "权威清单已经切换")
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(7))
        backups = sorted(p.name for p in self.run.glob(".pre-*"))
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertTrue(report["replayed"], out)
        self.assertEqual(report["tx"]["txId"], manifest["head"], "返回的是前一个事务号")
        self.assertEqual(self.store()["generation"], manifest["generation"], "没有再提交一次")
        self.assertEqual(sorted(p.name for p in self.run.glob(".pre-*")), backups, "运行文件没有被重写")
        # 工作树此后变了也一样：重放不重新读工作树、不把它当成原始部署
        _write(a, "zusage.py", _om(8))
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(7))

    def test_a_commit_that_only_reached_the_tx_log_is_finished_before_it_replays(self):
        """提交写到一半（事务日志终态、权威清单没跟上）：重试先把这一步补齐，再按同一个事务重放。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(9))
        code, out = self.cli(a, "--reason", "c", "--request-id", "rid", "--files", "zusage.py",
                             fault={"commit:between": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        self.assertEqual(len(self.store()["pending"]), 1)
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertTrue(report["replayed"], out)
        self.assertEqual(self.store()["pending"], [])
        self.assertEqual(report["tx"]["txId"], self.store()["head"])
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(9))

    def test_a_duplicate_of_an_in_progress_request_is_never_executed_a_second_time(self):
        """原请求的事务还在途：所有者活着就如实报在途（或等它），所有者不在就按日志推进后重放——都不再执行。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(17))
        code, out = self.cli(a, "--reason", "c", "--request-id", "rid", "--files", "zusage.py",
                             fault={"activate:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        store = hot3.Store(self.run)
        manifest = self.store()
        self.assertEqual(len(manifest["pending"]), 1)
        tx = store.read_tx(manifest["pending"][0])
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(17))
        backups = sorted(p.name for p in self.run.glob(".pre-*"))
        # 所有者还在：--wait 0 立即如实报告，同一个请求不再次执行
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"],
                                          alive=lambda pid: True)
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "IN_PROGRESS")
        self.assertFalse(report["replayed"])
        self.assertEqual(report["detail"]["tx"], tx["txId"])
        self.assertEqual(len(self.store()["pending"]), 1, "在途事务原样留着")
        self.assertEqual(hot3.Store(self.run).read_tx(tx["txId"])["fence"], tx["fence"], "没有两个进程驱动同一个事务")
        self.assertEqual(sorted(p.name for p in self.run.glob(".pre-*")), backups, "运行文件没有被第二次写入")
        # 所有者已不在：接管把原事务推进到终态，然后按它重放
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"],
                                          alive=lambda pid: False)
        self.assertEqual(code, 3, out)
        self.assertTrue(report["replayed"], out)
        self.assertEqual(report["tx"]["txId"], tx["txId"])
        self.assertEqual(self.store()["pending"], [])
        self.assertEqual(sorted(p.name for p in self.run.glob(".pre-*")), backups)
        # 别的任务照常可以继续部署
        b = self.wt("wt-b")
        _write(b, "turn-stats.js", b"var TS = 18;\n")
        code, _report, out = self.run_json(b, ["--reason", "b", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)

    def test_replay_says_whether_the_original_result_is_still_in_effect(self):
        """「曾经成功」与「此刻仍有效」分开报。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(31))
        code, first, out = self.run_json(a, ["--reason", "a", "--request-id", "d1", "--files", "zusage.py"])
        self.assertTrue(first["request"]["stillActive"])
        _write(a, "zusage.py", _om(32))
        code, _report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        generation = self.store()["generation"]
        code, again, out = self.run_json(a, ["--reason", "a", "--request-id", "d1", "--files", "zusage.py"])
        self.assertTrue(again["replayed"], out)
        self.assertFalse(again["request"]["stillActive"], "已有更新的修订在活动")
        self.assertTrue(again["request"]["superseded"])
        self.assertEqual(again["request"]["activeGeneration"], generation)
        self.assertEqual(again["revision"], first["revision"], "原始目标修订照常返回")
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(32), "重放没有把运行目录拉回去")

    def test_request_identity_and_fingerprint_are_separated_and_normalized(self):
        base = dict(target_id="t", repo_id="r", caller_task_id="c", subject_task_id="s", operation="deploy", request_id="rid")
        key = hot3.request_key(**base)
        self.assertEqual(len(key), 64)
        for changed in (dict(target_id="t2"), dict(repo_id="r2"), dict(caller_task_id="c2"), dict(subject_task_id="s2"),
                        dict(operation="rollback"), dict(request_id="rid2")):
            self.assertNotEqual(hot3.request_key(**dict(base, **changed)), key, changed)
        self.assertEqual(hot3.request_key(**base), key, "确定性")
        fingerprint = hot3.request_fingerprint
        self.assertEqual(fingerprint({"files": ["a.js", "b.js"]}), fingerprint({"files": ["a.js", "b.js"]}))
        self.assertNotEqual(fingerprint({"files": ["a.js"]}), fingerprint({"files": ["a.js", "b.js"]}))   # 文件集合不同
        self.assertNotEqual(fingerprint({"to": None}), fingerprint({"to": "rabc"}))
        self.assertNotEqual(fingerprint({"withDependents": True}), fingerprint({"withDependents": False}))
        self.assertEqual(fingerprint({}), fingerprint({}), "空参数也是确定的指纹")


class Hot3RequestLogRetentionTests(Hot3Fixture):
    """第二轮审查 R2-02：提交之后、写结果缓存之前进程没了，请求记录停在「已声明」。
    它那笔已提交的事务日志不随常规保留期被裁——重放要靠它重建原始结果；日志确实不在了（人工删除、盘坏）就报
    无从确认，不重复执行；没有成果的日志（已回滚、没走完的预留）照裁，裁了也还能干净地重试。"""

    def _push_logs_out(self, name="wt-b", start=200):
        """别的任务（另一棵工作树）再提交几笔，把 head 顶走。阈值按现成用例同法缩小：真实阈值是 TX_KEEP=200。"""
        b = self.base / name   # 同一棵工作树接着发它自己的文件（别的树改同一个文件会 CONFLICT）
        if not b.exists():
            self._git(self.repo, "worktree", "add", "-d", str(b), "HEAD")
        with mock.patch.object(hot3, "TX_KEEP", 1), mock.patch.object(hot3, "TX_PRUNE_SLACK", 0):
            for value in (start, start + 1):
                _write(b, "turn-stats.js", b"var TS = %d;\n" % value)
                code, _report, out = self.run_json(b, ["--reason", "later%d" % value, "--files", "turn-stats.js"])
                self.assertEqual(code, 3, out)

    def _record(self, store):
        rows = [json.loads(p.read_text(encoding="utf-8")) for p in (store.root / "requests").glob("*.json")]
        self.assertEqual(len(rows), 1, rows)
        return rows[0]

    def _kill_after_commit(self, a, argv):
        code, out = self.cli(a, *argv, "--request-id", "rid", fault={"commit:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        store = hot3.Store(self.run)
        record = self._record(store)
        self.assertEqual((record["state"], record["result"], record["logged"]), ("RESERVED", None, True),
                         "记录停在「已声明」，但记着事务日志写过")
        self.assertEqual(json.loads(store.tx_path(record["txId"]).read_text(encoding="utf-8"))["outcome"], "COMMITTED")
        return store, record["txId"]

    def test_a_committed_deploy_request_keeps_its_tx_log_past_the_retention_limit(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(7))
        store, tx_id = self._kill_after_commit(a, ["--reason", "c", "--files", "zusage.py"])
        self._push_logs_out()
        self.assertTrue(store.tx_path(tx_id).exists(), "已提交、还没有结果缓存的事务日志不裁")
        generation = self.store()["generation"]
        _write(a, "zusage.py", _om(8))
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertEqual((report["tx"]["txId"], report["request"]["rebuilt"]), (tx_id, True), out)
        self.assertEqual(self.store()["generation"], generation, "没有多出一代")
        self.assertNotIn(b"OMEGA = 8", (self.run / "zusage.py").read_bytes(), "工作树变了也不写：这是重放")
        self.assertEqual(self._record(store)["state"], "COMMITTED", "重放之后记录落定")
        # 落定之后它的日志按常规保留期走
        self._push_logs_out(start=300)
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertFalse(report["request"]["rebuilt"], "按记录里的原始结果重放，不再需要事务日志")

    def test_a_rollback_request_does_not_step_back_twice_after_its_tx_log_would_have_been_pruned(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        for value in (10, 20, 30):
            _write(a, "zusage.py", _alpha(value))
            code, _report, out = self.run_json(a, ["--reason", "a%d" % value, "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
        store, tx_id = self._kill_after_commit(a, ["--rollback", "self", "--reason", "rb"])
        self.assertEqual((self.run / "zusage.py").read_bytes(), _alpha(20), "第一次撤销已生效：30 → 20")
        self._push_logs_out()
        self.assertTrue(store.tx_path(tx_id).exists())
        code, report, out = self.run_json(a, ["--rollback", "self", "--reason", "rb", "--request-id", "rid"])
        self.assertTrue(report["replayed"], out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), _alpha(20), "同一个撤销请求还是停在 20，没有再退一步")
        code, report, out = self.run_json(a, ["--rollback", "self", "--reason", "rb", "--request-id", "rid-2"])
        self.assertEqual((self.run / "zusage.py").read_bytes(), _alpha(10), "换一个请求号才继续退")

    def test_a_request_whose_committed_tx_log_is_gone_is_unknown_instead_of_run_again(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(7))
        store, tx_id = self._kill_after_commit(a, ["--reason", "c", "--files", "zusage.py"])
        store.tx_path(tx_id).unlink()   # 人工删除、盘坏之类
        generation = self.store()["generation"]
        _write(a, "zusage.py", _om(8))
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (1, "REQUEST_UNKNOWN"), out)
        self.assertFalse(report["replayed"])
        self.assertEqual(self.store()["generation"], generation)
        self.assertIn(b"OMEGA = 7", (self.run / "zusage.py").read_bytes())

    def test_a_request_whose_attempt_left_nothing_behind_can_still_retry_after_its_tx_log_is_pruned(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(9))
        code, out = self.cli(a, "--reason", "c", "--files", "zusage.py", "--request-id", "rid",
                             fault={"write:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        code, report, out = self.run_json(a, ["--recover", "--reason", "re"])
        self.assertEqual(report["recovery"]["pending"], [], out)
        store = hot3.Store(self.run)
        record = self._record(store)
        self.assertTrue(record["logged"])
        self.assertEqual(json.loads(store.tx_path(record["txId"]).read_text(encoding="utf-8"))["outcome"], "ROLLED_BACK")
        self._push_logs_out()
        self.assertFalse(store.tx_path(record["txId"]).exists(), "没有成果的日志照裁")
        self.assertFalse(self._record(store).get("logged"), "裁的同时摘掉「日志写过」的记号")
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertFalse(report["replayed"], "上一次没有留下任何成果：这是干净的一次新事务")
        self.assertNotEqual(report["tx"]["txId"], record["txId"])
        self.assertIn(b"OMEGA = 9", (self.run / "zusage.py").read_bytes())

    def test_an_unsettled_request_record_is_never_dropped_by_retention(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(7))
        store, tx_id = self._kill_after_commit(a, ["--reason", "c", "--files", "zusage.py"])
        _write(a, "zusage.py", _om(11))
        self.run_json(a, ["--reason", "d", "--request-id", "rid-done", "--files", "zusage.py"])
        with mock.patch.object(hot3, "REQUEST_INDEX_KEEP", 0):
            done = hot3.Coordinator._compact_requests(store, time.time())
        self.assertEqual(done["dropped"], 1, "索引上限降到 0：落定的那份被丢")
        kept = self._record(store)
        self.assertEqual((kept["requestId"], kept["logged"]), ("rid", True), "没有落定的记录不因超量被丢")
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertEqual(report["tx"]["txId"], tx_id)
        # 过了保留期（365 天）的记录不论落没落定都丢：回滚掉的请求留下的声明永远等不到结果，不能永远留着
        with mock.patch.object(hot3, "REQUEST_KEEP", 300):
            done = hot3.Coordinator._compact_requests(store, time.time() + 400 * 86400)
        self.assertEqual((done["dropped"], list((store.root / "requests").glob("*.json"))), (1, []))

    def test_a_request_record_compacted_to_an_index_stops_pinning_its_tx_log(self):
        """记录压成索引之后，重放只凭记录认出「这个请求早已执行过」，不再靠事务日志重建结果：它钉着的那份已提交日志
        按常规保留期裁掉。不裁的话，带请求号的发布每份日志都留到记录过 365 天，tx/ 无界。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(7))
        self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        store = hot3.Store(self.run)
        tx_id = self._record(store)["txId"]
        # 压成索引——_compact_requests 超出保留量时写的就是这个形状：身份、事务号、指纹都在，完整结果不再留
        store.write_request(dict(self._record(store), result=None, compacted=True))
        self.assertEqual((self._record(store)["result"], self._record(store)["compacted"]), (None, True))
        self._push_logs_out()
        self.assertFalse(store.tx_path(tx_id).exists(), "压成索引的记录不再钉住它的事务日志")
        generation = self.store()["generation"]
        _write(a, "zusage.py", _om(8))
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (1, "REQUEST_UNKNOWN"), out)
        self.assertFalse(report["replayed"], "没有再执行一遍")
        self.assertEqual(self.store()["generation"], generation)
        self.assertNotIn(b"OMEGA = 8", (self.run / "zusage.py").read_bytes())

    def test_a_request_record_from_the_earlier_protocol_keeps_its_tx_log(self):
        """升级前的请求记录（按请求号命名的文件，没有身份与参数）：重放靠它指向的事务日志证明这个请求号的归属。
        那份日志被常规保留期裁掉的话，同一个请求号会被当成第一次执行、再部署一遍。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(7))
        self.run_json(a, ["--reason", "c", "--request-id", "old", "--files", "zusage.py"])
        store = hot3.Store(self.run)
        record = self._record(store)
        tx_id = record["txId"]
        store.write_json(store.root / "requests" / "old.json",
                         {"txId": tx_id, "result": record["result"], "at": record.get("committedAt")})
        (store.root / "requests" / (record["requestKey"] + ".json")).unlink()   # 只剩旧版那一份
        self._push_logs_out()
        self.assertTrue(store.tx_path(tx_id).exists(), "旧版记录指向的已提交日志不裁")
        generation = self.store()["generation"]
        _write(a, "zusage.py", _om(8))
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "old", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertEqual(report["tx"]["txId"], tx_id, out)
        self.assertEqual(self.store()["generation"], generation, "凭旧记录与事务日志认出它执行过：没有再部署一遍")
        self.assertNotIn(b"OMEGA = 8", (self.run / "zusage.py").read_bytes())


if __name__ == "__main__":
    unittest.main()
