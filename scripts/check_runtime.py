#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""check_runtime.py — cross-platform runtime helpers for heavy check runs.

Python 3.8+ pure standard library. Import-safe on every platform (no side
effects at import time); all optional OS facilities degrade loudly instead
of guessing:

A. Resource detection and safe concurrency budget
   - detect_cpu_available()    -> (cores, source)   [affinity + cgroup v1/v2]
   - detect_ram_available_mb() -> (MB or None, source)
   - compute_safe_jobs(...)    -> parallel-job budget dict

B. Cross-worktree OS advisory lock
   - resolve_git_common_dir(root) -> Path or None
   - default_lock_path(root)      -> Path (raises LockUnavailableError)
   - HeavyRunLock(...)            -> context manager. NEVER unlinks the
     lock file: it locks a byte range on one stable path (flock on POSIX,
     msvcrt.locking on Windows) and keeps a sidecar `<lock>.owner.json`
     (pid / mode / worktree_name / acquired_at only — never argv, env or
     secrets). Unsupported platforms fail with LockUnavailableError; there
     is deliberately no environment-variable bypass.

C. Win32 Job Object and controlled process management (R09/R10)
   - Exact 32/64-bit ctypes layouts (JOBOBJECT_* / PROCESS_MEMORY_COUNTERS)
     usable as plain classes for layout tests on any platform.
   - WinJobObject: CREATE_SUSPENDED spawn + AssignProcessToJobObject +
     ResumeThread (no start-then-assign escape race), KILL_ON_JOB_CLOSE,
     per-member RSS via WorkingSetSize (never Job commit), idempotent
     terminate_and_close(). Safe no-op on non-Windows.

D. POSIX process-tree helpers
   - compute_tree_rss_mb(family)   -> (max single RSS MB, aggregate MB)
   - kill_process_group_safe(pgid) -> bool; refuses to kill own/watchdog group
