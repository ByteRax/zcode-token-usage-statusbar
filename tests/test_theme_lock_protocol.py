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


if __name__ == "__main__":
    unittest.main()
