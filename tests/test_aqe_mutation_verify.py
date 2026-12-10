# -*- coding: utf-8 -*-
"""定向变异验证器契约（QA-04）：基线先行、预期守卫击杀才算 KILLED、启动即崩 CRASH_INVALID 不算有效击杀、
超时有界且进程组清理、原始字节逐次 SHA-256 恢复、主仓库检出拒绝 in-place（默认沙箱拷贝零写入）。"""
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

mv = load_module("aqe_mutation_verify_under_test", ROOT / "scripts" / "aqe_mutation_verify.py")

CALC_SRC = '''UNUSED = 1


def add(a, b):
    return a + b
'''

TEST_SRC = '''import unittest
from calc import add


class CalcTest(unittest.TestCase):
    def test_add(self):
        self.assertEqual(add(1, 2), 3)


if __name__ == "__main__":
    unittest.main()
'''

GUARD_OK = [sys.executable, "-B", "-m", "unittest", "tests.test_calc"]


def make_sandbox(tmp):
    root = Path(tmp) / "proj"
    (root / "tests").mkdir(parents=True)
    (root / "calc.py").write_text(CALC_SRC, encoding="utf-8")
    (root / "tests" / "test_calc.py").write_text(TEST_SRC, encoding="utf-8")
    return root


def mutation(mid, old, new, guard=None, **extra):
    m = {"id": mid, "description": mid, "file": "calc.py", "old": old, "new": new,
         "guard_cmd": guard or GUARD_OK}
    m.update(extra)
    return m


def run(root, spec, tmp, mode="copy", isolated_dir=None):
    """跑一次完整验证，返回 (exit, report dict)。"""
    spec_path = Path(tmp) / "spec.json"
    spec_path.write_text(json.dumps({"schema": "raxbox.aqe.mutations/1", "mutations": spec}), encoding="utf-8")
    out = Path(tmp) / "report.json"
    argv = ["--target-root", str(root), "--spec", str(spec_path), "--out", str(out), "--mode", mode]
    if isolated_dir:
        argv += ["--isolated-dir", str(isolated_dir)]
    code = mv.main(argv)
    report = json.loads(out.read_text(encoding="utf-8")) if out.exists() else None
    return code, report


class MutationVerifyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = make_sandbox(self.tmp.name)
        self.calc = self.root / "calc.py"
        self.original_bytes = self.calc.read_bytes()

    def test_baseline_pass_then_expected_guard_kill(self):
        code, report = run(self.root, [mutation("MUT-01", "return a + b", "return a - b",
                                                expected_fail_pattern="AssertionError")], self.tmp.name)
        self.assertEqual(code, 0, "全部击杀 → exit 0")
        self.assertEqual(report["counts"]["killed"], 1)
        self.assertTrue(report["counts"]["all_killed"])
        self.assertTrue(report["counts"]["total"] > 0)
        item = report["mutations"][0]
        self.assertEqual(item["status"], "KILLED")
        self.assertTrue(item["baseline_ok"], "基线必须先通过")
        self.assertEqual(item["exit"] != 0, True)
        self.assertTrue(item["restore_verified"])
        self.assertEqual(self.calc.read_bytes(), self.original_bytes, "copy 模式原文件零写入")

    def test_syntax_crash_rejected_as_crash_invalid(self):
        code, report = run(self.root, [mutation("MUT-CRASH", "return a + b", "return (a + b",
                                                expected_fail_pattern="AssertionError",
                                                crash_patterns=["SyntaxError"])], self.tmp.name)
        self.assertNotEqual(code, 0)
        item = report["mutations"][0]
        self.assertEqual(item["status"], "CRASH_INVALID", "启动即崩不算有效击杀（QA-04）")
        self.assertEqual(report["counts"]["crash_invalid"], 1)
        self.assertEqual(report["counts"]["killed"], 0)
        self.assertFalse(report["counts"]["all_killed"])
        self.assertTrue(self.calc.read_bytes() == self.original_bytes)

    def test_surviving_mutation_flagged(self):
        code, report = run(self.root, [mutation("MUT-IDLE", "UNUSED = 1", "UNUSED = 2")], self.tmp.name)
        self.assertNotEqual(code, 0, "有存活 → exit 1")
        item = report["mutations"][0]
        self.assertEqual(item["status"], "SURVIVED")
        self.assertEqual(item["exit"], 0)
        self.assertFalse(report["counts"]["all_killed"])

    def test_failing_baseline_rejected_not_counted_as_kill(self):
        guard = [sys.executable, "-B", "-c", "print('env broken'); import sys; sys.exit(3)"]
        code, report = run(self.root, [mutation("MUT-BAD", "return a + b", "return a - b", guard=guard,
                                                expected_fail_pattern="AssertionError")], self.tmp.name)
        self.assertNotEqual(code, 0)
        item = report["mutations"][0]
        self.assertEqual(item["status"], "BASELINE_FAILED", "基线失败不是击杀")
        self.assertEqual(item["baseline_exit"], 3)
        self.assertEqual(report["counts"]["baseline_failed"], 1)
        self.assertEqual(report["counts"]["killed"], 0)
        self.assertFalse(report["counts"]["all_killed"])

    def test_timeout_cleanly_handled_with_process_group_kill(self):
        guard = [sys.executable, "-B", "-c", "import time; time.sleep(30)"]
        code, report = run(self.root, [mutation("MUT-HANG", "return a + b", "return a - b",
                                                guard=guard, timeout=2)], self.tmp.name)
        self.assertNotEqual(code, 0)
        item = report["mutations"][0]
        self.assertEqual(item["status"], "TIMEOUT_HANG")
        self.assertLess(item["duration_ms"], 20000, "有界超时：约 2s 返回，不被 sleep(30) 拖住")
        self.assertTrue(item["timed_out"])
        self.assertTrue(item["restore_verified"])
        self.assertEqual(self.calc.read_bytes(), self.original_bytes)

    def test_anchor_miss_is_not_run(self):
        code, report = run(self.root, [mutation("MUT-MISS", "THIS LINE DOES NOT EXIST", "x")], self.tmp.name)
        self.assertNotEqual(code, 0)
        item = report["mutations"][0]
        self.assertEqual(item["status"], "NOT_RUN")
        self.assertIn("锚点未命中", item["detail"])
        self.assertEqual(report["counts"]["not_run"], 1)

    def test_original_bytes_restored_after_every_mutation(self):
        spec = [mutation("MUT-K1", "return a + b", "return a - b", expected_fail_pattern="AssertionError"),
                mutation("MUT-CRASH", "return a + b", "return (a + b", crash_patterns=["SyntaxError"]),
                mutation("MUT-IDLE", "UNUSED = 1", "UNUSED = 2")]
        code, report = run(self.root, spec, self.tmp.name)
        self.assertNotEqual(code, 0)
        self.assertTrue(report["restore_verified"], "逐变异 SHA-256 恢复核对全部通过")
        for item in report["mutations"]:
            self.assertEqual(item["original_sha256"], item["restored_sha256"])
        self.assertEqual(self.calc.read_bytes(), self.original_bytes, "全部跑完原文件字节 100% 不变")
        c = report["counts"]
        self.assertEqual(c["killed"] + c["survived"] + c["crash_invalid"] + c["timeout"]
                         + c["not_run"] + c["baseline_failed"] + c["unexpected_fail"], c["total"])

    def test_in_place_refused_on_main_checkout_copy_mode_allowed(self):
        subprocess.run(["git", "init", "-q", str(self.root)], check=True, capture_output=True)
        spec_path = Path(self.tmp.name) / "spec.json"
        spec_path.write_text(json.dumps({"schema": "raxbox.aqe.mutations/1",
                                         "mutations": [mutation("MUT-01", "return a + b", "return a - b")]}),
                             encoding="utf-8")
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            code = mv.main(["--target-root", str(self.root), "--spec", str(spec_path),
                            "--out", str(Path(self.tmp.name) / "r.json"), "--mode", "in-place"])
        self.assertEqual(code, 2, "主仓库检出（main worktree）拒绝 in-place")
        self.assertIn("主检出", buf.getvalue())
        self.assertEqual(self.calc.read_bytes(), self.original_bytes, "拒绝时原文件未被动过")
        # 默认 copy 模式照常可用：沙箱隔离，原树零写入
        code, report = run(self.root, [mutation("MUT-01", "return a + b", "return a - b",
                                                expected_fail_pattern="AssertionError")], self.tmp.name)
        self.assertEqual(code, 0)
        self.assertEqual(report["mode"], "copy")
        self.assertTrue(report["originals_untouched"])
        self.assertNotEqual(Path(report["sandbox"]), self.root, "运行发生在沙箱副本里")

    def test_in_place_allowed_on_scratch_dir_with_sha_restore(self):
        # 非 git 临时目录：显式选择 in-place 时允许（已核实不是主检出）
        code, report = run(self.root, [mutation("MUT-01", "return a + b", "return a - b",
                                                expected_fail_pattern="AssertionError")],
                           self.tmp.name, mode="in-place")
        self.assertEqual(code, 0)
        self.assertEqual(report["mode"], "in-place")
        self.assertTrue(report["restore_verified"])
        self.assertEqual(self.calc.read_bytes(), self.original_bytes)

    def test_spec_and_safety_validation_errors(self):
        cases = [
            [mutation("MUT-EQ", "return a + b", "return a + b")],                      # old == new
            [{"id": "MUT-ABS", "description": "d", "file": "/etc/passwd",
              "old": "x", "new": "y", "guard_cmd": GUARD_OK}],                          # POSIX 绝对路径（Windows 亦须拒）
            [{"id": "MUT-WIN-ABS", "description": "d", "file": r"C:\Windows\win.ini",
              "old": "x", "new": "y", "guard_cmd": GUARD_OK}],                          # Windows 盘符绝对路径
            [{"id": "MUT-WIN-DRIVE", "description": "d", "file": "C:calc.py",
              "old": "x", "new": "y", "guard_cmd": GUARD_OK}],                          # Windows 盘符相对路径
            [{"id": "MUT-WIN-UP", "description": "d", "file": r"..\escape.py",
              "old": "x", "new": "y", "guard_cmd": GUARD_OK}],                          # Windows 反斜杠上溯
            [{"id": "MUT-NUL", "description": "d", "file": "calc\x00.py",
              "old": "x", "new": "y", "guard_cmd": GUARD_OK}],                          # 嵌入 NUL 字节
            [{"id": "MUT-DUP", "description": "d", "file": "calc.py",
              "old": "a", "new": "b", "guard_cmd": GUARD_OK},
             {"id": "MUT-DUP", "description": "d", "file": "calc.py",
              "old": "a", "new": "c", "guard_cmd": GUARD_OK}],                          # ID 重复
        ]
        for spec in cases:
            buf = io.StringIO()
            with contextlib.redirect_stderr(buf):
                code, _ = run(self.root, spec, self.tmp.name)
            self.assertEqual(code, 2, "spec 违规 → exit 2：" + buf.getvalue())

    def test_isolated_dir_sandbox_location(self):
        parent = Path(self.tmp.name) / "sandbox-parent"
        code, report = run(self.root, [mutation("MUT-01", "return a + b", "return a - b",
                                                expected_fail_pattern="AssertionError")],
                           self.tmp.name, isolated_dir=parent)
        self.assertEqual(code, 0)
        sandbox_real = os.path.normcase(os.path.realpath(report["sandbox"]))
        parent_real = os.path.normcase(os.path.realpath(str(parent)))
        self.assertEqual(os.path.commonpath([sandbox_real, parent_real]), parent_real,
                         f"{sandbox_real} 应在 {parent_real} 下")
        self.assertNotEqual(sandbox_real, parent_real)
        # 自我嵌套拒绝
        buf = io.StringIO()
        with contextlib.redirect_stderr(buf):
            code, _ = run(self.root, [mutation("MUT-01", "return a + b", "return a - b")],
                          self.tmp.name, isolated_dir=self.root)
        self.assertEqual(code, 2, "isolated-dir 在 target-root 内（自我嵌套）→ exit 2")

    def test_main_worktree_subdirectory_is_refused_for_in_place(self):
        # 对抗审查 Q04 M2：主检出的任意子目录同样拒绝 --mode in-place
        with tempfile.TemporaryDirectory() as gtmp:
            repo = Path(gtmp) / "mainrepo"
            sub = repo / "sub"
            sub.mkdir(parents=True)
            subprocess.run(["git", "-C", str(repo), "init", "--quiet"], check=True)
            self.assertTrue(mv.is_main_worktree(repo), "仓库根必须是主检出")
            self.assertTrue(mv.is_main_worktree(sub), "主检出的子目录同样必须识别为主检出")
            with self.assertRaises(mv.SpecError):
                mv.resolve_run_root(sub, "in-place", None)

    def test_in_place_refuses_filesystem_root_and_home(self):
        # 锁住跨平台根目录护栏（POSIX '/' 与 Windows 盘根如 'C:\\' 均须拒绝 --mode in-place）
        fs_root = Path(self.root.resolve().anchor)
        with self.assertRaises(mv.SpecError):
            mv.resolve_run_root(fs_root, "in-place", None)
        with self.assertRaises(mv.SpecError):
            mv.resolve_run_root(Path.home().resolve(), "in-place", None)


if __name__ == "__main__":
    unittest.main()
