# -*- coding: utf-8 -*-
"""scripts/check_runtime.py 的自动化行为测试。

独立覆盖五组契约（不以 --self-check 替代单元测试）：
A. 资源探测与安全并发预算（CPU/cgroup、RAM、compute_safe_jobs、辅助解析）
B. 跨 worktree 互斥锁（git common-dir、回退路径、HeavyRunLock 全生命周期、跨进程争锁、异常与不可用原语）
C. Win32 结构体 ABI 布局、环境块/解包/签名设置与 WinJobObject（非 Windows 降级 + 假 kernel32 驱动 Windows 分支）
D. POSIX 进程树 RSS 聚合、安全杀进程组与 watchdog_capability
E. CLI 入口（--self-check 冒烟与用法退回）
"""
import contextlib
import ctypes
import errno
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

check_runtime = load_module("check_runtime_under_test", ROOT / "scripts" / "check_runtime.py")
SCRIPT_PATH = ROOT / "scripts" / "check_runtime.py"
NO_WINDOW = 0x08000000 if os.name == "nt" else 0

_KEEP_ENV_KEYS = (
    "PATH",
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "HOMEPATH",
    "HOMEDRIVE",
)


def _clean_env(extra=None):
    """构造跨平台净化子进程环境，保留基础系统变量并透传 UTF-8。"""
    env = {}
    for key in _KEEP_ENV_KEYS:
        value = os.environ.get(key)
        if value is not None:
            env[key] = value
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    if extra:
        env.update(extra)
    return env


def _posix_open_fd_count():
    """读取当前进程已打开的文件描述符数量（仅 POSIX）。"""
    for candidate in ("/dev/fd", "/proc/self/fd"):
        if os.path.isdir(candidate):
            return len(os.listdir(candidate))
    return None


class _FakeFuncSlot(object):
    """记录 _setup_kernel32 写入的 restype/argtypes，供离线校验。"""

    def __init__(self, impl=None):
        self.restype = None
        self.argtypes = None
        self._impl = impl
        self.calls = []

    def __call__(self, *args):
        self.calls.append(args)
        if self._impl is not None:
            return self._impl(*args)
        return 0


class _FakeKernel32(object):
    """最小假 kernel32：为非 Windows 平台上驱动 WinJobObject 分支提供可控替身。"""

    def __init__(self):
        self.CreateJobObjectW = _FakeFuncSlot()
        self.SetInformationJobObject = _FakeFuncSlot()
        self.QueryInformationJobObject = _FakeFuncSlot()
        self.AssignProcessToJobObject = _FakeFuncSlot()
        self.TerminateJobObject = _FakeFuncSlot()
        self.TerminateProcess = _FakeFuncSlot()
        self.ResumeThread = _FakeFuncSlot()
        self.CloseHandle = _FakeFuncSlot(lambda _h: 1)
        self.OpenProcess = _FakeFuncSlot()
        self.CreateProcessW = _FakeFuncSlot()
        self.K32GetProcessMemoryInfo = _FakeFuncSlot()


# =========================================================================
# A. 资源探测与安全并发
# =========================================================================