"""

import ctypes
import datetime
import errno
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    import fcntl as _fcntl
except ImportError:  # Windows
    _fcntl = None

try:
    import msvcrt as _msvcrt
except ImportError:  # POSIX
    _msvcrt = None

__all__ = [
    # A
    "detect_cpu_available",
    "detect_ram_available_mb",
    "compute_safe_jobs",
    # B
    "resolve_git_common_dir",
    "default_lock_path",
    "LockError",
    "LockTimeoutError",
    "LockUnavailableError",
    "HeavyRunLock",
    # C
    "IO_COUNTERS",
    "JOBOBJECT_BASIC_LIMIT_INFORMATION",
    "JOBOBJECT_EXTENDED_LIMIT_INFORMATION",
    "PROCESS_MEMORY_COUNTERS",
    "JOBOBJECT_BASIC_PROCESS_ID_LIST",
    "STARTUPINFOW",
    "PROCESS_INFORMATION",
    "MEMORYSTATUSEX",
    "THREADENTRY32",
    "ULONG_PTR",
    "JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE",
    "JobObjectExtendedLimitInformation",
    "JobObjectBasicProcessIdList",
    "WinJobObject",
    "resume_suspended_process",
    "watchdog_capability",
    # D
    "compute_tree_rss_mb",
    "kill_process_group_safe",
]

_IS_WINDOWS = sys.platform == "win32"

_CI_ENV_KEYS = (
    "CI", "GITHUB_ACTIONS", "GITLAB_CI", "CIRCLECI", "TRAVIS",
    "APPVEYOR", "TEAMCITY_VERSION", "BUILD_NUMBER", "JENKINS_URL",
    "DRONE", "BITBUCKET_BUILD_NUMBER",
)


# =========================================================================
# A. Resource detection and safe concurrency budget
# =========================================================================

def _read_text_file(path, limit_bytes=65536):
    # type: (str, int) -> Optional[str]
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return fh.read(limit_bytes)
    except OSError:
        return None


def _first_int_in(text):
    # type: (Optional[str]) -> Optional[int]
    if not text:
        return None
    match = re.search(r"(\d+)", text)
    if not match:
        return None
    try:
        return int(match.group(1))
    except ValueError:
        return None


def _cgroup_v2_cpu_quota():
    # type: () -> Optional[float]
    """cpu.max = "<quota|max> <period>"; quota/period = usable cores."""
    text = _read_text_file("/sys/fs/cgroup/cpu.max", 256)
    if not text:
        return None
    parts = text.strip().split()
    if len(parts) != 2 or parts[0] == "max":
        return None
    try:
        quota = int(parts[0])
        period = int(parts[1])
    except ValueError:
        return None
    if quota <= 0 or period <= 0:
        return None
    return quota / float(period)


def _cgroup_v1_cpu_quota():
    # type: () -> Optional[float]
    text = _read_text_file("/sys/fs/cgroup/cpu/cpu.cfs_quota_us", 64)
    if text is None:
        return None
    try:
        quota = int(text.strip())
    except ValueError:
        return None
    if quota <= 0:  # -1 means unlimited
        return None
    period_text = _read_text_file("/sys/fs/cgroup/cpu/cpu.cfs_period_us", 64)
    if period_text is None:
        return None
    try:
        period = int(period_text.strip())
    except ValueError:
        return None
    if period <= 0:
        return None
    return quota / float(period)


def detect_cpu_available():
    # type: () -> Tuple[int, str]
    """Return (usable core count, source description).

    Linux: sched_getaffinity(0) further capped (floor, min 1) by cgroup
    v2 cpu.max or v1 cfs_quota/cfs_period when a finite limit applies.
    Other platforms: os.cpu_count() or 1. Never raises.
    """
    base = 0
    source = ""
    if hasattr(os, "sched_getaffinity"):
        try:
            n = len(os.sched_getaffinity(0))
            if n > 0:
                base = n
                source = "sched_getaffinity(0)"
        except (OSError, ValueError):
            pass
    if base <= 0:
        base = os.cpu_count() or 1
        source = "os.cpu_count()"

    if sys.platform.startswith("linux"):
        limit = None
        limit_src = ""
        v2 = _cgroup_v2_cpu_quota()
        if v2 is not None:
            limit, limit_src = v2, "cgroup v2 cpu.max"
        else:
            v1 = _cgroup_v1_cpu_quota()
            if v1 is not None:
                limit, limit_src = v1, "cgroup v1 cfs_quota/period"
        if limit is not None:
            capped = max(1, min(base, int(limit)))
            return capped, "%s=%d capped by %s=%.2f" % (source, base, limit_src, limit)
    return base, "%s=%d" % (source, base)


class MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_uint32),
        ("dwMemoryLoad", ctypes.c_uint32),
        ("ullTotalPhys", ctypes.c_uint64),
        ("ullAvailPhys", ctypes.c_uint64),
        ("ullTotalPageFile", ctypes.c_uint64),
        ("ullAvailPageFile", ctypes.c_uint64),
        ("ullTotalVirtual", ctypes.c_uint64),
        ("ullAvailVirtual", ctypes.c_uint64),
        ("ullAvailExtendedVirtual", ctypes.c_uint64),
    ]


def _windows_ram_available_mb():
    # type: () -> Optional[Tuple[int, str]]
    if not _IS_WINDOWS:
        return None
    try:
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        status = MEMORYSTATUSEX()
        status.dwLength = ctypes.sizeof(status)
        ok = kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
    except (AttributeError, OSError):
        return None
    if not ok:
        return None
    mb = int(status.ullAvailPhys // (1024 * 1024))
    if mb <= 0:
        return None
    return mb, "kernel32.GlobalMemoryStatusEx ullAvailPhys"


def _macos_ram_via_vm_stat():
    # type: () -> Optional[Tuple[int, str]]
    try:
        proc = subprocess.run(
            ["vm_stat"],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    text = proc.stdout.decode("utf-8", "replace")
    page_size = None
    counters = {}  # type: Dict[str, int]
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if page_size is None:
            ps_match = re.search(r"page size of\s+(\d+)\s+bytes", line, re.IGNORECASE)
            if ps_match:
                try:
                    page_size = int(ps_match.group(1))
                except ValueError:
                    page_size = None
                continue
        match = re.match(r"^Pages\s+([A-Za-z][A-Za-z ]*?):\s+(\d+)\.?$", line)
        if match:
            try:
                counters[match.group(1).strip().lower()] = int(match.group(2))
            except ValueError:
                pass
    if not page_size or "free" not in counters:
        return None
    total_pages = sum(
        counters.get(key, 0)
        for key in ("free", "inactive", "speculative", "purgeable")
    )
    if total_pages <= 0:
        return None
    mb = (total_pages * page_size) // (1024 * 1024)
    if mb <= 0:
        return None
    return mb, "vm_stat (free+inactive+speculative+purgeable) x page_size"


def _macos_ram_via_sysctl():
    # type: () -> Optional[Tuple[int, str]]
    """Fallback only: hw.memsize is TOTAL physical memory — reported as an
    explicitly-labelled upper-bound proxy, never as measured availability."""
    try:
        proc = subprocess.run(
            ["sysctl", "-n", "hw.memsize"],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=3,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    try:
        total = int(proc.stdout.decode("ascii", "replace").strip())
    except ValueError:
        return None
    if total <= 0:
        return None
    mb = total // (1024 * 1024)
    if mb <= 0:
        return None
    return mb, "hw.memsize total physical (upper-bound proxy, not true available)"


def _linux_ram_available_mb():
    # type: () -> Optional[Tuple[int, str]]
    text = _read_text_file("/proc/meminfo")
    if not text:
        return None
    values = {}  # type: Dict[str, int]
    for line in text.splitlines():
        if ":" not in line:
            continue
        key, rest = line.split(":", 1)
        parts = rest.split()
        if not parts:
            continue
        try:
            values[key.strip()] = int(parts[0])
        except ValueError:
            continue
    kb = values.get("MemAvailable")
    source = "MemAvailable"
    if kb is None:
        kb = values.get("MemFree")
        source = "MemFree"
    if kb is None or kb <= 0:
        return None
    return kb // 1024, "/proc/meminfo " + source


def detect_ram_available_mb():
    # type: () -> Tuple[Optional[int], str]
    """Return (available RAM in MB or None, source description).

    Unreliable/unknown -> (None, "unavailable"); data is never invented.
    """
    if _IS_WINDOWS:
        result = _windows_ram_available_mb()
        if result is not None:
            return result
        return (None, "unavailable")
    if sys.platform == "darwin":
        result = _macos_ram_via_vm_stat()
        if result is not None:
            return result
        result = _macos_ram_via_sysctl()
        if result is not None:
            return result
        return (None, "unavailable")
    if sys.platform.startswith("linux"):
        result = _linux_ram_available_mb()
        if result is not None:
            return result
        return (None, "unavailable")
    # Other POSIX: /proc is unlikely but harmless to try.
    result = _linux_ram_available_mb()
    if result is not None:
        return result
    return (None, "unavailable")


def _env_says_ci():
    # type: () -> bool
    env = os.environ
    for key in _CI_ENV_KEYS:
        value = env.get(key)
        if value and value.strip().lower() not in ("", "0", "false"):
            return True
    return False


def compute_safe_jobs(requested=None, is_ci=None):
    # type: (Optional[int], Optional[bool]) -> Dict[str, Any]
    """Compute a safe parallel-job budget for heavy check runs.

    ram_cap = max(1, ram_available_mb // 1536) when RAM is known (never
    invented when unknown). Local default: min(8, max(1, cpu // 2),
    ram_cap). CI default: min(4, max(1, cpu-1), ram_cap), forced to 1 when
    available RAM < 3072 MB. hard_cap = min(8, max(1, cpu-1), ram_cap).
    An explicit positive `requested` is clamped to hard_cap; anything else
    raises ValueError.
    """
    if requested is not None:
        if isinstance(requested, bool) or not isinstance(requested, int) or requested < 1:
            raise ValueError(
                "requested must be a positive integer or None, got %r" % (requested,)
            )
    if is_ci is None:
        is_ci = _env_says_ci()
    else:
        is_ci = bool(is_ci)

    cpu_avail, cpu_source = detect_cpu_available()
    ram_mb, ram_source = detect_ram_available_mb()
    ram_cap = None
    if ram_mb is not None:
        ram_cap = max(1, ram_mb // 1536)

    def _cap_by_ram(value):
        # type: (int) -> int
        if ram_cap is None:
            return value
        return min(value, ram_cap)

    ram_forced_one = False
    if is_ci:
        rec = _cap_by_ram(min(4, max(1, cpu_avail - 1)))
        if ram_mb is not None and ram_mb < 3072:
            rec = 1
            ram_forced_one = True
    else:
        # 本地缺省上限 8：取 cpu//2 给 Node，配合 compute_python_jobs 留 2 核给桌面交互
        # （16 核 Node 8 + Py 6、14 核 Node 7 + Py 5、12 核 Node 6 + Py 4）。嫌机器卡就用 --jobs / --python-jobs 调低
        rec = _cap_by_ram(min(8, max(1, cpu_avail // 2)))

    hard_cap = _cap_by_ram(min(8, max(1, cpu_avail - 1)))

    if requested is not None:
        jobs = min(requested, hard_cap)
        clamped = requested > hard_cap
        if clamped:
            reason = "requested %d clamped to hard_cap %d" % (requested, hard_cap)
        else:
            reason = "requested %d within hard_cap %d" % (requested, hard_cap)
    else:
        jobs = rec
        clamped = False
        if ram_cap is not None:
            reason = "%s default: min(%d, cpu-derived, ram_cap=%d)" % (
                "ci" if is_ci else "local", 4 if is_ci else 8, ram_cap)
        else:
            reason = "%s default: min(%d, cpu-derived) [ram unknown]" % (
                "ci" if is_ci else "local", 4 if is_ci else 8)
        if ram_forced_one:
            reason += "; ram<3072MB forced jobs=1"

    return {
        "jobs": int(jobs),
        "hard_cap": int(hard_cap),
        "recommended": int(rec),
        "cpu_available": int(cpu_avail),
        "cpu_source": cpu_source,
        "ram_available_mb": ram_mb,
        "ram_source": ram_source,
        "clamped": bool(clamped),
        "reason": reason,
    }


PYTHON_JOBS_MAX = 6


def compute_python_jobs(cpu_available, ram_available_mb, node_jobs, requested=None):
    # type: (int, Optional[int], int, Optional[int]) -> Dict[str, Any]
    """Budget for Python test shards (one process per shard, run alongside the
    Node runner).

    Default: clamp(cpu_available - node_jobs - 2, 1, PYTHON_JOBS_MAX) — two
    cores stay free for interactive use, and more than 6 shards buys nothing
    because the slowest single file bounds a shard. When RAM is known the
    default is also capped by max(1, ram_available_mb // 1024). An explicit
    positive `requested` is clamped to PYTHON_JOBS_MAX; anything else raises
    ValueError.
    """
    if requested is not None:
        if isinstance(requested, bool) or not isinstance(requested, int) or requested < 1:
            raise ValueError(
                "requested must be a positive integer or None, got %r" % (requested,)
            )
    cpu_avail = int(cpu_available)
    node_jobs = int(node_jobs)
    ram_cap = None
    if ram_available_mb is not None:
        ram_cap = max(1, int(ram_available_mb) // 1024)
    rec = min(PYTHON_JOBS_MAX, max(1, cpu_avail - node_jobs - 2))
    if ram_cap is not None:
        rec = min(rec, ram_cap)
    if requested is not None:
        jobs = min(requested, PYTHON_JOBS_MAX)
        clamped = requested > PYTHON_JOBS_MAX
        reason = "requested %d %s PYTHON_JOBS_MAX %d" % (
            requested, "clamped to" if clamped else "within", PYTHON_JOBS_MAX)
    else:
        jobs, clamped = rec, False
        reason = "default: clamp(cpu %d - node_jobs %d - 2, 1, %d)" % (cpu_avail, node_jobs, PYTHON_JOBS_MAX)
        if ram_cap is not None:
            reason += ", ram_cap=%d" % ram_cap
    return {
        "jobs": int(jobs),
        "recommended": int(rec),
        "clamped": bool(clamped),
        "reason": reason,
    }


# =========================================================================
# B. Cross-worktree OS advisory lock
# =========================================================================

class LockError(RuntimeError):
    """Base class for heavy-run lock failures."""


class LockTimeoutError(LockError):
    """Another holder kept the lock past the timeout."""


class LockUnavailableError(LockError):
    """Locking is impossible here (unsupported FS/primitive, no permission)."""


_UNSUPPORTED_LOCK_ERRNOS = frozenset(
    code
    for code in (
        getattr(errno, "ENOLCK", None),
        getattr(errno, "ENOSYS", None),
        getattr(errno, "EOPNOTSUPP", None),
        getattr(errno, "ENOTSUP", None),
    )
    if code is not None
)

_BUSY_LOCK_ERRNOS = frozenset(
    code
    for code in (
        errno.EAGAIN,
        getattr(errno, "EWOULDBLOCK", errno.EAGAIN),
        errno.EACCES,
        getattr(errno, "EDEADLK", None),
    )
    if code is not None
)

_WAIT_REPORT_EVERY_S = 5.0


def resolve_git_common_dir(root):
    # type: (Any) -> Optional[Path]
    """Absolute git common dir for `root`, or None when not a git repo.

    Worktrees share the common dir, so locks placed there serialise heavy
    runs across every worktree of the same repository.
    """
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "--git-common-dir"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10,
            creationflags=CREATE_NO_WINDOW if _IS_WINDOWS else 0,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    out = proc.stdout.decode("utf-8", "replace").strip()
    if not out:
        return None
    if not os.path.isabs(out):
        out = os.path.abspath(os.path.join(str(root), out))
    # 主克隆里 git 回的是相对路径、linked worktree 里回的是绝对路径：路径含符号链接时（macOS 的 /var →
    # /private/var、/tmp，或符号链接过的家目录）两种拼法得到不同字符串，同一个仓库的工作树就会锁到两个文件上。
    # 一律取 realpath，所有工作树落到同一个规范路径
    path = Path(os.path.realpath(out))
    if not path.is_dir():
        return None
    return path


def default_lock_path(root):
    # type: (Any) -> Path
    """Stable lock file for heavy runs started under `root`.

    Primary: `<git-common-dir>/zusage-check-heavy.lock` — every worktree of
    the same repository shares the common dir, so one lock serialises them
    all. When there is no git common dir or it is not writable, fall back to
    a per-user temp lock named after the common-dir/root path (still stable
    and still shared across worktrees), never a file inside the source tree.
    LockUnavailableError only when even the fallback directory is unusable.
    """
    common = resolve_git_common_dir(root)
    if common is not None and common.is_dir() and os.access(str(common), os.W_OK):
        return common / "zusage-check-heavy.lock"
    key_root = common if common is not None else Path(root).resolve()
    digest = hashlib.sha1(os.path.normcase(str(key_root)).encode("utf-8", "replace")).hexdigest()[:16]
    try:
        uid = os.getuid()
    except AttributeError:  # Windows has no os.getuid()
        uid = 0
    parent = Path(tempfile.gettempdir())
    candidate = parent / ("zusage-check-heavy-%s-%s.lock" % (uid, digest))
    # 这里不用 os.access 预判回退目录可不可写（Windows 上它看不见 ACL，会误判）：真写不进去时
    # _open_lock_file 的 PermissionError 会转成 LockUnavailableError，照样不会静默放行
    if not parent.is_dir():
        raise LockUnavailableError("lock fallback directory missing: %s" % str(parent))
    return candidate


_REPO_IDENTITY_MARKER = ("plugins", "zcode-token-usage-statusbar", ".zcode-plugin", "plugin.json")


def repo_identity(root):
    # type: (Any) -> str
    """Stable identity of the repository under `root`, independent of where it
    is checked out.

    Primary: the plugin name from the plugin manifest — every clone and every
    worktree of this repository carries the same file. Fallback: the realpath
    of the git common dir, then the realpath of `root`. Only the manifest is
    read; nothing is executed and no user config is touched.
    """
    marker = Path(root).joinpath(*_REPO_IDENTITY_MARKER)
    try:
        data = json.loads(marker.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = None
    name = data.get("name") if isinstance(data, dict) else None
    if isinstance(name, str) and name.strip():
        return "plugin:" + name.strip()
    common = resolve_git_common_dir(root)
    if common is not None:
        return "common:" + os.path.normcase(str(common))
    return "root:" + os.path.normcase(os.path.realpath(str(root)))


def _per_user_repo_name(root, kind):
    # type: (Any, str) -> Tuple[Path, str]
    parent = Path(tempfile.gettempdir())
    if not parent.is_dir():
        raise LockUnavailableError("fallback directory missing: %s" % str(parent))
    digest = hashlib.sha1(repo_identity(root).encode("utf-8", "replace")).hexdigest()[:16]
    try:
        uid = os.getuid()
    except AttributeError:  # Windows has no os.getuid()
        uid = 0
    return parent, "zusage-check-%s-%s-%s" % (kind, uid, digest)


def _state_root(root):
    if os.environ.get("ZUSAGE_CHECK_TEST_STATE") != "1":
        return None
    parent, name = _per_user_repo_name(root, "teststate")
    return parent / name


def machine_lock_path(root):
    # type: (Any) -> Path
    """Machine-level lock file for heavy runs of the repository under `root`.

    Clones made with `git clone --no-hardlinks` (review copies, the marketplace
    clone) have their own git common dir, so `default_lock_path` never saw
    them and several full runs could pile up on one machine. This lock is
    shared by every checkout of the same repository on this machine and lives
    in the per-user temp directory, never in the source tree.
    """
    parent, name = _per_user_repo_name(root, "heavy")
    return parent / (name + ".lock")


def results_dir_path(root):
    # type: (Any) -> Path
    """Directory holding reusable FULL_PASS records for the repository under
    `root`; same identity key as `machine_lock_path`."""
    state_root = _state_root(root)
    if state_root is not None:
        return state_root / "results"
    parent, name = _per_user_repo_name(root, "results")
    return parent / name


def anchor_path(root):
    # type: (Any) -> Path
    """Trusted-anchor file for the repository under `root`; same identity key
    as `machine_lock_path`.

    Written by check_all after a real (not reused) FULL_PASS / GATE_PASS: the
    branch, its commit and the uncommitted paths that pass covered. Every
    worktree of the repository shares it, so a verification in one worktree
    anchors the planning baseline in the others. Per-user temp dir, never
    inside the source tree.
    """
    if _state_root(root) is None:
        parent, name = _per_user_repo_name(root, "anchor")
        return parent / (name + ".json")
    return _state_root(root) / "anchor.json"


def ledger_path(root):
    # type: (Any) -> Path
    """Append-only outcome ledger (JSON Lines) for the repository under
    `root`; same identity key as `machine_lock_path`.

    One line per executed (not reused) terminal heavy run — passes and
    failures alike — so gate/planning code can answer "how much full
    verification has this machine actually seen lately" without trusting any
    single record. Per-user temp dir, never inside the source tree.
    """
    if _state_root(root) is None:
        parent, name = _per_user_repo_name(root, "ledger")
        return parent / (name + ".jsonl")
    return _state_root(root) / "ledger.jsonl"


def fast_gate_shadow_path(root):
    # type: (Any) -> Path
    """Fast Gate shadow-comparison ledger (JSON Lines); same identity key as
    `machine_lock_path`. One row per executed full gate: what the scoped
    selection WOULD have covered vs what the full run actually caught. The
    enablement proof aggregates these rows. Per-user temp dir, never inside
    the source tree."""
    if _state_root(root) is None:
        parent, name = _per_user_repo_name(root, "fastshadow")
        return parent / (name + ".jsonl")
    return _state_root(root) / "fast-shadow.jsonl"


def fast_gate_breaker_path(root):
    # type: (Any) -> Path
    """Fast Gate circuit-breaker state file (JSON); same identity key.
    Present = scoped gate signing is suspended until the file is removed by
    an explicit re-certification. Absent = no breaker."""
    if _state_root(root) is None:
        parent, name = _per_user_repo_name(root, "fastbreaker")
        return parent / (name + ".json")
    return _state_root(root) / "fast-breaker.json"


def append_ledger_row(path, row, timeout_s=5.0):
    # type: (Any, Dict[str, Any], float) -> int
    """Append one ledger row under the ledger's own lock; return its 1-based
    sequence number (line ordinal, assigned while holding the lock).

    Concurrency contract (AQE 2.0 spec 03): rows from different candidates
    must never interleave half-written — the count-then-append pair happens
    under one exclusive lock, and the lock file itself is never unlinked
    (same HeavyRunLock discipline as the heavy check). Lock timeout raises
    LockTimeoutError (RuntimeError family), IO failure raises OSError; the
    caller (check_all._ledger_append) catches both and decides whether that
    is fatal — for the heavy check it is not: the ledger feeds statistics
    and anchor budget, not the verdict.
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    lock = HeavyRunLock(Path(str(path) + ".lock"), timeout_s=timeout_s,
                        owner_meta={"mode": "ledger-append"})
    lock.acquire()
    try:
        seq = 1
        try:
            with path.open("rb") as fh:
                for _ in fh:
                    seq += 1
        except OSError:
            seq = 1   # 读不了旧内容（首次写/权限抖动）：从 1 重新编序，不阻塞追加
        row = dict(row)
        row["seq"] = seq
        with path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
            fh.flush()
    finally:
        lock.release()
    return seq


def resume_suspended_process(h_process, pid):
    # type: (Any, int) -> Tuple[bool, str]
    """Resume a child started with CREATE_SUSPENDED (Windows only).

    Order: documented API first (thread snapshot -> ResumeThread on every
    thread owned by `pid`), then ntdll!NtResumeProcess(hProcess) as the
    fallback when no thread could be resumed. Returns (resumed, note).
    Never raises; a False result means the caller must terminate the still
    suspended child (it has not executed a single instruction).
    """
    if not _IS_WINDOWS:
        return False, "not-windows"
    k32 = _kernel32()
    resumed = False
    notes = []
    if k32 is not None and hasattr(k32, "CreateToolhelp32Snapshot"):
        try:
            k32.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
            k32.CreateToolhelp32Snapshot.argtypes = [ctypes.c_uint32, ctypes.c_uint32]
            k32.Thread32First.argtypes = [ctypes.c_void_p, ctypes.POINTER(THREADENTRY32)]
            k32.Thread32Next.argtypes = [ctypes.c_void_p, ctypes.POINTER(THREADENTRY32)]
            k32.OpenThread.restype = ctypes.c_void_p
            k32.OpenThread.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
            k32.ResumeThread.argtypes = [ctypes.c_void_p]
            k32.ResumeThread.restype = ctypes.c_uint32
            k32.CloseHandle.argtypes = [ctypes.c_void_p]
            snap = k32.CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)
            if snap and snap != _INVALID_HANDLE_VALUE:
                entry = THREADENTRY32()
                entry.dwSize = ctypes.sizeof(entry)
                owned = []
                try:
                    ok = k32.Thread32First(snap, ctypes.byref(entry))
                    while ok:
                        if int(entry.th32OwnerProcessID) == int(pid):
                            owned.append(int(entry.th32ThreadID))
                        ok = k32.Thread32Next(snap, ctypes.byref(entry))
                finally:
                    k32.CloseHandle(snap)   # 中途出错也不漏句柄
                for tid in owned:
                    thread = k32.OpenThread(THREAD_SUSPEND_RESUME, 0, tid)
                    if not thread:
                        continue
                    try:
                        previous = k32.ResumeThread(thread)
                    finally:
                        k32.CloseHandle(thread)
                    if int(previous) & 0xFFFFFFFF != 0xFFFFFFFF:
                        resumed = True
                notes.append("toolhelp threads=%d resumed=%s" % (len(owned), resumed))
            else:
                notes.append("thread snapshot unavailable")
        except OSError as exc:
            notes.append("toolhelp error %s" % exc)
    if not resumed:
        try:
            ntdll = ctypes.WinDLL("ntdll")
            ntdll.NtResumeProcess.argtypes = [ctypes.c_void_p]
            ntdll.NtResumeProcess.restype = ctypes.c_int32
            status = int(ntdll.NtResumeProcess(ctypes.c_void_p(int(h_process))))
            resumed = status >= 0
            notes.append("NtResumeProcess status=%d" % status)
        except Exception as exc:  # noqa: BLE001 - any failure here must degrade, never crash
            notes.append("NtResumeProcess error %s" % exc)
    return resumed, "; ".join(notes)


class HeavyRunLock(object):
    """Advisory exclusive lock over one stable file path.

    Guarantees:
    - The lock file is NEVER unlinked. The inode must stay stable, or a
      process starting concurrently could lock a different file than the
      holder. Release only unlocks the byte range and closes the fd.
    - One fd opened O_CREAT|O_RDWR mode 0600, immediately made
      non-inheritable so child processes cannot hold the lock open.
    - POSIX: fcntl.flock(LOCK_EX|LOCK_NB). Windows: msvcrt.locking
      (LK_NBLCK) over the first byte (file pre-grown to >= 1 byte).
    - Sidecar `<lock>.owner.json` holds exactly pid / mode /
      worktree_name / acquired_at; argv, env and secrets are never
      written. worktree_name is reduced to a bare directory name.
    - `on_wait(waited_s, owner_info)` fires at most every 5 s while
      waiting; KeyboardInterrupt interrupts the wait immediately and
      closes the fd (no handle leak).
    - Unsupported lock primitives (ENOLCK/ENOSYS/EOPNOTSUPP) or missing
      permissions raise LockUnavailableError — never a silent bypass.
      There is no environment-variable override, on purpose.
    """

    def __init__(self, lock_path, timeout_s=600.0, poll_interval=0.2,
                 owner_meta=None, on_wait=None):
        # type: (Any, float, float, Optional[Dict[str, str]], Optional[Any]) -> None
        self.lock_path = Path(lock_path)
        self.owner_path = self.lock_path.with_name(
            self.lock_path.name + ".owner.json"
        )
        self.timeout_s = float(timeout_s)
        self.poll_interval = max(0.005, float(poll_interval))
        self.acquired = False
        self.waited_seconds = 0.0
        self._fd = -1
        self._lock_kind = None  # type: Optional[str]
        self._owner_written = False
        self._on_wait = on_wait
        self._meta = self._sanitize_owner_meta(owner_meta)

    @staticmethod
    def _sanitize_owner_meta(owner_meta):
        # type: (Optional[Dict[str, str]]) -> Dict[str, str]
        """Whitelist keys; reduce worktree_name to a bare directory name."""
        meta = {}  # type: Dict[str, str]
        if not isinstance(owner_meta, dict):
            return meta
        mode = owner_meta.get("mode")
        if isinstance(mode, str) and mode.strip():
            meta["mode"] = mode.strip()[:64]
        name = owner_meta.get("worktree_name")
        if isinstance(name, str) and name.strip():
            name = name.strip()
            if "/" in name or "\\" in name:
                name = name.replace("\\", "/").rstrip("/").split("/")[-1]
            meta["worktree_name"] = name[:120]
        return meta

    # -- public API --------------------------------------------------------

    def acquire(self, on_wait=None):
        # type: (Optional[Any]) -> "HeavyRunLock"
        if self.acquired:
            return self
        wait_cb = on_wait if on_wait is not None else self._on_wait
        start = time.monotonic()
        deadline = start + max(0.0, self.timeout_s)
        next_report = start + _WAIT_REPORT_EVERY_S
        self._open_lock_file()
        try:
            while True:
                if self._try_lock():
                    self.acquired = True
                    self.waited_seconds = time.monotonic() - start
                    self._write_owner_file()
                    return self
                now = time.monotonic()
                self.waited_seconds = now - start
                if now >= deadline:
                    holder = self._read_owner_file()
                    if holder:
                        detail = "holder pid=%s mode=%s since %s" % (
                            holder.get("pid"), holder.get("mode"),
                            holder.get("acquired_at"))
                    else:
                        detail = "holder unknown"
                    raise LockTimeoutError(
                        "lock %s still busy after %.1fs (%s)"
                        % (str(self.lock_path), self.waited_seconds, detail)
                    )
                remaining = deadline - now
                time.sleep(min(self.poll_interval, max(0.0, remaining)))
                now = time.monotonic()
                if wait_cb is not None and now >= next_report:
                    self._report_wait(now - start, wait_cb)
                    next_report = now + _WAIT_REPORT_EVERY_S
        except BaseException:
            # Timeout, KeyboardInterrupt, anything: no leaked fd.
            self._close_fd()
            raise

    def release(self):
        # type: () -> None
        fd = self._fd
        if fd < 0:
            return
        # 持锁者信息要在放锁之前删：放锁之后新持锁方可能立刻写入自己的信息，那时再删就误删了别人的
        if self._owner_written:
            self._remove_owner_file()
        if self._lock_kind == "msvcrt" and _msvcrt is not None:
            try:
                os.lseek(fd, 0, os.SEEK_SET)
                _msvcrt.locking(fd, _msvcrt.LK_UNLCK, 1)
            except OSError:
                pass
        elif self._lock_kind == "flock" and _fcntl is not None:
            try:
                _fcntl.flock(fd, _fcntl.LOCK_UN)
            except OSError:
                pass
        self._close_fd()
        self.acquired = False

    def __enter__(self):
        # type: () -> "HeavyRunLock"
        if not self.acquired:
            self.acquire()
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        # type: (Any, Any, Any) -> bool
        self.release()
        return False

    def __del__(self):
        try:
            self.release()
        except Exception:
            pass

    # -- internals ---------------------------------------------------------

    def _open_lock_file(self):
        # type: () -> None
        flags = os.O_CREAT | os.O_RDWR
        if hasattr(os, "O_BINARY"):
            flags |= os.O_BINARY
        if hasattr(os, "O_NOINHERIT"):
            flags |= os.O_NOINHERIT
        try:
            fd = os.open(str(self.lock_path), flags, 0o600)
        except OSError as exc:
            raise LockUnavailableError(
                "cannot open lock file %s: %s" % (str(self.lock_path), exc)
            )
        try:
            os.set_inheritable(fd, False)
        except (AttributeError, OSError):
            pass
        self._fd = fd
        # Windows byte-range locking needs a lockable region; harmless on POSIX.
        try:
            if os.fstat(fd).st_size < 1:
                os.write(fd, b"\x00")
        except OSError:
            pass

    def _try_lock(self):
        # type: () -> bool
        fd = self._fd
        if fd < 0:
            raise LockError("lock fd is not open")
        try:
            if _fcntl is not None:
                _fcntl.flock(fd, _fcntl.LOCK_EX | _fcntl.LOCK_NB)
                self._lock_kind = "flock"
                return True
            if _msvcrt is not None:
                os.lseek(fd, 0, os.SEEK_SET)
                _msvcrt.locking(fd, _msvcrt.LK_NBLCK, 1)
                self._lock_kind = "msvcrt"
                return True
        except OSError as exc:
            if exc.errno in _UNSUPPORTED_LOCK_ERRNOS:
                raise LockUnavailableError(
                    "platform/filesystem does not support locking (errno=%s)"
                    % exc.errno
                )
            if exc.errno in _BUSY_LOCK_ERRNOS:
                return False
            raise
        raise LockUnavailableError("no lock primitive available on this platform")

    def _close_fd(self):
        # type: () -> None
        if self._fd >= 0:
            try:
                os.close(self._fd)
            except OSError:
                pass
            self._fd = -1
            self._lock_kind = None

    def _write_owner_file(self):
        # type: () -> None
        payload = {
            "pid": os.getpid(),
            "mode": self._meta.get("mode", "unspecified"),
            "worktree_name": self._meta.get("worktree_name", ""),
            "acquired_at": datetime.datetime.now().astimezone().isoformat(),
        }
        try:
            fd = os.open(
                str(self.owner_path),
                os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600,
            )
            try:
                data = json.dumps(payload, ensure_ascii=True, sort_keys=True)
                os.write(fd, data.encode("ascii"))
            finally:
                os.close(fd)
            self._owner_written = True
        except OSError:
            # Lock is already held; a missing sidecar only costs diagnostics.
            self._owner_written = False

    def _read_owner_file(self):
        # type: () -> Optional[Dict[str, Any]]
        try:
            with open(str(self.owner_path), "rb") as fh:
                data = fh.read(4096)
        except OSError:
            return None
        try:
            info = json.loads(data.decode("utf-8", "replace"))
        except ValueError:
            return None
        return info if isinstance(info, dict) else None

    def _remove_owner_file(self):
        # type: () -> None
        try:
            os.unlink(str(self.owner_path))
        except OSError:
            pass
        self._owner_written = False

    def _report_wait(self, waited_s, callback=None):
        # type: (float, Optional[Any]) -> None
        cb = callback if callback is not None else self._on_wait
        if cb is None:
            return
        try:
            info = self._read_owner_file()
        except Exception:
            info = None
        try:
            cb(round(waited_s, 3), info)
        except Exception:
            pass  # a faulty observer must not break the wait loop


# =========================================================================
# C. Win32 Job Object (R09/R10) — exact 32/64-bit ctypes layouts
# =========================================================================

ULONG_PTR = ctypes.c_size_t  # pointer-sized unsigned int on 32/64-bit Windows

JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
JobObjectBasicProcessIdList = 3          # JOBOBJECTINFOCLASS
JobObjectExtendedLimitInformation = 9    # JOBOBJECTINFOCLASS

CREATE_SUSPENDED = 0x00000004
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_UNICODE_ENVIRONMENT = 0x00000400
CREATE_NO_WINDOW = 0x08000000
STARTF_USESTDHANDLES = 0x00000100

PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
PROCESS_VM_READ = 0x0010
PROCESS_SET_QUOTA = 0x0100
PROCESS_TERMINATE = 0x0001
ERROR_MORE_DATA = 234
TH32CS_SNAPTHREAD = 0x00000004
THREAD_SUSPEND_RESUME = 0x0002
_INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value


class THREADENTRY32(ctypes.Structure):
    # type: () -> None
    """THREADENTRY32 (28 bytes on every architecture; DWORD/LONG are fixed 32-bit)."""
    _fields_ = [
        ("dwSize", ctypes.c_uint32),
        ("cntUsage", ctypes.c_uint32),
        ("th32ThreadID", ctypes.c_uint32),
        ("th32OwnerProcessID", ctypes.c_uint32),
        ("tpBasePri", ctypes.c_int32),
        ("tpDeltaPri", ctypes.c_int32),
        ("dwFlags", ctypes.c_uint32),
    ]


class IO_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_ulonglong),
        ("WriteOperationCount", ctypes.c_ulonglong),
        ("OtherOperationCount", ctypes.c_ulonglong),
        ("ReadTransferCount", ctypes.c_ulonglong),
        ("WriteTransferCount", ctypes.c_ulonglong),
        ("OtherTransferCount", ctypes.c_ulonglong),
    ]


