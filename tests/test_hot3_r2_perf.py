# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：性能护栏（把这一轮的优化钉成可回归的断言，而不是只留一份基准数字）。

冻结阶段的 git 子进程从几十个降到个位数；分片产物只在分片表或构建器真的变了时才重建、重新验证；
渲染端探针在取部署锁之前做；同一份字节的语法检查一个进程里只起一次 node；对象字节的缓存只是比对基准，
每次读仍然读盘核对（删了、改了照样 CORRUPT，不信任修改时刻）。
"""
import contextlib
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
from tests.test_hot3 import PART_B, PY_BASE, Hot3Fixture, _write, deploy_hot, hot3  # noqa: E402


def _om(value):
    return PY_BASE.replace(b"OMEGA = 1", b"OMEGA = %d" % value)


def _count_subprocess(program):
    """进程内数这次调用起了多少个指定程序的子进程：包一层标准库的 subprocess.run（工具与夹具都用它）。"""
    real, calls = subprocess.run, []
    counting_argv = program

    def counting(*args, **kw):
        argv = list(args[0]) if args else list(kw.get("args") or [])
        if argv and str(argv[0]).endswith(counting_argv):
            calls.append(argv)
        return real(*args, **kw)
    return mock.patch("subprocess.run", counting), calls


class Hot3PerfGuardTests(Hot3Fixture):
    def test_a_small_deploy_starts_only_a_handful_of_git_processes(self):
        """冻结阶段不再逐文件起 git show：一次部署的 git 子进程是个位数（基线实测 43 个）。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(3))
        patch, calls = _count_subprocess("git")
        with patch:
            code, report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertLessEqual(len(calls), 9, [c[3:] for c in calls])
        self.assertFalse(any("show" in c for c in calls), "没有逐文件的 git show：" + str([c[3:] for c in calls]))
        self.assertIn(b"OMEGA = 3", (self.run / "zusage.py").read_bytes(), "读的还是同一个提交的字节")

    def test_a_frozen_revision_reads_the_same_baseline_bytes_as_before(self):
        """批量读取与逐个读取等价：基线里有、没有、被改过的文件各自取到正确的字节。"""
        self.adopt(self.repo)
        repo = self.repo
        fork = deploy_hot.git_fork_base(repo)
        rows = deploy_hot.git_blobs(repo, fork, ["zusage.py", "turn-stats.js", "not-there.py", "src/overlay/01-part-a.js"])
        self.assertEqual(rows, {"not-there.py": None, "src/overlay/01-part-a.js": (repo / "src/overlay/01-part-a.js").read_bytes(),
                                "turn-stats.js": (repo / "turn-stats.js").read_bytes(), "zusage.py": PY_BASE})
        self.assertEqual(rows["zusage.py"], deploy_hot.git_show_blob(repo, fork, "zusage.py"))
        self.assertEqual(deploy_hot.git_blobs(repo, fork, []), {})

    def test_a_product_is_not_rebuilt_while_its_shard_table_and_builder_are_unchanged(self):
        """任何任务改过 overlay.js 之后，别人的发布不再把这个产物重建并重新验证一遍。"""
        self.adopt(self.repo)
        a, b = self.wt("wt-a"), self.wt("wt-b")
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 5;"))
        self.run_json(a, ["--reason", "a", "--files", "overlay.js"])
        product = (self.run / "overlay.js").read_bytes()
        real_build, real_verify = deploy_hot.assemble_bundle_from_tree, deploy_hot._verify_bundle_candidate
        built, verified = [], []

        def build(work_dir, name, builder_root=None):
            built.append(name)
            return real_build(work_dir, name, builder_root=builder_root)

        def verify(name, data, work_dir, verify_original=deploy_hot._UNSET):
            verified.append(name)
            return real_verify(name, data, work_dir, verify_original=verify_original)
        _write(b, "turn-stats.js", b"var TS = 5;\n")
        with mock.patch.object(deploy_hot, "assemble_bundle_from_tree", build), \
                mock.patch.object(deploy_hot, "_verify_bundle_candidate", verify):
            code, report, out = self.run_json(b, ["--reason", "b", "--files", "turn-stats.js"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertEqual(built, [], "分片表没变：overlay.js 没有被重建")
        self.assertEqual(verified, [], "也没有重新验证")
        self.assertEqual((self.run / "overlay.js").read_bytes(), product)
        self.assertEqual(report["composition"]["files"]["overlay.js"]["sha"], hot3.bytes_digest(product))
        # 停用 A：overlay.js 回到基线那一版——分片表就是基线自己的那一版，复用基线的产物（在采纳时验证过、在库里）
        with mock.patch.object(deploy_hot, "assemble_bundle_from_tree", build), \
                mock.patch.object(deploy_hot, "_verify_bundle_candidate", verify):
            code, report, out = self.run_json(a, ["--suspend", "--reason", "s"])
        self.assertEqual(code, 3, out)
        self.assertEqual(built, [], "回到基线也没有重建")
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay, "写盘的是基线产物")

    def test_the_renderer_probe_happens_before_the_deploy_lock_is_taken(self):
        """锁内不起子进程：连调试端口的渲染端探针在取锁之前做。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 6;"))
        state, seen, real_lock, real_probe = {"held": 0}, [], deploy_hot.deploy_lock, hot3.Coordinator._probe_renderer

        @contextlib.contextmanager
        def marking_lock(run_dir, timeout=30.0):
            state["held"] += 1
            try:
                with real_lock(run_dir, timeout=timeout):
                    yield
            finally:
                state["held"] -= 1

        def probe(co):
            seen.append(state["held"])
            return real_probe(co)
        with mock.patch.object(deploy_hot, "deploy_lock", marking_lock), mock.patch.object(hot3.Coordinator, "_probe_renderer", probe):
            code, report, out = self.run_json(a, ["--reason", "a", "--files", "overlay.js"])
        self.assertEqual((code, report["outcome"]), (3, "STAGED_OFFLINE"), out)
        self.assertTrue(seen, "渲染端文件变了：确实取了动盘之前的快照")
        self.assertEqual(set(seen), {0}, "探针都是在没有持有部署锁的时候做的")

    def test_one_syntax_check_per_batch_of_bytes_even_at_write_time(self):
        """组合时用 node --check 验过的字节，写盘前只确认临时文件就是它，不再起第二个 node。"""
        node = shutil.which("node")
        if node is None:
            self.skipTest("PATH 上没有 node")
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "domain-git.cjs", (self.repo / "domain-git.cjs").read_bytes().replace(b"cap: 60", b"cap: 61"))
        patch, calls = _count_subprocess("node")
        with patch:
            code, report, out = self.run_json(a, ["--reason", "a", "--files", "domain-git.cjs"], check=deploy_hot.syntax_check)
        self.assertEqual((code, report["outcome"]), (0, "ACTIVE"), out)
        checks = [c for c in calls if "--check" in c]
        self.assertEqual(len(checks), 1, "同一份字节只起一次 node --check：" + str(calls))

    def test_the_canonical_identity_of_a_path_does_not_walk_its_parent_directory(self):
        """规范身份在不区分大小写的卷上要取真实拼写。逐级列父目录在系统临时目录下一次约 46ms（八万多个条目），
        一次部署要算好几次；macOS 走 fcntl F_GETPATH 直接问路径，不再列目录。"""
        try:
            fcntl = __import__("fcntl")
        except ImportError:   # Windows 没有 fcntl 模块：同样走列目录的兜底
            self.skipTest("这个平台没有 fcntl：走列目录的兜底")
        if not hasattr(fcntl, "F_GETPATH"):
            self.skipTest("这个平台没有 F_GETPATH：走列目录的兜底")
        import runtime_lock
        target = self.base / "MixedCase" / "Child"
        target.mkdir(parents=True)
        runtime_lock._canonical_cache.clear()
        with mock.patch("os.listdir", side_effect=AssertionError("列了父目录")), \
                mock.patch("os.scandir", side_effect=AssertionError("扫了父目录")):
            started = time.perf_counter()
            value = runtime_lock.canonical_path(str(target).swapcase())
            elapsed = time.perf_counter() - started
        self.assertTrue(value.endswith(os.path.join("MixedCase", "Child")), value)
        self.assertLess(elapsed, 0.01, "直接问文件系统：%.1fms" % (elapsed * 1000))

    def test_the_object_cache_is_only_a_comparison_baseline_and_never_replaces_reading_the_disk(self):
        """缓存的是复核过的字节：每次读仍读盘比对。对象被删、被改（哪怕长度不变）都照样 CORRUPT；换一个对象库也不串。"""
        self.adopt(self.repo)
        store = hot3.Store(self.run)
        data = b"var CACHED = 1;\n"
        sha = store.put(data)
        self.assertEqual(store.get(sha), data)
        self.assertEqual(store.get(sha), data)
        self.assertTrue(store.has(sha))
        other = hot3.Store(self.base / "another-runtime")   # 另一个对象库：同名对象在那里并不存在
        self.assertFalse(other.has(sha))
        with self.assertRaises(hot3.Hot3Error):
            other.get(sha)
        path = store.object_path(sha)
        path.chmod(0o644)
        path.write_bytes(b"var CACHED = 2;\n")   # 同样长度的改动
        with self.assertRaises(hot3.Hot3Error) as caught:
            store.get(sha)
        self.assertEqual(caught.exception.code, "CORRUPT")
        self.assertFalse(store.has(sha))
        with self.assertRaises(hot3.Hot3Error):
            store.put(data)   # 同名对象内容不符：不覆盖
        path.write_bytes(data)
        self.assertEqual(store.get(sha), data)
        os.unlink(str(path))
        with self.assertRaises(hot3.Hot3Error):
            store.get(sha)


class Hot3LockHygieneTests(Hot3Fixture):
    """第三轮审查 R3-01／03／04：部署锁持有期间不起子进程、不做产物的转换验证、不读全部修订。"""

    def _lock_recorder(self):
        state, real = {"held": False}, deploy_hot.deploy_lock

        @contextlib.contextmanager
        def recording(run_dir, timeout=30.0):
            state["held"] = True
            try:
                with real(run_dir, timeout=timeout):
                    yield
            finally:
                state["held"] = False
        return state, mock.patch.object(deploy_hot, "deploy_lock", recording)

    def test_a_product_sent_back_to_the_baseline_is_verified_before_the_lock_is_taken(self):
        """停用一个改过 overlay.js 的任务：产物回到基线那一版、要重新写盘。早先这一份的转换验证落在锁内（夹具规模
        锁的持有时间从约 12ms 涨到 112ms，真实规模更久）。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "src/overlay/02-part-b.js", PART_B.replace(b"var B = 1;", b"var B = 9;"))
        self.run_json(a, ["--reason", "a", "--files", "overlay.js"])
        deploy_hot._verified_candidates.clear()   # 采纳时可能验过基线产物：清掉，逼出这一次的验证
        deploy_hot._verified_ready.clear()
        # 按「锁是否持有」记下每一次真做的转换验证（命中缓存的不经过验证器）
        verified, real_transform = [], deploy_hot._transform_verifier
        state, patch = self._lock_recorder()

        class Recording:
            def __init__(self, inner):
                self.inner = inner

            def verify_artifact(self, *args, **kw):
                verified.append(state["held"])
                return self.inner.verify_artifact(*args, **kw)

            def __getattr__(self, name):
                return getattr(self.inner, name)
        derived, real_derive = [], deploy_hot._derive_original

        def derive(name, tmp_root, tool_dir):
            derived.append(state["held"])
            return real_derive(name, tmp_root, tool_dir)
        with patch, mock.patch.object(deploy_hot, "_transform_verifier", lambda: Recording(real_transform())), \
                mock.patch.object(deploy_hot, "_derive_original", derive):
            code, report, out = self.run_json(a, ["--suspend", "--reason", "s"])
        self.assertEqual(code, 3, out)
        self.assertEqual(verified, [False], "整份产物的转换验证只在锁外做了一次，锁内只命中缓存：" + str(verified))
        self.assertEqual(derived, [False], "分片树只物化、派生一次：锁内那一步直接认组合阶段的验证记录，不重做一遍（真实规模一次约 30ms）")
        self.assertEqual((self.run / "overlay.js").read_bytes(), self.overlay, "盘上是基线的产物")

    def test_the_deploy_lock_holds_no_subprocess(self):
        """改了 Python 的发布：本进程的启动时刻（ps）、常驻进程集合（pgrep）、监督核实例号都要在取锁之前取好。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(13))
        real_run, seen = subprocess.run, []
        state, patch = self._lock_recorder()

        def recording(*args, **kw):
            argv = list(args[0]) if args else list(kw.get("args") or [])
            if state["held"]:
                seen.append(Path(str(argv[0])).name if argv else "?")
            return real_run(*args, **kw)
        with patch, mock.patch("subprocess.run", recording):
            code, report, out = self.run_json(a, ["--reason", "a", "--files", "zusage.py"], pids=deploy_hot.resident_pids)
        # 这台机器上有别的运行目录的常驻进程时，等不到「换新」、如实报待验证；没有则是已落盘待验证
        self.assertEqual((code, report["outcome"]), (3, "UNVERIFIED" if deploy_hot.resident_pids() else "STAGED_OFFLINE"), out)
        self.assertEqual(seen, [], "部署锁持有期间没有起任何子进程")

    def test_the_commit_does_not_read_every_revision_while_holding_the_lock(self):
        """提交后的随手收走要「全部修订引用的对象」：生效过的修订永久保留，在锁内逐份读的话锁的持有时间随历史线性增长。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        state, patch = self._lock_recorder()
        seen, real = [], hot3.retained_rev_paths

        def recording(store):
            if state["held"]:
                seen.append(1)
            return real(store)
        with patch, mock.patch.object(hot3, "retained_rev_paths", recording):
            for value in (14, 15):
                _write(a, "zusage.py", _om(value))
                code, _report, out = self.run_json(a, ["--reason", "v%d" % value, "--files", "zusage.py"])
                self.assertEqual(code, 3, out)
        self.assertEqual(seen, [], "部署锁持有期间没有读全部修订")

    def test_recover_starts_no_subprocess_inside_the_deploy_lock(self):
        """--recover 接管时要登记新的所有者（本进程的启动时刻，一次 ps）：取锁之前问好，锁内不起子进程。"""
        self.adopt(self.repo)
        a = self.wt("wt-a")
        _write(a, "zusage.py", _om(16))
        code, out = self.cli(a, "--reason", "c", "--files", "zusage.py", fault={"write:after": {"kind": "crash", "code": 70}})
        self.assertEqual(code, 70, out)
        real_run, seen = subprocess.run, []
        state, patch = self._lock_recorder()

        def recording(*args, **kw):
            argv = list(args[0]) if args else list(kw.get("args") or [])
            if state["held"]:
                seen.append(Path(str(argv[0])).name if argv else "?")
            return real_run(*args, **kw)
        hot3._OWN_START.clear()   # 别的用例可能已经问过本进程的启动时刻：清掉，逼出这一次的 ps
        with patch, mock.patch("subprocess.run", recording):
            code, report, out = self.run_json(a, ["--recover", "--reason", "re"])
        self.assertEqual(report["recovery"]["pending"], [], out)
        self.assertEqual(seen, [], "部署锁持有期间没有起任何子进程")


if __name__ == "__main__":
    unittest.main()
