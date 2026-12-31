# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：回收与存储（P1-01 参数异常、复用对象的宽限期、保留上限、记录有界、只读回收）。

非法参数必须返回稳定的用法错误而不是 Python 栈；被复用的旧对象重新起算宽限期；对象库超限只拦会净增长的发布，
不拦回滚／紧急回退／停用；--verify 与提交交错不假报损坏；从未生效的修订、孤儿日志、过量的请求结果都会被收走；
--gc --dry-run 不创建锁文件。
"""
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
from tests.test_hot3 import PART_B, PY_BASE, TS_BASE, Hot3Fixture, _forget_deploy_lock, _write, coordinator, deploy_hot, hot3  # noqa: E402


def _om(value):
    return PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % value)


def _age_plan(run, age=7200):
    """把回收计划里的时间戳整体拨旧（等价于「计划写完已过了宽限期」）。"""
    plan_path = run / ".main-gen" / "hot3" / hot3.GC_PLAN
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    plan["objects"] = {sha: time.time() - age for sha in plan["objects"]}
    plan_path.write_text(json.dumps(plan), encoding="utf-8")
    return plan


def _age(path, age=7200):
    old = time.time() - age
    os.utime(str(path), (old, old))


class Hot3GcArgumentTests(Hot3Fixture):
    def _no_traceback(self, out):
        self.assertNotIn("Traceback", out)
        self.assertNotIn("UnboundLocalError", out)

    def test_gc_arguments_are_validated_without_a_traceback(self):
        """P1-01：--gc-grace / --gc-cap-mb 的每一种组合都返回稳定结局，没有 Python 栈。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        cases = [
            (["--gc"], 0, "NO_CHANGE"),
            (["--gc", "--dry-run"], 0, "NO_CHANGE"),
            (["--gc", "--gc-grace", "60"], 0, "NO_CHANGE"),
            (["--gc", "--gc-grace", str(hot3.MIN_GC_GRACE_S)], 0, "NO_CHANGE"),
            (["--gc", "--gc-grace", str(hot3.MIN_GC_GRACE_S - 1)], 2, None),
            (["--gc", "--gc-cap-mb", "1"], 0, "NO_CHANGE"),
            (["--gc", "--gc-cap-mb", "0"], 2, None),
            (["--gc", "--gc-cap-mb", "-3"], 2, None),
            (["--gc", "--gc-apply"], 0, "NO_CHANGE"),
            (["--gc", "--gc-apply", "--dry-run"], 2, None),
            (["--gc", "--watch"], 2, None),
            (["--gc", "--reason", "x"], 2, None),
            (["--gc", "--gc-grace", "abc"], 2, None),
            (["--gc", "--gc-grace", "-5"], 2, None),
            (["--gc", "--gc-cap-mb", "1.5"], 2, None),
            (["--gc-apply"], 2, None),
            (["--gc-grace", "60"], 2, None),
        ]
        for argv, code, outcome in cases:
            with self.subTest(argv=argv):
                got, out = self.cli(a, *argv)
                self.assertEqual(got, code, out)
                self._no_traceback(out)
                if outcome:
                    self.assertIn("结局  %s" % outcome, out)
                if code == 2:
                    self.assertIn("error:", out, "用法错误由参数解析器报出")
        self.assertEqual(self.store()["generation"], 0, "回收不建代")

    def test_gc_on_a_runtime_dir_without_an_active_layer_reports_clearly(self):
        code, out = self.cli(self.repo, "--gc", "--gc-grace", "60")
        self.assertEqual(code, 1, out)
        self._no_traceback(out)
        self.assertIn("NOT_ADOPTED", out)
        code, out = self.cli(self.repo, "--gc", "--dry-run")
        self.assertEqual(code, 1, out)
        self._no_traceback(out)

    def test_a_dry_run_gc_creates_no_lock_file_and_touches_nothing(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _forget_deploy_lock(self.run)
        Path(deploy_hot._legacy_deploy_lock_path(self.run)).unlink(missing_ok=True)
        root = self.run / ".main-gen" / "hot3"
        before = {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}
        st = os.stat(str(root))
        code, out = self.cli(a, "--gc", "--dry-run", "--gc-cap-mb", "1")
        self.assertEqual(code, 0, out)
        self._no_traceback(out)
        self.assertFalse(Path(deploy_hot.deploy_lock_path(self.run)).exists(), "只读的干跑不创建部署锁文件")
        self.assertFalse(Path(deploy_hot._legacy_deploy_lock_path(self.run)).exists())
        after = {str(p.relative_to(root)): p.read_bytes() for p in root.rglob("*") if p.is_file()}
        self.assertEqual(before, after)
        self.assertEqual(os.stat(str(root)).st_mtime_ns, st.st_mtime_ns, "没有写回收计划")
        self.assertNotIn("limits", self.store(), "上限没有写进权威清单")


class Hot3GcReuseTests(Hot3Fixture):
    def _blocked_after_compose(self, a, value):
        """组合之后被外部字节挡下：这一次组合出来的产物成了没人引用的垃圾。"""
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = %d;" % value))
        _write(self.run, "zusage.py", b"EXTERNAL = 1\n")
        code, _report, _out = self.run_json(a, ["--reason", "blocked", "--files", "overlay.js"])
        _write(self.run, "zusage.py", PY_BASE)
        return code

    def test_an_object_reused_by_a_later_freeze_starts_its_grace_period_over(self):
        """早就进了回收计划的对象，之后又被一次冻结按内容复用：不会被并发的回收当成「早就是垃圾」删掉。"""
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        a = self.wt("wt-a")
        new_ts = b"var TS = 111;\n"
        _write(a, "turn-stats.js", new_ts)
        target = store.put(new_ts)   # 第一次冻结（被杀）留在库里的同一个对象
        code, _report, _out = self.run_json(a, ["--gc"])
        self.assertEqual(code, 0)
        _age_plan(self.run)
        _age(store.object_path(target))   # 旧对象：修改时刻早就过了宽限期
        fired = {}
        real_put = hot3.Store.put

        def put_with_concurrent_gc(self_, data):
            sha = real_put(self_, data)
            if sha == target and "done" not in fired:
                # 冻结不持部署锁：对象刚被复用、修订还没写出来，这时别的进程跑了 --gc --gc-apply
                fired["done"] = coordinator(self.run, tool_dir=a).gc(apply=True)
            return sha
        with mock.patch.object(hot3.Store, "put", put_with_concurrent_gc):
            code, report, out = self.run_json(a, ["--reason", "again", "--files", "turn-stats.js"])
        self.assertIn("done", fired)
        self.assertEqual(fired["done"]["recovery"]["deleted"], [], "正在被复用的对象没有被删")
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), new_ts)
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["recovery"]["problems"], [], out)

    def test_the_store_cap_does_not_collect_a_product_this_deploy_just_reused(self):
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        a = self.wt("wt-a")
        self.assertEqual(self._blocked_after_compose(a, 77), 1)
        junk = store.put(b"/* big */\n" * 120000)   # 1.2MB 垃圾：让对象库超过 1MiB 上限
        _age(store.object_path(junk))                # 早就没人在用：过了宽限期，可回收
        code, _report, _out = self.run_json(a, ["--gc", "--gc-cap-mb", "1"])
        self.assertEqual(code, 0)
        _age_plan(self.run)
        code, report, out = self.run_json(a, ["--reason", "same-again", "--files", "overlay.js"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertIn(b"var B = 77", (self.run / "overlay.js").read_bytes())
        self.assertLessEqual(self.store()["limits"]["objectStoreBytes"], 1048576)

    def test_the_store_cap_blocks_new_deploys_but_never_rollback_undo_or_suspend(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        for value in (41, 42):
            _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = %d;" % value))
            self.run_json(a, ["--reason", "a%d" % value, "--files", "overlay.js"])
        big = b"/* reachable */\n" * 70000 + b"var BIG = 1;\n"   # 发布出去之后修订增量永久可达
        _write(a, "turn-stats.js", big)
        code, _report, _out = self.run_json(a, ["--reason", "big", "--files", "turn-stats.js"])
        self.assertEqual(code, 3)
        self.run_json(a, ["--gc", "--gc-cap-mb", "1"])
        _age_plan(self.run)
        code, report, _out = self.run_json(a, ["--gc", "--gc-apply"])
        self.assertTrue(report["recovery"]["overLimitAfter"], "可达对象本身就超限：没有东西可回收")
        code, report, out = self.run_json(a, ["--reason", "more", "--files", "overlay.js"])
        self.assertEqual((code, report["outcome"]), (1, "STORE_FULL"), "会净增长的发布被上限拦下")
        # 回退类操作是在把对象库往小里收：超限时也必须放行（回滚之后紧急回退可能与当前内容等效，那也是 0 不是 STORE_FULL）
        allowed = (3, 0)
        for argv in (["--rollback", "--reason", "rb"], ["--undo-last", "--reason", "emergency"],
                     ["--suspend", "--reason", "pause"], ["--resume", "--reason", "back"]):
            with self.subTest(argv=argv[0]):
                code, report, out = self.run_json(a, argv)
                self.assertIn(code, allowed, out)
                self.assertNotEqual(report["outcome"], "STORE_FULL", out)
                self.assertNotEqual(report["outcome"], "ABORTED", out)
        code, report, out = self.run_json(a, ["--reason", "more", "--files", "overlay.js"])
        self.assertEqual((code, report["outcome"]), (1, "STORE_FULL"), out)
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb", "--dry-run"])
        self.assertEqual(code, 0, out)
        self.run_json(a, ["--gc", "--gc-cap-mb", "4"])
        code, report, out = self.run_json(a, ["--reason", "more", "--files", "overlay.js", "turn-stats.js"])
        self.assertEqual(code, 3, out)   # 调高上限之后，会净增长的发布照常放行


class Hot3GcRecordsTests(Hot3Fixture):
    def test_verify_racing_a_commit_does_not_report_a_false_corrupt(self):
        """清单读在别人的提交之前、对象查在「提交后随手收走」之后：重读重算，连着几次都缺才算真缺。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 51;"))
        self.run_json(a, ["--reason", "a1", "--files", "overlay.js"])
        stale = self.store()
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 52;"))
        self.run_json(a, ["--reason", "a2", "--files", "overlay.js"])
        self.assertFalse(hot3.Store(self.run).has(stale["composition"]["files"]["overlay.js"]["sha"]), "上一代产物已被收走")
        real_load, calls = hot3.Store.load, []

        def one_stale_read(self_):
            calls.append(1)
            return stale if len(calls) == 1 else real_load(self_)
        with mock.patch.object(hot3.Store, "load", one_stale_read):
            code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "PASS", out)
        self.assertEqual(report["recovery"]["problems"], [])
        # 真缺还是真缺
        gone = hot3.Store(self.run)
        manifest = real_load(gone)
        obj = gone.object_path(manifest["composition"]["files"]["turn-stats.js"]["sha"])
        obj.chmod(0o644)
        os.unlink(str(obj))
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "CORRUPT", out)
        self.assertEqual(report["recovery"]["problems"][0]["kind"], "MISSING_OBJECT")

    def test_orphan_transaction_logs_from_a_kill_between_reserve_steps_are_pruned(self):
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        a = self.wt("wt-a")
        for index in range(3):
            tx_id = "tx-" + ("%024x" % (index + 1))
            store.write_tx({"schema": hot3.SCHEMA, "txId": tx_id, "kind": "deploy", "outcome": None,
                            "phases": [{"phase": "PREPARED", "at": 1, "session": None, "fence": None}],
                            "writes": [], "ready": []})
            _age(store.tx_path(tx_id))
        code, report, out = self.run_json(a, ["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        self.assertEqual(sorted(report["recovery"]["prunedTxLogs"]), ["tx-%024x" % (i + 1) for i in range(3)], out)
        self.assertEqual(sorted(p.name for p in (store.root / "tx").glob("*.json")), [])

    def test_revisions_that_never_activated_are_collected_while_activated_ones_stay(self):
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "zusage.py", _om(31))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        kept = self.store()["tasks"][self.task_id(a)]["rev"]
        _write(b, "zusage.py", _om(32))   # 与 A 改同一行：冻结了却发不出去（CONFLICT）
        code, report, out = self.run_json(b, ["--reason", "b", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (1, "CONFLICT"), out)
        task_b = hot3.task_identity(b)["taskId"]
        dead = hot3.Store(self.run).read_candidate(task_b)["rev"]
        revs = store.root / "revs"
        self.assertTrue((revs / task_b / (dead + ".json")).is_file())
        self.assertFalse((revs / task_b / (dead + hot3.ACTIVATED_SUFFIX)).exists())
        self.assertTrue((revs / self.task_id(a) / (kept + hot3.ACTIVATED_SUFFIX)).exists(), "生效过的修订有标记")
        self.run_json(a, ["--gc"])   # 对象进计划
        _age_plan(self.run)
        _age(store.rev_path(task_b, dead))
        for path in (store.root / "objects").rglob("*"):
            if path.is_file():
                _age(path)
        for name in os.listdir(str(store.root / "candidates")):
            path = store.root / "candidates" / name
            if path.suffix == ".json":
                path.unlink()   # 最新候选的线索过期：候选记录不再指着它
        code, report, out = self.run_json(a, ["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        self.assertIn(dead, [row["rev"] for row in report["recovery"]["prunedRevisions"]], "从未生效的修订连文件一起收走")
        self.assertFalse((revs / task_b / (dead + ".json")).exists())
        self.assertFalse((revs / task_b / (dead + hot3.ACTIVATED_SUFFIX)).exists())
        self.assertTrue(store.read_rev(self.task_id(a), kept)["rev"] == kept, "生效过的修订还在")
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["recovery"]["problems"], [], out)
        # 回滚照常可用
        code, report, out = self.run_json(a, ["--rollback", "--reason", "rb"])
        self.assertNotEqual(report["outcome"], "CORRUPT", out)

    def test_transaction_logs_are_bounded_at_commit_time_without_running_gc(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        folder = self.run / ".main-gen" / "hot3" / "tx"
        with mock.patch.object(hot3, "TX_KEEP", 4), mock.patch.object(hot3, "TX_PRUNE_SLACK", 2):
            for index in range(10):
                _write(a, "turn-stats.js", b"var TS = %d;\n" % (100 + index))
                self.run_json(a, ["--reason", "t%d" % index, "--files", "turn-stats.js"])
        logs = sorted(p.name for p in folder.glob("*.json"))
        self.assertLessEqual(len(logs), 4 + 2 + 1, "提交时顺手裁到保留量加余量：" + str(len(logs)))
        self.assertIn(self.store()["head"] + ".json", logs, "head 永远在内")
        code, report, out = self.run_json(a, ["--verify"])
        self.assertEqual(report["outcome"], "PASS", out)

    def test_request_results_are_compacted_at_commit_time_without_running_gc(self):
        """第三轮审查 R3-05：「完整结果留最近 N 份」早先只在 --gc --gc-apply 时执行，没人跑回收就只增不减。
        现在跟着事务日志的裁剪走：提交时日志超过保留量就顺手压一次。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        store = hot3.Store(self.run)
        with mock.patch.object(hot3, "REQUEST_KEEP", 2), mock.patch.object(hot3, "TX_KEEP", 1), \
                mock.patch.object(hot3, "TX_PRUNE_SLACK", 0):
            for value in (71, 72, 73, 74):
                _write(a, "zusage.py", _om(value))
                code, _report, out = self.run_json(a, ["--reason", "d%d" % value, "--request-id", "dep-%d" % value,
                                                       "--files", "zusage.py"])
                self.assertEqual(code, 3, out)
        records = [json.loads(p.read_text(encoding="utf-8")) for p in (store.root / "requests").glob("*.json")]
        self.assertEqual(len(records), 4, "索引都在")
        self.assertEqual(sum(1 for r in records if isinstance(r.get("result"), dict)), 2, "完整结果只留最近两份")
        code, report, out = self.run_json(a, ["--reason", "x", "--request-id", "dep-74", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertFalse(report["request"]["rebuilt"], "最新的那份完整结果还在")

    def test_request_results_are_bounded_but_old_dangerous_requests_are_still_recognized(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        store = hot3.Store(self.run)
        for value in (51, 52, 53, 54):
            _write(a, "zusage.py", _alpha(value))
            code, report, out = self.run_json(a, ["--reason", "d%d" % value, "--request-id", "dep-%d" % value, "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
        self.run_json(a, ["--rollback", "--reason", "rb", "--request-id", "rb-once"])
        generation = self.store()["generation"]
        with mock.patch.object(hot3, "REQUEST_KEEP", 2):
            code, report, out = self.run_json(a, ["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["recovery"]["requests"]["compacted"], 3, "完整结果只留最近两份")
        records = [json.loads(p.read_text(encoding="utf-8")) for p in (store.root / "requests").glob("*.json")]
        self.assertEqual(len(records), 5, "索引都在：没有一条请求被忘掉")
        self.assertEqual(sum(1 for r in records if isinstance(r.get("result"), dict)), 2)
        # 完整结果被回收的旧请求：按事务日志重建结果重放，绝不重新执行
        code, report, out = self.run_json(a, ["--reason", "x", "--request-id", "dep-51", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertEqual(report["request"]["requestId"], "dep-51")
        self.assertTrue(report["request"]["rebuilt"], "完整结果已被回收：按事务日志重建原始结果")
        self.assertIn(b"ALPHA = 53", (self.run / "zusage.py").read_bytes(), "重放没有把运行目录拉回 51 那一代")
        settled = [json.loads(p.read_text(encoding="utf-8")) for p in (store.root / "requests").glob("*.json")]
        self.assertEqual(sum(1 for r in settled if r.get("requestId") == "dep-51" and isinstance(r.get("result"), dict)), 1,
                         "重建的结果补写进了请求记录：之后不必再靠事务日志")
        code, report, out = self.run_json(a, ["--rollback", "--request-id", "rb-once", "--reason", "x"])
        self.assertTrue(report["replayed"], out)
        self.assertFalse(report["request"]["rebuilt"], "最新两份的完整结果还在")
        self.assertEqual(self.store()["generation"], generation, "重复的撤销请求没有再退一步")
        # 结果缓存与事务日志都没有了：明确「无从确认」，不重复执行
        for path in (store.root / "tx").glob("*.json"):
            path.unlink()
        for record in list((store.root / "requests").glob("*.json")):
            row = json.loads(record.read_text(encoding="utf-8"))
            if isinstance(row.get("result"), dict):
                record.unlink()
        code, report, out = self.run_json(a, ["--reason", "x", "--request-id", "dep-52", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (1, "REQUEST_UNKNOWN"), out)
        self.assertFalse(report["replayed"])
        self.assertEqual(self.store()["generation"], generation)


def _alpha(value):
    return PY_BASE.replace(b"ALPHA = 1", b"ALPHA = %d" % value)


class Hot3GcRefreezeRaceTests(Hot3Fixture):
    """第二轮审查 R2-03：从未生效的旧修订被再次冻结出同一个修订号（同一份内容是同一个修订号）时，并发的 --gc --gc-apply
    不能把它当死修订收走。冻结者不取部署锁：回收「判它没用」到「删」之间，它可能正被人复用。"""

    def _old_dead_revision(self):
        self.adopt(self.repo)
        self.a = self.wt("wt-a")
        _write(self.a, "zusage.py", _om(7))
        _write(self.run, "turn-stats.js", b"var TS = 99;\n")   # 外部字节：发布被挡下，候选 R 已冻结
        code, report, out = self.run_json(self.a, ["--reason", "x", "--files", "zusage.py"])
        self.assertEqual(report["outcome"], "EXTERNAL_WRITE", out)
        self.task = self.task_id(self.a)
        self.st = hot3.Store(self.run)
        self.rev = self.st.read_candidate(self.task)["rev"]
        _write(self.run, "turn-stats.js", TS_BASE)
        _write(self.a, "zusage.py", _om(8))   # 另一份内容生效：R 不再被任何记录引用
        code, report, out = self.run_json(self.a, ["--reason", "y", "--files", "zusage.py"])
        self.assertEqual(code, 3, out)
        self.assertNotEqual(self.st.read_candidate(self.task)["rev"], self.rev)
        _age(self.st.rev_path(self.task, self.rev))   # 过了宽限期

    def _refreeze(self):
        return hot3.freeze_revision(self.st, deploy_hot, self.a, self.task, ["zusage.py"], tool_dir=self.a,
                                    freeze_seq=hot3.next_freeze_seq(self.st, self.task))

    def _after_gc(self):
        self.assertTrue(self.st.rev_path(self.task, self.rev).exists(), "修订还在")
        candidate = json.loads((self.st.root / "candidates" / (self.task + ".json")).read_text(encoding="utf-8"))
        self.assertEqual(candidate["rev"], self.rev, "候选指针指着的修订在盘上")
        code, report, out = self.run_json(self.a, ["--reason", "again", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertEqual(self.store()["tasks"][self.task]["rev"], self.rev)
        code, report, out = self.run_json(self.a, ["--verify"])
        self.assertEqual((report["outcome"], report["recovery"]["problems"]), ("PASS", []), out)
        self.assertEqual(sorted(p.name for p in (self.st.root / "revs").rglob("*" + hot3.COLLECTED_SUFFIX)), [], "没有留下半截的收走")

    def test_a_refreeze_that_lands_after_gc_read_the_candidates_keeps_its_revision(self):
        self._old_dead_revision()
        _write(self.a, "zusage.py", _om(7))
        original, box = hot3.Store.read_json, {}

        def hooked(store, path):
            path = Path(path)
            if path.parent.name == "candidates" and path.name == self.task + ".json" and box.get("body") is None and not box.get("in"):
                box["in"] = True
                before = original(store, path)
                box["body"] = self._refreeze()   # 回收读完候选目录、还没扫修订文件：冻结者收尾，复用同一个修订号
                return before
            return original(store, path)
        with mock.patch.object(hot3.Store, "read_json", hooked):
            code, report, out = self.run_json(self.a, ["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        self.assertEqual((box["body"]["rev"], report["recovery"]["prunedRevisions"]), (self.rev, []), out)
        self._after_gc()

    def test_a_refreeze_that_lands_after_gc_decided_gets_its_revision_back(self):
        self._old_dead_revision()
        _write(self.a, "zusage.py", _om(7))
        real = hot3._retire_file

        def decided_then_refreeze(path, grace, now):
            self._refreeze()   # 回收已判它「过了宽限期」、正要收：冻结者复用它（刷新修改时刻）
            return real(path, grace, now)
        with mock.patch.object(hot3, "_retire_file", decided_then_refreeze):
            code, report, out = self.run_json(self.a, ["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        self.assertEqual(report["recovery"]["prunedRevisions"], [], out)
        self._after_gc()

    def test_a_refreeze_that_lands_while_gc_is_removing_the_file_rewrites_it(self):
        self._old_dead_revision()
        _write(self.a, "zusage.py", _om(7))
        real_rename, fired = os.rename, []

        def renaming(src, dst, **kw):
            real_rename(src, dst, **kw)
            if str(dst).endswith(hot3.COLLECTED_SUFFIX) and not fired:
                fired.append(self._refreeze())   # 回收刚把它挪走：冻结者发现原位没有了，重写一份同样的
        with mock.patch.object(os, "rename", renaming):
            code, report, out = self.run_json(self.a, ["--gc", "--gc-apply"])
        self.assertEqual((code, len(fired)), (0, 1), out)
        self._after_gc()

    def test_a_tombstone_left_by_a_crashed_gc_is_restored_or_collected_on_the_next_run(self):
        self._old_dead_revision()
        path = self.st.rev_path(self.task, self.rev)
        tomb = path.with_name(path.name + hot3.COLLECTED_SUFFIX)
        os.rename(str(path), str(tomb))   # 收到一半进程没了：挪走了、还没来得及判
        fresh = time.time()
        os.utime(str(tomb), (fresh, fresh))   # 之后冻结者复用过它：修改时刻是新的
        code, report, out = self.run_json(self.a, ["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        self.assertTrue(path.exists(), "挪过去之后才被复用的：放回原位")
        self.assertFalse(tomb.exists())
        _age(path)
        os.rename(str(path), str(tomb))   # 再断一次：这次挪过去之后没人碰过
        code, report, out = self.run_json(self.a, ["--gc", "--gc-apply"])
        self.assertEqual(code, 0, out)
        self.assertFalse(path.exists(), "没有被复用：收走")
        self.assertFalse(tomb.exists())
        code, report, out = self.run_json(self.a, ["--verify"])
        self.assertEqual((report["outcome"], report["recovery"]["problems"]), ("PASS", []), out)


class Hot3ObjectCollectedUnderAReaderTests(Hot3Fixture):
    """第二轮审查 R2-04：冻结者（不取部署锁）复用一个老对象的那一刻，锁内的回收把它收走了。不是损坏，是「它不在了」：
    照常新建，不报 CORRUPT。"""

    def _collected_at(self, hook_name, first=True):
        store = hot3.Store(self.run)
        data = b"var REUSED = 1;\n"
        sha = store.put(data)
        real = getattr(hot3, hook_name)

        def collected(*args, **kw):
            os.unlink(str(store.object_path(sha)))   # 锁内的回收：核对与复用之间把它删了
            return real(*args, **kw) if not first else (real(*args, **kw))
        return store, data, sha, mock.patch.object(hot3, hook_name, collected)

    def test_an_object_collected_during_the_reuse_check_is_recreated(self):
        for hook_name in ("_settled_object_stat", "_refresh_or_none"):
            with self.subTest(hook=hook_name):
                store, data, sha, hooked = self._collected_at(hook_name)
                with hooked:
                    self.assertEqual(store.put(data), sha, "不报 CORRUPT")
                self.assertEqual(store.get(sha), data, "重写了一份")

    def test_an_object_whose_bytes_really_differ_is_still_corrupt(self):
        store = hot3.Store(self.run)
        data = b"var REUSED = 2;\n"
        sha = store.put(data)
        path = store.object_path(sha)
        path.chmod(0o644)
        path.write_bytes(b"var REUSED = 3;\n")
        with self.assertRaises(hot3.Hot3Error) as caught:
            store.put(data)
        self.assertEqual(caught.exception.code, "CORRUPT")


class Hot3OrphanFileTests(Hot3Fixture):
    def test_a_file_a_task_added_leaves_the_runtime_dir_when_its_contribution_retires(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "token_rate.py", b"RATE = 1\n")   # 任务新增的文件（台账内的热文件，基线里没有）
        code, report, out = self.run_json(a, ["--reason", "add", "--files", "token_rate.py"])
        self.assertEqual(code, 3, out)
        self.assertTrue((self.run / "token_rate.py").is_file())
        self.assertIn("token_rate.py", self.store()["composition"]["files"])
        (a / "token_rate.py").unlink()   # 工作树删掉了它
        code, report, out = self.run_json(a, ["--reason", "drop", "--files", "token_rate.py"])
        self.assertEqual(code, 3, out)
        self.assertNotIn("token_rate.py", self.store()["composition"]["files"])
        self.assertFalse((self.run / "token_rate.py").exists(), "随贡献退栈：不从盘上留下协议看不见的孤儿")
        entry = next(w for w in report["tx"]["writes"] if w["name"] == "token_rate.py")
        self.assertEqual((entry["state"], entry["post"]), ("ok", None))
        for argv in (["--status"], ["--verify"]):
            code, report, out = self.run_json(a, argv)
            self.assertEqual([d["name"] for d in report["recovery"]["drift"] if not d.get("orphan")], [], out)
        # 停用与撤销同样把它带走、恢复再放回来
        _write(a, "token_rate.py", b"RATE = 1\n")
        self.run_json(a, ["--reason", "again", "--files", "token_rate.py"])
        self.run_json(a, ["--suspend", "--reason", "s"])
        self.assertFalse((self.run / "token_rate.py").exists(), "停用：文件随贡献移出")
        code, report, out = self.run_json(a, ["--resume", "--reason", "r"])
        self.assertEqual((self.run / "token_rate.py").read_bytes(), b"RATE = 1\n", "恢复：按冻结对象放回来")

    def test_a_retiring_file_someone_edited_by_hand_is_left_alone_and_named(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "token_rate.py", b"RATE = 1\n")
        self.run_json(a, ["--reason", "add", "--files", "token_rate.py"])
        _write(self.run, "token_rate.py", b"RATE = 2  # hand edit\n")
        (a / "token_rate.py").unlink()
        code, report, out = self.run_json(a, ["--reason", "drop", "--files", "token_rate.py"])
        self.assertEqual((code, report["outcome"]), (1, "EXTERNAL_WRITE"), out)
        self.assertEqual((self.run / "token_rate.py").read_bytes(), b"RATE = 2  # hand edit\n", "未知改写受保护")
        self.assertEqual(report["detail"]["drift"][0]["name"], "token_rate.py")

    def test_legacy_orphan_files_are_named_by_status_and_verify(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "token_rate.py", b"RATE = 1\n")
        self.run_json(a, ["--reason", "add", "--files", "token_rate.py"])
        (a / "token_rate.py").unlink()
        code, report, out = self.run_json(a, ["--reason", "drop", "--files", "token_rate.py"])
        self.assertEqual(code, 3, out)
        self.assertFalse((self.run / "token_rate.py").exists())
        # 模拟旧版留下的孤儿：贡献已退栈、文件还在盘上（旧版不从盘上移除任务新增的文件）。
        # 不能靠「让这次删除静默失效」来造：提交前会重读盘，说删了而文件还在的事务会被补偿掉
        _write(self.run, "token_rate.py", b"RATE = 1\n")
        for argv in (["--status"], ["--verify"]):
            code, report, out = self.run_json(a, argv)
            drift = report["recovery"]["drift"]
            self.assertEqual([d["name"] for d in drift if d.get("orphan")], ["token_rate.py"], out)

    def test_an_object_with_a_crashed_writers_temp_link_is_read_and_a_real_hard_link_is_still_corrupt(self):
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        data = b"var LINKED = 1;\n"
        sha = store.put(data)
        path = store.object_path(sha)
        # 不改回可写：发布出去的对象是只读的（put 里 chmod 0o444），临时链接共享这个只读位——崩溃写者留下的
        # 就是这样的链接，Windows 上不清只读位删不掉（每日巡检 2026-12-31）
        tmp = path.parent / (sha[:16] + ".abcd.tmp")
        os.link(str(path), str(tmp))   # 发布对象时进程没了：临时链接还挂着（同一个 inode、同一份字节）
        self.assertEqual(store.get(sha), data, "多出来的那个链接是崩溃写者的临时文件：摘掉它，照常读")
        self.assertFalse(tmp.exists())
        self.assertEqual(os.stat(path).st_mode & 0o200, 0, "摘掉临时链接后对象仍是只读（只读位是 inode 级的，清掉后要补回）")
        self.assertEqual(store.put(data), sha)
        outside = self.base / "outside.link"
        os.link(str(path), str(outside))
        with self.assertRaises(hot3.Hot3Error) as caught:
            store.get(sha)
        self.assertEqual(caught.exception.code, "CORRUPT")
        self.assertFalse(store.has(sha), "别处来的硬链接仍是损坏形态，不碰")


if __name__ == "__main__":
    unittest.main()