class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_longlong),   # LARGE_INTEGER
        ("PerJobUserTimeLimit", ctypes.c_longlong),       # LARGE_INTEGER
        ("LimitFlags", ctypes.c_uint32),                  # DWORD
        ("MinimumWorkingSetSize", ctypes.c_size_t),       # SIZE_T
        ("MaximumWorkingSetSize", ctypes.c_size_t),       # SIZE_T
        ("ActiveProcessLimit", ctypes.c_uint32),          # DWORD
        ("Affinity", ULONG_PTR),                          # ULONG_PTR
        ("PriorityClass", ctypes.c_uint32),               # DWORD
        ("SchedulingClass", ctypes.c_uint32),             # DWORD
    ]


class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),   # SIZE_T
        ("JobMemoryLimit", ctypes.c_size_t),       # SIZE_T
        ("PeakProcessMemoryUsed", ctypes.c_size_t),  # SIZE_T
        ("PeakJobMemoryUsed", ctypes.c_size_t),      # SIZE_T
    ]


class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    """GetProcessMemoryInfo payload: WorkingSetSize is per-process resident
    set — explicitly NOT the Job Object's committed memory accounting."""

    _fields_ = [
        ("cb", ctypes.c_uint32),
        ("PageFaultCount", ctypes.c_uint32),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


class JOBOBJECT_BASIC_PROCESS_ID_LIST(ctypes.Structure):
    _fields_ = [
        ("NumberOfAssignedProcesses", ctypes.c_uint32),
        ("NumberOfProcessIdsInList", ctypes.c_uint32),
        ("ProcessIdList", ULONG_PTR * 1),  # variable-length tail
    ]


class STARTUPINFOW(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.c_uint32),
        ("lpReserved", ctypes.c_wchar_p),
        ("lpDesktop", ctypes.c_wchar_p),
        ("lpTitle", ctypes.c_wchar_p),
        ("dwX", ctypes.c_uint32),
        ("dwY", ctypes.c_uint32),
        ("dwXSize", ctypes.c_uint32),
        ("dwYSize", ctypes.c_uint32),
        ("dwXCountChars", ctypes.c_uint32),
        ("dwYCountChars", ctypes.c_uint32),
        ("dwFillAttribute", ctypes.c_uint32),
        ("dwFlags", ctypes.c_uint32),
        ("wShowWindow", ctypes.c_uint16),
        ("cbReserved2", ctypes.c_uint16),
        ("lpReserved2", ctypes.c_void_p),
        ("hStdInput", ctypes.c_void_p),
        ("hStdOutput", ctypes.c_void_p),
        ("hStdError", ctypes.c_void_p),
    ]