class ResourceDetectionAndBudgetTests(unittest.TestCase):
    """验证 CPU/RAM/cgroup 探测与 compute_safe_jobs 的并发预算规则。"""

    def test_compute_safe_jobs_local_default_formula_and_schema(self):
        """本地默认应为 min(8, max(1, cpu // 2), ram_cap)，返回字段齐全且类型合法。"""
        cases = [
            (18, 32768, 8, 8),   # 18//2=9 -> 受默认上限 8 限制，hard_cap=8
            (16, 32768, 8, 8),   # 16//2=8 -> 恰到默认上限，hard_cap=8
            (14, 32768, 7, 8),   # 14//2=7（配合 Python 5 片共 12 核，留 2 核）
            (12, 32768, 6, 8),   # 12//2=6
            (10, 32768, 5, 8),   # 10//2=5
            (8, 32768, 4, 7),    # 8//2=4
            (6, 32768, 3, 5),    # 6//2=3，hard_cap=5
            (3, 32768, 1, 2),    # 3//2=1，hard_cap=2
            (2, 32768, 1, 1),    # 2//2=1，hard_cap=1
            (1, 32768, 1, 1),    # 1//2=0 -> 兜底 1，hard_cap=1
            (16, 3072, 2, 2),    # ram_cap=3072//1536=2 -> 压低默认与硬上限
        ]
        for cpu, ram_mb, exp_jobs, exp_hard in cases:
            with self.subTest(cpu=cpu, ram_mb=ram_mb):
                with mock.patch.object(check_runtime, "detect_cpu_available", return_value=(cpu, "mock-cpu")), \
                     mock.patch.object(check_runtime, "detect_ram_available_mb", return_value=(ram_mb, "mock-ram")), \
                     mock.patch.object(check_runtime, "_env_says_ci", return_value=False):
                    plan = check_runtime.compute_safe_jobs()
                expected_keys = {
                    "jobs", "hard_cap", "recommended", "cpu_available", "cpu_source",
                    "ram_available_mb", "ram_source", "clamped", "reason",
                }
                self.assertEqual(set(plan.keys()), expected_keys)
                self.assertEqual(plan["jobs"], exp_jobs)
                self.assertEqual(plan["recommended"], exp_jobs)
                self.assertEqual(plan["hard_cap"], exp_hard)
                self.assertLessEqual(plan["jobs"], plan["hard_cap"])
                self.assertEqual(plan["cpu_available"], cpu)
                self.assertEqual(plan["cpu_source"], "mock-cpu")
                self.assertEqual(plan["ram_available_mb"], ram_mb)
                self.assertEqual(plan["ram_source"], "mock-ram")
                self.assertIs(plan["clamped"], False)
                self.assertIsInstance(plan["reason"], str)
                self.assertIn("local default", plan["reason"])

    def test_compute_safe_jobs_ci_default_and_low_ram_force_one(self):
        """CI 默认用 cpu-1 公式；可用内存 < 3072 MB 时强制为 1，>= 3072 MB 时按正常公式。"""
        with mock.patch.object(check_runtime, "detect_cpu_available", return_value=(4, "mock")), \
             mock.patch.object(check_runtime, "detect_ram_available_mb", return_value=(32768, "mock")), \
             mock.patch.object(check_runtime, "_env_says_ci", return_value=True):
            plan = check_runtime.compute_safe_jobs()
        self.assertEqual(plan["jobs"], 3)  # min(4, max(1, 4-1)) = 3
        self.assertEqual(plan["hard_cap"], 3)
        self.assertIn("ci default", plan["reason"])
        self.assertNotIn("ram<3072MB", plan["reason"])

        # 低内存边界：2048 MB 与 3071 MB 均低于 3072 MB，CI 下必须强制为 1
        for low_ram in (1024, 2048, 3071):
            with self.subTest(low_ram=low_ram):
                with mock.patch.object(check_runtime, "detect_cpu_available", return_value=(8, "mock")), \
                     mock.patch.object(check_runtime, "detect_ram_available_mb", return_value=(low_ram, "mock")):
                    plan = check_runtime.compute_safe_jobs(is_ci=True)
                self.assertEqual(plan["jobs"], 1)
                self.assertEqual(plan["recommended"], 1)
                self.assertIn("ram<3072MB", plan["reason"])

        # 恰好 3072 MB 不触发 <3072 强制 1，ram_cap = 2
        with mock.patch.object(check_runtime, "detect_cpu_available", return_value=(8, "mock")), \
             mock.patch.object(check_runtime, "detect_ram_available_mb", return_value=(3072, "mock")):
            boundary = check_runtime.compute_safe_jobs(is_ci=True)
        self.assertEqual(boundary["jobs"], 2)
        self.assertNotIn("ram<3072MB", boundary["reason"])

    def test_compute_safe_jobs_unknown_ram_imposes_no_ram_cap(self):
        """内存探测失败（None）时不设内存上限，只按 CPU 推导并标注 ram unknown。"""
        with mock.patch.object(check_runtime, "detect_cpu_available", return_value=(12, "mock")), \
             mock.patch.object(check_runtime, "detect_ram_available_mb", return_value=(None, "unavailable")), \
             mock.patch.object(check_runtime, "_env_says_ci", return_value=False):
            plan = check_runtime.compute_safe_jobs()
        self.assertEqual(plan["jobs"], 6)   # min(8, max(1, 12 // 2)) = 6
        self.assertEqual(plan["hard_cap"], 8)
        self.assertIsNone(plan["ram_available_mb"])
        self.assertEqual(plan["ram_source"], "unavailable")
        self.assertIn("ram unknown", plan["reason"])

    def test_compute_safe_jobs_requested_within_and_clamped_to_hard_cap(self):
        """显式 requested 未超硬上限按原值返回且 clamped=False，超过则钳制并置 clamped=True。"""
        with mock.patch.object(check_runtime, "detect_cpu_available", return_value=(12, "mock")), \
             mock.patch.object(check_runtime, "detect_ram_available_mb", return_value=(32768, "mock")), \
             mock.patch.object(check_runtime, "_env_says_ci", return_value=False):
            within = check_runtime.compute_safe_jobs(requested=6)
            at_cap = check_runtime.compute_safe_jobs(requested=8)
            clamped = check_runtime.compute_safe_jobs(requested=16)
        self.assertEqual(within["jobs"], 6)
        self.assertIs(within["clamped"], False)
        self.assertEqual(at_cap["jobs"], 8)
        self.assertIs(at_cap["clamped"], False)
        self.assertEqual(clamped["jobs"], 8)
        self.assertEqual(clamped["hard_cap"], 8)
        self.assertIs(clamped["clamped"], True)
        self.assertIn("clamped", clamped["reason"])

        # 内存较小时 hard_cap 受 ram_cap 限制，requested 同样被钳制
        with mock.patch.object(check_runtime, "detect_cpu_available", return_value=(16, "mock")), \
             mock.patch.object(check_runtime, "detect_ram_available_mb", return_value=(4608, "mock")):
            ram_clamped = check_runtime.compute_safe_jobs(requested=5, is_ci=False)
        self.assertEqual(ram_clamped["hard_cap"], 3)  # 4608 // 1536 == 3
        self.assertEqual(ram_clamped["jobs"], 3)
        self.assertIs(ram_clamped["clamped"], True)

    def test_compute_safe_jobs_rejects_invalid_requested(self):
        """requested 为 0、负数、布尔或非 int 时必须抛 ValueError。"""
        for bad in (0, -1, -99, True, False, 1.5, "2", [2]):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    check_runtime.compute_safe_jobs(requested=bad)

    def test_compute_python_jobs_default_leaves_two_cores_and_caps_at_six(self):
        """缺省分片数 = clamp(cpu - node_jobs - 2, 1, 6)：给交互留 2 核，再多核也不超过 6 片。"""
        cases = [
            (18, 16384, 8, 6),   # 18-8-2=8 -> 封顶 6
            (14, 12846, 8, 4),   # 14-8-2=4
            (14, 12846, 6, 6),   # 14-6-2=6 -> 恰到 6 片上限
            (8, 8192, 4, 2),     # 8-4-2=2
            (7, 8192, 5, 1),     # 7-5-2=0 -> 兜底 1
            (4, 7000, 3, 1),     # 4-3-2=-1 -> 兜底 1
            (32, None, 6, 6),    # 内存未知：不设内存上限，仍受 6 片封顶
        ]
        for cpu, ram_mb, node_jobs, expected in cases:
            with self.subTest(cpu=cpu, ram_mb=ram_mb, node_jobs=node_jobs):
                plan = check_runtime.compute_python_jobs(cpu, ram_mb, node_jobs)
                self.assertEqual(plan["jobs"], expected)
                self.assertEqual(plan["recommended"], expected)
                self.assertIs(plan["clamped"], False)
                self.assertEqual(set(plan), {"jobs", "recommended", "clamped", "reason"})

    def test_compute_python_jobs_ram_cap(self):
        """可用内存已知时缺省分片数再被 max(1, MB // 1024) 封顶；不足 1 GB 时仍保底 1 片。"""
        self.assertEqual(check_runtime.compute_python_jobs(14, 2048, 6)["jobs"], 2)
        self.assertEqual(check_runtime.compute_python_jobs(14, 2049, 6)["jobs"], 2)   # 2049//1024 == 2
        self.assertEqual(check_runtime.compute_python_jobs(14, 512, 6)["jobs"], 1)
        self.assertIn("ram_cap=2", check_runtime.compute_python_jobs(14, 2048, 6)["reason"])

    def test_compute_python_jobs_requested_clamped_to_six_and_rejects_invalid(self):
        """显式 --python-jobs 只在 1~6 内生效（超出钳制并注明）；非正整数、布尔与非整数按用法错误拒绝。"""
        within = check_runtime.compute_python_jobs(14, 12846, 6, requested=2)
        self.assertEqual((within["jobs"], within["clamped"]), (2, False))
        clamped = check_runtime.compute_python_jobs(14, 12846, 6, requested=9)
        self.assertEqual((clamped["jobs"], clamped["clamped"], clamped["recommended"]), (6, True, 6))
        self.assertIn("clamped", clamped["reason"])
        # 显式值不再被缺省公式压低（小机器上仍可按需多开，上限 6）
        self.assertEqual(check_runtime.compute_python_jobs(4, 7000, 3, requested=5)["jobs"], 5)
        for bad in (0, -1, True, False, 2.0, "2", [2]):
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    check_runtime.compute_python_jobs(14, 12846, 6, requested=bad)

    def test_env_says_ci_ignores_falsy_strings_and_detects_truthy_keys(self):
        """CI 环境变量为 0/false/空白时不误判，有效值返回 True。"""
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertFalse(check_runtime._env_says_ci())
        with mock.patch.dict(os.environ, {"CI": "0", "GITHUB_ACTIONS": "False", "DRONE": "  "}, clear=True):
            self.assertFalse(check_runtime._env_says_ci())
        with mock.patch.dict(os.environ, {"GITHUB_ACTIONS": "true"}, clear=True):
            self.assertTrue(check_runtime._env_says_ci())

    def test_detect_cpu_available_real_shape_and_linux_cgroup_cap(self):
        """真实调用返回 (int>=1, str)；Linux 下 cgroup v2/v1 有限配额应对核数向下取整封顶（最低 1）。"""
        cores, src = check_runtime.detect_cpu_available()
        self.assertIsInstance(cores, int)
        self.assertGreaterEqual(cores, 1)
        self.assertIsInstance(src, str)
        self.assertTrue(len(src) > 0)

        with mock.patch.object(check_runtime.sys, "platform", "linux"), \
             mock.patch.object(check_runtime.os, "cpu_count", return_value=8), \
             mock.patch.object(check_runtime, "_cgroup_v2_cpu_quota", return_value=2.75), \
             mock.patch.object(check_runtime, "_cgroup_v1_cpu_quota", return_value=None):
            if hasattr(os, "sched_getaffinity"):
                with mock.patch.object(check_runtime.os, "sched_getaffinity", return_value=set(range(8))):
                    c2, s2 = check_runtime.detect_cpu_available()
            else:
                c2, s2 = check_runtime.detect_cpu_available()
        self.assertEqual(c2, 2)
        self.assertIn("cgroup v2", s2)

        # 配额 < 1 时地板值应保底为 1
        with mock.patch.object(check_runtime.sys, "platform", "linux"), \
             mock.patch.object(check_runtime.os, "cpu_count", return_value=8), \
             mock.patch.object(check_runtime, "_cgroup_v2_cpu_quota", return_value=None), \
             mock.patch.object(check_runtime, "_cgroup_v1_cpu_quota", return_value=0.5):
            if hasattr(os, "sched_getaffinity"):
                with mock.patch.object(check_runtime.os, "sched_getaffinity", return_value=set(range(8))):
                    c1, s1 = check_runtime.detect_cpu_available()
            else:
                c1, s1 = check_runtime.detect_cpu_available()
        self.assertEqual(c1, 1)
        self.assertIn("cgroup v1", s1)

    def test_detect_ram_available_mb_shape_and_unavailable_fallback(self):
        """返回 (int>0 或 None, str)；未知时返回 (None, 'unavailable') 而不是编造 0。"""
        ram_mb, ram_src = check_runtime.detect_ram_available_mb()
        self.assertTrue(ram_mb is None or (isinstance(ram_mb, int) and ram_mb > 0))
        self.assertIsInstance(ram_src, str)
        self.assertTrue(len(ram_src) > 0)

        # macOS 两个探针都失败 -> (None, "unavailable")
        with mock.patch.object(check_runtime, "_IS_WINDOWS", False), \
             mock.patch.object(check_runtime.sys, "platform", "darwin"), \
             mock.patch.object(check_runtime, "_macos_ram_via_vm_stat", return_value=None), \
             mock.patch.object(check_runtime, "_macos_ram_via_sysctl", return_value=None):
            self.assertEqual(check_runtime.detect_ram_available_mb(), (None, "unavailable"))

        # Linux 探针失败 -> (None, "unavailable")
        with mock.patch.object(check_runtime, "_IS_WINDOWS", False), \
             mock.patch.object(check_runtime.sys, "platform", "linux"), \
             mock.patch.object(check_runtime, "_linux_ram_available_mb", return_value=None):
            self.assertEqual(check_runtime.detect_ram_available_mb(), (None, "unavailable"))

        # _linux_ram_available_mb 优先 MemAvailable，缺失时回退 MemFree
        meminfo_avail = "MemTotal:       16384000 kB\nMemFree:         2048000 kB\nMemAvailable:    8192000 kB\n"
        with mock.patch.object(check_runtime, "_read_text_file", return_value=meminfo_avail):
            self.assertEqual(check_runtime._linux_ram_available_mb(), (8000, "/proc/meminfo MemAvailable"))
        meminfo_free_only = "MemTotal:       16384000 kB\nMemFree:         4096000 kB\n"
        with mock.patch.object(check_runtime, "_read_text_file", return_value=meminfo_free_only):
            self.assertEqual(check_runtime._linux_ram_available_mb(), (4000, "/proc/meminfo MemFree"))

    def test_cgroup_v2_cpu_quota_parses_temp_files(self):
        """用真实临时文件验证 cpu.max 的三种典型写法及缺失文件分支。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        cpu_max_file = Path(tmp.name) / "cpu.max"
        real_read = check_runtime._read_text_file

        def _redirect_read(path, limit_bytes=65536):
            if path == "/sys/fs/cgroup/cpu.max":
                return real_read(str(cpu_max_file), limit_bytes)
            return None

        with mock.patch.object(check_runtime, "_read_text_file", side_effect=_redirect_read):
            # 读不到文件时返回 None
            self.assertIsNone(check_runtime._cgroup_v2_cpu_quota())

            cpu_max_file.write_text("max 100000\n", encoding="utf-8")
            self.assertIsNone(check_runtime._cgroup_v2_cpu_quota())

            cpu_max_file.write_text("50000 100000\n", encoding="utf-8")
            self.assertAlmostEqual(check_runtime._cgroup_v2_cpu_quota(), 0.5)

            cpu_max_file.write_text("200000 100000\n", encoding="utf-8")
            self.assertAlmostEqual(check_runtime._cgroup_v2_cpu_quota(), 2.0)

            cpu_max_file.write_text("50000 0\n", encoding="utf-8")
            self.assertIsNone(check_runtime._cgroup_v2_cpu_quota())

    def test_cgroup_v1_cpu_quota_parses_temp_files(self):
        """用真实临时文件验证 cgroup v1 的 quota/period 换算与无限/缺失分支。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        quota_file = Path(tmp.name) / "cpu.cfs_quota_us"
        period_file = Path(tmp.name) / "cpu.cfs_period_us"
        real_read = check_runtime._read_text_file

        def _redirect_read(path, limit_bytes=65536):
            if path == "/sys/fs/cgroup/cpu/cpu.cfs_quota_us":
                return real_read(str(quota_file), limit_bytes)
            if path == "/sys/fs/cgroup/cpu/cpu.cfs_period_us":
                return real_read(str(period_file), limit_bytes)
            return None

        with mock.patch.object(check_runtime, "_read_text_file", side_effect=_redirect_read):
            # 两个文件均不存在
            self.assertIsNone(check_runtime._cgroup_v1_cpu_quota())

            # -1 表示不限额
            quota_file.write_text("-1\n", encoding="utf-8")
            period_file.write_text("100000\n", encoding="utf-8")
            self.assertIsNone(check_runtime._cgroup_v1_cpu_quota())

            # 0.5 核
            quota_file.write_text("50000\n", encoding="utf-8")
            self.assertAlmostEqual(check_runtime._cgroup_v1_cpu_quota(), 0.5)

            # 2.0 核
            quota_file.write_text("200000\n", encoding="utf-8")
            self.assertAlmostEqual(check_runtime._cgroup_v1_cpu_quota(), 2.0)

            # 缺少 period 文件返回 None
            period_file.unlink()
            self.assertIsNone(check_runtime._cgroup_v1_cpu_quota())

    def test_read_text_file_and_first_int_in_boundaries(self):
        """验证 _read_text_file（缺失、空文件、截断）与 _first_int_in 的边界。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        missing = Path(tmp.name) / "missing.txt"
        empty = Path(tmp.name) / "empty.txt"
        long_file = Path(tmp.name) / "long.txt"
        empty.write_text("", encoding="utf-8")
        long_file.write_text("0123456789abcdefghij", encoding="utf-8")

        self.assertIsNone(check_runtime._read_text_file(str(missing)))
        self.assertEqual(check_runtime._read_text_file(str(empty)), "")
        self.assertEqual(check_runtime._read_text_file(str(long_file), limit_bytes=10), "0123456789")

        self.assertIsNone(check_runtime._first_int_in(None))
        self.assertIsNone(check_runtime._first_int_in(""))
        self.assertIsNone(check_runtime._first_int_in("no digits here"))
        self.assertEqual(check_runtime._first_int_in("prefix 42 middle 99"), 42)


# =========================================================================
# B. 跨 worktree 互斥锁
# =========================================================================

class HeavyRunLockTests(unittest.TestCase):
    """验证 git common-dir 解析、默认锁路径回退与 HeavyRunLock 的跨进程互斥语义。"""

    def _run_git(self, repo_dir, *args):
        proc = subprocess.run(
            ["git", "-C", str(repo_dir)] + list(args),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            encoding="utf-8",
            timeout=20,
            env=_clean_env(),
            creationflags=NO_WINDOW,
        )
        self.assertEqual(proc.returncode, 0, "git %s failed: %s" % (args, proc.stderr))
        return proc.stdout

    def test_resolve_git_common_dir_repo_non_git_and_worktree(self):
        """普通目录返回 None；git 仓库返回绝对 .git 路径；linked worktree 与主仓库解析到同一 common-dir。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        non_git = Path(tmp.name) / "plain"
        non_git.mkdir()
        self.assertIsNone(check_runtime.resolve_git_common_dir(non_git))

        repo = Path(tmp.name) / "repo"
        repo.mkdir()
        self._run_git(repo, "init")
        main_common = check_runtime.resolve_git_common_dir(repo)
        self.assertIsNotNone(main_common)
        self.assertTrue(main_common.is_absolute())
        self.assertEqual(main_common.resolve(), (repo / ".git").resolve())

        # 提交一次空提交以支持 git worktree add
        self._run_git(
            repo,
            "-c", "user.name=Test",
            "-c", "user.email=test@example.com",
            "commit", "--allow-empty", "-m", "init",
        )
        wt = Path(tmp.name) / "wt-secondary"
        self._run_git(repo, "worktree", "add", str(wt), "-b", "wt-test-branch")

        def _cleanup_wt():
            subprocess.run(
                ["git", "-C", str(repo), "worktree", "remove", "--force", str(wt)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=20,
                env=_clean_env(),
                creationflags=NO_WINDOW,
            )

        self.addCleanup(_cleanup_wt)

        wt_common = check_runtime.resolve_git_common_dir(wt)
        self.assertIsNotNone(wt_common)
        # 必须逐字符相同，不能只比 resolve() 之后的：主克隆拿到相对路径、worktree 拿到绝对路径，
        # 路径里有符号链接时（macOS 的 /var、/tmp）两种拼法是两个字符串——锁文件路径就跟着分家，互斥失效
        self.assertEqual(wt_common, main_common)
        self.assertEqual(check_runtime.default_lock_path(wt), check_runtime.default_lock_path(repo))
        # 从符号链接后的路径进去，也落到同一个规范路径
        link = Path(tmp.name) / "repo-link"
        try:
            os.symlink(str(repo), str(link))
        except OSError as e:
            # 同 test_renderer_bridge：建目录符号链接在 Windows 无特权时抛 WinError 1314，按环境跳过
            if sys.platform == "win32" and (getattr(e, "winerror", None) == 1314 or e.errno == errno.EPERM):
                self.skipTest("Windows 无符号链接特权（WinError 1314）")
            raise
        self.addCleanup(lambda: os.unlink(str(link)))
        self.assertEqual(check_runtime.resolve_git_common_dir(link), main_common)

    def test_default_lock_path_primary_fallback_and_unavailable(self):
        """可写 common-dir 优先落 common-dir；不可写时回退 tempdir 稳定散列文件名；回退目录不存在抛错。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        repo_a = Path(tmp.name) / "repo-alpha"
        repo_b = Path(tmp.name) / "repo-beta"
        common_a = repo_a / ".git"
        common_b = repo_b / ".git"
        common_a.mkdir(parents=True)
        common_b.mkdir(parents=True)

        # 主路径：common-dir 可写 -> <common-dir>/zusage-check-heavy.lock
        with mock.patch.object(check_runtime, "resolve_git_common_dir", return_value=common_a):
            primary = check_runtime.default_lock_path(repo_a)
        self.assertEqual(primary, common_a / "zusage-check-heavy.lock")

        # 回退路径：common-dir 不可写 -> 系统临时目录稳定散列名，永不落进源码树
        with mock.patch.object(check_runtime, "resolve_git_common_dir", return_value=common_a), \
             mock.patch.object(check_runtime.os, "access", return_value=False):
            fb_a1 = check_runtime.default_lock_path(repo_a)
            fb_a2 = check_runtime.default_lock_path(repo_a)
        with mock.patch.object(check_runtime, "resolve_git_common_dir", return_value=common_b), \
             mock.patch.object(check_runtime.os, "access", return_value=False):
            fb_b = check_runtime.default_lock_path(repo_b)

        self.assertEqual(fb_a1, fb_a2)
        self.assertNotEqual(fb_a1, fb_b)
        self.assertEqual(fb_a1.parent.resolve(), Path(tempfile.gettempdir()).resolve())
        self.assertNotIn(repo_a.resolve(), fb_a1.resolve().parents)
        self.assertNotIn("repo-alpha", fb_a1.name)

        # 连回退目录都不可用时抛 LockUnavailableError
        missing_tmp = os.path.join(tmp.name, "no-such-temp-dir")
        with mock.patch.object(check_runtime, "resolve_git_common_dir", return_value=None), \
             mock.patch.object(check_runtime.tempfile, "gettempdir", return_value=missing_tmp):
            with self.assertRaises(check_runtime.LockUnavailableError):
                check_runtime.default_lock_path(repo_a)

    def _independent_clones_with_manifest(self, tmp):
        """同一仓库的两个独立克隆（各自一份 git 目录），都带着插件清单；返回 (clone_a, clone_b)。"""
        clone_a = Path(tmp) / "clone-a"
        manifest = clone_a.joinpath(*check_runtime._REPO_IDENTITY_MARKER)
        manifest.parent.mkdir(parents=True)
        manifest.write_text('{"name": "zcode-token-usage-statusbar"}\n', encoding="utf-8")
        self._run_git(clone_a, "init", "-q")
        self._run_git(clone_a, "add", str(manifest))
        self._run_git(clone_a, "-c", "user.name=Test", "-c", "user.email=test@example.com",
                      "commit", "-q", "-m", "init")
        clone_b = Path(tmp) / "clone-b"
        self._run_git(clone_a, "clone", "-q", str(clone_a), str(clone_b))
        return clone_a, clone_b

    def test_repo_identity_follows_the_plugin_manifest_across_independent_clones(self):
        """仓库身份取插件清单里的插件名：同一仓库的两个独立克隆各有自己的 git 目录，
        旧的 common-dir 锁互相看不见，机器级锁与结果目录却必须落到同一个文件。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        clone_a, clone_b = self._independent_clones_with_manifest(tmp.name)

        # 两个克隆的 git 目录确实是两份：旧锁按 common-dir 分家
        self.assertNotEqual(check_runtime.resolve_git_common_dir(clone_a),
                            check_runtime.resolve_git_common_dir(clone_b))
        self.assertNotEqual(check_runtime.default_lock_path(clone_a),
                            check_runtime.default_lock_path(clone_b))

        self.assertEqual(check_runtime.repo_identity(clone_a), "plugin:zcode-token-usage-statusbar")
        self.assertEqual(check_runtime.repo_identity(clone_b), check_runtime.repo_identity(clone_a))
        temp_root = Path(tempfile.gettempdir())
        machine_lock = check_runtime.machine_lock_path(clone_a)
        self.assertEqual(machine_lock, check_runtime.machine_lock_path(clone_b))
        self.assertEqual(machine_lock.parent, temp_root)
        self.assertRegex(machine_lock.name, r"^zusage-check-heavy-\d+-[0-9a-f]{16}\.lock$")
        results = check_runtime.results_dir_path(clone_a)
        self.assertEqual(results, check_runtime.results_dir_path(clone_b))
        self.assertEqual(results.parent.parent, temp_root)
        self.assertEqual(results.name, "results")
        self.assertRegex(results.parent.name, r"^zusage-check-teststate-\d+-[0-9a-f]{16}$")
        # 锁跨测试/真实运行共享，证据目录按用途分开；两者都跨克隆稳定且不在源码树里
        with mock.patch.dict(check_runtime.os.environ, {"ZUSAGE_CHECK_TEST_STATE": "0"}):
            self.assertNotEqual(results, check_runtime.results_dir_path(clone_a))
        for path in (machine_lock, results):
            self.assertFalse(str(path).startswith(str(Path(tmp.name))))

    def test_repo_identity_falls_back_to_git_common_dir_then_root(self):
        """插件清单读不到（缺失、坏 JSON、没有可用的 name）时退回 git common-dir；
        连 git 仓库都不是时退回目录自身的规范路径。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        clone_a, clone_b = self._independent_clones_with_manifest(tmp.name)
        by_manifest = check_runtime.machine_lock_path(clone_b)

        manifest_b = clone_b.joinpath(*check_runtime._REPO_IDENTITY_MARKER)
        common_b = check_runtime.resolve_git_common_dir(clone_b)
        expected_common = "common:" + os.path.normcase(str(common_b))
        for broken in (None, "{not json", '{"name": ""}', '{"name": "   "}', '{"version": "1"}', '["x"]'):
            with self.subTest(manifest=broken):
                if broken is None:
                    manifest_b.unlink()
                else:
                    manifest_b.write_text(broken, encoding="utf-8")
                self.assertEqual(check_runtime.repo_identity(clone_b), expected_common)
                # 退回 common-dir 后与另一个克隆分家（这正是读得到清单时要避免的情形）
                self.assertNotEqual(check_runtime.machine_lock_path(clone_b), by_manifest)

        plain = Path(tmp.name) / "not-a-repo"
        plain.mkdir()
        self.assertEqual(check_runtime.repo_identity(plain),
                         "root:" + os.path.normcase(os.path.realpath(str(plain))))
        self.assertEqual(check_runtime.machine_lock_path(plain),
                         Path(tempfile.gettempdir()) / (
                             "zusage-check-heavy-%s-%s.lock" % (
                                 getattr(os, "getuid", lambda: 0)(),
                                 check_runtime.hashlib.sha1(check_runtime.repo_identity(plain).encode("utf-8")).hexdigest()[:16])))

    def test_unittest_state_is_isolated_but_heavy_lock_stays_shared(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        clone_a, clone_b = self._independent_clones_with_manifest(tmp.name)
        with mock.patch.dict(check_runtime.os.environ, {"ZUSAGE_CHECK_TEST_STATE": "1"}):
            test_results = check_runtime.results_dir_path(clone_a)
            test_anchor = check_runtime.anchor_path(clone_a)
            test_ledger = check_runtime.ledger_path(clone_a)
            test_shadow = check_runtime.fast_gate_shadow_path(clone_a)
            test_breaker = check_runtime.fast_gate_breaker_path(clone_a)
        with mock.patch.dict(check_runtime.os.environ, {"ZUSAGE_CHECK_TEST_STATE": "0"}):
            run_results = check_runtime.results_dir_path(clone_a)
            self.assertEqual(run_results, check_runtime.results_dir_path(clone_b))
            self.assertNotEqual(test_results, run_results)
            self.assertEqual(test_anchor.parent, test_results.parent)
            self.assertEqual(test_ledger.parent, test_results.parent)
            self.assertEqual(test_shadow.parent, test_results.parent)
            self.assertEqual(test_breaker.parent, test_results.parent)
            self.assertNotEqual(test_anchor.parent, run_results.parent)
            self.assertEqual(check_runtime.machine_lock_path(clone_a),
                             check_runtime.machine_lock_path(clone_b))
        with mock.patch.dict(check_runtime.os.environ):
            check_runtime.os.environ.pop("ZUSAGE_CHECK_TEST_STATE", None)
            self.assertEqual(check_runtime.results_dir_path(clone_a), run_results)

    def test_heavy_run_lock_lifecycle_sidecar_whitelist_and_never_unlinked(self):
        """验证加锁、旁车键白名单与目录名清洗、fd 不可继承、释放后删旁车但保留锁文件、release 幂等与上下文管理器。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lock_file = Path(tmp.name) / "heavy.lock"

        lock = check_runtime.HeavyRunLock(
            lock_file,
            timeout_s=0.5,
            poll_interval=0.02,
            owner_meta={
                "mode": "full",
                "worktree_name": "/Users/dev/project/wt-demo/",
                "argv": ["--secret-flag"],
                "env": "API_KEY=123",
                "token": "top-secret",
            },
        )
        self.addCleanup(lock.release)
        lock.acquire()

        self.assertTrue(lock.acquired)
        self.assertTrue(lock_file.exists())
        self.assertTrue(lock.owner_path.exists())
        if os.name != "nt":
            self.assertFalse(os.get_inheritable(lock._fd))
        inode_before = os.stat(str(lock_file)).st_ino

        owner_data = json.loads(lock.owner_path.read_text(encoding="utf-8"))
        self.assertEqual(set(owner_data.keys()), {"pid", "mode", "worktree_name", "acquired_at"})
        self.assertEqual(owner_data["pid"], os.getpid())
        self.assertEqual(owner_data["mode"], "full")
        self.assertEqual(owner_data["worktree_name"], "wt-demo")
        self.assertNotIn("argv", owner_data)
        self.assertNotIn("env", owner_data)
        self.assertNotIn("token", owner_data)

        lock.release()
        self.assertFalse(lock.acquired)
        self.assertEqual(lock._fd, -1)
        self.assertFalse(lock.owner_path.exists())
        # 核心契约：锁文件永不 unlink，inode 保持不变
        self.assertTrue(lock_file.exists())
        self.assertEqual(os.stat(str(lock_file)).st_ino, inode_before)
        # 幂等释放不抛错
        lock.release()

        # Windows 风格路径也应剥离为裸目录名，且 with 退出即释放
        with check_runtime.HeavyRunLock(
            lock_file,
            timeout_s=0.5,
            poll_interval=0.02,
            owner_meta={"mode": "quick", "worktree_name": "C:\\work\\wt-win\\"},
        ) as ctx_lock:
            self.assertTrue(ctx_lock.acquired)
            ctx_owner = json.loads(ctx_lock.owner_path.read_text(encoding="utf-8"))
            self.assertEqual(ctx_owner["worktree_name"], "wt-win")
        self.assertFalse(ctx_lock.acquired)
        self.assertEqual(ctx_lock._fd, -1)
        self.assertFalse(ctx_lock.owner_path.exists())
        self.assertTrue(lock_file.exists())

    def test_owner_file_is_removed_while_the_lock_is_still_held(self):
        """释放时先删持锁者信息再放锁：放锁之后再删，会误删新持锁方刚写进去的信息（等锁提示就说不出谁在持锁）。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lock_file = Path(tmp.name) / "heavy.lock"
        lock = check_runtime.HeavyRunLock(lock_file, timeout_s=0.5, poll_interval=0.02,
                                          owner_meta={"mode": "full", "worktree_name": "wt-a"})
        lock.acquire()
        self.addCleanup(lock.release)
        held_when_removing = []
        real_remove = lock._remove_owner_file

        def remove():
            # 删信息的那一刻锁必须还在自己手里：此时别人拿不到
            rival = check_runtime.HeavyRunLock(lock_file, timeout_s=0.0, poll_interval=0.01,
                                               owner_meta={"mode": "full", "worktree_name": "wt-b"})
            try:
                rival.acquire()
                held_when_removing.append(False)
                rival.release()
            except check_runtime.LockTimeoutError:
                held_when_removing.append(True)
            real_remove()

        with mock.patch.object(lock, "_remove_owner_file", side_effect=remove):
            lock.release()
        self.assertEqual(held_when_removing, [True])
        self.assertFalse(lock.owner_path.exists())
        # 放锁之后别人立刻拿得到
        rival = check_runtime.HeavyRunLock(lock_file, timeout_s=0.5, poll_interval=0.02)
        rival.acquire()
        rival.release()

    def test_heavy_run_lock_same_process_contention_timeout_and_waited_seconds(self):
        """同进程第二次获取超时抛 LockTimeoutError，waited_seconds 落在合理区间且关闭 fd。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lock_file = Path(tmp.name) / "contend.lock"

        holder = check_runtime.HeavyRunLock(lock_file, timeout_s=0.5, poll_interval=0.02, owner_meta={"mode": "holder"})
        self.addCleanup(holder.release)
        holder.acquire()

        contender = check_runtime.HeavyRunLock(lock_file, timeout_s=0.25, poll_interval=0.02)
        with self.assertRaises(check_runtime.LockTimeoutError) as ctx:
            contender.acquire()
        self.assertFalse(contender.acquired)
        self.assertEqual(contender._fd, -1)
        self.assertGreaterEqual(contender.waited_seconds, 0.20)
        self.assertLess(contender.waited_seconds, 1.5)
        self.assertIn(str(os.getpid()), str(ctx.exception))

    def test_heavy_run_lock_on_wait_throttling_5s_and_faulty_observer_tolerance(self):
        """用假时钟验证 on_wait 至多每 5 秒触发一次，且回调抛普通异常不中断等锁循环。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lock_file = Path(tmp.name) / "throttle.lock"

        holder = check_runtime.HeavyRunLock(lock_file, timeout_s=0.5, poll_interval=0.02, owner_meta={"mode": "busy"})
        self.addCleanup(holder.release)
        holder.acquire()

        clock = [100.0]
        reports = []

        def _fake_monotonic():
            return clock[0]

        def _fake_sleep(seconds):
            clock[0] += seconds

        def _on_wait(waited_s, owner_info):
            reports.append((waited_s, owner_info))
            if len(reports) == 1:
                raise RuntimeError("observer bug must not break acquire")

        contender = check_runtime.HeavyRunLock(
            lock_file, timeout_s=12.0, poll_interval=1.0, on_wait=_on_wait,
        )
        with mock.patch.object(check_runtime.time, "monotonic", side_effect=_fake_monotonic), \
             mock.patch.object(check_runtime.time, "sleep", side_effect=_fake_sleep):
            with self.assertRaises(check_runtime.LockTimeoutError):
                contender.acquire()

        self.assertEqual(len(reports), 2)
        self.assertAlmostEqual(reports[0][0], 5.0, places=2)
        self.assertAlmostEqual(reports[1][0], 10.0, places=2)
        self.assertGreaterEqual(reports[1][0] - reports[0][0], 5.0)
        self.assertEqual(reports[0][1]["pid"], os.getpid())
        self.assertEqual(reports[0][1]["mode"], "busy")
        self.assertEqual(contender._fd, -1)

    def test_heavy_run_lock_keyboard_interrupt_closes_fd(self):
        """等锁期间抛出 KeyboardInterrupt 时必须立即中断并关闭 fd。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lock_file = Path(tmp.name) / "kbi.lock"

        holder = check_runtime.HeavyRunLock(lock_file, timeout_s=0.5, poll_interval=0.02)
        self.addCleanup(holder.release)
        holder.acquire()

        def _raise_kbi(_waited, _info):
            raise KeyboardInterrupt()

        interrupted = check_runtime.HeavyRunLock(
            lock_file, timeout_s=2.0, poll_interval=0.02, on_wait=_raise_kbi,
        )
        with mock.patch.object(check_runtime, "_WAIT_REPORT_EVERY_S", 0.02):
            with self.assertRaises(KeyboardInterrupt):
                interrupted.acquire()
        self.assertFalse(interrupted.acquired)
        self.assertEqual(interrupted._fd, -1)

    @unittest.skipIf(os.name == "nt", "Windows 无 /dev/fd 或 /proc/self/fd 文件描述符枚举")
    def test_heavy_run_lock_keyboard_interrupt_no_posix_fd_leak(self):
        """POSIX 上等锁被 KeyboardInterrupt 打断后，进程打开的 fd 数量不应增加。"""
        before = _posix_open_fd_count()
        if before is None:
            self.skipTest("当前 POSIX 环境不可枚举 /dev/fd 或 /proc/self/fd")
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lock_file = Path(tmp.name) / "kbi-fd.lock"

        holder = check_runtime.HeavyRunLock(lock_file, timeout_s=0.5, poll_interval=0.02)
        self.addCleanup(holder.release)
        holder.acquire()
        baseline_with_holder = _posix_open_fd_count()

        def _raise_kbi(_waited, _info):
            raise KeyboardInterrupt()

        interrupted = check_runtime.HeavyRunLock(
            lock_file, timeout_s=2.0, poll_interval=0.02, on_wait=_raise_kbi,
        )
        with mock.patch.object(check_runtime, "_WAIT_REPORT_EVERY_S", 0.02):
            with self.assertRaises(KeyboardInterrupt):
                interrupted.acquire()
        after = _posix_open_fd_count()
        self.assertEqual(after, baseline_with_holder)

    def test_heavy_run_lock_cross_process_contention_and_handoff(self):
        """真实子进程持锁时：父进程超时报 LockTimeoutError，等对方释放后拿锁且 on_wait 看到对方 pid。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lock_file = Path(tmp.name) / "cross-proc.lock"

        child_code = (
            "import importlib.util, os, sys, time\n"
            "spec = importlib.util.spec_from_file_location('cr', sys.argv[1])\n"
            "cr = importlib.util.module_from_spec(spec)\n"
            "spec.loader.exec_module(cr)\n"
            "lock = cr.HeavyRunLock(sys.argv[2], timeout_s=5.0, poll_interval=0.02, "
            "owner_meta={'mode': 'child-holder', 'worktree_name': 'wt-child'})\n"
            "with lock:\n"
            "    sys.stdout.write('LOCKED %d\\n' % os.getpid())\n"
            "    sys.stdout.flush()\n"
            "    sys.stdin.read()\n"
        )
        proc = subprocess.Popen(
            [sys.executable, "-B", "-c", child_code, str(SCRIPT_PATH), str(lock_file)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            encoding="utf-8",
            env=_clean_env(),
            creationflags=NO_WINDOW,
        )

        def _cleanup_child():
            if proc.poll() is None:
                try:
                    proc.kill()
                except OSError:
                    pass
                try:
                    proc.wait(timeout=5)
                except subprocess.SubprocessError:
                    pass
            for stream in (proc.stdin, proc.stdout, proc.stderr):
                if stream is not None:
                    try:
                        stream.close()
                    except OSError:
                        pass

        self.addCleanup(_cleanup_child)

        # 用独立线程读就绪行，避免子进程异常时死等
        ready_line = []

        def _read_ready():
            ready_line.append(proc.stdout.readline())

        reader = threading.Thread(target=_read_ready, daemon=True)
        reader.start()
        reader.join(timeout=10.0)
        self.assertTrue(ready_line and ready_line[0].startswith("LOCKED "),
                        "子进程未按预期拿到锁: %r" % (ready_line,))
        child_pid = int(ready_line[0].strip().split()[1])
        self.assertEqual(child_pid, proc.pid)

        # 阶段 1：短超时必然争锁失败
        short_try = check_runtime.HeavyRunLock(lock_file, timeout_s=0.2, poll_interval=0.02)
        with self.assertRaises(check_runtime.LockTimeoutError) as ctx:
            short_try.acquire()
        self.assertIn(str(child_pid), str(ctx.exception))

        # 阶段 2：等锁期间安排子进程在 0.2s 后退出释放锁，父进程应观察到子进程 pid 并成功接管
        seen_owners = []

        def _release_child_later():
            time.sleep(0.2)
            try:
                proc.stdin.close()
            except OSError:
                pass

        releaser = threading.Thread(target=_release_child_later, daemon=True)
        releaser.start()

        handoff = check_runtime.HeavyRunLock(
            lock_file,
            timeout_s=5.0,
            poll_interval=0.02,
            on_wait=lambda waited, info: seen_owners.append((waited, info)),
        )
        self.addCleanup(handoff.release)
        with mock.patch.object(check_runtime, "_WAIT_REPORT_EVERY_S", 0.04):
            handoff.acquire()

        releaser.join(timeout=5.0)
        self.assertEqual(proc.wait(timeout=5.0), 0)
        self.assertTrue(handoff.acquired)
        self.assertGreater(handoff.waited_seconds, 0.05)
        self.assertTrue(any(
            isinstance(info, dict) and info.get("pid") == child_pid and info.get("mode") == "child-holder"
            for _w, info in seen_owners
        ), "on_wait 未收到子进程持有者信息: %r" % (seen_owners,))

    def test_heavy_run_lock_unsupported_primitive_raises_unavailable(self):
        """底层锁原语报 ENOLCK/ENOSYS/EOPNOTSUPP 或完全缺失时抛 LockUnavailableError，绝不静默放行。"""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        lock_file = Path(tmp.name) / "nosup.lock"

        if check_runtime._fcntl is not None:
            for code_name in ("ENOLCK", "ENOSYS", "EOPNOTSUPP"):
                code = getattr(errno, code_name, None)
                if code is None:
                    continue
                with self.subTest(errno=code_name):
                    lock = check_runtime.HeavyRunLock(lock_file, timeout_s=0.2, poll_interval=0.02)
                    with mock.patch.object(
                        check_runtime._fcntl, "flock",
                        side_effect=OSError(code, "unsupported"),
                    ):
                        with self.assertRaises(check_runtime.LockUnavailableError):
                            lock.acquire()
                    self.assertFalse(lock.acquired)
                    self.assertEqual(lock._fd, -1)

        # 两个原语模块都为 None 时必须报不可用
        lock_none = check_runtime.HeavyRunLock(lock_file, timeout_s=0.2, poll_interval=0.02)
        with mock.patch.object(check_runtime, "_fcntl", None), \
             mock.patch.object(check_runtime, "_msvcrt", None):
            with self.assertRaises(check_runtime.LockUnavailableError):
                lock_none.acquire()
        self.assertFalse(lock_none.acquired)
        self.assertEqual(lock_none._fd, -1)


# =========================================================================
# C. Windows 结构体与 Job Object
# =========================================================================

class WindowsJobObjectTests(unittest.TestCase):
    """验证 Win32 ctypes 结构体 ABI 布局、辅助函数与 WinJobObject 的降级/模拟 Windows 行为。"""

    def test_win32_struct_sizes_and_key_field_offsets(self):
        """按 Win32 ABI 校验 8 个结构体在当前指针宽度下的大小与关键字段偏移。"""
        ptr = ctypes.sizeof(ctypes.c_void_p)
        is_64 = ptr == 8

        self.assertEqual(ctypes.sizeof(check_runtime.THREADENTRY32), 28)
        self.assertEqual(check_runtime.THREADENTRY32.th32OwnerProcessID.offset, 12)

        self.assertEqual(ctypes.sizeof(check_runtime.IO_COUNTERS), 48)
        self.assertEqual(check_runtime.IO_COUNTERS.OtherTransferCount.offset, 40)

        self.assertEqual(ctypes.sizeof(check_runtime.MEMORYSTATUSEX), 64)
        self.assertEqual(check_runtime.MEMORYSTATUSEX.ullTotalPhys.offset, 8)
        self.assertEqual(check_runtime.MEMORYSTATUSEX.ullAvailPhys.offset, 16)

        basic = check_runtime.JOBOBJECT_BASIC_LIMIT_INFORMATION
        self.assertEqual(ctypes.sizeof(basic), 64 if is_64 else 48)
        self.assertEqual(basic.LimitFlags.offset, 16)
        self.assertEqual(basic.MinimumWorkingSetSize.offset, 24 if is_64 else 20)
        self.assertEqual(basic.Affinity.offset, 48 if is_64 else 32)
        self.assertEqual(basic.SchedulingClass.offset, 60 if is_64 else 40)

        ext = check_runtime.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        self.assertEqual(ctypes.sizeof(ext), 144 if is_64 else 112)
        self.assertEqual(ext.IoInfo.offset, 64 if is_64 else 48)
        self.assertEqual(ext.ProcessMemoryLimit.offset, 112 if is_64 else 96)
        self.assertEqual(ext.PeakJobMemoryUsed.offset, 136 if is_64 else 108)

        pmc = check_runtime.PROCESS_MEMORY_COUNTERS
        self.assertEqual(ctypes.sizeof(pmc), 72 if is_64 else 40)
        self.assertEqual(pmc.cb.offset, 0)
        self.assertEqual(pmc.WorkingSetSize.offset, 16 if is_64 else 12)
        self.assertEqual(pmc.PeakPagefileUsage.offset, 64 if is_64 else 36)

        si = check_runtime.STARTUPINFOW
        self.assertEqual(ctypes.sizeof(si), 104 if is_64 else 68)
        self.assertEqual(si.dwFlags.offset, 60 if is_64 else 44)
        self.assertEqual(si.hStdInput.offset, 80 if is_64 else 56)
        self.assertEqual(si.hStdOutput.offset, 88 if is_64 else 60)
        self.assertEqual(si.hStdError.offset, 96 if is_64 else 64)

        pi = check_runtime.PROCESS_INFORMATION
        self.assertEqual(ctypes.sizeof(pi), 24 if is_64 else 16)
        self.assertEqual(pi.hProcess.offset, 0)
        self.assertEqual(pi.hThread.offset, 8 if is_64 else 4)
        self.assertEqual(pi.dwProcessId.offset, 16 if is_64 else 8)
        self.assertEqual(pi.dwThreadId.offset, 20 if is_64 else 12)

    def test_build_env_block_case_dedup_and_nul_delimiting(self):
        """验证 _build_env_block 大小写不敏感去重（先出现者保留）与真正的双 NUL 结尾（含空环境）。"""
        block = check_runtime._build_env_block({"Path": "first", "PATH": "second", "Foo": "bar"})
        self.assertEqual(block, "Path=first\0Foo=bar\0\0")
        self.assertNotIn("second", block)
        # 空环境块按 Win32 约定恰好是两个 NUL：不能依赖 c_wchar_p 隐式补的结尾零（空块时只补得出一个）
        self.assertEqual(check_runtime._build_env_block({}), "\0\0")

    def test_unpack_two_dwords_little_endian(self):
        """验证 _unpack_two_dwords 按小端序解包前 8 字节为两个无符号 32 位整数。"""
        raw = struct.pack("<II", 0x01020304, 0xA0B0C0D0) + b"\xFF\xEE\xDD\xCC"
        buf = ctypes.create_string_buffer(raw, len(raw))
        self.assertEqual(check_runtime._unpack_two_dwords(buf), (0x01020304, 0xA0B0C0D0))

    def test_setup_kernel32_configures_pointer_safe_handle_types(self):
        """HANDLE 参数与返回值必须设为 c_void_p（指针宽度安全），不能退化为 32 位整数。"""
        fake = _FakeKernel32()
        check_runtime._setup_kernel32(fake)

        self.assertIs(fake.CreateJobObjectW.restype, ctypes.c_void_p)
        self.assertEqual(fake.CreateJobObjectW.argtypes, [ctypes.c_void_p, ctypes.c_wchar_p])
        self.assertEqual(fake.AssignProcessToJobObject.argtypes, [ctypes.c_void_p, ctypes.c_void_p])
        self.assertIs(fake.AssignProcessToJobObject.restype, ctypes.c_int)
        self.assertEqual(
            fake.SetInformationJobObject.argtypes,
            [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint32],
        )
        self.assertIs(fake.QueryInformationJobObject.argtypes[0], ctypes.c_void_p)
        self.assertIs(fake.QueryInformationJobObject.argtypes[2], ctypes.c_void_p)
        self.assertIs(fake.OpenProcess.restype, ctypes.c_void_p)
        self.assertEqual(fake.CloseHandle.argtypes, [ctypes.c_void_p])
        self.assertEqual(fake.TerminateJobObject.argtypes, [ctypes.c_void_p, ctypes.c_uint32])

    def test_win_job_object_non_windows_degrades_safely(self):
        """非 Windows 环境下 WinJobObject 为安全空实现，所有操作如实降级不抛错。"""
        with mock.patch.object(check_runtime, "_IS_WINDOWS", False):
            job = check_runtime.WinJobObject()
            self.assertIs(job.available, False)
            self.assertEqual(job.degraded_reason, "win32-only")
            self.assertIsNone(job.spawn_attached(["echo", "hi"]))
            self.assertIs(job.assign_pid(12345), False)
            self.assertEqual(job.query_member_rss_kb(), [])
            job.terminate_and_close()
            job.terminate_and_close()

    def test_win_job_object_windows_init_and_kill_on_close_flag(self):
        """用假 kernel32 驱动 Windows 分支：CreateJobObjectW 失败、SetInformation 失败关句柄、成功设 KILL_ON_JOB_CLOSE。"""
        # 1. CreateJobObjectW 返回 NULL -> available False
        fake_fail_create = _FakeKernel32()
        fake_fail_create.CreateJobObjectW._impl = lambda _sa, _name: 0
        with mock.patch.object(check_runtime, "_IS_WINDOWS", True), \
             mock.patch.object(check_runtime, "_kernel32", return_value=fake_fail_create), \
             mock.patch.object(check_runtime.ctypes, "get_last_error", create=True, return_value=5):
            job1 = check_runtime.WinJobObject()
            self.assertFalse(job1.available)
            self.assertIn("CreateJobObjectW failed", job1.degraded_reason)
            self.assertEqual(len(fake_fail_create.SetInformationJobObject.calls), 0)
            job1.terminate_and_close()

        # 2. SetInformationJobObject 失败 -> 必须 CloseHandle 释放已创建的 job 句柄
        fake_fail_set = _FakeKernel32()
        fake_fail_set.CreateJobObjectW._impl = lambda _sa, _name: 0x1234
        fake_fail_set.SetInformationJobObject._impl = lambda *_args: 0
        with mock.patch.object(check_runtime, "_IS_WINDOWS", True), \
             mock.patch.object(check_runtime, "_kernel32", return_value=fake_fail_set), \
             mock.patch.object(check_runtime.ctypes, "get_last_error", create=True, return_value=87):
            job2 = check_runtime.WinJobObject()
            self.assertFalse(job2.available)
            self.assertIn("SetInformationJobObject failed", job2.degraded_reason)
            self.assertEqual(fake_fail_set.CloseHandle.calls, [(0x1234,)])
            job2.terminate_and_close()

        # 3. 成功路径：必须设置 JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        captured_flags = []
        fake_ok = _FakeKernel32()
        fake_ok.CreateJobObjectW._impl = lambda _sa, _name: 0x5678

        def _set_info(hjob, info_class, info_ref, info_size):
            self.assertEqual(hjob, 0x5678)
            self.assertEqual(info_class, check_runtime.JobObjectExtendedLimitInformation)
            self.assertEqual(info_size, ctypes.sizeof(check_runtime.JOBOBJECT_EXTENDED_LIMIT_INFORMATION))
            captured_flags.append(info_ref._obj.BasicLimitInformation.LimitFlags)
            return 1

        fake_ok.SetInformationJobObject._impl = _set_info
        with mock.patch.object(check_runtime, "_IS_WINDOWS", True), \
             mock.patch.object(check_runtime, "_kernel32", return_value=fake_ok), \
             mock.patch.object(check_runtime.ctypes, "get_last_error", create=True, return_value=0):
            job3 = check_runtime.WinJobObject()
            self.assertTrue(job3.available)
            self.assertTrue(captured_flags[0] & check_runtime.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)
            job3.terminate_and_close()

    def test_win_job_object_windows_assign_pid_and_spawn_attached(self):
        """驱动 Windows 的 assign_pid 与 spawn_attached：挂入失败立即终止进程且不泄漏句柄，成功则恢复线程。"""
        fake = _FakeKernel32()
        fake.CreateJobObjectW._impl = lambda _sa, _name: 0xAA00
        fake.SetInformationJobObject._impl = lambda *_args: 1

        with mock.patch.object(check_runtime, "_IS_WINDOWS", True), \
             mock.patch.object(check_runtime, "_kernel32", return_value=fake), \
             mock.patch.object(check_runtime.ctypes, "get_last_error", create=True, return_value=5):
            job = check_runtime.WinJobObject()
            self.assertTrue(job.available)

            # assign_pid 失败分支：AssignProcessToJobObject 返回 0 -> False 且关闭进程句柄
            fake.OpenProcess._impl = lambda _access, _inh, _pid: 0xBB01
            fake.AssignProcessToJobObject._impl = lambda _hj, _hp: 0
            self.assertFalse(job.assign_pid(4242))
            self.assertIn("AssignProcessToJobObject failed", job.degraded_reason)
            self.assertIn((0xBB01,), fake.CloseHandle.calls)

            # spawn_attached 挂入失败：必须 TerminateProcess、不调用 ResumeThread、关闭两个句柄
            def _create_proc(_app, _cmd, _pa, _ta, _inh, flags, _env, _cwd, _si_ref, pi_ref):
                self.assertTrue(flags & check_runtime.CREATE_SUSPENDED)
                self.assertTrue(flags & check_runtime.CREATE_NO_WINDOW)
                pi_ref._obj.hProcess = 0xCC01
                pi_ref._obj.hThread = 0xCC02
                pi_ref._obj.dwProcessId = 7777
                return 1

            fake.CreateProcessW._impl = _create_proc
            fake.AssignProcessToJobObject._impl = lambda _hj, _hp: 0
            fake.CloseHandle.calls.clear()
            self.assertIsNone(job.spawn_attached(["python.exe", "-V"]))
            self.assertEqual(fake.TerminateProcess.calls, [(0xCC01, 1)])
            self.assertEqual(len(fake.ResumeThread.calls), 0)
            self.assertEqual(set(fake.CloseHandle.calls), {(0xCC01,), (0xCC02,)})

            # spawn_attached 挂入成功：ResumeThread 被调用、句柄全部关闭、返回 pid
            fake.AssignProcessToJobObject._impl = lambda _hj, _hp: 1
            fake.ResumeThread._impl = lambda _ht: 1
            fake.CloseHandle.calls.clear()
            pid = job.spawn_attached(["python.exe", "-V"])
            self.assertEqual(pid, 7777)
            self.assertEqual(fake.ResumeThread.calls, [(0xCC02,)])
            self.assertEqual(set(fake.CloseHandle.calls), {(0xCC01,), (0xCC02,)})

            # ResumeThread 失败（返回 0xFFFFFFFF）：子进程会一直停在挂起态，必须当场终止、不能交出 pid
            fake.ResumeThread._impl = lambda _ht: 0xFFFFFFFF
            fake.TerminateProcess.calls.clear()
            fake.CloseHandle.calls.clear()
            self.assertIsNone(job.spawn_attached(["python.exe", "-V"]))
            self.assertIn("ResumeThread failed", job.degraded_reason)
            self.assertEqual(fake.TerminateProcess.calls, [(0xCC01, 1)])
            self.assertEqual(set(fake.CloseHandle.calls), {(0xCC01,), (0xCC02,)})

            job.terminate_and_close()

    def test_win_job_object_resize_uses_header_count_when_return_length_is_small(self):
        """缓冲区不足时按头部的 NumberOfAssignedProcesses 扩容：返回长度没反映所需大小时也要一次扩够。"""
        fake = _FakeKernel32()
        fake.CreateJobObjectW._impl = lambda _sa, _name: 0xDD10
        fake.SetInformationJobObject._impl = lambda *_args: 1
        ptr_size = ctypes.sizeof(check_runtime.ULONG_PTR)
        header_size = 2 * ctypes.sizeof(ctypes.c_uint32)
        buffer_sizes = []
        last_err = [0]

        def _query_info(_hjob, _info_class, buf, buf_size, ret_len_ref):
            buffer_sizes.append(buf_size)
            if len(buffer_sizes) == 1:
                # 只写了头部：共 500 个进程；返回长度只有头部那么大，按它推算会原地打转
                ctypes.memmove(buf, struct.pack("<II", 500, 0), header_size)
                ret_len_ref._obj.value = header_size
                last_err[0] = check_runtime.ERROR_MORE_DATA
                return 0
            self.assertGreaterEqual(buffer_sizes[-1], header_size + 500 * ptr_size, "第二次的缓冲区要装得下头部声明的进程数")
            payload = struct.pack("<II", 500, 1) + (4242).to_bytes(ptr_size, "little")
            ctypes.memmove(buf, payload, len(payload))
            ret_len_ref._obj.value = len(payload)
            last_err[0] = 0
            return 1

        fake.QueryInformationJobObject._impl = _query_info
        with mock.patch.object(check_runtime, "_IS_WINDOWS", True), \
             mock.patch.object(check_runtime, "_kernel32", return_value=fake), \
             mock.patch.object(check_runtime.ctypes, "get_last_error", create=True, side_effect=lambda: last_err[0]):
            job = check_runtime.WinJobObject()
            self.assertEqual(job._query_job_pids(), [4242])
            self.assertEqual(len(buffer_sizes), 2, "一次扩够，不来回试")
            job.terminate_and_close()

    def test_win_job_object_windows_query_member_rss_two_pass_and_terminate_closes_on_error(self):
        """验证 QueryInformationJobObject 两次调用扩容解析成员 RSS，及 TerminateJobObject 异常时仍 CloseHandle。"""
        fake = _FakeKernel32()
        fake.CreateJobObjectW._impl = lambda _sa, _name: 0xDD00
        fake.SetInformationJobObject._impl = lambda *_args: 1

        ptr_size = ctypes.sizeof(check_runtime.ULONG_PTR)
        header_size = 2 * ctypes.sizeof(ctypes.c_uint32)
        query_calls = [0]
        last_err = [0]

        def _query_info(_hjob, info_class, buf, _buf_size, ret_len_ref):
            self.assertEqual(info_class, check_runtime.JobObjectBasicProcessIdList)
            query_calls[0] += 1
            if query_calls[0] == 1:
                # 首次返回缓冲不足，要求按 70 个槽位重试
                last_err[0] = check_runtime.ERROR_MORE_DATA
                ret_len_ref._obj.value = header_size + 70 * ptr_size
                return 0
            # 第二次写入 2 个成员 PID（1001、1002）
            last_err[0] = 0
            payload = (
                struct.pack("<II", 2, 2)
                + (1001).to_bytes(ptr_size, "little")
                + (1002).to_bytes(ptr_size, "little")
            )
            ctypes.memmove(buf, payload, len(payload))
            ret_len_ref._obj.value = len(payload)
            return 1

        fake.QueryInformationJobObject._impl = _query_info
        fake.OpenProcess._impl = lambda _acc, _inh, pid: 0xEE01 if pid == 1001 else 0

        def _get_mem(handle, counters_ref, _size):
            self.assertEqual(handle, 0xEE01)
            counters_ref._obj.WorkingSetSize = 51200 * 1024  # 51200 KB
            return 1

        fake.K32GetProcessMemoryInfo._impl = _get_mem

        def _term_fail(_hjob, _code):
            raise OSError("simulated terminate failure")

        fake.TerminateJobObject._impl = _term_fail

        with mock.patch.object(check_runtime, "_IS_WINDOWS", True), \
             mock.patch.object(check_runtime, "_kernel32", return_value=fake), \
             mock.patch.object(check_runtime.ctypes, "get_last_error", create=True, side_effect=lambda: last_err[0]):
            job = check_runtime.WinJobObject()
            members = job.query_member_rss_kb()
            self.assertEqual(query_calls[0], 2)
            self.assertEqual(members, [(1001, 51200, ""), (1002, 0, "open_failed")])
            self.assertIn((0xEE01,), fake.CloseHandle.calls)

            # TerminateJobObject 失败也必须调用 CloseHandle，且二次调用幂等
            fake.CloseHandle.calls.clear()
            job.terminate_and_close()
            self.assertEqual(fake.CloseHandle.calls, [(0xDD00,)])
            job.terminate_and_close()
            self.assertEqual(fake.CloseHandle.calls, [(0xDD00,)])

    def test_resume_suspended_process_non_windows_and_unavailable_apis(self):
        """非 Windows 或 Windows 上接口不可用时返回 (False, 非空原因) 且不抛异常。"""
        with mock.patch.object(check_runtime, "_IS_WINDOWS", False):
            resumed, note = check_runtime.resume_suspended_process(0, 1234)
        self.assertIs(resumed, False)
        self.assertEqual(note, "not-windows")

        with mock.patch.object(check_runtime, "_IS_WINDOWS", True), \
             mock.patch.object(check_runtime, "_kernel32", return_value=None):
            resumed2, note2 = check_runtime.resume_suspended_process(0, 1234)
        self.assertIs(resumed2, False)
        self.assertIsInstance(note2, str)
        self.assertTrue(len(note2) > 0)


# =========================================================================
# D. POSIX 进程树与看门狗能力
# =========================================================================

class PosixProcessTreeTests(unittest.TestCase):
    """验证 compute_tree_rss_mb、kill_process_group_safe 与 watchdog_capability。"""

    def test_compute_tree_rss_mb_accepts_multiple_shapes_and_empty(self):
        """支持空输入、字典、二元组、三元组（ps_family 形状）与带非数值尾列的元组。"""
        self.assertEqual(check_runtime.compute_tree_rss_mb(None), (0.0, 0.0))
        self.assertEqual(check_runtime.compute_tree_rss_mb([]), (0.0, 0.0))
        self.assertEqual(check_runtime.compute_tree_rss_mb({}), (0.0, 0.0))

        # 三元组 (pid, ppid, rss_kb) 与四元组 (pid, ppid, rss_kb, cmd)
        self.assertEqual(
            check_runtime.compute_tree_rss_mb([
                (101, 1, 204800),
                (102, 101, 102400, "node"),
            ]),
            (200.0, 300.0),
        )
        # 二元组 (pid, rss_kb)
        self.assertEqual(
            check_runtime.compute_tree_rss_mb([(10, 51200), (11, 153600)]),
            (150.0, 200.0),
        )
        # 字典形式：{pid: rss_kb} 及 {pid: {"rss": ...}}
        self.assertEqual(
            check_runtime.compute_tree_rss_mb({10: 102400, "11": {"rss": "51200"}}),
            (100.0, 150.0),
        )
        # 字典列表，非法项（布尔/负数/缺 pid）应被忽略而不崩
        self.assertEqual(
            check_runtime.compute_tree_rss_mb([
                {"pid": 1, "rss_kb": 10240},
                {"pid": 2, "rss_kb": True},
                {"pid": 3, "rss_kb": -50},
                {"rss_kb": 999999},
            ]),
            (10.0, 10.0),
        )

    @unittest.skipIf(os.name == "nt", "POSIX 进程组机制仅在非 Windows 平台可用")
    def test_kill_process_group_safe_refuses_invalid_own_and_watchdog_pgid(self):
        """pgid<=0、等于本进程组或等于 own_pgid 必须抛 ValueError 且绝不调用 os.killpg。"""
        with mock.patch.object(check_runtime.os, "killpg") as mock_killpg:
            for bad_pgid in (0, -1, -999, os.getpgrp()):
                with self.subTest(bad_pgid=bad_pgid):
                    with self.assertRaises(ValueError):
                        check_runtime.kill_process_group_safe(bad_pgid)
            with self.assertRaises(ValueError):
                check_runtime.kill_process_group_safe(999991, own_pgid=999991)
            mock_killpg.assert_not_called()

    @unittest.skipIf(os.name == "nt", "POSIX 进程组机制仅在非 Windows 平台可用")
    def test_kill_process_group_safe_kills_real_group_and_returns_false_when_gone(self):
        """对真实独占进程组调用返回 True 且进程在 5 秒内消失；对已不存在的组号返回 False 不抛错。"""
        proc = subprocess.Popen(
            [sys.executable, "-B", "-c", "import time; time.sleep(30)"],
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=_clean_env(),
        )

        def _cleanup_proc():
            if proc.poll() is None:
                try:
                    proc.kill()
                except OSError:
                    pass
                try:
                    proc.wait(timeout=5)
                except subprocess.SubprocessError:
                    pass
            for stream in (proc.stdout, proc.stderr):
                if stream is not None:
                    try:
                        stream.close()
                    except OSError:
                        pass

        self.addCleanup(_cleanup_proc)

        pgid = os.getpgid(proc.pid)
        self.assertNotEqual(pgid, os.getpgrp())
        self.assertTrue(check_runtime.kill_process_group_safe(pgid))

        # 父进程必须收尸，否则僵尸进程会让 os.kill(pid, 0) 仍成功
        proc.wait(timeout=5.0)
        with self.assertRaises(ProcessLookupError):
            os.kill(proc.pid, 0)

        # 已不存在的进程组返回 False 而不抛异常
        self.assertFalse(check_runtime.kill_process_group_safe(pgid))

    def test_watchdog_capability_reports_required_keys_and_platform_modes(self):
        """watchdog_capability 返回规定键集合，并在各平台分支如实汇报能力等级。"""
        cap = check_runtime.watchdog_capability()
        self.assertTrue(
            {"platform", "single_proc_rss", "aggregate_rss", "tree_kill", "status"} <= set(cap.keys())
        )
        if os.name != "nt" and (sys.platform == "darwin" or sys.platform.startswith("linux")):
            self.assertEqual(cap["status"], "full")
            self.assertEqual(cap["tree_kill"], "process-group")
            self.assertIs(cap["single_proc_rss"], True)
            self.assertIs(cap["aggregate_rss"], True)

        # Windows 具备 CreateJobObjectW -> full / job-object
        with mock.patch.object(check_runtime, "_IS_WINDOWS", True), \
             mock.patch.object(check_runtime.sys, "platform", "win32"), \
             mock.patch.object(check_runtime, "_kernel32", return_value=_FakeKernel32()):
            win_full = check_runtime.watchdog_capability()
        self.assertEqual(win_full["status"], "full")
        self.assertEqual(win_full["tree_kill"], "job-object")

        # 未知平台 -> degraded / single-process
        with mock.patch.object(check_runtime, "_IS_WINDOWS", False), \
             mock.patch.object(check_runtime.sys, "platform", "freebsd14"):
            other = check_runtime.watchdog_capability()
        self.assertEqual(other["status"], "degraded")
        self.assertEqual(other["tree_kill"], "single-process")
        self.assertIs(other["aggregate_rss"], False)


# =========================================================================
# E. CLI 入口
# =========================================================================

class CliEntrypointTests(unittest.TestCase):
    """验证脚本入口 --self-check 冒烟与无参/未知参数退回用法说明。"""

    def test_cli_self_check_subprocess_smoke(self):
        """在子进程真实执行 --self-check，应以退出码 0 结束并输出 SELF-CHECK PASSED。"""
        proc = subprocess.run(
            [sys.executable, "-B", str(SCRIPT_PATH), "--self-check"],
            cwd=str(ROOT),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            encoding="utf-8",
            timeout=60,
            env=_clean_env(),
            creationflags=NO_WINDOW,
        )
        self.assertEqual(proc.returncode, 0, "stdout=%s\nstderr=%s" % (proc.stdout, proc.stderr))
        self.assertIn("SELF-CHECK PASSED", proc.stdout)

    def test_main_no_args_or_unknown_arg_prints_usage_and_exits_2(self):
        """缺少 --self-check 或传未知参数时，向 stderr 打印用法并返回退出码 2。"""
        for argv in (["check_runtime.py"], ["check_runtime.py", "--unknown"]):
            with self.subTest(argv=argv):
                buf = io.StringIO()
                with contextlib.redirect_stderr(buf):
                    code = check_runtime.main(argv)
                self.assertEqual(code, 2)
                self.assertIn("usage:", buf.getvalue())
                self.assertIn("--self-check", buf.getvalue())


if __name__ == "__main__":
    unittest.main()
