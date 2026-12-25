# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：恢复、接管、崩溃窗口与身份（十路审查里实测出来的场景）。

还原失败不再落死路；「需恢复」的事务人工处理后 --recover 能接着推进；接管不把已经开始失败补偿的事务当成功提交、
不在部署锁内连调试端口；被接管的执行者迟到复核不改写别人的事务；所有者存活判定不看系统语言环境；
部署锁与目标身份对同一个目录的各种拼写是同一个；任务 UUID 空文件能自愈；移动过的工作树不再被误判成复制。
"""
import json
import os
import shutil
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.test_hot3 import DOMAIN_GIT, PY_BASE, Hot3Fixture, _forget_deploy_lock, _write, coordinator, deploy_hot, hot3  # noqa: E402


def _om(value):
    return PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % value)


def _alpha(value):
    return PY_BASE.replace(b"ALPHA = 1", b"ALPHA = %d" % value)


class Hot3RecoveryTests(Hot3Fixture):
    def _one(self):
        self.adopt(self.repo)
        self.a = self.wt("wt-a")
        _write(self.a, "zusage.py", _om(7))
        self.run_json(self.a, ["--reason", "a", "--files", "zusage.py"])

    def test_a_restore_blocked_by_a_busy_target_stays_recoverable_and_recovers_when_free(self):
        """还原时目标被占用：事务不落终态、留在未决；占用解除后 --recover 接着还原。"""
        self._one()
        before = {n: (self.run / n).read_bytes() for n in ("zusage.py", "turn-stats.js")}
        _write(self.a, "zusage.py", _om(8))
        _write(self.a, "turn-stats.js", b"var TS = 8;\n")
        real_install = deploy_hot.install_file
        seen = []

        def busy(step, *args, **kw):
            if step["name"] == "zusage.py":
                return "locked", "运行文件被占用，替换被拒（模拟），没有覆盖"
            seen.append(step["name"])
            if step["name"] == "turn-stats.js" and len(seen) == 2:   # 第二次是还原它
                return "locked", "运行文件被占用，替换被拒（模拟），没有覆盖"
            return real_install(step, *args, **kw)
        with mock.patch.object(deploy_hot, "install_file", busy):
            code, report, out = self.run_json(self.a, ["--reason", "half", "--files", "zusage.py", "turn-stats.js"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["outcome"], "RECOVERY_REQUIRED", out)
        self.assertEqual(len(self.store()["pending"]), 1, "补偿没做完：留在未决，不落终态")
        tx = hot3.Store(self.run).read_tx(self.store()["pending"][0])
        self.assertIsNone(tx.get("outcome"))
        self.assertIn("还原没有写成", tx["compensation"]["incomplete"])
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 8;\n", "第一次写得进去的那份还在盘上")
        # 占用解除后：--recover 接着把它还原完
        code, report, out = self.run_json(self.a, ["--recover", "--reason", "re"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["recovery"]["pending"], [], out)
        self.assertEqual(report["recovery"]["txs"][0]["outcome"], "ROLLED_BACK")
        self.assertEqual({n: (self.run / n).read_bytes() for n in before}, before, "盘上回到上一代")
        self.assertEqual(self.store()["generation"], 1)
        # 之后别的任务照常部署
        b = self.wt("wt-b")
        _write(b, "turn-stats.js", b"var TS = 9;\n")
        code, _report, out = self.run_json(b, ["--reason", "b", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)

    def _crash_after_activation(self, *files):
        code, out = self.cli(self.a, "--reason", "crash", "--files", *files,
                             fault={"activate:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        self.assertEqual(len(self.store()["pending"]), 1)
        return hot3.Store(self.run).read_tx(self.store()["pending"][0])

    def test_recovery_required_is_reevaluated_after_a_manual_fix(self):
        """「需恢复」不是死路：盘上的字节人工处理回前镜像或后镜像之后，--recover 按此刻现状接着推进。"""
        self._one()
        _write(self.a, "zusage.py", _om(10))
        tx = self._crash_after_activation("zusage.py")
        write = next(w for w in tx["writes"] if w["name"] == "zusage.py")
        # 有人动了盘上这个文件：对不上前后镜像 → 如实报需恢复，不盲写
        _write(self.run, "zusage.py", b"MANUAL = 1\n")
        code, report, out = self.run_json(self.a, ["--recover", "--reason", "re"])
        self.assertEqual((code, report["outcome"]), (1, "RECOVERY_REQUIRED"), out)
        self.assertEqual(len(self.store()["pending"]), 1)
        # 人工还原成前镜像（等于回到上一代）：--recover 把它按回滚收尾
        _write(self.run, "zusage.py", hot3.Store(self.run).get(write["pre"]))
        code, report, out = self.run_json(self.a, ["--recover", "--dry-run"])
        self.assertEqual(report["recovery"]["txs"][0]["plan"], "compensate", out)
        code, report, out = self.run_json(self.a, ["--recover", "--reason", "re"])
        self.assertEqual((code, report["recovery"]["pending"]), (1, []), out)
        self.assertEqual(report["recovery"]["txs"][0]["outcome"], "ROLLED_BACK")
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(7))
        self.assertEqual(self.store()["generation"], 1)
        # 另一笔：人工恢复成后镜像 → 按回执提交
        _write(self.a, "zusage.py", _om(11))
        tx = self._crash_after_activation("zusage.py")
        _write(self.run, "zusage.py", b"MANUAL = 2\n")
        code, report, out = self.run_json(self.a, ["--recover", "--reason", "re"])
        self.assertEqual(report["outcome"], "RECOVERY_REQUIRED", out)
        _write(self.run, "zusage.py", hot3.Store(self.run).get(next(w for w in tx["writes"] if w["name"] == "zusage.py")["post"]))
        code, report, out = self.run_json(self.a, ["--recover", "--reason", "re"])
        self.assertEqual(report["recovery"]["pending"], [], out)
        self.assertEqual(report["recovery"]["txs"][0]["outcome"], "COMMITTED")
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(11))
        self.assertEqual(self.store()["generation"], 2)

    def test_a_takeover_that_commits_a_request_also_writes_its_result_cache(self):
        """所有者写完盘、取证之前进程没了；接管者按盘上现状提交了这笔带请求号的事务。结果缓存在同一把锁内补写——
        没有缓存的请求声明会一直钉着它的事务日志（裁日志时要留着给重放重建结果），要等谁同号重放才解钉。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(12))
        code, out = self.cli(a, "--reason", "c", "--request-id", "rid-take", "--files", "zusage.py",
                             fault={"evidence:before": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        code, report, out = self.run_json(a, ["--recover", "--reason", "re"])
        self.assertEqual(report["recovery"]["pending"], [], out)
        self.assertEqual(report["recovery"]["txs"][0]["outcome"], "COMMITTED", out)
        store = hot3.Store(self.run)
        tx = store.read_tx(report["recovery"]["txs"][0]["tx"])
        record = store.read_request(tx["requestKey"])
        self.assertIsInstance(record["result"], dict, "接管提交之后结果缓存已经写好")
        self.assertEqual((record["state"], record["txId"]), ("COMMITTED", tx["txId"]))
        self.assertTrue(record["recovered"], "标成「恢复时重建的」：它比执行者自己写的少一些对账字段")
        cached = store.request_path(tx["requestKey"]).read_bytes()
        _write(a, "zusage.py", _om(13))
        code, report, out = self.run_json(a, ["--reason", "c", "--request-id", "rid-take", "--files", "zusage.py"])
        self.assertTrue(report["replayed"], out)
        self.assertTrue(report["request"]["rebuilt"], "这是恢复时按日志重建的结果：重放照实标成重建的")
        self.assertEqual(store.request_path(tx["requestKey"]).read_bytes(), cached, "重放读的是补写好的缓存，什么都不改")
        self.assertNotIn(b"OMEGA = 13", (self.run / "zusage.py").read_bytes())

    def test_a_takeover_never_commits_a_transaction_that_already_started_compensating(self):
        """所有者在失败补偿开始之后才没的：接管者接着补偿完，不因为「文件都写完了」就当成成功提交。"""
        self._one()
        _write(self.a, "zusage.py", _om(12))
        tx = self._crash_after_activation("zusage.py")
        store = hot3.Store(self.run)
        tx["phases"].insert(1, {"phase": "ABORTING", "at": time.time(), "session": None, "fence": tx["fence"]})
        tx["linkedRecovery"] = {"domains": [], "python": True}   # 例如渲染端成功、常驻 Python 没起来
        store.write_tx(tx)
        code, report, out = self.run_json(self.a, ["--recover", "--reason", "re"])
        self.assertEqual(code, 1, out)
        self.assertEqual(report["recovery"]["txs"][0]["outcome"], "ROLLED_BACK", "被否定的事务补偿到底")
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(7))
        self.assertEqual(self.store()["generation"], 1, "没有建代")
        self.assertEqual(report["recovery"]["pending"], [])

    def test_a_late_finalize_from_a_displaced_executor_does_not_rewrite_the_transaction(self):
        """执行者被接管后 fence 已换：它迟到的复核不改事务日志一个字，只拿到「已被接管」的结局。"""
        self._one()
        _write(self.a, "zusage.py", _om(13))
        tx = self._crash_after_activation("zusage.py")
        store = hot3.Store(self.run)
        before = json.dumps(store.read_tx(tx["txId"]), sort_keys=True)
        co = coordinator(self.run, tool_dir=self.a, evidence=lambda n, p: (False, "x"), pids=lambda: None,
                         alive=lambda pid: False, wait=0)
        with deploy_hot.deploy_lock(self.run):
            done = co._finalize_locked(store, tx["txId"], "fence-that-is-not-mine", None)
        self.assertEqual(json.dumps(done, sort_keys=True), before, "事务日志没有被改写成「需恢复」")
        self.assertIsNone(done.get("outcome"))
        self.assertNotIn("RECOVERY_REQUIRED", [p["phase"] for p in done["phases"]])
        # 真正的接管者照常推进
        code, report, out = self.run_json(self.a, ["--recover", "--reason", "re"])
        self.assertEqual(report["recovery"]["txs"][0]["outcome"], "COMMITTED", out)
        self.assertEqual((self.run / "zusage.py").read_bytes(), _om(13))

    def test_a_takeover_does_not_touch_the_debug_port_inside_the_deploy_lock(self):
        self._one()
        _write(self.a, "turn-stats.js", b"var TS = 14;\n")
        self._crash_after_activation("turn-stats.js")
        calls = []

        def probe(node, port):
            calls.append(port)
            return True, []
        code, report, out = self.run_json(self.a, ["--recover", "--reason", "re"], renderer=probe)
        self.assertEqual(calls, [], "锁内禁止等 CDP：接管提交不连调试端口")
        self.assertEqual(report["recovery"]["txs"][0]["outcome"], "COMMITTED", out)
        code, report, out = self.run_json(self.a, ["--verify"])
        self.assertIn(report["outcome"], ("PASS", "UNVERIFIED"), out)


class Hot3IdentityTests(Hot3Fixture):
    @unittest.skipIf(os.name == "nt", "Windows 取的是进程创建时间的数字串，没有 ps lstart")
    def test_owner_liveness_does_not_depend_on_the_locale(self):
        """同一个活进程，登记的启动时刻是另一种区域设置下写的文字：不算「不在」，不去接管。"""
        pid = os.getpid()
        self.assertTrue(hot3.owner_alive({"pid": pid, "startedAt": "四 12月/24 19:45:18 2026"}, alive=lambda p: True))
        self.assertTrue(hot3.owner_alive({"pid": pid, "startedAt": "jeu. 24 déc. 19:45:18 2026"}, alive=lambda p: True))
        self.assertTrue(hot3.owner_alive({"pid": pid, "startedAt": hot3._process_started(pid)}, alive=lambda p: True))
        gone = subprocess.Popen([sys.executable, "-c", "pass"])
        gone.wait()
        # PID 被别的进程复用：区域设置相同的文字对不上 → 不算还在
        self.assertFalse(hot3.owner_alive({"pid": pid, "startedAt": "Thu Jan  1 00:00:00 1970"}, alive=lambda p: True))
        self.assertFalse(hot3.owner_alive({"pid": gone.pid, "startedAt": None}, alive=lambda p: False))
        self.assertTrue(hot3._process_started(pid).startswith(("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")),
                        "固定用 C 区域设置取启动时刻")

    @unittest.skipIf(os.name == "nt", "Windows 取的是进程创建时间的数字串，没有 ps lstart 与 tzset")
    def test_owner_liveness_does_not_depend_on_the_time_zone(self):
        """ps 的 lstart 按会话的时区换算成当地时间：两个会话时区不同（一个 UTC、一个东八区），同一个活进程的文字差 8 小时。
        现行记录带时区标记、登记与比对两边都是 UTC 文本，照样认得出；升级前的记录没有标记、是登记那个会话的当地时间，
        差值恰好是一个时区偏移（整刻钟）就证明不了它不在。启动时刻真的不同（PID 被复用）的照样认得出。"""
        pid = os.getpid()
        recorded = hot3.owner_entry()
        self.assertEqual(recorded["startedZone"], "UTC")
        epoch = hot3._lstart_epoch(recorded["startedAt"], True)
        self.assertIsNotNone(epoch)
        stamp = lambda when: time.strftime(hot3._PS_LSTART, when)
        reuse = dict(recorded, startedAt=stamp(time.gmtime(epoch + 37 * 60)))            # 差 37 分钟：不是时区偏移
        legacy = {"pid": pid, "startedAt": stamp(time.localtime(epoch))}                 # 升级前的记录：登记它的会话的当地时间
        legacy_reuse = dict(legacy, startedAt=stamp(time.localtime(epoch + 37 * 60)))
        saved = os.environ.get("TZ")
        try:
            for zone in ("UTC", "Asia/Shanghai", "America/St_Johns"):   # 整点；东八区；纽芬兰 -3:30（偏移不是整小时）
                os.environ["TZ"] = zone
                time.tzset()
                with self.subTest(zone=zone):
                    self.assertTrue(hot3.owner_alive(recorded, alive=lambda p: True), "现行记录：与两个会话的时区无关")
                    self.assertFalse(hot3.owner_alive(reuse, alive=lambda p: True), "启动时刻真的不同：PID 被复用")
                    self.assertTrue(hot3.owner_alive(legacy, alive=lambda p: True), "旧记录：差的是时区偏移")
                    self.assertFalse(hot3.owner_alive(legacy_reuse, alive=lambda p: True), "旧记录：差的不是时区偏移")
        finally:
            if saved is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = saved
            time.tzset()

    def test_windows_process_creation_times_compare_as_plain_numbers(self):
        """Windows 没有 ps：登记的是进程创建时间的数字串，没有时区可换算——不相等就是 PID 被别的进程复用了。"""
        pid = os.getpid()
        with mock.patch.object(hot3, "_process_started", lambda pid, utc=True: "133000000000000000"):
            self.assertTrue(hot3.owner_alive({"pid": pid, "startedAt": "133000000000000000"}, alive=lambda p: True))
            self.assertFalse(hot3.owner_alive({"pid": pid, "startedAt": "133000000000000001"}, alive=lambda p: True))

    def test_the_deploy_lock_and_the_target_follow_the_canonical_directory(self):
        """同一个运行目录的几种拼写（符号链接、大小写）是同一个目标、同一把锁。"""
        self.adopt(self.repo)
        real = os.path.realpath(str(self.run))
        spellings = {str(self.run), real}
        upper = real.upper()
        if os.path.exists(upper) and os.path.samefile(upper, real):   # 不区分大小写的卷
            spellings.add(upper)
        for spelling in spellings:
            self.assertEqual(hot3.target_identity(spelling), self.store()["targetId"], spelling)
            self.assertEqual(deploy_hot.deploy_lock_path(spelling), deploy_hot.deploy_lock_path(self.run), spelling)
        # 旧版本工具按字面路径取键：新版两把都拿，对每一种拼写都仍然互斥
        for spelling in spellings:
            with deploy_hot.file_lock(deploy_hot._legacy_deploy_lock_path(spelling)):
                with self.assertRaises(deploy_hot.FileLockBusy):
                    with deploy_hot.deploy_lock(spelling, timeout=0.3):
                        self.fail("拿到了别人正持有的部署锁")
        with deploy_hot.deploy_lock(self.run, timeout=0.3):
            with self.assertRaises(deploy_hot.FileLockBusy):   # 同一个进程重取：flock 按打开的文件描述计数，自己撞自己
                with deploy_hot.deploy_lock(self.run, timeout=0.0):
                    pass
        _forget_deploy_lock(self.run)
        Path(deploy_hot._legacy_deploy_lock_path(self.run)).unlink(missing_ok=True)

    def test_a_directory_that_did_not_exist_yet_is_not_remembered_under_its_literal_spelling(self):
        """常驻进程在运行目录建出来之前问过一次它的规范身份：那时只能按字面拼写回答，不能记进进程内的记忆——
        之后目录以另一种大小写的真实拼写建出来，同一个进程里就有了两套身份（两把部署锁）。"""
        from runtime_lock import _canonical_cache, canonical_path
        base = os.path.realpath(str(self.base))
        wanted, other = os.path.join(base, "runtime-New"), os.path.join(base, "runtime-new")
        _canonical_cache.clear()
        self.addCleanup(_canonical_cache.clear)
        canonical_path(other)   # 目录还不存在
        self.assertNotIn(os.path.realpath(other), _canonical_cache, "还不存在的目录不写进进程内的记忆（哪个平台都成立）")
        os.mkdir(wanted)        # 以真实拼写建出来
        self.addCleanup(os.rmdir, wanted)
        probe = os.path.join(base, "Case-Probe")
        os.mkdir(probe)
        self.addCleanup(os.rmdir, probe)
        if not os.path.exists(os.path.join(base, "CASE-PROBE")):
            self.skipTest("这个卷区分大小写：字面拼写就是真实拼写，下面一段不适用")
        self.assertEqual(canonical_path(other), os.path.normcase(wanted), "建出来之后按卷上的真实拼写回答")

    def test_an_empty_uuid_file_is_repaired_instead_of_poisoning_every_deploy(self):
        """首次注册时创建与写入之间被打断，留下空的 UUID 文件：下一次部署换一个新的，不再每次 CORRUPT。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        uuid_file = Path(self._git(a, "rev-parse", "--absolute-git-dir")) / hot3.UUID_FILE
        uuid_file.write_text("", encoding="utf-8")
        _write(a, "zusage.py", _om(15))
        code, report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertTrue(hot3._TASK_RE.fullmatch(uuid_file.read_text(encoding="utf-8").strip()))
        self.assertIn(b"OMEGA = 15", (self.run / "zusage.py").read_bytes())
        self.assertEqual(self.task_id(a), uuid_file.read_text(encoding="utf-8").strip())
        root = self.run / ".main-gen" / "hot3"
        self.assertEqual([p.name for p in (root / "candidates").iterdir() if p.suffix == ".json"], [self.task_id(a) + ".json"],
                         "没有留下没有任务号的越位文件")
        self.assertEqual([p.parent.name for p in (root / "revs").rglob("*.json")], [self.task_id(a)])

    def test_a_moved_worktree_is_not_mistaken_for_a_copy_when_a_new_tree_takes_its_old_path(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(16))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        task_a = self.task_id(a)
        moved = self.base / "wt-a-moved"
        self._git(self.repo, "worktree", "move", str(a), str(moved))
        fresh = self.wt("wt-a")   # 原路径上现在是另一棵不相干的树
        self.assertNotEqual(self.task_id_of(fresh), task_a)
        _write(moved, "zusage.py", _om(17))
        code, report, out = self.run_json(moved, ["--reason", "moved", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertEqual(report["task"]["taskId"], task_a, "被移走的那棵还是原来的任务")
        self.assertIn(b"OMEGA = 17", (self.run / "zusage.py").read_bytes())

    def task_id_of(self, wt):
        return hot3.task_identity(wt, create=True)["taskId"]

    def test_a_relocated_repository_with_repaired_worktrees_keeps_its_tasks(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(18))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        task_a = self.task_id(a)
        moved_repo = self.base / "repo-moved"
        shutil.move(str(self.repo), str(moved_repo))
        self.repo = moved_repo
        self._git(moved_repo, "worktree", "repair", str(a))
        _write(a, "zusage.py", _om(19))
        code, report, out = self.run_json(a, ["--reason", "after-move", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertEqual(report["task"]["taskId"], task_a, "仓库目录搬家不是换了一个克隆")
        self.assertIn(b"OMEGA = 19", (self.run / "zusage.py").read_bytes())

    def test_a_label_shared_with_a_deleted_worktree_resolves_to_the_live_one(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(20))
        self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        old = self.task_id(a)
        self._git(self.repo, "worktree", "remove", "--force", str(a))
        fresh = self.wt("wt-a")   # 同名重建：另一个任务
        _write(fresh, "turn-stats.js", b"var TS = 20;\n")
        code, _report, out = self.run_json(fresh, ["--reason", "fresh", "--files", "turn-stats.js"])
        self.assertEqual(code, 3, out)
        code, report, out = self.run_json(fresh, ["--suspend", "wt-a", "--reason", "s"])
        self.assertEqual(code, 3, out)
        self.assertEqual(report["task"]["taskId"], self.task_id(fresh), "按标签点名解析到工作目录还在的那个")
        self.assertEqual(self.store()["tasks"][old]["state"], "active", "已删除工作树的旧任务没被牵动")
        code, report, out = self.run_json(fresh, ["--status"])
        rows = {t["taskId"]: t for t in report["recovery"]["tasks"]}
        self.assertEqual(sorted(tid for tid, row in rows.items() if row["label"] == "wt-a"), sorted([self.task_id(fresh), old]))

    def test_an_unregistered_worktree_is_told_so_not_that_it_is_not_a_git_worktree(self):
        self.adopt(self.repo)
        a = self.wt("wt-a")
        code, report, out = self.run_json(a, ["--rollback", "--dry-run"])
        self.assertEqual((code, report["outcome"]), (1, "UNREGISTERED"), out)
        self.assertIn("还没有登记为任务", report["message"])
        self.assertNotIn("不是 Git 工作树", report["message"])


class Hot3OwnerRecheckTests(Hot3Fixture):
    def test_the_owners_own_commit_rereads_the_disk_after_the_evidence_window(self):
        """第二轮审查 R2-06：取证阶段是放锁做的。这期间运行目录被别人盖写，所有者自己回来提交时必须重读盘——
        不然清单切到这一代、盘上却是别人的字节。盘上是陌生字节：对不上号，等人工处理；恰好被人换回了前镜像：
        这次激活已经不在盘上，按前镜像补偿。两种情况都不盖掉盘上现有的字节。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        foreign = b"module.exports = { cap: 1 };// trusted sync\n"
        versions = {value: DOMAIN_GIT.replace(b"cap: 60", b"cap: %d" % value) for value in (61, 62, 63)}
        for replaced, expected in ((foreign, "RECOVERY_REQUIRED"), (versions[62], "ROLLED_BACK")):
            with self.subTest(replaced=replaced[:24]):
                self.run_json(a, ["--suspend", "--reason", "reset"])   # 每个子用例从同一个起点开始：盘上是基线
                self.assertEqual((self.run / "domain-git.cjs").read_bytes(), DOMAIN_GIT)
                for value in (61, 62):
                    _write(a, "domain-git.cjs", versions[value])
                    code, report, out = self.run_json(a, ["--reason", "v%d" % value, "--files", "domain-git.cjs"])
                    self.assertEqual(report["outcome"], "ACTIVE", out)
                real = hot3.Coordinator._collect_evidence

                def evidence_then_overwrite(co, tx, *args, **kw):
                    out = real(co, tx, *args, **kw)
                    _write(self.run, "domain-git.cjs", replaced)   # 放锁取证期间被整包可信同步盖写
                    return out
                _write(a, "domain-git.cjs", versions[63])
                with mock.patch.object(hot3.Coordinator, "_collect_evidence", evidence_then_overwrite):
                    code, report, out = self.run_json(a, ["--reason", "v63", "--files", "domain-git.cjs"])
                self.assertEqual(report["outcome"], expected, out)
                self.assertNotEqual(code, 0, out)
                self.assertEqual((self.run / "domain-git.cjs").read_bytes(), replaced, "盘上的字节没有被盖掉")
                cur = self.store()
                self.assertNotEqual(cur["composition"]["files"]["domain-git.cjs"]["sha"], hot3.bytes_digest(versions[63]),
                                    "清单没有切到这一代")
                if expected == "RECOVERY_REQUIRED":
                    self.assertEqual(len(cur["pending"]), 1)
                    tx = hot3.Store(self.run).read_tx(cur["pending"][0])
                    self.assertNotIn("ABORTING", [p["phase"] for p in tx["phases"]],
                                     "对不上号就停下来：不去启动补偿（补偿不会盖掉这份陌生字节，但会去动别的文件）")
                    self.assertEqual([p["name"] for p in tx["compensation"]["problems"]], ["domain-git.cjs"])
                    _write(self.run, "domain-git.cjs", versions[62])   # 人工处理：换回上一代
                    code, report, out = self.run_json(a, ["--recover", "--reason", "re"])
                    self.assertEqual(report["recovery"]["pending"], [], out)
                    self.assertEqual((self.run / "domain-git.cjs").read_bytes(), versions[62])
                code, report, out = self.run_json(a, ["--verify"])
                self.assertEqual((report["outcome"], report["recovery"]["problems"]), ("PASS", []), out)


if __name__ == "__main__":
    unittest.main()