class PROCESS_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("hProcess", ctypes.c_void_p),
        ("hThread", ctypes.c_void_p),
        ("dwProcessId", ctypes.c_uint32),
        ("dwThreadId", ctypes.c_uint32),
    ]


def _setup_kernel32(k32):
    # type: (Any) -> None
    """Fix 64-bit-safe signatures once (HANDLE is pointer-sized)."""
    k32.CreateJobObjectW.restype = ctypes.c_void_p
    k32.CreateJobObjectW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
    k32.SetInformationJobObject.restype = ctypes.c_int
    k32.SetInformationJobObject.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint32,
    ]
    k32.QueryInformationJobObject.restype = ctypes.c_int
    k32.QueryInformationJobObject.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p,
        ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32),
    ]
    k32.AssignProcessToJobObject.restype = ctypes.c_int
    k32.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    k32.TerminateJobObject.restype = ctypes.c_int
    k32.TerminateJobObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    k32.TerminateProcess.restype = ctypes.c_int
    k32.TerminateProcess.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    k32.ResumeThread.restype = ctypes.c_uint32
    k32.ResumeThread.argtypes = [ctypes.c_void_p]
    k32.CloseHandle.restype = ctypes.c_int
    k32.CloseHandle.argtypes = [ctypes.c_void_p]
    k32.OpenProcess.restype = ctypes.c_void_p
    k32.OpenProcess.argtypes = [
        ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32,
    ]
    k32.CreateProcessW.restype = ctypes.c_int
    k32.CreateProcessW.argtypes = [
        ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_void_p,
        ctypes.c_int, ctypes.c_uint32, ctypes.c_wchar_p, ctypes.c_wchar_p,
        ctypes.POINTER(STARTUPINFOW), ctypes.POINTER(PROCESS_INFORMATION),
    ]


