"""Exercise the existing advisory lock under real process contention."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ThemeLockProtocolTest(unittest.TestCase):
    @unittest.skipUnless(hasattr(os, "symlink"), "symlink unavailable")
    def test_nofollow_rejects_symlink_lock_without_touching_target(self):
        from runtime_lock import file_lock
        with tempfile.TemporaryDirectory(prefix="theme-os-lock-") as tmp:
            target = Path(tmp) / "target"
            target.write_bytes(b"unchanged")
            link = Path(tmp) / "lock"
            try:
                link.symlink_to(target)
            except OSError as exc:
                self.skipTest(f"symlink unavailable: {exc}")
            with self.assertRaises(OSError):
                with file_lock(link, timeout=0, nofollow=True):
                    self.fail("unsafe lock accepted")
            self.assertEqual(target.read_bytes(), b"unchanged")

    def test_lock_is_exclusive_and_released_after_holder_dies(self):
        with tempfile.TemporaryDirectory(prefix="theme-os-lock-") as tmp:
            lock = str(Path(tmp) / "theme.lock")
            holder_code = (
                "import sys; from runtime_lock import file_lock; "
                "lock = file_lock(sys.argv[1], timeout=1); lock.__enter__(); "
                "print('held', flush=True); sys.stdin.read()"
            )
            probe_code = (
                "import sys; from runtime_lock import file_lock; "
                "lock = file_lock(sys.argv[1], timeout=.1); lock.__enter__(); "
                "lock.__exit__(None,None,None)"
            )
            holder = subprocess.Popen([sys.executable, "-B", "-c", holder_code, lock],
                                      cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, text=True)
            try:
                self.assertEqual(holder.stdout.readline().strip(), "held")
                busy = subprocess.run([sys.executable, "-B", "-c", probe_code, lock], cwd=ROOT,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=5)
                self.assertNotEqual(busy.returncode, 0)
                self.assertIn("FileLockBusy", busy.stderr)
                holder.kill()
                holder.wait(timeout=5)
                acquired = subprocess.run([sys.executable, "-B", "-c", probe_code, lock], cwd=ROOT,
                                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=5)
                self.assertEqual(acquired.returncode, 0, acquired.stderr)
                self.assertTrue(os.path.isfile(lock))
            finally:
                if holder.poll() is None:
                    holder.kill()
                    holder.wait(timeout=5)
                for stream in (holder.stdin, holder.stdout, holder.stderr):
                    if stream:
                        stream.close()

    @unittest.skipUnless(os.name == "nt", "仅 Windows：并发读者持有的目标会拒绝 os.replace（POSIX rename 不受影响）")
    def test_write_survives_a_concurrent_reader_of_the_target(self):
        # 每日巡检 2026-12-16 WDA-271：worker 落盘曾用裸 os.replace——杀软／索引器／别的读进程短开目标句柄时
        # PermissionError，整笔事务回 io_error（主题保存／统计上报偶发失败）。同目录其余落盘点都走
        # runtime_lock._replace_retrying（约 190ms 的重试窗口）。
        import contextlib
        import importlib.util
        import io
        import json
        import time
        from unittest import mock
        spec = importlib.util.spec_from_file_location("theme_store_worker_replace_test",
                                                      ROOT / "src" / "theme-store-worker.py")
        worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(worker)
        with tempfile.TemporaryDirectory(prefix="theme-replace-") as tmp:
            root = Path(tmp) / "raxbox-theme"
            root.mkdir(mode=0o700)   # worker 要求私有目录；默认 umask 022 下会建出 0755 被拒（F2 仅修夹具，不放松生产检查）
            target = root / "theme-config.json"
            target.write_bytes(b'{"revision":1}')
            holder_code = (
                "import sys, time\n"
                "f = open(sys.argv[1], 'rb')\n"
                "print('held', flush=True)\n"
                "time.sleep(0.06)\n"
            )
            holder = subprocess.Popen([sys.executable, "-B", "-c", holder_code, str(target)],
                                      stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                      creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            out, elapsed = io.StringIO(), None
            try:
                self.assertEqual(holder.stdout.readline().strip(), b"held")
                command = json.dumps({"action": "write", "text": '{"revision":2}'}).encode("utf-8") + b"\n"
                stdin = type("Stdin", (), {"buffer": io.BytesIO(command)})()
                with mock.patch.object(sys, "stdin", stdin), contextlib.redirect_stdout(out):
                    started = time.monotonic()
                    worker.main(str(root))
                    elapsed = time.monotonic() - started
            finally:
                holder.stdout.close()
                holder.wait(timeout=10)
            self.assertEqual(target.read_bytes(), b'{"revision":2}')
            replies = [json.loads(line) for line in out.getvalue().splitlines()]
            self.assertEqual(replies[-1], {"ok": True}, replies)
            self.assertLess(elapsed, 1.0)
            self.assertEqual([p.name for p in root.glob(".theme-config-*")], [], "不留临时文件")

    def test_write_refuses_when_the_target_changed_under_the_lock(self):
        # 锁内重读目标字节防丢更新（specs §7）：持锁期间目标被外部改写 → revision_conflict，外部改写的内容不被覆盖、不留临时文件。
        # 2026-12-17 PR #976 变异复核：这条复核整条拿掉时，其余用例全绿。
        import contextlib
        import importlib.util
        import io
        import json
        from unittest import mock
        spec = importlib.util.spec_from_file_location("theme_store_worker_recheck_test",
                                                      ROOT / "src" / "theme-store-worker.py")
        worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(worker)
        with tempfile.TemporaryDirectory(prefix="theme-recheck-") as tmp:
            root = Path(tmp) / "raxbox-theme"
            root.mkdir(mode=0o700)   # worker 要求私有目录；默认 umask 022 下会建出 0755 被拒（F2 仅修夹具，不放松生产检查）
            target = root / "theme-config.json"
            target.write_bytes(b'{"revision":1}')
            real_read, reads = worker.read_file, []

            def read_then_swap(path, tol=False):
                reads.append(1)
                return real_read(path, tol) if len(reads) == 1 else b'{"revision":99}'   # 首读照常；复核时目标已被外部改写

            command = json.dumps({"action": "write", "text": '{"revision":2}'}).encode("utf-8") + b"\n"
            stdin = type("Stdin", (), {"buffer": io.BytesIO(command)})()
            replies = io.StringIO()
            with mock.patch.object(worker, "read_file", read_then_swap), \
                    mock.patch.object(sys, "stdin", stdin), contextlib.redirect_stdout(replies):
                worker.main(str(root))
            self.assertEqual(json.loads(replies.getvalue().splitlines()[-1]), {"ok": False, "error": "revision_conflict"})
            self.assertEqual(target.read_bytes(), b'{"revision":1}', "外部改写的内容未被覆盖")
            self.assertEqual([p.name for p in root.glob(".theme-config-*")], [], "不留临时文件")

    def test_failed_replace_leaves_no_temp_file_and_raises(self):
        # 落盘最终失败时：异常照常上抛（__main__ 兜底回 io_error）、目标文件不动、临时文件清掉。
        import contextlib
        import importlib.util
        import io
        import json
        from unittest import mock
        spec = importlib.util.spec_from_file_location("theme_store_worker_failure_test",
                                                      ROOT / "src" / "theme-store-worker.py")
        worker = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(worker)
        self.assertIs(worker._replace_retrying, __import__("runtime_lock")._replace_retrying, "有重试助手就用它")

        def sharing_violation(source, target):
            raise PermissionError(13, "sharing violation")

        with tempfile.TemporaryDirectory(prefix="theme-replace-") as tmp:
            root = Path(tmp) / "raxbox-theme"
            root.mkdir(mode=0o700)   # worker 要求私有目录；默认 umask 022 下会建出 0755 被拒（F2 仅修夹具，不放松生产检查）
            (root / "theme-config.json").write_bytes(b'{"revision":1}')
            command = json.dumps({"action": "write", "text": '{"revision":2}'}).encode("utf-8") + b"\n"
            stdin = type("Stdin", (), {"buffer": io.BytesIO(command)})()
            with mock.patch.object(worker, "_replace_retrying", sharing_violation), \
                 mock.patch.object(sys, "stdin", stdin), contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(PermissionError):
                    worker.main(str(root))
            self.assertEqual((root / "theme-config.json").read_bytes(), b'{"revision":1}', "目标不动")
            self.assertEqual([p.name for p in root.glob(".theme-config-*")], [], "失败也不留临时文件")

    def test_worker_falls_back_to_os_replace_when_runtime_lock_is_old(self):
        # 旧版运行目录的 runtime_lock 没有 _replace_retrying：worker 必须能起来并照常落盘，而不是 ImportError。
        import contextlib
        import importlib.util
        import io
        import json
        import types
        from unittest import mock
        with tempfile.TemporaryDirectory(prefix="theme-replace-old-") as tmp:
            root = Path(tmp) / "raxbox-theme"
            root.mkdir(mode=0o700)   # worker 要求私有目录；默认 umask 022 下会建出 0755 被拒（F2 仅修夹具，不放松生产检查）
            source = (ROOT / "src" / "theme-store-worker.py").read_text(encoding="utf-8")
            code = compile(source, "theme-store-worker.py", "exec")
            real = __import__("runtime_lock")
            old = types.ModuleType("runtime_lock")          # 旧版：没有 _replace_retrying
            old.bounded_mkstemp = real.bounded_mkstemp
            old.file_lock = real.file_lock
            loaded = {"__file__": str(ROOT / "src" / "theme-store-worker.py"), "__name__": "theme_store_worker_old_test"}
            with mock.patch.dict(sys.modules, {"runtime_lock": old}), \
                 mock.patch.object(sys, "path", [p for p in sys.path], create=True):
                exec(code, loaded)
            self.assertIs(loaded["_replace_retrying"], os.replace, "没有重试助手就回退裸 os.replace")
            command = json.dumps({"action": "write", "text": '{"revision":2}'}).encode("utf-8") + b"\n"
            stdin = type("Stdin", (), {"buffer": io.BytesIO(command)})()
            with mock.patch.object(sys, "stdin", stdin), contextlib.redirect_stdout(io.StringIO()) as out:
                loaded["main"](str(root))
            self.assertEqual((root / "theme-config.json").read_bytes(), b'{"revision":2}')
            self.assertEqual(json.loads(out.getvalue().splitlines()[-1]), {"ok": True})


if __name__ == "__main__":
    unittest.main()