_KERNEL32_CACHE = []  # type: List[Optional[Any]]


def _kernel32():
    # type: () -> Optional[Any]
    if _KERNEL32_CACHE:
        return _KERNEL32_CACHE[0]
    k32 = None
    if _IS_WINDOWS:
        try:
            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            _setup_kernel32(k32)
        except (OSError, AttributeError):
            k32 = None
    _KERNEL32_CACHE.append(k32)
    return k32


def _resolve_get_process_memory_info(k32):
    # type: (Any) -> Optional[Any]
    """kernel32.K32GetProcessMemoryInfo (Win7+) with psapi fallback."""
    func = getattr(k32, "K32GetProcessMemoryInfo", None)
    if func is None:
        try:
            psapi = ctypes.WinDLL("psapi", use_last_error=True)
            func = psapi.GetProcessMemoryInfo
        except (OSError, AttributeError):
            return None
    func.restype = ctypes.c_int
    func.argtypes = [
        ctypes.c_void_p, ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
        ctypes.c_uint32,
    ]
    return func


def _build_env_block(env):
    # type: (Dict[str, str]) -> str
    """Windows environment block "K=V\\0K=V\\0\\0", case-deduplicated.

    The returned string itself ends with the double NUL (an empty environment
    is exactly "\\0\\0"): callers must not rely on an implicit C terminator to
    complete the block."""
    pairs = []
    seen = set()
    for key, value in env.items():
        marker = str(key).upper()
        if marker in seen:
            continue
        seen.add(marker)
        pairs.append("%s=%s" % (key, value))
    if not pairs:
        return "\0\0"
    return "".join(pair + "\0" for pair in pairs) + "\0"


def _unpack_two_dwords(buf):
    # type: (ctypes.Array) -> Tuple[int, int]
    raw = buf.raw[:8]
    return (
        int.from_bytes(raw[0:4], "little"),
        int.from_bytes(raw[4:8], "little"),
    )


class WinJobObject(object):
    """Win32 Job Object wrapper; safe, inert object on non-Windows.

    Lifecycle: __init__ creates the job and sets KILL_ON_JOB_CLOSE so any
    surviving member dies with the last job handle. spawn_attached() starts
    the child CREATE_SUSPENDED, assigns it to the job, then resumes the
    thread — a process can never run unaccounted, and if assignment fails
    it is terminated immediately (degraded reason recorded, handles closed).
    """

    def __init__(self):
        # type: () -> None
        self.available = False
        self._k32 = None  # type: Optional[Any]
        self._job = None  # type: Optional[int]
        self._closed = False
        self._degraded = ""
        if not _IS_WINDOWS:
            self._degraded = "win32-only"
            return
        k32 = _kernel32()
        if k32 is None or not hasattr(k32, "CreateJobObjectW"):
            self._degraded = "kernel32 job APIs unavailable"
            return
        self._k32 = k32
        hjob = k32.CreateJobObjectW(None, None)
        if not hjob:
            self._degraded = (
                "CreateJobObjectW failed (winerror %s)" % ctypes.get_last_error()
            )
            return
        extended = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        extended.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        ok = k32.SetInformationJobObject(
            hjob, JobObjectExtendedLimitInformation,
            ctypes.byref(extended), ctypes.sizeof(extended),
        )
        if not ok:
            err = ctypes.get_last_error()
            k32.CloseHandle(hjob)
            self._degraded = (
                "SetInformationJobObject failed (winerror %s)" % err
            )
            return
        self._job = hjob
        self.available = True

    @property
    def degraded_reason(self):
        # type: () -> str
        return self._degraded

    def spawn_attached(self, argv, cwd=None, env=None, stdout=None,
                       stderr=None, creationflags=0):
        # type: (Any, Optional[str], Optional[Dict[str, str]], Optional[int], Optional[int], int) -> Optional[int]
        """Start `argv` inside the job (suspended -> assign -> resume).

        stdout/stderr accept OS handles wired via STARTF_USESTDHANDLES.
        Returns the child pid, or None after a recorded degraded failure
        (also None on non-Windows — callers must tolerate that).
        """
        if not _IS_WINDOWS or self._k32 is None:
            self._degraded = self._degraded or "win32-only"
            return None
        if self._closed or self._job is None:
            self._degraded = self._degraded or "job handle closed"
            return None
        k32 = self._k32
        cmd_line = subprocess.list2cmdline([str(a) for a in argv])
        cmd_buf = ctypes.create_unicode_buffer(cmd_line)
        env_block = None
        if env is not None:
            env_block = _build_env_block(env)
        startup = STARTUPINFOW()
        startup.cb = ctypes.sizeof(startup)
        inherit_handles = 0
        if stdout is not None or stderr is not None:
            startup.dwFlags |= STARTF_USESTDHANDLES
            if stdout is not None:
                startup.hStdOutput = ctypes.c_void_p(int(stdout))
            if stderr is not None:
                startup.hStdError = ctypes.c_void_p(int(stderr))
            inherit_handles = 1
        proc_info = PROCESS_INFORMATION()
        flags = int(creationflags or 0) | CREATE_SUSPENDED | CREATE_NO_WINDOW
        if env_block is not None:
            flags |= CREATE_UNICODE_ENVIRONMENT
        ok = k32.CreateProcessW(
            None, cmd_buf, None, None, inherit_handles, flags,
            env_block, str(cwd) if cwd else None,
            ctypes.byref(startup), ctypes.byref(proc_info),
        )
        if not ok:
            self._degraded = (
                "CreateProcessW failed (winerror %s)" % ctypes.get_last_error()
            )
            return None
        pid = int(proc_info.dwProcessId)
        h_process = proc_info.hProcess
        h_thread = proc_info.hThread
        try:
            assigned = k32.AssignProcessToJobObject(self._job, h_process)
            if not assigned:
                err = ctypes.get_last_error()
                k32.TerminateProcess(h_process, 1)
                self._degraded = (
                    "AssignProcessToJobObject failed for pid %d (winerror %s); "
                    "process terminated before any work ran" % (pid, err)
                )
                return None
            resumed = k32.ResumeThread(h_thread)
            if int(resumed) & 0xFFFFFFFF == 0xFFFFFFFF:
                # 没恢复成功：子进程会一直停在挂起态，必须当场终止，不能把它当成已经在跑的 pid 交出去
                err = ctypes.get_last_error()
                k32.TerminateProcess(h_process, 1)
                self._degraded = (
                    "ResumeThread failed for pid %d (winerror %s); process terminated"
                    % (pid, err)
                )
                return None
        finally:
            if h_thread:
                k32.CloseHandle(h_thread)
            if h_process:
                k32.CloseHandle(h_process)
        return pid

    def assign_pid(self, pid):
        # type: (int) -> bool
        """Attach an existing Windows child PID to this job (used with Popen pipes).

        Returns True on success; on refusal/nested-job restriction records
        degraded_reason and returns False without raising.
        """
        if not _IS_WINDOWS or self._k32 is None or self._closed or self._job is None:
            return False
        k32 = self._k32
        # PROCESS_SET_QUOTA (0x0100) | PROCESS_TERMINATE (0x0001) | PROCESS_QUERY_LIMITED_INFORMATION (0x1000)
        h_proc = k32.OpenProcess(0x0100 | 0x0001 | 0x1000, 0, int(pid))
        if not h_proc:
            self._degraded = "OpenProcess failed for pid %d (winerror %s)" % (pid, ctypes.get_last_error())
            return False
        try:
            ok = k32.AssignProcessToJobObject(self._job, h_proc)
            if not ok:
                self._degraded = (
                    "AssignProcessToJobObject failed for pid %d (winerror %s)"
                    % (pid, ctypes.get_last_error())
                )
                return False
            return True
        finally:
            k32.CloseHandle(h_proc)

    def _query_job_pids(self):
        # type: () -> List[int]
        k32 = self._k32
        if k32 is None or self._job is None or self._closed:
            return []
        ptr_size = ctypes.sizeof(ULONG_PTR)
        header_size = 2 * ctypes.sizeof(ctypes.c_uint32)
        count = 64
        for _attempt in range(3):
            buf_size = header_size + count * ptr_size
            buf = ctypes.create_string_buffer(buf_size)
            return_len = ctypes.c_uint32(0)
            ok = k32.QueryInformationJobObject(
                self._job, JobObjectBasicProcessIdList,
                buf, buf_size, ctypes.byref(return_len),
            )
            if ok:
                _assigned, in_list = _unpack_two_dwords(buf)
                n = min(in_list, count)
                pids = []
                base = JOBOBJECT_BASIC_PROCESS_ID_LIST.ProcessIdList.offset
                raw = buf.raw
                for index in range(n):
                    offset = base + index * ptr_size
                    value = int.from_bytes(raw[offset:offset + ptr_size], "little")
                    if value:
                        pids.append(value)
                return pids
            err = ctypes.get_last_error()
            if err == ERROR_MORE_DATA:
                # 缓冲区太小时头部也已写入：NumberOfAssignedProcesses 是所需的进程数；头部读不出
                # （为 0）再退回按返回长度推算。两种算法都保证 count 严格增大，循环不会原地打转
                assigned, _in_list = _unpack_two_dwords(buf)
                needed = assigned if assigned > 0 else (return_len.value - header_size) // ptr_size
                count = max(count + 1, needed + 16)
                continue
            return []
        return []

    def query_member_rss_kb(self):
        # type: () -> List[Tuple[int, int, str]]
        """[(pid, rss_kb, note)] for every job member.

        RSS is each member's WorkingSetSize from K32GetProcessMemoryInfo —
        per-process resident set, never the Job's commit accounting. note
        is "" on success, otherwise why that member was unreadable.
        Returns [] on non-Windows or after close (safe degradation).
        """
        if not _IS_WINDOWS or self._k32 is None or self._closed or self._job is None:
            return []
        k32 = self._k32
        get_mem = _resolve_get_process_memory_info(k32)
        results = []  # type: List[Tuple[int, int, str]]
        for pid in self._query_job_pids():
            handle = k32.OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid
            )
            if not handle:
                results.append((pid, 0, "open_failed"))
                continue
            try:
                if get_mem is None:
                    results.append((pid, 0, "no_memory_api"))
                    continue
                counters = PROCESS_MEMORY_COUNTERS()
                counters.cb = ctypes.sizeof(counters)
                if get_mem(handle, ctypes.byref(counters), ctypes.sizeof(counters)):
                    results.append((pid, int(counters.WorkingSetSize // 1024), ""))
                else:
                    results.append((pid, 0, "query_failed"))
            finally:
                k32.CloseHandle(handle)
        return results

    def terminate_and_close(self):
        # type: () -> None
        """TerminateJobObject + CloseHandle; idempotent, no double close."""
        if self._closed:
            return
        self._closed = True
        k32 = self._k32
        if k32 is not None and self._job is not None:
            try:
                k32.TerminateJobObject(self._job, 1)
            except OSError:
                pass
            try:
                k32.CloseHandle(self._job)
            except OSError:
                pass
        self._job = None

    def __del__(self):
        try:
            self.terminate_and_close()
        except Exception:
            pass


def watchdog_capability():
    # type: () -> Dict[str, Any]
    """Report this platform's watchdog ability (see dict keys)."""
    plat = sys.platform
    if _IS_WINDOWS:
        k32 = _kernel32()
        full = k32 is not None and hasattr(k32, "CreateJobObjectW")
        return {
            "platform": plat,
            "single_proc_rss": True,
            "aggregate_rss": True,
            "tree_kill": "job-object" if full else "unavailable",
            "status": "full" if full else "degraded",
            "note": (
                "CREATE_SUSPENDED + AssignProcessToJobObject + ResumeThread "
                "(no escape race), KILL_ON_JOB_CLOSE; RSS = per-member "
                "WorkingSetSize via K32GetProcessMemoryInfo, not Job commit"
            ),
        }
    if plat == "darwin":
        return {
            "platform": plat,
            "single_proc_rss": True,
            "aggregate_rss": True,
            "tree_kill": "process-group",
            "status": "full",
            "note": (
                "dedicated process group per child tree + killpg(SIGKILL) via "
                "kill_process_group_safe; RSS from ps_family snapshots"
            ),
        }
    if plat.startswith("linux"):
        return {
            "platform": plat,
            "single_proc_rss": True,
            "aggregate_rss": True,
            "tree_kill": "process-group",
            "status": "full",
            "note": (
                "setsid/setpgid child groups + killpg(SIGKILL); RSS from "
                "/proc or ps_family; cgroup freeze is optional hardening"
            ),
        }
    return {
        "platform": plat,
        "single_proc_rss": True,
        "aggregate_rss": False,
        "tree_kill": "single-process",
        "status": "degraded",
        "note": "unsupported platform: only direct-child termination",
    }


# =========================================================================
# D. POSIX process-tree helpers
# =========================================================================

def _rss_kb_of_record(record):
    # type: (Dict[str, Any]) -> Optional[int]
    for key in ("rss_kb", "rss"):
        value = record.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, int) and value >= 0:
            return value
        if isinstance(value, str):
            try:
                parsed = int(value)
            except ValueError:
                continue
            if parsed >= 0:
                return parsed
    return None


def _normalize_family_rss_kb(family):
    # type: (Any) -> List[Tuple[int, int]]
    """Tolerant reader for ps_family-shaped results (kB values only)."""
    pairs = []  # type: List[Tuple[int, int]]
    if family is None:
        return pairs
    if isinstance(family, dict):
        for key, value in family.items():
            if isinstance(value, bool):
                continue
            if isinstance(value, int) and value >= 0:
                rss = value
            elif isinstance(value, dict):
                rss = _rss_kb_of_record(value)
            else:
                rss = None
            if rss is None:
                continue
            try:
                pairs.append((int(key), rss))
            except (TypeError, ValueError):
                continue
        return pairs
    if isinstance(family, (list, tuple)):
        for item in family:
            if isinstance(item, dict):
                rss = _rss_kb_of_record(item)
                if rss is None:
                    continue
                try:
                    pairs.append((int(item["pid"]), rss))
                except (KeyError, TypeError, ValueError):
                    continue
            elif isinstance(item, (list, tuple)) and len(item) >= 2:
                # (pid, rss_kb) or (pid, ppid, rss_kb[, ...]): last numeric wins.
                numbers = [
                    v for v in item[1:]
                    if isinstance(v, int) and not isinstance(v, bool) and v >= 0
                ]
                try:
                    pid = int(item[0])
                except (TypeError, ValueError):
                    continue
                if numbers:
                    pairs.append((pid, numbers[-1]))
    return pairs


def compute_tree_rss_mb(family):
    # type: (Any) -> Tuple[float, float]
    """Return (max single-process RSS MB, whole-tree aggregate RSS MB).

    Accepts ps_family results (dict {pid: rss_kb} / {pid: {...}}, list of
    dicts with rss_kb/rss, or tuples (pid, rss_kb) / (pid, ppid, rss_kb)).
    Aggregate MB re-counts pages shared between tree members, so treat it
    as an upper bound.
    """
    pairs = _normalize_family_rss_kb(family)
    if not pairs:
        return (0.0, 0.0)
    max_kb = max(rss for _pid, rss in pairs)
    total_kb = sum(rss for _pid, rss in pairs)
    return (round(max_kb / 1024.0, 1), round(total_kb / 1024.0, 1))


def kill_process_group_safe(pgid, own_pgid=None):
    # type: (int, Optional[int]) -> bool
    """SIGKILL one dedicated process group, refusing anything suspicious.

    Raises ValueError when pgid <= 0, equals this process's group, or
    equals `own_pgid` (the watchdog/host group). Returns False when the
    group was already gone or could not be signalled; True on delivery.
    Non-POSIX platforms (no os.killpg) return False.
    """
    if not hasattr(os, "killpg") or not hasattr(os, "getpgrp"):
        return False
    pgid = int(pgid)
    if pgid <= 0:
        raise ValueError("pgid must be a positive process-group id")
    if pgid == os.getpgrp():
        raise ValueError("refusing to kill own process group")
    if own_pgid is not None:
        own_pgid = int(own_pgid)
        if own_pgid > 0 and pgid == own_pgid:
            raise ValueError("refusing to kill the owning/watchdog process group")
    try:
        os.killpg(pgid, signal.SIGKILL)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return False


# =========================================================================
# Self-check (fast, <1s): run with `python3 scripts/check_runtime.py --self-check`
# =========================================================================

def _raises(exc_type, fn):
    # type: (Any, Any) -> bool
    try:
        fn()
    except exc_type:
        return True
    except BaseException:
        return False
    return False


def _self_check():
    # type: () -> int
    started = time.monotonic()
    failures = []  # type: List[str]

    def check(name, ok, detail=""):
        # type: (str, Any, str) -> None
        ok = bool(ok)
        line = ("%s %s" % (name, detail)).strip()
        print(("PASS " if ok else "FAIL ") + line)
        if not ok:
            failures.append(name)

    # A: detection and budget
    cores, cpu_src = detect_cpu_available()
    check("detect_cpu_available",
          isinstance(cores, int) and cores >= 1,
          "%d core(s) via %s" % (cores, cpu_src))

    ram_mb, ram_src = detect_ram_available_mb()
    check("detect_ram_available_mb",
          ram_mb is None or (isinstance(ram_mb, int) and ram_mb > 0),
          "%s MB via %s" % (ram_mb, ram_src))

    plan = compute_safe_jobs()
    keys_ok = {
        "jobs", "hard_cap", "recommended", "cpu_available", "cpu_source",
        "ram_available_mb", "ram_source", "clamped", "reason",
    }.issubset(set(plan.keys()))
    plan_ok = (
        keys_ok
        and isinstance(plan["jobs"], int)
        and 1 <= plan["jobs"] <= plan["hard_cap"]
        and 1 <= plan["hard_cap"] <= 8
        and plan["clamped"] is False
    )
    check("compute_safe_jobs", plan_ok,
          "jobs=%s hard_cap=%s rec=%s cpu=%s(%s) ram=%s(%s) | %s"
          % (plan["jobs"], plan["hard_cap"], plan["recommended"],
             plan["cpu_available"], plan["cpu_source"],
             plan["ram_available_mb"], plan["ram_source"], plan["reason"]))

    forced = compute_safe_jobs(requested=999)
    check("compute_safe_jobs clamps to hard_cap",
          forced["jobs"] == plan["hard_cap"] and forced["clamped"] is True,
          "requested=999 -> jobs=%s clamped=%s" % (forced["jobs"], forced["clamped"]))

    check("compute_safe_jobs rejects requested=0",
          _raises(ValueError, lambda: compute_safe_jobs(requested=0)))

    ci_plan = compute_safe_jobs(is_ci=True)
    check("compute_safe_jobs(is_ci=True)",
          isinstance(ci_plan["jobs"], int) and 1 <= ci_plan["jobs"] <= ci_plan["hard_cap"],
          "jobs=%s reason=%s" % (ci_plan["jobs"], ci_plan["reason"]))

    # C: struct layout + safe degradation
    ptr_size = ctypes.sizeof(ctypes.c_void_p)
    exp_basic = 64 if ptr_size == 8 else 48
    exp_ext = 144 if ptr_size == 8 else 112
    exp_pmc = 72 if ptr_size == 8 else 40
    got = (
        ctypes.sizeof(JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ctypes.sizeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION),
        ctypes.sizeof(PROCESS_MEMORY_COUNTERS),
    )
    check("win32 struct layouts (ptr=%d)" % ptr_size,
          got == (exp_basic, exp_ext, exp_pmc),
          "basic=%d ext=%d pmc=%d (want %d/%d/%d)"
          % (got[0], got[1], got[2], exp_basic, exp_ext, exp_pmc))

    job = WinJobObject()
    check("WinJobObject safe construct",
          isinstance(job.available, bool),
          "available=%s degraded=%r" % (job.available, job.degraded_reason))
    job.terminate_and_close()
    job.terminate_and_close()  # idempotent
    cap = watchdog_capability()
    check("watchdog_capability",
          isinstance(cap, dict) and cap.get("status") in ("full", "degraded", "unavailable"),
          "status=%s tree_kill=%s" % (cap.get("status"), cap.get("tree_kill")))

    # D: tree RSS + group-kill guards
    max_mb, agg_mb = compute_tree_rss_mb([
        {"pid": 101, "ppid": 0, "rss_kb": 204800},
        {"pid": 102, "ppid": 101, "rss_kb": 102400},
    ])
    check("compute_tree_rss_mb",
          abs(max_mb - 200.0) < 1e-9 and abs(agg_mb - 300.0) < 1e-9,
          "max=%s aggregate=%s" % (max_mb, agg_mb))

    if hasattr(os, "getpgrp"):
        check("kill_process_group_safe refuses own group",
              _raises(ValueError, lambda: kill_process_group_safe(os.getpgrp())))
        check("kill_process_group_safe rejects pgid<=0",
              _raises(ValueError, lambda: kill_process_group_safe(0)))

    # B: git dirs + HeavyRunLock lifecycle in a temp dir
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    gcd = resolve_git_common_dir(repo_root)
    check("resolve_git_common_dir(repo)",
          gcd is not None and gcd.is_dir(), str(gcd))

    tmp_dir = tempfile.mkdtemp(prefix="zusage-check-runtime-selfcheck-")
    try:
        check("resolve_git_common_dir(non-git dir)",
              resolve_git_common_dir(tmp_dir) is None)

        lock_path = default_lock_path(repo_root)
        check("default_lock_path(repo)",
              "check-heavy.lock" in lock_path.name and lock_path.parent.is_dir(),
              str(lock_path))

        lock_a = os.path.join(tmp_dir, "heavy-selfcheck.lock")
        l1 = HeavyRunLock(
            lock_a, timeout_s=0.5, poll_interval=0.02,
            owner_meta={"mode": "selfcheck",
                        "worktree_name": os.path.basename(repo_root)},
        )
        l1.acquire()
        check("HeavyRunLock acquire",
              l1.acquired and l1.waited_seconds >= 0.0,
              "waited %.3fs" % l1.waited_seconds)
        owner = l1._read_owner_file()
        check("owner sidecar whitelisted keys only",
              isinstance(owner, dict)
              and set(owner.keys()) == {"pid", "mode", "worktree_name", "acquired_at"},
              str(sorted(owner.keys())) if isinstance(owner, dict) else repr(owner))

        waits = []  # type: List[float]
        l2 = HeavyRunLock(
            lock_a, timeout_s=0.2, poll_interval=0.02,
            on_wait=lambda waited, info: waits.append(round(waited, 3)),
        )
        contended = False
        try:
            l2.acquire()
        except LockTimeoutError:
            contended = True
        check("HeavyRunLock contention -> LockTimeoutError, fd closed",
              contended and not l2.acquired and l2._fd == -1 and waits == [],
              "waited %.3fs" % l2.waited_seconds)

        check("lock file never unlinked", os.path.exists(lock_a))
        l1.release()
        check("owner sidecar removed on release",
              not os.path.exists(str(lock_a) + ".owner.json") and not l1.acquired)

        with HeavyRunLock(lock_a, timeout_s=0.5, poll_interval=0.02) as l3:
            check("re-acquire after release (context manager)", l3.acquired)
        check("context exit releases", not l3.acquired and l3._fd == -1)
        l3.release()  # second release must be a no-op
        check("release is idempotent", not l3.acquired and l3._fd == -1)

        # KeyboardInterrupt while waiting: fd closed, no handle leak.
        holder = HeavyRunLock(lock_a, timeout_s=0.5, poll_interval=0.02)
        holder.acquire()
        global _WAIT_REPORT_EVERY_S
        old_report = _WAIT_REPORT_EVERY_S
        _WAIT_REPORT_EVERY_S = 0.02

        def _raise_kbi(_waited, _info):
            raise KeyboardInterrupt()

        interrupted = HeavyRunLock(
            lock_a, timeout_s=2.0, poll_interval=0.02, on_wait=_raise_kbi,
        )
        kbi_ok = False
        try:
            try:
                interrupted.acquire()
            except KeyboardInterrupt:
                kbi_ok = not interrupted.acquired and interrupted._fd == -1
        finally:
            _WAIT_REPORT_EVERY_S = old_report
            holder.release()
        check("KeyboardInterrupt closes fd, no leak", kbi_ok)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    elapsed = time.monotonic() - started
    if failures:
        print("SELF-CHECK FAILED (%d): %s" % (len(failures), ", ".join(failures)))
        return 1
    print("SELF-CHECK PASSED in %.2fs" % elapsed)
    return 0


def main(argv):
    # type: (List[str]) -> int
    args = list(argv[1:])
    if "--self-check" in args:
        return _self_check()
    sys.stderr.write(
        "usage: python3 scripts/check_runtime.py --self-check\n"
        "This file is a library consumed by scripts/check_all.py; see the\n"
        "module docstring for the exported contract.\n"
    )
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
