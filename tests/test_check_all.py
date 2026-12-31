# -*- coding: utf-8 -*-
"""scripts/check_all.py 的行为测试：输出解析、通配展开、退出码汇总、看门狗、预检 DAG、选测模式、
互斥锁、结构化报告与严格判定。除两条真实失控进程与几条真实轻量子进程外全部用替身。

契约见 specs/dev-loop-speed.md：任一步失败即非零退出；--list 不起子进程；子进程起不来算那一步失败；
子进程输出按字节读、UTF-8 解不开再按区域代码页解；Node 子进程自带 ELECTRON_RUN_AS_NODE=1；
看门狗按父子关系盯整棵进程树，任一进程超限即整树终止；--guard 透传退出码、被终止为 3；
默认/--full 是完整检查：同一棵树、同一环境 30 分钟内的全量通过结果可直接复用（--fresh 强制真跑），
--changed 只在能证明覆盖面时选测，否则回退全量；Python 按文件分片并行，失败定位到文件；
退出码 0 但缺汇总 / 0 用例 / 被看门狗终止一律不判绿。
"""
import contextlib
import fnmatch
import io
import itertools
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module, real_node as _real_node  # noqa: E402

check_all = load_module("check_all_under_test", ROOT / "scripts" / "check_all.py")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0


def _node_env():
    """与 check_all.child_env 同款：node 指向宿主可执行文件时，带 ELECTRON_RUN_AS_NODE=1 它才是 node；
    对正式 Node 无影响。"""
    return dict(os.environ, ELECTRON_RUN_AS_NODE="1")

TAP = """TAP version 13
    ok 1 - first
    ok 2 - skipped one # SKIP
ok 1 - /r/tests/a.test.cjs
    ok 1 - passes
    not ok 2 - second fails
        ---
        duration_ms: 1
        ...
not ok 2 - /r/tests/b.test.cjs
    not ok 1 - crashed case
not ok 3 - /r/tests/c.test.cjs
not ok 4 - /r/tests/d.test.cjs
# tests 8
# suites 0
# pass 3
# fail 4
# skipped 1
# duration_ms 12
"""
UNITTEST = """..F.E
======================================================================
ERROR: test_err (tests.test_x.C.test_err)
----------------------------------------------------------------------
Traceback (most recent call last):
RuntimeError: boom

======================================================================
FAIL: test_bad (tests.test_x.C.test_bad)
----------------------------------------------------------------------
Traceback (most recent call last):
AssertionError

----------------------------------------------------------------------
Ran 10 tests in 0.010s

FAILED (failures=1, errors=1, skipped=2)
"""


def _is_python_test(cmd):
    return any("unittest" in part for part in cmd)


class _FakeProc:
    """立刻以 code 退出的测试进程。alive 是它被看到退出之前扛住的 poll 次数（让看门狗来得及采样）；
    pid 默认取真实进程表里不会有的数，看门狗即使真的取到进程表也找不到它的后代。"""

    def __init__(self, code, pid=999_001, alive=0):
        self.code, self.pid, self.polls = code, pid, alive
        self.returncode = None

    def poll(self):
        if self.polls > 0:
            self.polls -= 1
            return None
        self.returncode = self.code
        return self.code

    def wait(self, timeout=None):
        return self.poll()

    def kill(self):
        self.returncode = -9


class _LiveProc:
    """一直活着、直到被 kill() 才以 SIGKILL 的退出码收场的测试进程：失控测试的替身。"""

    def __init__(self, pid):
        self.pid, self.returncode, self.killed = pid, None, False

    def poll(self):
        return self.returncode

    def wait(self, timeout=None):
        return self.poll()

    def kill(self):
        self.killed = True
        self.returncode = -9


class _InterruptedProc(_LiveProc):
    """第 raise_at 次 poll 抛 KeyboardInterrupt：等测试时用户按了 Ctrl-C。"""

    def __init__(self, pid, raise_at):
        super().__init__(pid)
        self.raise_at = raise_at

    def poll(self):
        self.raise_at -= 1
        if self.raise_at == 0:
            raise KeyboardInterrupt
        return super().poll()


class _StuckProc(_LiveProc):
    """杀不动的进程：kill() 之后 poll() 仍是 None、wait() 超时——卡在内核里的进程在真正死透之前就是这样。"""

    def kill(self):
        pass

    def wait(self, timeout=None):
        raise subprocess.TimeoutExpired("stuck", timeout or 0)


class _CountingStuckProc(_StuckProc):
    """会数自己 wait() 次数的杀不动进程：判停后的收尸只该发生一次，不能每拍轮询都重复等。"""

    def __init__(self, pid):
        super().__init__(pid)
        self.waits = 0

    def wait(self, timeout=None):
        self.waits += 1
        return super().wait(timeout)


class _HandleProc:
    """带 _handle 私有句柄的进程替身：Windows 受控启动分支（CREATE_SUSPENDED → 挂入 Job → 恢复）用。"""

    def __init__(self, pid=4321, handle=99_000, with_handle=True):
        self.pid, self.returncode, self.kills = pid, None, 0
        if with_handle:
            self._handle = handle

    def poll(self):
        return self.returncode

    def wait(self, timeout=None):
        return self.returncode

    def kill(self):
        self.kills += 1
        self.returncode = -9


class _FakeJob:
    """Windows Job Object 替身：记录挂入与终止事件，挂入可配置为被拒。"""

    def __init__(self, available=True, assign_ok=True):
        self.available, self.assign_ok, self.events = available, assign_ok, []

    def assign_pid(self, pid):
        self.events.append(("assign", pid))
        return self.assign_ok

    def terminate_and_close(self):
        self.events.append(("terminate",))

    def query_member_rss_kb(self):
        return []


def _cleanup_tempdir(tmp):
    """容错清理测试临时目录。Windows 上刚被整树终止的子进程可能还短暂持有日志句柄，
    立即 cleanup 会抛 WinError 32 把已通过断言的用例打成 ERROR（CI 实证）：退避重试一次，
    再不行就尽力删除——这些都是无状态 scratch 目录，清理失败不应压过测试结论。"""
    try:
        tmp.cleanup()
    except OSError:
        time.sleep(0.5)   # v581 顺修：原写成 _sleep(0.5)，模块里并无此名——重试路径首次真触发即 NameError
        shutil.rmtree(tmp.name, ignore_errors=True)


def _sleep_guard(limit=80):
    """替下 time.sleep：看门狗循环采样超过 limit 次还没收敛就让用例红掉，而不是挂住整个测试进程。"""
    calls = []

    def sleep(seconds):
        calls.append(seconds)
        assert len(calls) <= limit, f"看门狗循环采样 {limit} 次后仍在转：终止没有落地，或者进程一直没退出"
    return sleep


def _fake_popen(outputs, raw=None, procs=None, quick=()):
    """outputs：{"node-test": (退出码, 文本), "python-test": (退出码, 文本)}，记录被启动的套件；
    quick：预检步骤的 (退出码, 输出) 队列，按启动顺序取，缺省全过；
    raw：{"python-test": 字节} 时改按原始字节写（模拟按 GBK 写管道的子进程）；
    procs：{"node-test": 进程替身} 时该套件改用指定的替身。"""
    started, calls, envs = [], [], []
    queue = list(quick)

    def popen(cmd, cwd, stdout, stderr, env, creationflags):
        calls.append(cmd)
        envs.append(env)
        if "--test" in cmd:
            key = "node-test"
        elif _is_python_test(cmd):
            key = "python-test"
        else:
            if queue:
                code, text = queue.pop(0)
            elif "-e" in cmd:   # 根产物的合并语法检查：缺省给出每个文件一行「通过」的标记（没有标记＝没有证据，门禁判失败）
                code, text = 0, _syntax_batch_output()
            else:
                code, text = 0, ""
            stdout.write(text)
            stdout.flush()
            return _FakeProc(code)
        started.append(key)
        if raw and key in raw:
            stdout.flush()
            stdout.buffer.write(raw[key])
        else:
            stdout.write(outputs[key][1])
            stdout.flush()
        return (procs or {}).get(key) or _FakeProc(outputs[key][0])
    return popen, started, calls, envs


def _syntax_batch_output(failures=None):
    """合并后的根产物语法检查进程的输出：每个文件一行标记，坏文件的报错正文夹在标记与结束行之间
    （协议见 check_all.SYNTAX_BATCH_JS）。failures：{文件名: 报错正文}。"""
    lines = []
    for name in check_all.SYNTAX_TARGETS:
        detail = (failures or {}).get(name)
        lines.append("%s\t%s\t%s\t1" % (check_all._SYNTAX_MARK, name, "fail" if detail is not None else "ok"))
        if detail is not None:
            lines.append(detail.rstrip("\n"))
            lines.append(check_all._SYNTAX_END)
    return "\n".join(lines) + "\n"


def _wait_for_child(ppid, suffix, timeout=10.0):
    """在真实进程表里等 ppid 的、命令以 suffix 结尾的直接子进程出现，返回它的 pid；超时返回 None。"""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for pid, parent, _, command in check_all.ps_table() or []:
            if parent == ppid and command.endswith(suffix):
                return pid
        time.sleep(0.05)
    return None


def _kill_recorder():
    """替下 os.kill：返回 (被 SIGKILL 的 pid 列表, 补丁)。"""
    killed = []
    return killed, mock.patch.object(check_all, "_kill", side_effect=killed.append)


def _assert_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        raise AssertionError(f"pid {pid} 应当还活着")


def _forget(pid_file):
    """用例失败时的兜底清理：别把 60 秒的孙进程留成孤儿。"""
    try:
        os.kill(int(pid_file.read_text().strip()), 9)
    except (OSError, ValueError):
        pass


GREEN = {"node-test": (0, "# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# cancelled 0\n"),
         "python-test": (0, "Ran 1 test in 0.001s\n\nOK\n")}
# 单个 Node 运行器写出的 junit（Node 26 实测形状：file 是绝对路径）与 unittest 运行器下的失败行（模块名是顶层模块名）
JUNIT = (f'<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n'
         f'\t<testcase name="passes" classname="test" file="{ROOT / "tests" / "overlay-tps-chip.test.cjs"}"/>\n'
         f'\t<testcase name="crashed case" classname="test" file="{ROOT / "tests" / "overlay-speed-slot.test.cjs"}">'
         f'<failure type="testCodeFailure" message="boom"/></testcase>\n'
         f'\t<testcase name="second fails" classname="test" file="{ROOT / "tests" / "overlay-tps-chip.test.cjs"}">'
         f'<failure type="testCodeFailure" message="boom"/></testcase>\n'
         f'</testsuites>\n')
_BAR = "=" * 70 + "\n"
_RULE = "-" * 70 + "\n"


def _unittest_red(*modules):
    """unittest 运行器下的失败输出：每个模块一条 `FAIL: test_bad (模块.SomeCase.test_bad)`。"""
    body = ".F" * len(modules) + "\n"
    for module in modules:
        body += (_BAR + f"FAIL: test_bad ({module}.SomeCase.test_bad)\n" + _RULE
                 + "Traceback (most recent call last):\nAssertionError: boom\n\n")
    return body + _RULE + f"Ran {2 * len(modules)} tests in 0.010s\n\nFAILED (failures={len(modules)})\n"
RUNNER, CHILD, GRANDCHILD, STRANGER, ORPHAN = 700001, 700002, 700003, 700004, 700005
PY_ROOT, PY_CHILD = 800001, 800002
# node --test 运行器的进程树：每个测试文件一个子进程。另有两个大进程不属于这棵树——命令一样的那个，
# 和根已死、被过继给 launchd 的旧子进程——看门狗都认不出来，也不该去杀
WATCH_TABLE = [
    (RUNNER, 1, 50_000, "node --test a.test.cjs b.test.cjs"),
    (CHILD, RUNNER, 300_000, "node a.test.cjs"),
    (GRANDCHILD, CHILD, 2_600_000, "node --test-name-pattern=x b.test.cjs"),
    (STRANGER, 1, 9_000_000, "node b.test.cjs"),
    (ORPHAN, 1, 9_000_000, "node old-child.test.cjs"),
]
PY_TABLE = WATCH_TABLE + [(PY_ROOT, 1, 120_000, "python -m unittest"), (PY_CHILD, PY_ROOT, 1_000, "python child")]
# 同样两棵树，但都在上限以内
LEAN_TABLE = [WATCH_TABLE[0], WATCH_TABLE[1], PY_TABLE[-2], PY_TABLE[-1]]


def _canned_plan(decision="CHANGED", node=("tests/js-scan.test.cjs",), python=("tests/test_model_load.py",)):
    """替身选测计划：形状与 scripts/check_impact.plan_impact 的返回一致。"""
    all_node = ["tests/js-scan.test.cjs", "tests/live-window-lock.test.cjs", "tests/pet-parse.test.cjs"]
    all_py = ["tests/test_model_load.py", "tests/test_deploy_hot.py"]
    full = decision == "FULL_FALLBACK"
    return {
        "schema_version": 1, "decision": decision,
        "fallback_reason": "high_risk_path:inject-main.cjs" if full else None,
        "base_ref": "refs/remotes/fork/main", "base_sha": "b" * 40, "merge_base": "b" * 40, "head_sha": "c" * 40,
        "changed_files": [{"path": "src/pet/00-pet.cjs", "statuses": ["M"]}], "matched_rules": [] if full else ["fam_pet"],
        "dependency_groups": [], "required_quick_ids": [],
        "discovered_node_files": all_node, "discovered_python_files": all_py,
        "selected_node_files": all_node if full else list(node),
        "selected_python_files": all_py if full else list(python),
        "selection_skipped_node": 0, "selection_skipped_python": 0, "explain": [],
    }


class _FakeLock:
    waited_seconds = 0.0
    lock_path = Path("zusage-check-heavy.lock")

    def __init__(self):
        self.released = 0

    def release(self):
        self.released += 1


class CleanupTempdirTests(unittest.TestCase):
    def test_retries_then_falls_back_to_best_effort_rmtree_on_oserror(self):
        # Windows 上刚被整树终止的子进程可能仍持有日志句柄：cleanup 抛 OSError 时退避一次再尽力
        # rmtree，清理失败不压过测试结论。重试路径曾因写成未定义的 _sleep 首次触发即 NameError
        # （2026-12-04 实测），此用例把它锁进常规覆盖。
        base = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, base, ignore_errors=True)
        (base / "step-sleepy.log").write_text("x", encoding="utf-8")

        class _HeldDir:
            name = str(base)

            def cleanup(self):
                raise PermissionError(32, "另一个程序正在使用此文件")

        _cleanup_tempdir(_HeldDir())   # 不应抛
        self.assertFalse(base.exists(), "兜底 rmtree 应清掉残留目录")


class CheckAllParseTests(unittest.TestCase):
    def test_tap_counts_and_inner_failure_names(self):
        # Node 自己报 fail 4（两个子用例、一个没有子用例的文件、一个父套件）；这里只数 3 个最具体的失败
        self.assertEqual(check_all.parse_tap(TAP),
                         (8, 3, 1, ["second fails", "crashed case", "/r/tests/d.test.cjs"]))

    def test_tap_falls_back_to_file_level_names(self):
        text = "not ok 1 - /r/tests/x.test.cjs\n# tests 1\n# fail 1\n"
        self.assertEqual(check_all.parse_tap(text), (1, 1, 0, ["/r/tests/x.test.cjs"]))

    def test_tap_deep_nesting_keeps_the_most_specific_name(self):
        # 真实 TAP 里子测试的结果行排在父套件之前
        text = ("        not ok 1 - the real case\n"
                "        1..1\n"
                "    not ok 1 - inner suite\n"
                "    1..1\n"
                "not ok 1 - /r/tests/y.test.cjs\n"
                "# tests 3\n# fail 3\n")
        self.assertEqual(check_all.parse_tap(text)[1:], (1, 0, ["the real case"]))

    def test_unittest_counts_and_failure_names(self):
        total, bad, skipped, names = check_all.parse_unittest(UNITTEST)
        self.assertEqual((total, bad, skipped), (10, 2, 2))
        self.assertEqual(names, ["ERROR: test_err (tests.test_x.C.test_err)", "FAIL: test_bad (tests.test_x.C.test_bad)"])

    def test_unittest_ok_with_skipped(self):
        text = "...\n----\nRan 3 tests in 0.001s\n\nOK (skipped=1)\n"
        self.assertEqual(check_all.parse_unittest(text), (3, 0, 1, []))

    def test_unittest_summary_found_even_when_a_child_process_trails_output(self):
        # 2026-11-26 实测：有用例的子进程在汇总行之后又写了 5000 多个字符，只看末尾会把跳过数读成 0
        text = "...\nRan 1531 tests in 68.2s\n\nOK (skipped=14)\n\n" + ("残留输出\n" * 900) + "完成。\n"
        self.assertEqual(check_all.parse_unittest(text), (1531, 0, 14, []))

    def test_unittest_crash_before_running_is_a_failure(self):
        text = "E\n=====\nERROR: setUpModule (tests.test_y)\n----\nRan 0 tests in 0.000s\n\nFAILED (errors=1)\n"
        self.assertEqual(check_all.parse_unittest(text), (0, 1, 0, ["ERROR: setUpModule (tests.test_y)"]))

    def test_node_test_files_are_sorted_and_script_expands_the_glob(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "tests").mkdir()
            for name in ("b.test.cjs", "a.test.cjs", "helper.cjs", "notes.txt"):
                (root / "tests" / name).write_text("// x\n", encoding="utf-8")
            self.assertEqual([Path(p).name for p in check_all.node_test_files(root)], ["a.test.cjs", "b.test.cjs"])
            with self.assertRaises(FileNotFoundError):
                check_all.node_test_files(root / "nope")

    def test_node_test_files_survive_brackets_in_the_repo_path(self):
        # glob 把路径里的 [ 当字符类：带方括号的检出目录下一条测试文件都收不到
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "repo [x] 1"
            (root / "tests").mkdir(parents=True)
            (root / "tests" / "only.test.cjs").write_text("// x\n", encoding="utf-8")
            self.assertEqual([Path(p).name for p in check_all.node_test_files(root)], ["only.test.cjs"])

    def test_node_test_files_default_root_follows_the_module_variable_at_call_time(self):
        # 借用别的工作树的脚本时把 ROOT 指过去：无参调用必须跟着走（原先默认参数在导入时就绑死了）
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(check_all, "ROOT", Path(tmp)):
            (Path(tmp) / "tests").mkdir()
            (Path(tmp) / "tests" / "only.test.cjs").write_text("// x\n", encoding="utf-8")
            self.assertEqual([Path(p).name for p in check_all.node_test_files()], ["only.test.cjs"])

    def test_relative_test_paths_are_repo_relative_posix(self):
        files = check_all.relative_test_paths(check_all.node_test_files())
        self.assertGreater(len(files), 100)
        self.assertTrue(all(f.startswith("tests/") and f.endswith(".test.cjs") and "\\" not in f for f in files), files[:3])
        # 相对路径原样保留、反斜杠归一成斜杠（Windows 上的调用方可以两种形式都给）
        self.assertEqual(check_all.relative_test_paths(["tests/a.test.cjs", "tests\\b.test.cjs"]),
                         ["tests/a.test.cjs", "tests/b.test.cjs"])
        # 仓库外的绝对路径原样保留为 POSIX 绝对路径（不能变成空串混进命令行），仓库内的归一成相对
        with tempfile.TemporaryDirectory() as tmp:
            outside = Path(tmp) / "elsewhere" / "x.test.cjs"
            self.assertEqual(check_all.relative_test_paths([str(outside), "tests/kept.test.cjs"]),
                             [outside.as_posix(), "tests/kept.test.cjs"])

    def test_mkdtemp_bounded_retries_only_on_name_clashes_and_fails_fast_on_acl(self):
        # stdlib mkdtemp/mkstemp 在 Windows 受 ACL 保护目录会吞掉 PermissionError 无限重试（issue #360）：
        # 这里 PermissionError 单次快错，只有重名（FileExistsError）才换名重试
        real_mkdir = check_all.os.mkdir
        attempts = {"n": 0}

        def flaky_mkdir(path, mode):
            attempts["n"] += 1
            if attempts["n"] <= 2:
                raise FileExistsError()
            real_mkdir(path, mode)

        with mock.patch.object(check_all.os, "mkdir", side_effect=flaky_mkdir):
            made = Path(check_all._mkdtemp_bounded("zusage-check-"))
        self.addCleanup(shutil.rmtree, made, ignore_errors=True)
        self.assertTrue(made.is_dir())
        self.assertEqual(attempts["n"], 3, "前两次重名换名，第三次建成")
        with mock.patch.object(check_all.os, "mkdir", side_effect=PermissionError(13, "acl 只读")), \
                self.assertRaises(PermissionError):
            check_all._mkdtemp_bounded("zusage-check-")
        with mock.patch.object(check_all.os, "mkdir", side_effect=FileExistsError()), self.assertRaises(FileExistsError):
            check_all._mkdtemp_bounded("zusage-check-")   # 撞满 16 次给得出明确错误，而不是挂起
        with mock.patch.object(check_all.os, "open", side_effect=PermissionError(13, "acl 只读")), \
                self.assertRaises(PermissionError):
            check_all._mkstemp_bounded(".check-report-", tempfile.gettempdir(), ".tmp")

    def test_node_batches_never_drop_a_file_and_default_to_one_batch(self):
        files = [f"tests/file-{i:03d}.test.cjs" for i in range(400)]
        self.assertEqual(check_all.node_batches(files), [files])   # 真实规模：单批
        tiny = check_all.node_batches(files, soft_limit=2000)
        self.assertGreater(len(tiny), 1)
        self.assertEqual([f for batch in tiny for f in batch], files, "分批后的并集必须与输入逐项相同、顺序不变")

    def test_decode_output_reads_utf8_first_and_falls_back_to_the_locale_code_page(self):
        text = "失败：用例名\n"
        self.assertEqual(check_all.decode_output(text.encode("utf-8")), text)
        self.assertEqual(check_all.decode_output(text), text)
        # 中文 Windows 默认代码页下的 Python 子进程按 GBK 写管道：按 UTF-8 解不开时读对，而不是读成乱码
        gbk = text.encode("gbk")
        with mock.patch.object(check_all.locale, "getpreferredencoding", lambda do_setlocale=False: "cp936"):
            self.assertEqual(check_all.decode_output(gbk), text)
        broken = b"\xff\x81tail\n"   # cp1252 里 0x81 没有定义：按替换字符读，不抛异常
        with mock.patch.object(check_all.locale, "getpreferredencoding", lambda do_setlocale=False: "cp1252"):
            self.assertEqual(check_all.decode_output(broken), "ÿ\ufffdtail\n")
        # 区域编码名系统不认识（LookupError）：退回 UTF-8 替换，不让汇总因为一行日志崩掉
        with mock.patch.object(check_all.locale, "getpreferredencoding", lambda do_setlocale=False: "no-such-charset"):
            self.assertEqual(check_all.decode_output("中文\n".encode("gbk")), "\ufffd" * 4 + "\n")

    def test_test_commands_carry_the_tap_reporter_and_the_current_interpreter(self):
        steps = check_all.test_commands("node")
        node_steps = [step for step in steps if step[3].startswith("node-test")]
        # 单运行器（装得下一条命令行）或逐文件受控模式（装不下）都成立：每个 Node 步骤都带 TAP 报告器、
        # 通配都展开成具体文件，且合起来恰好是仓库里的全部 Node 测试文件
        for step in node_steps:
            self.assertIn("--test-reporter=tap", step[2])
            self.assertTrue(all(arg.endswith(".test.cjs") for arg in step[2][3:]), "通配在脚本里展开成具体文件")
        files = [arg for step in node_steps for arg in step[2][3:]]
        self.assertEqual(files, check_all.relative_test_paths(check_all.node_test_files()), "全部 Node 测试文件一份不少、顺序不变")
        self.assertGreater(len(files), 100, "应收集到仓库里的全部 Node 测试文件")
        py, = [step for step in steps if step[3] == "python-test"]
        self.assertEqual(py[2][:5], [check_all.sys.executable, "-B", "-m", "unittest", "discover"])

    def test_test_commands_bounded_concurrency_and_selection(self):
        # 「装得下一条命令行」要显式给一份小清单：真实仓库的语料已经越过软上限、会降级成逐文件模式（上面那条用例覆盖）
        node, py = check_all.test_commands("node", ["tests/a.test.cjs", "tests/b.test.cjs"], jobs=4, concurrency_flag=True)
        self.assertEqual(node[2][:4], ["node", "--test", "--test-concurrency=4", "--test-reporter=tap"])
        node_sel, py_sel = check_all.test_commands("node", ["tests/a.test.cjs", "tests/b.test.cjs"],
                                                   ["tests/test_a.py", "tests/test_b.py"], jobs=2)
        self.assertEqual(node_sel[2][-2:], ["tests/a.test.cjs", "tests/b.test.cjs"])
        self.assertIn("--test-concurrency=2", node_sel[2])
        # 选测的 Python：经标准 unittest.main 加载选中模块，导入路径与 discover 一致（tests/ 入 sys.path、不带包前缀）
        self.assertEqual(py_sel[2][:4], [check_all.sys.executable, "-B", "-c", check_all._PY_RUNNER])
        self.assertEqual(py_sel[2][4:], ["tests/test_a.py", "tests/test_b.py"])
        self.assertIn('sys.path.insert(0, os.path.abspath("tests"))', check_all._PY_RUNNER)
        self.assertIn("unittest.main(module=None", check_all._PY_RUNNER)
        # 某一语言一个文件都没选中：不生成该语言的命令，而不是跑一个空集合
        only_py, = check_all.test_commands("node", [], ["tests/test_a.py"])
        self.assertEqual(only_py[3], "python-test")

    def test_test_commands_fall_back_to_one_controlled_process_per_file(self):
        # 目标 Node 不支持 --test-concurrency（或命令行超长）：每个文件一个受控进程，不带该旗标，由本脚本限流
        steps = check_all.test_commands("node", ["tests/a.test.cjs", "tests/b.test.cjs"], ["tests/test_a.py"], jobs=3,
                                        concurrency_flag=False)
        node_steps = [step for step in steps if step[3].startswith("node-test")]
        self.assertEqual([step[3] for step in node_steps], ["node-test-001", "node-test-002"])
        self.assertEqual(node_steps[0][2], ["node", "--test", "--test-reporter=tap", "tests/a.test.cjs"])
        self.assertFalse(any("--test-concurrency" in part for step in steps for part in step[2]))
        long_names = ["tests/" + "x" * 300 + f"{i}.test.cjs" for i in range(200)]
        split = [step for step in check_all.test_commands("node", long_names, [], jobs=2, concurrency_flag=True)
                 if step[3].startswith("node-test")]
        self.assertGreater(len(split), 1)
        self.assertEqual([step[2][-1] for step in split], long_names, "分批逐文件执行时文件一个不少、顺序不变")

    def test_slow_files_are_scheduled_first_without_changing_the_set(self):
        files = check_all.relative_test_paths(check_all.node_test_files())
        ordered = check_all.order_node_files_lpt(files)
        self.assertEqual(sorted(ordered), sorted(files), "重排只改顺序，不改集合")
        for name in check_all._SLOW_NODE_PRIORITY:
            self.assertIn(name, files, f"优先表里的 {name} 必须是真实存在的测试文件")
        # 优先表按实测耗时从长到短：inject-main-runtime 与 pill-theme 最长夹具排最前
        self.assertEqual(ordered[:2], ["tests/inject-main-runtime.test.cjs",
                                       "tests/overlay-pill-theme-compact-settle.test.cjs"])
        rest = ordered[len(check_all._SLOW_NODE_PRIORITY):]
        self.assertEqual(rest, sorted(rest), "其余文件维持字典序")
        # 单运行器与逐文件两种模式都成立：命令行里按出现序收集到的第一个测试文件就是优先表的第一个
        node_steps = [step for step in check_all.test_commands("node", lpt=True) if step[3].startswith("node-test")]
        scheduled = [arg for step in node_steps for arg in step[2] if arg.endswith(".test.cjs")]
        self.assertEqual(scheduled, ordered, "运行器命令行里的测试文件顺序就是 LPT 排好的顺序")


class CheckAllShardAndLocateTests(unittest.TestCase):
    """2026-12 起的 Python 分片、失败定位、耗时表、内容指纹、结果复用、基线对照与两把锁的纯函数。
    除内容指纹用例在自己的临时 git 仓库里跑真实 git 外，全部不碰 main()、不起测试进程。"""

    def _tmp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(_cleanup_tempdir, tmp)
        return Path(tmp.name)

    @staticmethod
    def _git(repo, *args):
        proc = subprocess.run(["git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.com",
                               "-c", "commit.gpgsign=false", *args], stdin=subprocess.DEVNULL, capture_output=True,
                              encoding="utf-8", errors="replace", timeout=60, creationflags=NO_WINDOW)
        assert proc.returncode == 0, f"git {args} 失败：{proc.stderr}"
        return proc.stdout

    # ---- Python 分片与耗时表 ----

    def test_shard_lpt_puts_the_longest_file_first_and_is_input_order_independent(self):
        files = ["tests/test_a.py", "tests/test_b.py", "tests/test_c.py", "tests/test_d.py"]
        timings = {"python": {"test_a.py": 100.0, "test_b.py": 60.0, "test_c.py": 40.0, "test_d.py": 10.0}}
        shard = check_all.shard_python_files(files, 2, timings)
        # 长的先放、每次放给当前最闲的一片：a 先独占一片，b+c 追平它之后 d 只能并到 a 那片（更重，所以排在前、先启动）
        self.assertEqual(shard, [["tests/test_a.py", "tests/test_d.py"], ["tests/test_b.py", "tests/test_c.py"]])
        self.assertEqual(check_all.shard_python_files(list(reversed(files)), 2, timings), shard)
        self.assertEqual(sorted(name for part in shard for name in part), sorted(files), "分片不改集合、不丢不重")

    def test_shard_without_timings_splits_by_name_and_never_exceeds_the_file_count(self):
        files = ["tests/test_a.py", "tests/test_b.py", "tests/test_c.py", "tests/test_d.py"]
        expected = [["tests/test_a.py", "tests/test_c.py"], ["tests/test_b.py", "tests/test_d.py"]]
        self.assertEqual(check_all.shard_python_files(files, 2, {"python": {}}), expected)
        self.assertEqual(check_all.shard_python_files(files, 2, None), expected)
        self.assertEqual(check_all.shard_python_files(files, 1, {"python": {}}), [sorted(files)])
        self.assertEqual(check_all.shard_python_files(files, 9, {"python": {}}), [[name] for name in sorted(files)],
                         "片数不会超过文件数")
        self.assertEqual(check_all.shard_python_files([], 4, {"python": {}}), [], "没有文件就没有片")

    def test_shard_treats_files_missing_from_the_table_as_the_median_of_known_ones(self):
        files = ["tests/test_a.py", "tests/test_b.py", "tests/test_c.py", "tests/test_d.py"]
        partial = {"python": {"test_a.py": 100.0, "test_d.py": 10.0}}
        full = {"python": {"test_a.py": 100.0, "test_b.py": 100.0, "test_c.py": 100.0, "test_d.py": 10.0}}
        self.assertEqual(check_all.shard_python_files(files, 2, partial), check_all.shard_python_files(files, 2, full))

    def test_load_timings_tolerates_a_missing_or_corrupt_table(self):
        base = self._tmp()
        self.assertEqual(check_all.load_timings(base / "missing.json"), {"python": {}})
        target = base / "t.json"
        for broken in ("not json", "[]", '{"python": [1, 2]}', '{"python": "x"}', '{"python": null}'):
            target.write_text(broken, encoding="utf-8")
            with self.subTest(broken=broken):
                self.assertEqual(check_all.load_timings(target), {"python": {}})
        target.write_text(json.dumps({"python": {
            "test_a.py": 12.5, "test_b.py": 0, "test_c.py": True, "test_d.py": -3, "test_e.py": "9", "test_f.py": None,
            "test_g.py": float("nan"), "test_h.py": float("inf"), "notes": 3}}), encoding="utf-8")
        self.assertEqual(check_all.load_timings(target), {"python": {"test_a.py": 12.5, "test_b.py": 0.0, "notes": 3.0}},
                         "坏条目逐个丢弃，数值条目照用（非测试文件的名字查不到，无害）")

    def test_test_commands_shards_python_by_file_and_keeps_the_single_shard_step_id(self):
        files = ["tests/test_b.py", "tests/test_a.py"]
        single = check_all.test_commands("node", [], files, jobs=2, python_jobs=1)
        self.assertEqual([step[3] for step in single], ["python-test"])
        self.assertEqual(single[0][1], "python -m unittest")
        self.assertEqual(single[0][2], [sys.executable, "-B", "-c", check_all._PY_RUNNER, "tests/test_a.py", "tests/test_b.py"])
        two = check_all.test_commands("node", [], files, jobs=2, python_jobs=2)
        self.assertEqual([step[3] for step in two], ["python-test-01", "python-test-02"])
        self.assertEqual([step[2][4:] for step in two], [["tests/test_a.py"], ["tests/test_b.py"]])
        self.assertIn("[python-test-01]", two[0][1])
        self.assertEqual(check_all.test_commands("node", [], [], jobs=2, python_jobs=4), [], "某一语言没有文件就不起该运行器")

    def test_test_commands_adds_the_junit_reporter_next_to_tap_for_a_single_runner(self):
        junit = Path("wd") / "node-junit.xml"
        plain, = check_all.test_commands("node", ["tests/a.test.cjs"], [])
        self.assertEqual(plain[2], ["node", "--test", "--test-reporter=tap", "tests/a.test.cjs"])
        rich, = check_all.test_commands("node", ["tests/a.test.cjs"], [], jobs=3, junit_path=junit)
        self.assertEqual(rich[2], ["node", "--test", "--test-concurrency=3", "--test-reporter=tap",
                                   "--test-reporter-destination=stdout", "--test-reporter=junit",
                                   f"--test-reporter-destination={junit}", "tests/a.test.cjs"])
        split = check_all.test_commands("node", ["tests/a.test.cjs", "tests/b.test.cjs"], [], jobs=2,
                                        concurrency_flag=False, junit_path=junit)
        self.assertEqual([step[3] for step in split], ["node-test-001", "node-test-002"])
        self.assertTrue(all(not any("junit" in part for part in step[2]) for step in split),
                        "逐文件模式下每一步就是一个文件，不需要 junit")

    def test_junit_probe_sends_the_report_to_stdout_and_leaves_no_file_behind(self):
        # os.devnull 在 Windows 上是裸名 nul：当「文件目标」交给 Node 的 junit 报告器时，它按字面文件名
        # 在 cwd 里落一个 nul 文件（Windows 上普通路径删不掉）。探针的输出本来就由 capture_output 接住。
        seen = {}

        def fake_run(argv, **kwargs):
            seen["argv"] = list(argv)
            seen["cwd"] = kwargs.get("cwd")
            return subprocess.CompletedProcess(list(argv), 0, b"<testsuites/>", b"")

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(check_all.subprocess, "run", side_effect=fake_run):
                self.assertTrue(check_all._probe_junit("node", tmp))
            self.assertEqual([entry.name for entry in Path(tmp).iterdir()], [], "探针文件用完即删，也不留别的文件")
        self.assertEqual(seen["cwd"], tmp)
        self.assertEqual(" ".join(seen["argv"]),
                         "node --test --test-reporter=junit --test-reporter-destination=stdout junit-probe.test.cjs")

    # ---- 失败定位 ----

    def test_parse_junit_aggregates_failures_per_file(self):
        base = self._tmp()
        here = ROOT / "tests" / "overlay-tps-chip.test.cjs"
        xml = (f'<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n'
               f'\t<testcase name="passes" time="0.001" classname="test" file="{here}"/>\n'
               f'\t<testcase name="skips" classname="test" file="{here}"><skipped type="skipped" message="why"/></testcase>\n'
               f'\t<testcase name="fails" classname="test" file="{here}" failure="x">'
               f'<failure type="testCodeFailure" message="a &lt; b"/></testcase>\n'
               f'\t<testcase name="fails again" classname="test" file="{here}"><failure/></testcase>\n'
               f'\t<testcase name="crashes" classname="test" file="/elsewhere/outside.test.cjs"><error/></testcase>\n'
               # 真实仓库里有用例名带 \x01 哨兵：Node 原样写进属性，不剔掉就整份都不是合法 XML
               f'\t<testcase name="闭包产物带 \x01 哨兵" classname="test" file="{here}"><failure/></testcase>\n'
               f'</testsuites>\n')
        target = base / "node-junit.xml"
        target.write_text(xml, encoding="utf-8")
        # 通过与跳过不算失败；同一文件的多条合并计数
        self.assertEqual(check_all.parse_junit(target),
                         {"tests/overlay-tps-chip.test.cjs": 3, "/elsewhere/outside.test.cjs": 1})
        self.assertIsNone(check_all.parse_junit(base / "missing.xml"))
        # 有一条失败不带 file 属性就整体说定位不了：半份清单会让复跑结论看起来是完整的
        target.write_text(xml.replace("</testsuites>", '\t<testcase name="no file attr"><failure/></testcase>\n</testsuites>'),
                          encoding="utf-8")
        self.assertIsNone(check_all.parse_junit(target), "有一条失败定位不了：不给半份清单")
        # Node 22.17 的 junit 原样：失败用例有 <failure> 子元素，但整个文件里没有 file 属性。
        # 有失败却一条都定位不到，要说「定位不了」，不能给空表
        target.write_text('<testsuites>\n\t<testcase name="ok" time="0.001" classname="test"/>\n'
                          '\t<testcase name="bad one" time="0.001" classname="test" failure="1 == 2">\n'
                          '\t\t<failure type="testCodeFailure" message="1 == 2">boom</failure>\n\t</testcase>\n'
                          '</testsuites>\n', encoding="utf-8")
        self.assertIsNone(check_all.parse_junit(target), "有失败但没有一条带文件路径：定位不了")
        target.write_text('<testsuites><testcase name="ok" classname="test"/></testsuites>\n', encoding="utf-8")
        self.assertEqual(check_all.parse_junit(target), {}, "没有失败、也不带文件属性：定位到了，结果为空")
        target.write_text("<testsuites><testcase", encoding="utf-8")
        self.assertIsNone(check_all.parse_junit(target), "解不开的输出如实返回 None")

    def test_python_failures_are_located_by_module_name_including_import_errors(self):
        known = ["tests/test_token_rate.py", "tests/test_speed_history.py"]
        names = ["FAIL: test_bad (test_token_rate.SomeCase.test_bad)",
                 "FAIL: test_sub (test_token_rate.SomeCase.test_sub)",
                 "ERROR: test_err (test_speed_history.SomeCase.test_err)",
                 "ERROR: test_speed_history (unittest.loader._FailedTest.test_speed_history)",
                 "FAIL: test_x (test_unknown.SomeCase.test_x)",
                 "ERROR: setUpModule (not_a_test_module)",
                 "FAIL: test_bad (tests.test_token_rate.SomeCase.test_bad)"]
        # 只认已知文件：模块名对得上已知文件的才定位；子测试与导入失败都归到同一个文件，其余写法不猜
        self.assertEqual(check_all.python_files_of_failures(names, known),
                         {"tests/test_speed_history.py": 2, "tests/test_token_rate.py": 2})
        self.assertEqual(check_all.python_files_of_failures(names[:1], []), {}, "不在本次清单里的文件不猜")

    def test_failed_files_locates_per_file_mode_and_admits_when_it_cannot(self):
        here = ROOT / "tests" / "overlay-tps-chip.test.cjs"
        junit = self._tmp() / "node-junit.xml"
        junit.write_text(f'<testsuites><testcase name="f" classname="test" file="{here}">'
                         f'<failure/></testcase></testsuites>\n', encoding="utf-8")
        steps = [("测试", f"node --test {name}", ["node", "--test", "--test-reporter=tap", name], f"node-test-{index + 1:03d}")
                 for index, name in enumerate(("tests/a.test.cjs", "tests/b.test.cjs", "tests/c.test.cjs"))]
        parts = [{"stem": step[3]} for step in steps]
        judged = [{"bad": 0, "names": []}, {"bad": 2, "names": ["a", "b"]}, {"bad": 1, "names": ["c"]}]
        self.assertEqual(check_all._failed_files(True, True, judged, parts, steps, None, None),
                         [{"file": "tests/b.test.cjs", "failures": 2}, {"file": "tests/c.test.cjs", "failures": 1}])
        self.assertEqual(check_all._failed_files(True, False, judged, parts, steps, junit, None),
                         [{"file": "tests/overlay-tps-chip.test.cjs", "failures": 1}])
        self.assertIsNone(check_all._failed_files(True, False, judged, parts, steps, None, None),
                          "单个运行器没有 junit 就定位不了：返回 None，不是空表")
        green = [{"bad": 0, "names": []}]
        self.assertEqual(check_all._failed_files(True, False, green, parts[:1], steps, None, None), [],
                         "没有失败是空表（定位到了、结果为空）")
        python = [{"bad": 1, "names": ["FAIL: test_bad (test_token_rate.A.test_bad)"]},
                  {"bad": 2, "names": ["ERROR: test_x (unittest.loader._FailedTest.test_x)",
                                       "FAIL: test_bad (test_speed_history.A.test_bad)"]}]
        known = ["tests/test_token_rate.py", "tests/test_speed_history.py", "tests/test_x.py"]
        self.assertEqual(check_all._failed_files(False, False, python, [{}, {}], [], None, known),
                         [{"file": "tests/test_speed_history.py", "failures": 1}, {"file": "tests/test_token_rate.py", "failures": 1},
                          {"file": "tests/test_x.py", "failures": 1}], "各片的失败按文件合并")

    # ---- 内容指纹 ----

    def test_content_fingerprint_tracks_test_inputs_not_docs_head_or_timings_table(self):
        repo = self._tmp()
        self._git(repo, "init", "-q")
        tracked = ("scripts/x.py", "tests/test_x.py", "specs/plan.md", "docs/guide.md", "AGENTS.md",
                   "docs/rules/repo-workflow.md", "scripts/check_timings.json", "scripts/check_impact_rules.json",
                   "scripts/check_impact.py")
        for rel in tracked:
            path = repo / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(rel + "\n", encoding="utf-8")
        self._git(repo, "add", "--", *tracked)
        self._git(repo, "commit", "-q", "-m", "init")

        def edit(rel, text):
            (repo / rel).write_text(text, encoding="utf-8")

        with mock.patch.object(check_all, "ROOT", repo):
            first = check_all._snapshot()
            self.assertTrue(first["ok"], first)
            # 纯文档白名单里的两份说明与耗时表不参与；AGENTS.md、docs/rules 有检查器读，选测规则文件与选测脚本
            # 决定选测范围，都要算——名单以规则文件为准，这里先把归类钉住再验指纹
            docs_only = check_all._docs_only_predicate()
            kinds = [bool(docs_only(rel)) for rel in tracked]
            self.assertEqual(kinds, [False, False, True, True, False, False, False, False, False], "名单变了就同步这份夹具的期望")
            # 耗时表不在纯文档白名单里，是单独剔除的
            ignored = [rel for rel, only_docs in zip(tracked, kinds) if only_docs or rel == check_all.TIMINGS_RELPATH]
            counted = [rel for rel in tracked if rel not in ignored]
            self.assertEqual((first["files"], first["ignored"]), (len(counted), len(ignored)), first)
            self.assertEqual(first["head_sha"], self._git(repo, "rev-parse", "HEAD").strip())
            for rel in ("specs/plan.md", "docs/guide.md", "scripts/check_timings.json"):
                edit(rel, "改了：" + rel + "\n")
            self.assertEqual(check_all._snapshot()["digest"], first["digest"], "只改纯文档白名单里的文档或耗时表不改变指纹")
            # 复用只认指纹：参与的每个文件，改了指纹都必须变——漏掉谁，改了谁就会拿旧的全量通过结果顶替
            for rel in counted:
                before = check_all._snapshot()["digest"]
                edit(rel, "改了：" + rel + "\n")
                self.assertNotEqual(check_all._snapshot()["digest"], before, f"{rel} 参与指纹，改了要变")
            edited = check_all._snapshot()["digest"]
            self.assertNotEqual(edited, first["digest"])
            edit("scripts/x.py", "改了源码\n")
            sourced = check_all._snapshot()["digest"]
            self.assertNotIn(sourced, (edited, first["digest"]))
            edit("tests/test_new.py", "新测试，还没 add\n")
            untracked = check_all._snapshot()
            self.assertNotIn(untracked["digest"], (sourced, edited, first["digest"]), "未跟踪的新文件也参与")
            self.assertEqual(untracked["files"], len(counted) + 1)
            self._git(repo, "add", "--", ".")
            self._git(repo, "commit", "-q", "-m", "second")
            after_commit = check_all._snapshot()
            self.assertEqual(after_commit["digest"], untracked["digest"], "提交本身不改变指纹（不含 HEAD 与暂存区状态）")
            self.assertNotEqual(after_commit["head_sha"], first["head_sha"])
            (repo / "tests" / "test_x.py").unlink()
            deleted = check_all._snapshot()
            self.assertNotEqual(deleted["digest"], untracked["digest"], "被删的跟踪文件记 MISSING，指纹要变")
            self.assertEqual(deleted["files"], len(counted) + 1)
        plain = self._tmp()
        with mock.patch.object(check_all, "ROOT", plain):
            lost = check_all._snapshot()
        self.assertEqual((lost["ok"], lost["digest"], lost["error"]), (False, None, "git_file_list_failed"))

    # ---- 结果复用 ----

    def test_reuse_key_covers_schema_tree_platform_and_runtimes(self):
        base = check_all._reuse_key("d" * 64, "v22.0.0")
        self.assertEqual(check_all._reuse_key("d" * 64, "v22.0.0"), base)
        self.assertNotEqual(check_all._reuse_key("e" * 64, "v22.0.0"), base)
        self.assertNotEqual(check_all._reuse_key("d" * 64, "v24.0.0"), base)
        with mock.patch.object(check_all, "REUSE_SCHEMA", "zusage-check-reuse/2"):
            self.assertNotEqual(check_all._reuse_key("d" * 64, "v22.0.0"), base, "执行语义变了（版本标签升级）旧记录自然失效")
        with mock.patch.object(check_all.platform, "python_version", return_value="0.0.0"):
            self.assertNotEqual(check_all._reuse_key("d" * 64, "v22.0.0"), base)

    def test_reuse_key_covers_the_utf8_mode_and_the_local_timezone(self):
        # 同一棵树在 PYTHONUTF8 / 时区不同的环境里，子进程解码与「今天」的口径都不同：两边的通过结果不互相顶替
        with mock.patch.dict(os.environ):
            os.environ.pop("PYTHONUTF8", None)   # 宿主与 CI 都会注入 PYTHONUTF8=1：先钉住「没设」这一侧
            plain = check_all._reuse_key("d" * 64, "v22.0.0")
            self.assertEqual(check_all._reuse_key("d" * 64, "v22.0.0"), plain, "同一环境键稳定")
            os.environ["PYTHONUTF8"] = "1"
            self.assertNotEqual(check_all._reuse_key("d" * 64, "v22.0.0"), plain, "PYTHONUTF8 不同不共用记录")
        with mock.patch.object(check_all.time, "tzname", ("Fake/Zone", "Fake/Zone_Dst")):
            with mock.patch.dict(os.environ):
                os.environ.pop("PYTHONUTF8", None)
                self.assertNotEqual(check_all._reuse_key("d" * 64, "v22.0.0"), plain, "时区不同不共用记录")

    def test_node_file_timeout_is_forwarded_to_the_runner(self):
        rich, = check_all.test_commands("node", ["tests/a.test.cjs"], [], jobs=3, node_file_timeout=12.5)
        self.assertIn("--test-timeout=12500", rich[2])
        fallback, = check_all.test_commands("node", ["tests/a.test.cjs"], [], jobs=3,
                                           concurrency_flag=False, node_file_timeout=12.5)
        self.assertIn("--test-timeout=12500", fallback[2])
        plain, = check_all.test_commands("node", ["tests/a.test.cjs"], [], jobs=3, node_file_timeout=0)
        self.assertNotIn("--test-timeout=0", plain[2])

    def _results_dir(self):
        results = self._tmp() / "results"
        patcher = mock.patch.object(check_all._runtime, "results_dir_path", return_value=results)
        patcher.start()
        self.addCleanup(patcher.stop)
        return results

    @staticmethod
    def _passing(run_id="old-run"):
        return {"schema_version": 1, "run_id": run_id, "verdict": "FULL_PASS", "complete": True, "total_seconds": 12.5}

    def test_load_reusable_requires_a_fresh_complete_full_pass_record(self):
        results = self._results_dir()
        key = check_all._reuse_key("d" * 64, "v22")
        self.assertIsNone(check_all._load_reusable(key))
        now, look = 1_700_000_000.0, 1_700_000_010.0
        target = results / (key + ".json")
        target.parent.mkdir(parents=True)

        def write(payload):
            target.write_text(payload if isinstance(payload, str) else json.dumps(payload), encoding="utf-8")

        good = {"schema": check_all.REUSE_SCHEMA, "key": key, "stored_at": now, "report": self._passing()}
        write(good)
        hit = check_all._load_reusable(key, now=now + check_all.REUSE_TTL_S)
        self.assertEqual((hit["stored_at"], hit["report"]["run_id"]), (now, "old-run"), "恰好到时限仍算命中")
        red, partial, flaky = dict(good), dict(good), dict(good)
        red["report"] = {**self._passing(), "verdict": "FAILED"}
        partial["report"] = {**self._passing(), "complete": False}
        flaky["stored_at"] = look + 60
        cases = [("过期", dict(good, stored_at=look - check_all.REUSE_TTL_S - 0.001)), ("存入时间在未来（时钟回拨）", flaky),
                 ("有失败", red), ("没跑完", partial), ("报告不是对象", dict(good, report="x")),
                 ("缺存入时间", {"schema": check_all.REUSE_SCHEMA, "key": key, "report": self._passing()}),
                 ("不是 JSON", "not json"), ("不是对象", "[]")]
        for label, payload in cases:
            with self.subTest(label=label):
                write(payload)
                self.assertIsNone(check_all._load_reusable(key, now=look), label)

    def test_store_reusable_keeps_the_newest_eight_and_never_raises(self):
        results = self._results_dir()
        base = 1_700_000_000.0
        for index in range(check_all.REUSE_KEEP + 2):
            check_all._store_reusable("key%02d" % index, self._passing(run_id="run-%d" % index), now=base + index)
        self.assertEqual(sorted(path.stem for path in results.glob("*.json")),
                         ["key%02d" % index for index in range(2, check_all.REUSE_KEEP + 2)], "最旧的两条被淘汰")
        record = json.loads((results / "key03.json").read_text(encoding="utf-8"))
        self.assertEqual((record["schema"], record["stored_at"], record["report"]["run_id"]),
                         (check_all.REUSE_SCHEMA, base + 3, "run-3"))
        (results / "stray.json").write_text("{broken", encoding="utf-8")
        check_all._store_reusable("key99", self._passing(), now=base + 99)
        self.assertEqual(sorted(path.stem for path in results.glob("*.json")),
                         ["key%02d" % index for index in range(3, check_all.REUSE_KEEP + 2)] + ["key99", "stray"],
                         "只淘汰读得懂的记录里最旧的，别人的文件不动")
        blocker = self._tmp() / "blocker"
        blocker.write_text("不是目录", encoding="utf-8")
        with mock.patch.object(check_all._runtime, "results_dir_path", return_value=blocker / "results"):
            check_all._store_reusable("key00", self._passing())
            self.assertIsNone(check_all._load_reusable("key00"), "目录不可写：入库与复用都静默跳过")
        self.assertFalse((blocker / "results").exists())

    # ---- 绿基线：--changed 没给 --base 时以最近一次仍适用的全量通过提交为基线 ----

    def test_green_records_keep_only_fresh_full_passes_with_recorded_paths(self):
        results = self._results_dir()
        now = 1_700_000_000.0

        def store(name, payload):
            results.mkdir(parents=True, exist_ok=True)
            (results / name).write_text(payload if isinstance(payload, str) else json.dumps(payload), encoding="utf-8")

        def report(sha, dirty):
            return {"schema_version": 1, "run_id": "r1", "verdict": "FULL_PASS", "complete": True,
                    "head_sha": sha, "dirty_paths": dirty, "total_seconds": 1.0}

        good = {"schema": check_all.REUSE_SCHEMA, "key": "k1", "stored_at": now, "report": report("a" * 40, [])}
        store("k1.json", good)
        red = dict(good, key="k3", stored_at=now - 60)
        red["report"] = {**report("b" * 40, []), "verdict": "FAILED"}
        store("k3.json", red)
        no_paths = dict(good, key="k4", stored_at=now - 120)
        no_paths["report"] = report("c" * 40, None)   # 入库时没记下脏路径（旧版本写的）：只用于复用，不作基线
        store("k4.json", no_paths)
        bad_sha = dict(good, key="k5", stored_at=now - 180)
        bad_sha["report"] = report("d" * 41, [])
        store("k5.json", bad_sha)
        store("k6.json", "not json")
        store("k2.json", dict(good, key="k2", stored_at=now - check_all.GREEN_BASE_MAX_AGE_S - 1))
        older = dict(good, key="k7", stored_at=now - 7200)
        older["report"] = report("e" * 40, [])
        store("k7.json", older)
        (results / "notes.txt").write_text("别人的文件", encoding="utf-8")
        with mock.patch.object(check_all.time, "time", return_value=now):
            records = check_all._green_records()
        self.assertEqual([record["head_sha"] for record in records], ["a" * 40, "e" * 40],
                         "只有时限内、字段齐全的 FULL_PASS 才作基线候选，且由新到旧排")

    def test_green_bases_only_keep_head_ancestors_and_cap_the_git_checks(self):
        shas = [chr(ord("a") + index) * 40 for index in range(7)]
        records = [{"head_sha": sha, "dirty_paths": []} for sha in shas]
        calls = []

        def fake_git(root, args, timeout=30):
            calls.append(args)
            return (0, b"", b"") if args[2] in (shas[0], shas[2]) else (1, b"", b"")

        with mock.patch.object(check_all._impact, "_git_run", side_effect=fake_git), \
                mock.patch.object(check_all, "_green_records", return_value=records):
            bases = check_all._green_bases()
        self.assertEqual([base["head_sha"] for base in bases], [shas[0], shas[2]], "被变基掉的提交不作基线")
        self.assertEqual(len(calls), check_all.GREEN_BASE_CHECK_MAX, "至多核对 5 个不同的提交")

    def test_green_base_covers_tree(self):
        plan = {"merge_base": "b" * 40, "changed_files": [{"path": "x.js"}, {"path": "y.py"}]}
        self.assertTrue(check_all._green_base_covers_tree(plan, []))
        self.assertTrue(check_all._green_base_covers_tree(plan, ["x.js", "y.py"]))
        self.assertFalse(check_all._green_base_covers_tree(plan, ["x.js", "gone.js"]),
                         "脏路径被还原：那次全量覆盖的不是现在这棵树")
        self.assertFalse(check_all._green_base_covers_tree({"merge_base": None, "changed_files": []}, []))

    def test_plan_tries_green_bases_newest_first_and_falls_back_to_the_default(self):
        tried = []

        def fake_plan(root, base_ref=None):
            tried.append(base_ref)
            return {"merge_base": "b" * 40, "changed_files": [{"path": "keep.js"}], "base_sha": base_ref}

        greens = [{"head_sha": "a" * 40, "dirty_paths": ["gone.js"]},
                  {"head_sha": "b" * 40, "dirty_paths": ["also-gone.js"]}]
        with mock.patch.object(check_all._impact, "plan_impact", side_effect=fake_plan), \
                mock.patch.object(check_all._impact, "_git_run", return_value=(0, b"", b"")), \
                mock.patch.object(check_all, "_green_records", return_value=greens):
            fallback = check_all._plan(None)
        self.assertEqual(tried, ["a" * 40, "b" * 40, None], "由新到旧逐条试，都不覆盖就退回缺省基线")
        self.assertNotIn("base_source", fallback)
        del tried[:]

        def covering_plan(root, base_ref=None):
            fake_plan(root, base_ref)
            return {"merge_base": "b" * 40, "changed_files": [{"path": "gone.js"}], "base_sha": base_ref}

        with mock.patch.object(check_all._impact, "plan_impact", side_effect=covering_plan), \
                mock.patch.object(check_all._impact, "_git_run", return_value=(0, b"", b"")), \
                mock.patch.object(check_all, "_green_records", return_value=greens):
            plan = check_all._plan(None)
        self.assertEqual(tried, ["a" * 40])
        self.assertEqual((plan["base_source"], plan["base_sha"]), ("last_green_full", "a" * 40))

    def test_plan_summary_annotates_only_a_green_base(self):
        plain = check_all._plan_summary(_canned_plan())
        self.assertNotIn("[基线]", plain)
        line = check_all._plan_summary({**_canned_plan(), "base_source": "last_green_full", "base_sha": "a" * 40})
        self.assertIn("[基线] 取自最近一次仍适用的 FULL_PASS 的提交 aaaaaaaa", line)

    def test_uncommitted_paths_returns_none_when_git_fails(self):
        self.assertIsNone(check_all._uncommitted_paths(None))
        with mock.patch.object(check_all._impact, "collect_changes", return_value={"ok": False}):
            self.assertIsNone(check_all._uncommitted_paths("a" * 40))

    # ---- 基线对照 ----

    def test_load_baseline_and_diff_new_same_gone(self):
        base = self._tmp()
        path = base / "report.json"
        path.write_text(json.dumps({"run_id": "base-run", "suites": [
            {"name": "node --test", "failed_names": ["n-old-1", "n-old-2"]},
            {"name": "python -m unittest", "failed_names": []}]}), encoding="utf-8")
        loaded = check_all._load_baseline(path)
        self.assertEqual(loaded, {"run_id": "base-run", "suites": {"node --test": {"n-old-1", "n-old-2"},
                                                                   "python -m unittest": set()},
                                  "truncated": {"node --test": False, "python -m unittest": False}})
        suites = [{"name": "node --test", "failed_names": ["n-old-2", "n-new-1"]},
                  {"name": "python -m unittest", "failed_names": []},
                  {"name": "python -m unittest [python-test-02]", "failed_names": ["p-1"]}]
        diff = check_all.baseline_diff(loaded, suites)
        self.assertEqual(diff["node --test"], {"new": ["n-new-1"], "same": ["n-old-2"], "gone": ["n-old-1"],
                                               "truncated": False, "missing_in_baseline": False})
        self.assertEqual(diff["python -m unittest"], {"new": [], "same": [], "gone": [], "truncated": False,
                                                      "missing_in_baseline": False})
        self.assertEqual(diff["python -m unittest [python-test-02]"],
                         {"new": ["p-1"], "same": [], "gone": [], "truncated": True, "missing_in_baseline": True},
                         "基线里没有这一套：全部按新增算")
        limit = check_all.MAX_FAILURE_NAMES
        full = ["f%02d" % index for index in range(limit)]
        path.write_text(json.dumps({"run_id": "wide", "suites": [{"name": "node --test", "failed_names": full},
                                                                 {"name": "python -m unittest", "failed_names": []}]}),
                        encoding="utf-8")
        wide = check_all._load_baseline(path)
        self.assertEqual(wide["truncated"], {"node --test": True, "python -m unittest": False}, "基线一侧达到上限")
        both = check_all.baseline_diff(wide, [{"name": "node --test", "failed_names": full[:limit - 1]},
                                               {"name": "python -m unittest", "failed_names": list(full)}])
        self.assertTrue(both["node --test"]["truncated"], "基线一侧达到上限：对照可能不完整")
        self.assertTrue(both["python -m unittest"]["truncated"], "本次一侧达到上限：对照可能不完整")
        for broken in ("{", "[]", '{"run_id": "x"}', '{"suites": {}}', '{"suites": [{"name": 1, "failed_names": []}]}',
                       '{"suites": [{"name": "a", "failed_names": "x"}]}', '{"suites": [{"failed_names": []}]}'):
            path.write_text(broken, encoding="utf-8")
            with self.subTest(broken=broken):
                self.assertIsNone(check_all._load_baseline(path))
        self.assertIsNone(check_all._load_baseline(base / "missing.json"))
        self.assertIsNone(check_all._load_baseline(base))

    # ---- 耗时表 ----

    def test_write_timings_table_needs_a_complete_full_run_not_a_green_one(self):
        base = self._tmp()
        target = base / "check_timings.json"
        timed = [["test_b.A.test_1", 300.0], ["test_b.A.test_2", 100.0], ["test_a.C.test_1", 500.0],
                 ["tests.helpers.py_test_support.X.test_k", 9.0], ["unittest.loader._FailedTest.test_c", 5.0]]
        ran = [{"terminated": []}]
        out = io.StringIO()
        with mock.patch.object(check_all, "TIMINGS_PATH", target), contextlib.redirect_stdout(out):
            for label, report in (("选测", {"effective_mode": "changed", "complete": True, "verdict": "CHANGED_PASS", "suites": ran}),
                                  ("被作废", {"effective_mode": "full", "complete": False, "verdict": "FAILED", "suites": ran}),
                                  ("有片被终止", {"effective_mode": "full", "complete": True, "verdict": "FAILED",
                                              "suites": [{"terminated": ["memory"]}]}),
                                  ("没有计时数据", {"effective_mode": "full", "complete": True, "verdict": "FULL_PASS", "suites": ran})):
                with self.subTest(label=label):
                    payload = [] if label == "没有计时数据" else timed
                    check_all._write_timings_table(payload, report)
                    self.assertFalse(target.exists(), f"{label}：不写，免得把半份数据当基准")
            # 有失败但各片都跑完：用时是实测的、与红绿无关，照写（既有的偶发用例不该让表永远生成不了）
            check_all._write_timings_table(timed, {"effective_mode": "full", "complete": True, "verdict": "FAILED", "suites": ran})
        table = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(table["schema_version"], 1)
        self.assertEqual(table["python"], {"test_a.py": 500.0, "test_b.py": 400.0},
                         "按运行器里的顶层模块名求和；夹具模块与导入失败的占位用例（模块名不在第一位）不进表")
        self.assertEqual(list(table["python"]), sorted(table["python"]))
        self.assertEqual(out.getvalue().count("未写"), 4)

    # ---- 两把锁 ----

    def test_rerun_result_tells_a_real_failure_apart_from_a_run_that_did_not_happen(self):
        base = self._tmp()

        logs = iter(range(100))

        def record(code, text, reason=None):
            log = base / f"rerun-{next(logs)}.log"   # 每条记录各用一份日志，免得后写的盖掉先写的
            log.write_text(text, encoding="utf-8")
            return {"code": code, "reason": reason, "log": log}

        green = check_all._rerun_result(True, record(0, GREEN["node-test"][1]))
        self.assertEqual((green["trusted"], green["passed"]), (True, True))
        # 测试正常跑完但有失败时进程退出码是 1：这是「仍红」，不是「没跑成」
        red = check_all._rerun_result(True, record(1, TAP))
        self.assertEqual((red["trusted"], red["passed"], red["bad"]), (True, False, 3))
        py_red = check_all._rerun_result(False, record(1, _unittest_red("test_x")))
        self.assertEqual((py_red["trusted"], py_red["passed"], py_red["names"]),
                         (True, False, ["FAIL: test_bad (test_x.SomeCase.test_bad)"]))
        for label, item in (("没启动", None),
                            ("被看门狗终止", record(1, TAP, reason="memory")),
                            ("崩了、没有汇总", record(1, "Segmentation fault")),
                            ("零个用例", record(0, "# tests 0\n# pass 0\n# fail 0\n")),
                            ("退出码非零但输出全绿", record(1, GREEN["node-test"][1]))):
            with self.subTest(label=label):
                again = check_all._rerun_result(True, item)
                self.assertEqual((again["trusted"], again["passed"]), (False, False))
                self.assertTrue(again["note"], "没跑成要给出原因")

    def test_heavy_locks_are_taken_machine_first_and_released_if_the_second_fails(self):
        made = []

        class _Lock:
            fail_at = None

            def __init__(self, path, timeout_s, owner_meta, on_wait):
                self.path, self.timeout_s, self.owner, self.released = Path(path).name, timeout_s, owner_meta, 0
                made.append(self)

            def acquire(self):
                if _Lock.fail_at == len(made) - 1:
                    raise check_all._runtime.LockTimeoutError("busy")

            def release(self):
                self.released += 1

        with mock.patch.object(check_all._runtime, "HeavyRunLock", _Lock), \
             mock.patch.object(check_all._runtime, "machine_lock_path", return_value=Path("/tmp/machine.lock")), \
             mock.patch.object(check_all._runtime, "default_lock_path", return_value=Path("/tmp/common.lock")), \
             mock.patch.object(check_all, "_monotonic", side_effect=[0.0, 2.5, 0.0, 2.5, 0.0]):
            machine, legacy = check_all._acquire_heavy_lock("full", 10)
            self.assertEqual([(lock.path, lock.timeout_s) for lock in made],
                             [("machine.lock", 10), ("common.lock", 7.5)], "先机器级、后 common-dir；第二把只用剩余的等锁预算")
            self.assertEqual([lock.owner["mode"] for lock in made], ["full", "full"])
            self.assertEqual((machine.released, legacy.released), (0, 0), "取到之后由调用方释放")
            made.clear()
            _Lock.fail_at = 1
            with self.assertRaises(check_all._runtime.LockTimeoutError):
                check_all._acquire_heavy_lock("full", 10)
            self.assertEqual([lock.released for lock in made], [1, 0], "第二把拿不到时当场放掉第一把")
            made.clear()
            _Lock.fail_at = 0
            with self.assertRaises(check_all._runtime.LockTimeoutError):
                check_all._acquire_heavy_lock("full", 10)
            self.assertEqual([lock.path for lock in made], ["machine.lock"], "第一把就失败时不再去碰第二把")


class CheckAllJudgeTests(unittest.TestCase):
    """严格判定：退出码 0 不足以判绿（没有可信的测试汇总就不能声称通过）。"""

    def test_green_requires_summary_and_at_least_one_test(self):
        self.assertTrue(check_all.judge_suite(True, 0, GREEN["node-test"][1], None)["ok"])
        self.assertTrue(check_all.judge_suite(False, 0, GREEN["python-test"][1], None)["ok"])
        self.assertEqual(check_all.judge_suite(True, 0, "# tests 0\n# pass 0\n# fail 0\n", None)["why"], "zero-tests")
        self.assertEqual(check_all.judge_suite(False, 0, "Ran 0 tests in 0.000s\n\nOK\n", None)["why"], "zero-tests")
        self.assertEqual(check_all.judge_suite(True, 0, "some crash text\n", None)["why"], "missing-summary")
        self.assertEqual(check_all.judge_suite(False, 0, "OK\n", None)["why"], "missing-summary")

    def test_watchdog_reason_wins_over_a_zero_exit_code(self):
        judged = check_all.judge_suite(False, 0, GREEN["python-test"][1], "超过时限")
        self.assertEqual((judged["ok"], judged["why"]), (False, "terminated:超过时限"))
        judged = check_all.judge_suite(True, 0, GREEN["node-test"][1], "pid 1 常驻内存 9 MB 超过上限 1 MB")
        self.assertFalse(judged["ok"])

    def test_cancelled_tests_and_nonzero_exit_are_failures(self):
        text = "# tests 2\n# pass 1\n# fail 0\n# cancelled 1\n"
        self.assertEqual(check_all.judge_suite(True, 1, text, None)["why"], "nonzero-exit")
        self.assertEqual(check_all.judge_suite(True, 0, text, None)["why"], "cancelled-tests:1")
        self.assertEqual(check_all.judge_suite(True, 1, "boom\n", None)["why"], "nonzero-exit")
        self.assertEqual(check_all.judge_suite(True, 0, TAP, None)["why"], "failed-tests:3")

    def test_suite_seconds_spans_from_first_start_to_last_end(self):
        # 多批受控执行：耗时是首启到末终的墙钟跨度，不是最长一批的耗时（串行批次会把它低报成单批时长）
        parts = [{"began": 0.0, "seconds": 5.0}, {"began": 5.0, "seconds": 7.0}, {"began": 2.0, "seconds": 1.0}]
        self.assertAlmostEqual(check_all._suite_seconds(parts), 12.0)
        self.assertAlmostEqual(check_all._suite_seconds([{"began": 3.0, "seconds": 4.0}]), 4.0)
        self.assertEqual(check_all._suite_seconds([]), 0.0)

    def test_suite_complete_requires_every_planned_batch(self):
        # 没执行的批次不能算「跑完」：1/2 批或 0/2 批都不完整；空计划也不构成完整
        record = {"code": 0}
        self.assertTrue(check_all.suite_complete(["a"], [record]))
        self.assertFalse(check_all.suite_complete(["a", "b"], [record]), "只跑到 1/2 批不是完整")
        self.assertFalse(check_all.suite_complete(["a", "b"], []), "0/2 批更不是完整")
        self.assertFalse(check_all.suite_complete([], [record]), "空计划不构成完整")
        self.assertFalse(check_all.suite_complete(["a"], []))

    def test_top_level_durations_ignore_nested_subtests(self):
        text = ("# Subtest: slow parent\nok 3 - slow parent\n  ---\n  duration_ms: 5000.5\n  type: 'test'\n  ...\n"
                "    ok 1 - fast child\n      ---\n      duration_ms: 12\n      ...\n"
                "ok 4 - quick\n  ---\n  duration_ms: 30\n  ...\n")
        self.assertEqual(check_all.parse_tap_top_durations(text), [(5000.5, "slow parent", False), (30.0, "quick", False)])


_TERMINATE_SIGNALS = tuple(getattr(signal, name) for name in ("SIGTERM", "SIGHUP") if hasattr(signal, name))


class _HandlerLeakGuard:
    """直调 check_all.main() 的用例类共用。main() 第一行就给本进程装 SIGTERM / SIGHUP 处理器：测试跑在 unittest
    进程里，哪一处漏打 _install_terminate_handlers 的空桩，处理器就泄漏给同一进程里后面的全部用例
    （discover 把所有模块跑在同一个进程里，运行器收到 SIGTERM 会从「被信号终止」变成一段 traceback）。"""

    def setUp(self):
        before = [signal.getsignal(sig) for sig in _TERMINATE_SIGNALS]
        super().setUp()
        self.addCleanup(self._restoreHandlers, before)

    def _restoreHandlers(self, before):
        leaked = []
        for sig, handler in zip(_TERMINATE_SIGNALS, before):
            if signal.getsignal(sig) is not handler:
                leaked.append(sig)
                signal.signal(sig, handler)
        self.assertEqual(leaked, [], "本用例给测试进程装上了 SIGTERM / SIGHUP 处理器：直调 check_all.main() 要打 _install_terminate_handlers 的空桩")

    def _patch(self, target, **kwargs):
        patcher = mock.patch.object(check_all, target, **kwargs)
        value = patcher.start()
        self.addCleanup(patcher.stop)
        return value


class _MainFixture:
    """main() 用例的外部接缝夹具（进程、锁、指纹、结果库全部打桩）。做成混入类而不是 TestCase：别的测试模块
    （test_check_dev_gate）经 MRO 复用它，不必继承 CheckAllMainTests——继承了会让那边的用例被收集两遍。"""
    def setUp(self):
        # 两个目录都要在打桩之前建好：TemporaryDirectory() 内部也走 tempfile.mkdtemp，打桩之后再建的
        # 临时目录全都会变成同一个（工作目录），--quick 收尾清理时连测试自己的文件一起删掉
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(_cleanup_tempdir, self._tmp)
        self._scratch = tempfile.TemporaryDirectory()
        self.addCleanup(_cleanup_tempdir, self._scratch)
        patcher = mock.patch.object(check_all, "_mkdtemp_bounded", return_value=self._tmp.name)
        self.mkdtemp_mock = patcher.start()
        self.addCleanup(patcher.stop)
        super().setUp()
        # 真机几何套件按 9229 探针摘除：测试不依赖本机是否有 ZCode 在听，统一钉成「没在听」
        self.live = mock.patch.object(check_all, "live_window_listening", return_value=False)
        self.live.start()
        self.addCleanup(self.live.stop)
        # 完整/选测检查的外部接缝全部打桩：两把跨 worktree 互斥锁、运行前后快照、Node 并发旗标探测
        self.locks = [_FakeLock(), _FakeLock()]   # 机器级锁、common-dir 锁各一把
        self.lock_mock = self._patch("_acquire_heavy_lock", return_value=list(self.locks))
        self.snapshot_mock = self._patch("_snapshot", return_value={"ok": True, "digest": "d" * 64, "head_sha": "c" * 40})
        # 锁前命中复用时核对「那次通过之后纯文档改没改」走全量指纹：钉成固定值，个别用例按需改它的返回
        self.full_mock = self._patch("_full_fingerprint",
                                     return_value={"ok": True, "digest": "f" * 64, "head_sha": "c" * 40})
        self._patch("_probe_node", return_value=(True, "v0.0.0"))
        self._patch("_install_terminate_handlers")   # 单测跑在测试进程里：不真给它装信号处理器
        self.live = self._patch("live_window_listening", return_value=False)   # 开发机上常有正在运行的 ZCode：用例不依赖真机
        # 2026-12 起新增的接缝：junit 探测不起真 Node（失败定位另有专门用例）；Python 分片数缺省随机器核数变，
        # 这里固定 1 片让既有断言保持单进程口径（分片另有专门用例）；结果库指向用例自己的临时目录，不碰真实机器的
        self._patch("_probe_junit", return_value=False)
        # Node 语料同样钉住（2026-12-31）：真实仓库的 *.test.cjs 越过命令行软上限 NODE_CMDLINE_SOFT_LIMIT 之后
        # （500 → 629 个文件），test_commands 会从「单个 node --test 运行器」降级成逐文件受控模式（629 个步骤），
        # 而这里的断言全按单运行器口径写（恰一个 node-test 步骤、--list 里恰一行 --test-reporter=tap、看门狗
        # 采样上限）；单运行器口径不应随仓库规模漂移。固定成两份真实存在的文件；选测仍可显式传文件。
        self._patch("node_test_files", return_value=[str(ROOT / "tests" / name) for name in (
            "overlay-git-geometry.test.cjs", "overlay-quota-geometry.test.cjs",   # 两个真机几何套件：摘除用例要在清单里找得到它们
            "overlay-resmon-scope.test.cjs", "overlay-lifecycle.test.cjs")])
        for target, kwargs in ((check_all._runtime, {"compute_python_jobs": {
                                    "jobs": 1, "recommended": 1, "clamped": False, "reason": "single shard for tests"}}),):
            for name, value in kwargs.items():
                patcher = mock.patch.object(target, name, return_value=value)
                patcher.start()
                self.addCleanup(patcher.stop)
        self.results_dir = Path(self._scratch.name) / "results"
        patcher = mock.patch.object(check_all._runtime, "results_dir_path", return_value=self.results_dir)
        patcher.start()
        self.addCleanup(patcher.stop)
        # anchor 与账本也是共享接缝：不桩的话，跑到 finish() 且 verdict 是 FULL_PASS/GATE_PASS/FAILED 的用例
        # 会往真实机器账本写合成行（2026-12-08 P0 取证实测：共享账本里 2035 条 c*40 头的合成行即源于此漏桩）
        self.anchor_path = Path(self._scratch.name) / "anchor.json"
        self.ledger_path = Path(self._scratch.name) / "ledger.jsonl"
        patcher = mock.patch.object(check_all._runtime, "anchor_path", return_value=self.anchor_path)
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = mock.patch.object(check_all._runtime, "ledger_path", return_value=self.ledger_path)
        patcher.start()
        self.addCleanup(patcher.stop)
        # 环境摘要也要钉住：否则 anchor 有效性会随用例进程的 Node 探测结果漂移
        patcher = mock.patch.object(check_all, "_environment_digest", return_value="e" * 64)
        patcher.start()
        self.addCleanup(patcher.stop)


class CheckAllMainTests(_MainFixture, _HandlerLeakGuard, unittest.TestCase):
    maxDiff = None

    def _run(self, argv, quick_outputs=(), test_outputs=None, raw=None, table=False, procs=None):
        """quick_outputs：预检各命令的 (退出码, 输出)，按启动顺序取；缺省全过。
        table：喂给看门狗的进程表；False 表示不碰 ps_table（既有用例的进程替身 pid 取不到，等于没看门狗）。
        返回 (退出码, 输出, 被启动的命令, 被启动的测试套件, 子进程环境)。"""
        out = io.StringIO()
        popen, started, calls, envs = _fake_popen(test_outputs or {}, raw, procs, quick_outputs)
        self._patch("_sleep", side_effect=_sleep_guard())
        self._patch("ps_table", return_value=None if table is False else table)   # None 等价于取不到进程表，也省掉每轮真实起 ps
        with contextlib.redirect_stdout(out):
            code = check_all.main(list(argv), popen=popen)
        return code, out.getvalue(), calls, started, envs

    def _userscript_steps(self, calls):
        """预检里与油猴脚本有关的 (构建, [语法检查…], 核对) 三组命令，按各自脚本名辨认。"""
        script = "scripts/build_mobile_userscript.py"
        build = [call for call in calls if script in call and "--check" not in call]
        check = [call for call in calls if script in call and "--check" in call]
        syntax = [call for call in calls if call[1:2] == ["--check"] and any(
            call[-1].endswith(name) for name in check_all.USERSCRIPTS)]
        return build, syntax, check

    # ---- --list / --plan / 参数校验 ----

    def test_list_prints_commands_and_starts_nothing(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("--list 不应起任何子进程")
        out = io.StringIO()
        self._patch("_mkdtemp_bounded", side_effect=AssertionError("--list 不建临时目录"))
        self._patch("_probe_node", side_effect=AssertionError("--list 不探测 Node"))
        self._patch("_plan", side_effect=AssertionError("--list 不读 Git 计划"))
        self.live = self._patch("live_window_listening", return_value=False)   # 开发机上常有正在运行的 ZCode：用例不依赖真机
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main(["--list"], popen=forbidden), 0)
        lines = out.getvalue().splitlines()
        self.assertEqual(sum(1 for line in lines if line.startswith("node --check ")),
                         len(check_all.SYNTAX_TARGETS) + len(check_all.USERSCRIPTS))
        # 主干 4 条（sync_plugin 内含六个构建校验、WB 插件副本一致性、UI 一致性棘轮、UI Lab 同源校验）+ 油猴只读核对
        self.assertEqual(sum(1 for line in lines if "--check" in line and "node" not in line), 5)
        self.assertEqual(sum(1 for line in lines if "--test-reporter=tap" in line), 1)
        self.assertEqual(sum(1 for line in lines if "unittest discover" in line), 1)
        # 油猴脚本三步只列命令：目录用占位串，不为列命令建临时目录，也不指向仓库根的产物
        userscript = [line for line in lines if "build_mobile_userscript.py" in line]
        self.assertEqual(len(userscript), 2)
        self.assertTrue(all("<临时目录>" in line for line in userscript), userscript)
        self.assertTrue(any(line.startswith("node --check <临时目录>") for line in lines), lines)
        self.assertNotIn(str(self._tmp.name), out.getvalue(), "--list 不建临时目录")

    def test_live_suites_are_dropped_while_the_debug_port_is_listening(self):
        # 真机几何套件发现 9229 在听就会接管正在运行的 ZCode 窗口：缺省摘掉、点名说明；--allow-live 才照跑
        self.live.return_value = True
        green = {"node-test": (0, TAP.replace("not ok", "ok").replace("# fail 4", "# fail 0")),
                 "python-test": (0, "Ran 3 tests in 0.001s\n\nOK (skipped=1)\n")}
        code, out, calls, started, _ = self._run([], test_outputs=green)
        self.assertEqual(code, 0, out)
        self.assertIn("已从本次检查摘掉 2 个真机几何套件", out)
        self.assertIn("--allow-live", out)
        node_cmd = next(cmd for cmd in calls if "--test" in cmd)
        self.assertEqual(set(check_all.LIVE_SUITES) & set(node_cmd), set(), node_cmd[-6:])
        # 夹具钉的是 4 份文件（见 _MainFixture）：摘掉两个真机套件后，剩下两份照跑
        self.assertEqual({arg for arg in node_cmd if arg.endswith(".test.cjs")},
                         {"tests/overlay-resmon-scope.test.cjs", "tests/overlay-lifecycle.test.cjs"}, "摘掉两个套件后其余测试照跑")
        code, out, calls, started, _ = self._run(["--allow-live"], test_outputs=green)
        self.assertEqual(code, 0, out)
        node_cmd = next(cmd for cmd in calls if "--test" in cmd)
        self.assertTrue(set(check_all.LIVE_SUITES) <= set(node_cmd), node_cmd[-6:])
        self.assertNotIn("已从本次检查摘掉", out)

    def test_live_suites_stay_in_when_nothing_listens_or_nothing_is_selected(self):
        self.assertFalse(check_all.live_window_listening(("127.0.0.1", 1)))   # 保留端口 1：本机不该有服务在听
        self.assertEqual(check_all.without_live_suites(None, False), (None, ()))
        files = check_all.relative_test_paths(check_all.node_test_files())
        self.assertTrue(set(check_all.LIVE_SUITES) <= set(files), "两个真机套件应当在发现集合里")
        with mock.patch.object(check_all, "live_window_listening", return_value=True):
            kept, dropped = check_all.without_live_suites(files, False)
            self.assertEqual(dropped, check_all.LIVE_SUITES)
            self.assertEqual(kept, [name for name in files if name not in check_all.LIVE_SUITES])
            self.assertEqual(check_all.without_live_suites(files, True), (files, ()))
            self.assertEqual(check_all.without_live_suites(["tests/a.test.cjs"], False), (["tests/a.test.cjs"], ()))

    def test_quick_list_only_lists_precheck_commands(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main(["--quick", "--list"], popen=None), 0)
        lines = out.getvalue().splitlines()
        self.assertFalse(any("--test-reporter" in line or "unittest" in line for line in lines))
        self.assertEqual(len(lines), len(check_all.SYNTAX_TARGETS) + len(check_all.consistency_commands()) + 4)

    def test_plan_is_read_only_and_starts_nothing(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("--plan 不应起任何子进程")
        out = io.StringIO()
        self._patch("tempfile", **{"mkdtemp.side_effect": AssertionError("--plan 不建临时目录")})
        self.lock_mock.side_effect = AssertionError("--plan 不拿锁")
        plan = self._patch("_plan", return_value=_canned_plan())
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main(["--plan", "--base", "fork/main"], popen=forbidden), 0)
        plan.assert_called_once_with("fork/main")
        self.assertIn("[计划] CHANGED · BASE=bbbbbbbb (refs/remotes/fork/main)", out.getvalue())
        self.assertIn("Node 1/3 · Python 1/2", out.getvalue())

    def _pinned_plan_impact(self):
        """把 plan_impact 换成替身：base_ref 是绿基线 sha 时计划里的基线字段跟着换，输出可断言。"""
        def fake_plan(root, base_ref=None):
            plan = _canned_plan()
            if base_ref:
                plan["base_ref"] = plan["base_sha"] = plan["merge_base"] = base_ref
            return plan
        patcher = mock.patch.object(check_all._impact, "plan_impact", side_effect=fake_plan)
        pinned = patcher.start()
        self.addCleanup(patcher.stop)
        return pinned

    def test_plan_without_base_uses_the_last_green_commit_and_says_so(self):
        # --plan/--changed 没给 --base 时以最近一次仍适用的绿全量提交为基线，输出有一行 [基线] 说明来源
        self._patch("_green_records", return_value=[{"head_sha": "a" * 40, "dirty_paths": ["src/pet/00-pet.cjs"]}])
        ancestor = mock.patch.object(check_all._impact, "_git_run", return_value=(0, b"", b""))
        ancestor.start()
        self.addCleanup(ancestor.stop)
        pinned = self._pinned_plan_impact()
        out = io.StringIO()
        self.lock_mock.side_effect = AssertionError("--plan 不拿锁")

        def forbidden(*_args, **_kwargs):
            raise AssertionError("--plan 不起任何子进程")
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main(["--plan"], popen=forbidden), 0)
        pinned.assert_called_once_with(check_all.ROOT, base_ref="a" * 40)
        self.assertIn("[计划] CHANGED · BASE=aaaaaaaa (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)", out.getvalue())
        self.assertIn("[基线] 取自最近一次仍适用的 FULL_PASS 的提交 aaaaaaaa", out.getvalue())

    def test_plan_with_explicit_base_ignores_green_records(self):
        self._patch("_green_records", side_effect=AssertionError("显式 --base 不应查绿记录"))
        pinned = self._pinned_plan_impact()
        out = io.StringIO()
        self.lock_mock.side_effect = AssertionError("--plan 不拿锁")
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main(["--plan", "--base", "fork/main"], popen=lambda *a, **k: (_ for _ in ()).throw(
                AssertionError("--plan 不起任何子进程"))), 0)
        pinned.assert_called_once_with(check_all.ROOT, base_ref="fork/main")
        self.assertNotIn("[基线]", out.getvalue())

    def test_stored_full_pass_reports_carry_the_uncommitted_paths(self):
        # 入库时记下当时工作树的未提交改动路径：--changed 缺省基线靠它判断那次全量是否覆盖现在这棵树
        self._patch("_uncommitted_paths", return_value=["src/pet/00-pet.cjs"])
        code, out, calls, started, _ = self._run([], test_outputs=dict(GREEN))
        self.assertEqual(code, 0, out)
        records = [json.loads(path.read_text(encoding="utf-8")) for path in self.results_dir.glob("*.json")]
        self.assertEqual(len(records), 1, "全量通过应入库一条")
        self.assertEqual(records[0]["report"]["dirty_paths"], ["src/pet/00-pet.cjs"])

    def test_full_pass_writes_a_v2_anchor_and_an_identity_bound_ledger_row(self):
        # AQE 2.0：真实全量通过要落 v2 anchor（环境摘要+发现集绑定）与 v2 账本行（候选身份绑定、锁下编序）。
        # 夹具把 anchor/ledger 路径与环境摘要都钉在本用例的临时目录里，绝不碰真实共享文件
        self._patch("_uncommitted_paths", return_value=[])
        target = Path(self._scratch.name) / "anchor-run.json"
        code, out, calls, started, _ = self._run(["--full", "--fresh", "--report-json", str(target)],
                                                 test_outputs=dict(GREEN))
        self.assertEqual(code, 0, out)
        anchor = json.loads(self.anchor_path.read_text(encoding="utf-8"))
        self.assertEqual(anchor["schema"], check_all.ANCHOR_SCHEMA)
        self.assertEqual(anchor["head_sha"], "c" * 40, "head 来自夹具指纹")
        self.assertEqual(anchor["kind"], "full")
        self.assertEqual(anchor["environment"]["digest"], "e" * 64, "环境摘要来自（钉住的）环境摘要函数")
        self.assertGreater(anchor["discovery"]["node"], 0, "发现集必须非零才配作 anchor")
        self.assertGreater(anchor["discovery"]["python"], 0)
        self.assertTrue(anchor["dirty_paths"] is not None and isinstance(anchor["dirty_paths"], list))
        rows = [json.loads(line) for line in self.ledger_path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual(len(rows), 1, out)
        row = rows[0]
        self.assertEqual(row["v"], check_all.LEDGER_ROW_VERSION)
        self.assertEqual((row["verdict"], row["head_sha"]), ("FULL_PASS", "c" * 40))
        self.assertEqual(row["env_hash"], "e" * 64)
        self.assertGreaterEqual(row["seq"], 1, "seq 由受锁追加器分配")
        self.assertIn("base_sha", row, "候选身份绑定：基线提交入账")

    def test_failed_full_run_writes_ledger_but_never_an_anchor(self):
        # 失败的真实全量也入账本（统计要全貌），但 anchor 只从通过里出——红树绝不能成为计划基线
        red = {"node-test": (1, "# tests 2\n# pass 1\n# fail 1\n# skipped 0\n# cancelled 0\n"),
               "python-test": (0, "Ran 1 test in 0.001s\n\nOK\n")}
        code, out, _, _, _ = self._run(["--full", "--fresh"], test_outputs=red)
        self.assertEqual(code, 1, out)
        self.assertFalse(self.anchor_path.exists(), "失败的全量不写 anchor")
        rows = [json.loads(line) for line in self.ledger_path.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([r["verdict"] for r in rows], ["FAILED"], "失败终局如实入账本")

    def test_conflicting_or_invalid_arguments_are_usage_errors(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("参数非法时不应启动任何子进程")
        self._patch("_install_terminate_handlers")   # 用法错误也是直调 main()：同样不给测试进程装信号处理器
        cases = [(["--changed", "--list"], "不能与 --list 同用"),
                 (["--plan", "--list"], "不能与 --list 同用"),
                 (["--quick", "--full"], "不能同时使用"),
                 (["--quick", "--changed"], "不能同时使用"),
                 (["--plan", "--changed"], "不能同时使用"),
                 (["--base", "fork/main"], "--base 只配合"),
                 (["--jobs", "0"], "必须是正整数"),
                 (["--jobs", "abc"], "必须是正整数"),
                 (["--run-timeout", "-5"], "非负的有限秒数"),
                 (["--run-timeout", "nan"], "非负的有限秒数"),
                 (["--run-timeout", "inf"], "非负的有限秒数"),
                 (["--test-file-timeout", "nan"], "非负的有限秒数"),
                 (["--node-batch-timeout", "nan"], "非负的有限秒数"),
                 (["--lock-timeout", "nan"], "非负的有限秒数")]
        for argv, message in cases:
            with self.subTest(argv=argv), contextlib.redirect_stderr(io.StringIO()) as err:
                try:
                    code = check_all.main(argv, popen=forbidden)
                except SystemExit as exc:
                    code = exc.code   # argparse 的类型错误直接 SystemExit(2)；互斥 / 搭配错误由 _validate_args 返回 2
                self.assertEqual(code, 2)
                self.assertIn(message, err.getvalue())

    def test_report_json_refuses_to_overwrite_a_tracked_file(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("报告路径非法时不应启动任何子进程")
        with contextlib.redirect_stderr(io.StringIO()) as err:
            code = check_all.main(["--quick", "--report-json", str(ROOT / "README.md")], popen=forbidden)
        self.assertEqual(code, 2)
        self.assertIn("拒绝覆盖仓库已跟踪的文件", err.getvalue())
        self.assertTrue((ROOT / "README.md").is_file())
        # 大小写不敏感文件系统（macOS APFS、Windows NTFS）上 readme.md 会真的盖掉 README.md：按 casefold 拒绝
        with contextlib.redirect_stderr(io.StringIO()) as err:
            code = check_all.main(["--quick", "--report-json", str(ROOT / "readme.md")], popen=forbidden)
        self.assertEqual(code, 2)
        self.assertIn("拒绝覆盖仓库已跟踪的文件：README.md", err.getvalue())
        self.assertTrue((ROOT / "README.md").is_file())
        # 目标是目录：不是报告能落的地方
        with contextlib.redirect_stderr(io.StringIO()) as err:
            code = check_all.main(["--quick", "--report-json", str(ROOT / "tests")], popen=forbidden)
        self.assertEqual((code, "它是目录" in err.getvalue()), (2, True))
        # git 异常拿不到跟踪集：宁可拒写也不能放行（fail-closed），并且不启动任何子进程
        with mock.patch.object(check_all._impact, "_git_run", return_value=(128, b"", b"boom")), \
                contextlib.redirect_stderr(io.StringIO()) as err:
            code = check_all.main(["--quick", "--report-json", str(ROOT / "untracked-report.json")], popen=forbidden)
        self.assertEqual((code, "拿不到仓库跟踪文件清单" in err.getvalue()), (2, True))

    # ---- 预检 ----

    def test_quick_failure_stops_and_exits_non_zero(self):
        code, out, calls, started, _ = self._run(["--quick"], quick_outputs=[(1, _syntax_batch_output({"inject-main.cjs": "SyntaxError: boom\n"}))])
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --check inject-main.cjs", out)
        self.assertIn("SyntaxError: boom", out)
        self.assertEqual(len(calls), 1, "语法检查失败之后不再跑后面的预检")

    def test_root_syntax_checks_share_one_node_process(self):
        # 29 个目标文件（SYNTAX_TARGETS：27 个根产物＋插件目录 2 个；theme-engine.js 退出主包后由根 theme-trust.cjs 顶替）只起一个 node 进程（进程启动是这一阶段的主要开销）；油猴脚本构建产物那两条仍逐个 --check
        code, out, calls, started, _ = self._run(["--quick"])
        self.assertEqual((code, started), (0, []))
        batch, = [call for call in calls if call[1:2] == ["-e"]]
        self.assertEqual(batch, ["node", "-e", check_all.SYNTAX_BATCH_JS]
                         + [name for name in check_all.SYNTAX_TARGETS if (ROOT / name).is_file()])
        self.assertEqual(sum(1 for call in calls if call[1:2] == ["--check"]), 2, "只剩油猴脚本构建产物的两条语法检查")
        self.assertIn(f"[通过] 语法检查 {len(check_all.syntax_commands('node')) + 2} 项", out)

    def test_syntax_batch_keeps_one_reported_step_per_file_and_names_the_broken_one(self):
        # 报告契约不变：每个文件仍是独立的一步（步骤 id、失败归属），坏的那一个被点名，合并进程自己不占一步
        target = Path(self._scratch.name) / "batch.json"
        code, out, _, _, _ = self._run(["--quick", "--report-json", str(target)],
                                       quick_outputs=[(1, _syntax_batch_output({"inject-main.cjs": "SyntaxError: boom\n"}))])
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --check inject-main.cjs", out)
        self.assertNotIn("[失败] node --check overlay.js", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual([step["id"] for step in report["steps"]], [step[3] for step in check_all.syntax_commands("node")])
        self.assertEqual([step["id"] for step in report["steps"] if step["exit_code"]], ["node-check-inject-main.cjs"])
        self.assertTrue(Path(next(step for step in report["steps"] if step["exit_code"])["log"]).name, "node-check-inject-main.cjs.log")
        self.assertEqual(report["failed_steps"], [{"id": "node-check-inject-main.cjs", "owner": "语法检查"}])

    def test_syntax_batch_without_file_verdicts_blames_the_first_file(self):
        # 合并进程自己没给出逐文件结果（起不来、被杀、异常退出）：记在第一个文件名下，后面的算没轮到
        target = Path(self._scratch.name) / "batch.json"
        code, out, _, _, _ = self._run(["--quick", "--report-json", str(target)], quick_outputs=[(1, "bad syntax\n")])
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --check overlay.js", out)
        self.assertIn("bad syntax", out)
        self.assertEqual([step["id"] for step in json.loads(target.read_text(encoding="utf-8"))["steps"]], ["node-check-overlay.js"])

    @unittest.skipIf(_real_node() is None, "需要 PATH 里的 node（或 ZUSAGE_TEST_NODE 指向宿主自带的 node）")
    def test_syntax_batch_script_agrees_with_node_check_on_real_node(self):
        # 真 node 跑合并脚本：与 node --check 同义——普通文件与带顶层 return 的文件通过，坏文件失败并带出 node --check 的报错
        node, node_env = _real_node(), _node_env()
        with tempfile.TemporaryDirectory() as tmp:
            ok, ret, bad, none = (Path(tmp) / name for name in ("ok.cjs", "return.cjs", "bad.cjs", "none.cjs"))
            ok.write_text("const a = 1;\nmodule.exports = a;\n", encoding="utf-8")
            ret.write_text("if (!process.env.ZUSAGE_UNSET) { return; }\n", encoding="utf-8")
            bad.write_text("function ( {\n", encoding="utf-8")
            shebang, bomshebang = Path(tmp) / "shebang.cjs", Path(tmp) / "bom-shebang.cjs"
            shebang.write_text("#!/usr/bin/env node\nconst a = 1;\n", encoding="utf-8")
            bomshebang.write_bytes(b"\xef\xbb\xbf#!/usr/bin/env node\nconst a = 1;\n")
            node_verdict = {path: subprocess.run([node, "--check", str(path)], capture_output=True, env=node_env).returncode
                            for path in (ok, ret, bad, shebang, bomshebang)}
            self.assertEqual((node_verdict[ok], node_verdict[ret], node_verdict[bad], node_verdict[shebang]), (0, 0, 1, 0))
            # 子进程按 UTF-8 解码：text=True 用区域代码页，中文 Windows 不带 PYTHONUTF8 时合并脚本的输出
            # （坏文件的报错上下文）解不开 GBK，读线程抛 UnicodeDecodeError、stdout 变 None（每日巡检 2026-12-17）
            proc = subprocess.run([node, "-e", check_all.SYNTAX_BATCH_JS, str(ok), str(ret), str(bad), str(none), str(shebang), str(bomshebang)],
                                  capture_output=True, encoding="utf-8", errors="replace", timeout=60, env=node_env)
            self.assertEqual(proc.returncode, 1, proc.stderr)
            mark = check_all._SYNTAX_MARK
            self.assertIn(mark + "\t" + str(ok) + "\tok\t", proc.stdout)
            self.assertIn(mark + "\t" + str(ret) + "\tok\t", proc.stdout)
            self.assertIn(mark + "\t" + str(shebang) + "\tok\t", proc.stdout)
            # 带 BOM 再带 shebang：node --check 判失败（不摘 shebang），合并脚本不能因为自己先摘了 BOM 而判通过
            # （本机 node v26 对它判失败；判定若随版本变化，这条断言仍然要求两边一致）
            self.assertIn(mark + "\t" + str(bomshebang) + "\t" + ("fail" if node_verdict[bomshebang] else "ok") + "\t", proc.stdout)
            self.assertIn(mark + "\t" + str(bad) + "\tfail\t", proc.stdout)
            self.assertIn("SyntaxError", proc.stdout)
            self.assertIn(mark + "\t" + str(none) + "\tfail\t", proc.stdout)

    def test_syntax_batch_without_any_file_verdict_fails_closed_on_the_first_file(self):
        # 合并进程退出码 0 却一个逐文件标记都没输出（脚本没跑到输出）：没有证据不算通过——记在第一个文件名下
        # 判失败，后面的算没轮到，与退出码非零的分支同款
        target = Path(self._scratch.name) / "batch.json"
        code, out, calls, started, _ = self._run(["--quick", "--report-json", str(target)], quick_outputs=[(0, "")])
        self.assertEqual((code, started), (1, []))
        self.assertEqual(len(calls), 1, "这一步失败之后不再跑后面的预检")
        self.assertIn("[失败] node --check overlay.js", out)
        self.assertIn("没有证据不算通过", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual([step["id"] for step in report["steps"]], ["node-check-overlay.js"])
        self.assertEqual(report["failed_steps"], [{"id": "node-check-overlay.js", "owner": "语法检查"}])
        # 记录保持如实：退出码是观测到的 0，失败写在 terminated 里——与被看门狗终止的步骤同一种形状，
        # 读报告的人要看 terminated，不能只看退出码（下面的影子对照行用例钉住这一点）
        self.assertEqual((report["steps"][0]["exit_code"], bool(report["steps"][0]["terminated"])), (0, True))
        row = check_all._fast_gate_shadow_row({"dev": {"required_quick_ids": []}}, report)
        self.assertEqual(row["failed_steps"], ["node-check-overlay.js"], "影子对照行也要把它记成失败的预检步骤")

    def test_syntax_batch_that_stops_halfway_fails_on_the_first_file_without_a_verdict(self):
        # 标记只输出了一部分、退出码 0：有结果的照记，第一个没结果的文件判失败
        lines = _syntax_batch_output().splitlines()
        first, second = check_all.SYNTAX_TARGETS[0], check_all.SYNTAX_TARGETS[1]
        cut = next(i for i, line in enumerate(lines) if line.startswith(check_all._SYNTAX_MARK + "\t" + second + "\t"))
        target = Path(self._scratch.name) / "batch.json"
        code, out, _, _, _ = self._run(["--quick", "--report-json", str(target)], quick_outputs=[(0, "\n".join(lines[:cut]) + "\n")])
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --check " + second, out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual([step["id"] for step in report["steps"]], ["node-check-" + first, "node-check-" + second])
        self.assertEqual([step["id"] for step in report["steps"] if step["terminated"]], ["node-check-" + second])
        self.assertEqual([step["exit_code"] for step in report["steps"]], [0, 0])

    def test_syntax_batch_with_every_verdict_ok_but_a_nonzero_exit_blames_no_file(self):
        # 每个文件都有「通过」的标记、合并进程却以非零退出码结束：说不出是哪个文件，记在最后一个文件名下判失败，
        # 原因写明「以该退出码结束，却没有点名任何文件」——不是「没有给出逐文件结果」（那是另一回事）
        target = Path(self._scratch.name) / "batch.json"
        code, _, calls, started, _ = self._run(["--quick", "--report-json", str(target)], quick_outputs=[(1, _syntax_batch_output())])
        self.assertEqual((code, started), (1, []))
        self.assertEqual(len(calls), 1, "这一步失败之后不再跑后面的预检")
        report = json.loads(target.read_text(encoding="utf-8"))
        ids = ["node-check-" + name.replace("/", "__") for name in check_all.SYNTAX_TARGETS]   # 步骤 id 的写法与 quick_stages 相同
        self.assertEqual([step["id"] for step in report["steps"]], ids)
        self.assertEqual([(step["exit_code"], step["terminated"]) for step in report["steps"][:-1]],
                         [(0, None)] * (len(ids) - 1), "有结果的文件照常记通过")
        self.assertEqual((report["steps"][-1]["exit_code"], report["steps"][-1]["terminated"]),
                         (1, "合并进程以退出码 1 结束，却没有点名任何文件"))
        self.assertEqual(report["failed_steps"], [{"id": ids[-1], "owner": "语法检查"}])

    def test_syntax_batch_error_text_without_trailing_newline_ends_at_the_glued_marker(self):
        # 报错正文末尾没有换行时结束标记会粘在最后一行：拆分器按结束标记截断正文，不把它写进日志，也不吃掉后面的标记
        lines = _syntax_batch_output({"inject-main.cjs": "SyntaxError: boom"}).splitlines()
        at = next(i for i, line in enumerate(lines) if line == check_all._SYNTAX_END)
        lines[at - 1] += lines.pop(at)                  # 把结束行粘到正文最后一行的末尾
        target = Path(self._scratch.name) / "batch.json"
        code, out, _, _, _ = self._run(["--quick", "--report-json", str(target)], quick_outputs=[(1, "\n".join(lines) + "\n")])
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --check inject-main.cjs", out)
        self.assertIn("SyntaxError: boom", out)
        self.assertNotIn(check_all._SYNTAX_END, out)             # 结束标记不进报错正文
        self.assertNotIn(check_all._SYNTAX_MARK, out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual([step["id"] for step in report["steps"] if step["exit_code"]], ["node-check-inject-main.cjs"])

    def test_syntax_batch_falls_back_to_one_process_per_file_for_es_module_targets(self):
        # 合并进程按 CommonJS 包裹编译；node --check 会按 ES 模块解析的目标（.mjs，或 package.json 声明 type: module
        # 的目录下的 .js）不交给它：宽严不同就会漏判。整批退回逐个起进程，与合并之前一样
        self.assertTrue(check_all._syntax_batchable(["overlay.js", "inject-main.cjs"]))
        self.assertFalse(check_all._syntax_batchable(["overlay.js", "extra.mjs"]))
        root = Path(self._scratch.name)
        (root / "pkg").mkdir()
        self.assertTrue(check_all._syntax_batchable(["pkg/overlay.js"]))
        (root / "pkg" / "package.json").write_text('{"type": "module"}', encoding="utf-8")
        with mock.patch.object(check_all, "ROOT", root):
            self.assertFalse(check_all._syntax_batchable(["pkg/overlay.js"]))       # 就近的 package.json 声明了 module
            self.assertTrue(check_all._syntax_batchable(["pkg/overlay.cjs"]))
            self.assertTrue(check_all._syntax_batchable(["overlay.js"]))            # 更外层目录没有声明
            (root / "package.json").write_text('{"type": "commonjs"}', encoding="utf-8")
            self.assertFalse(check_all._syntax_batchable(["pkg/overlay.js"]))       # 就近的那份优先于更外层的
            (root / "pkg" / "package.json").write_text("{not json", encoding="utf-8")
            self.assertFalse(check_all._syntax_batchable(["pkg/overlay.js"]))       # 读不懂：宁可不合并
            (root / "pkg" / "package.json").unlink()
            self.assertTrue(check_all._syntax_batchable(["pkg/overlay.js"]))
        with mock.patch.object(check_all, "_syntax_batchable", return_value=False):
            code, out, calls, started, _ = self._run(["--quick"])
        self.assertEqual((code, started), (0, []))
        self.assertEqual([call for call in calls if call[1:2] == ["-e"]], [], "不合并")
        checks = [call for call in calls if call[1:2] == ["--check"]]
        self.assertEqual(checks[:len(check_all.syntax_commands("node"))],
                         [["node", "--check", name] for name in check_all.SYNTAX_TARGETS if (ROOT / name).is_file()])
        self.assertEqual(len(checks), len(check_all.syntax_commands("node")) + 2, "再加上油猴脚本构建产物的两条")

    def test_syntax_batchable_reads_the_nearest_package_json_like_node_even_above_the_repo_root(self):
        # Node 找 package.json 不限于仓库内：仓库之上的目录声明了 type: module 时，仓库里的 .js 也按 ES 模块解析，
        # 不交给合并进程。读不懂、顶层不是对象、type 不是字符串的 package.json，Node 直接拒绝——同样不合并
        root = Path(self._scratch.name)
        (root / "above" / "repo").mkdir(parents=True)
        with mock.patch.object(check_all, "ROOT", root / "above" / "repo"):
            self.assertTrue(check_all._syntax_batchable(["overlay.js"]))
            (root / "above" / "package.json").write_text('{"type": "module"}', encoding="utf-8")
            self.assertFalse(check_all._syntax_batchable(["overlay.js"]), "仓库之上的声明也算")
            (root / "above" / "repo" / "package.json").write_text('{"type": "commonjs"}', encoding="utf-8")
            self.assertTrue(check_all._syntax_batchable(["overlay.js"]), "就近的那份优先于更外层的")
            for bad in ("null", "[]", '"module"', "123", '{"type": ["module"]}', ""):
                (root / "above" / "repo" / "package.json").write_text(bad, encoding="utf-8")
                self.assertFalse(check_all._syntax_batchable(["overlay.js"]), "Node 会拒绝的 package.json：%r" % bad)
            (root / "above" / "repo" / "package.json").write_text('{"type": "Module"}', encoding="utf-8")
            self.assertTrue(check_all._syntax_batchable(["overlay.js"]), "只有小写的 module 才是 ES 模块")

    def test_shadow_row_counts_steps_that_failed_with_exit_code_zero(self):
        # 预检步骤的失败不只看退出码：被看门狗终止、或「没有证据」的步骤退出码可能是 0，失败写在 terminated 里。
        # 影子对照行挑失败步骤必须与主循环同款（主循环判的是 terminated is not None，空串也算），否则这类失败
        # 不进它的 failed_steps（第三轮、第四轮审查）
        report = {"run_id": "r", "verdict": "FAILED", "failure_stage": "preflight", "suites": [],
                  "steps": [{"id": "node-check-overlay.js", "exit_code": 0, "terminated": "合并进程结束时没有给出逐文件的语法检查结果"},
                            {"id": "build_pet", "exit_code": None, "terminated": "spawn-error"},
                            {"id": "sync_plugin", "exit_code": 0, "terminated": None},
                            {"id": "ui_lab_build", "exit_code": 1, "terminated": None},
                            {"id": "agent_docs", "exit_code": 0, "terminated": ""}]}
        row = check_all._fast_gate_shadow_row({"dev": {"required_quick_ids": []}}, report)
        self.assertEqual(row["failed_steps"], ["agent_docs", "build_pet", "node-check-overlay.js", "ui_lab_build"])

    def test_a_failing_precheck_fails_before_touching_the_lock(self):
        # 预检在拿互斥锁之前跑：注定失败的运行不排队等锁，锁请求一次都不发生
        self.lock_mock.side_effect = AssertionError("预检失败后不应再请求锁")
        code, out, calls, started, _ = self._run([], quick_outputs=[(1, "SyntaxError: boom\n")])
        self.assertEqual(code, 1)
        self.assertIn("[结果] FAILED（预检未通过）", out)
        self.lock_mock.assert_not_called()

    def test_the_lock_is_requested_only_after_the_precheck_has_started(self):
        # 顺序证据：锁被请求的那一刻，全部预检命令都已启动（预检整体在拿锁之前，不是交错进行）
        out = io.StringIO()
        popen, started, calls, envs = _fake_popen(dict(GREEN))
        self._patch("_sleep", side_effect=_sleep_guard())
        self._patch("ps_table", return_value=None)
        at_lock = []
        self.lock_mock.side_effect = lambda *args, **kwargs: (at_lock.append(len(calls)), list(self.locks))[1]
        with contextlib.redirect_stdout(out):
            self.assertEqual(check_all.main([], popen=popen), 0, out.getvalue())
        self.assertTrue(at_lock, "完整检查应请求互斥锁")
        precheck_total = sum(1 for call in calls if "--test" not in call and not _is_python_test(call))
        self.assertEqual(at_lock[0], precheck_total, "锁请求时全部预检命令应当已经启动")

    def test_quick_pass_exits_zero_without_tests(self):
        code, out, calls, started, _ = self._run(["--quick"])
        self.assertEqual(code, 0)
        self.assertIn("fastfetch-manager.cjs", check_all.SYNTAX_TARGETS)
        self.assertIn("pet-library.cjs", check_all.SYNTAX_TARGETS)
        self.assertEqual(len(check_all.SYNTAX_TARGETS), 29)   # 24 + theme-trust.cjs（主题包信任根，替代随包 theme-engine.js；specs/theme-on-demand.md §13.2） + 主题域四个根模块（domain-theme / theme-contract / theme-json / theme-store）
        self.assertIn("theme-trust.cjs", check_all.SYNTAX_TARGETS)
        self.assertNotIn("plugins/zcode-token-usage-statusbar/theme-engine.js", check_all.SYNTAX_TARGETS)
        self.assertIn("domain-theme.cjs", check_all.SYNTAX_TARGETS)
        self.assertIn("plugins/zcode-token-usage-statusbar/market-engine.cjs", check_all.SYNTAX_TARGETS)
        # 2.3-A9 M11：计数断言对「删一增一」漂移失明——六个转换产物 label 必须逐个在场
        verify_probe = load_module("check_all_verify_probe", ROOT / "scripts" / "verify_js_transform.py")
        for label, _builder, _mode, _src in verify_probe.PRODUCT_SPECS:
            self.assertIn(label, check_all.SYNTAX_TARGETS, f"SYNTAX_TARGETS 缺转换产物 {label}")
        self.assertIn("plugins/zcode-token-usage-statusbar/extension-market.cjs", check_all.SYNTAX_TARGETS)
        root_syntax = len(check_all.syntax_commands("node"))
        self.assertIn(f"[通过] 语法检查 {root_syntax + 2} 项，构建与副本一致性 10 项，油猴脚本构建 1 项", out)   # 7 个根产物语法 + 2 油猴脚本；桌面一致性 5 条（sync_plugin + theme_pkg check + 转换验证 + WB 副本 + UI 棘轮 + UI Lab）+ 源码约定棘轮 1 条 + 代理文本契约 1 条 + VERSION 顺延 1 条 + 油猴核对 1 条
        self.assertIn("全部通过", out)
        self.assertIn("[结果] QUICK PASS（只是预检，不是行为回归）", out)
        self.assertEqual(started, [])
        self.assertFalse(Path(self._tmp.name).exists(), "--quick 跑完清掉工作目录")
        self.lock_mock.assert_not_called()

    def test_each_builder_is_verified_exactly_once_through_sync_plugin(self):
        # 去重契约：六个构建校验只在 sync_plugin.py --check 的进程内各跑一次，不再单独起六个 build_*.py --check
        code, _, calls, _, _ = self._run(["--quick"])
        self.assertEqual(code, 0)
        sync, = [call for call in calls if "sync_plugin.py" in call]
        self.assertEqual(sync[2:], ["sync_plugin.py", "--check"])
        self.assertEqual([call for call in calls if any(part.startswith("build_") and "mobile" not in part for part in call)], [])
        self.assertEqual([c[3] for c in check_all.consistency_commands()],
                         ["sync_plugin", "theme_pkg_check", "verify_js_transform", "sync_workbuddy_plugin", "check_ui_consistency", "ui_lab_build", "check_conventions", "agent_docs", "check_overlay_version"])
        pkg, = [call for call in calls if any(part.endswith("theme_pkg.py") for part in call)]
        self.assertEqual(pkg[2:-2], ["scripts/theme_pkg.py", "check", "--root", "."])
        verifier, = [call for call in calls if any(part.endswith("verify_js_transform.py") for part in call)]
        self.assertEqual(pkg[-2:], ["--node", verifier[-1]],
                         "theme_pkg check 与转换验证拿到同一个 Node（WDA-333：不转交时它的「构建可复现」一节恒 SKIP）")

    def test_node_flag_reaches_the_transform_verifier(self):
        # WDA-301（2026-12-17 每日巡检）：独立转换验证的裁判只认转交进来的 Node。PATH 上没有 node 的机器
        # （Windows 开发机靠 --node 指宿主自带的 ZCode.exe）不转交，这一步就以「node 不可用」红掉整条预检，
        # 后面的检查一个都不跑。语法检查、油猴构建与它必须拿到同一个 Node。
        def verifier(steps):
            return [step for step in steps if step[3] == "verify_js_transform"]

        given, = verifier(check_all.consistency_commands("base-sha", "D:/ZCode/ZCode.exe"))
        self.assertEqual(given[2][-2:], ["--node", "D:/ZCode/ZCode.exe"])
        self.assertEqual(given[1], "verify_js_transform.py", "显示名不带机器相关的路径")
        default, = verifier(check_all.consistency_commands())
        self.assertEqual(default[2][-2:], ["--node", "node"], "没给 --node 时维持 PATH 上的 node")
        # WDA-333（2026-12-18 每日巡检）：theme_pkg.py check 同款转交——它的压缩/校验同样要 node
        theme, = [step for step in check_all.consistency_commands("base-sha", "D:/ZCode/ZCode.exe") if step[3] == "theme_pkg_check"]
        self.assertEqual(theme[2][-2:], ["--node", "D:/ZCode/ZCode.exe"])
        self.assertEqual(theme[1], "theme_pkg.py check", "显示名不带机器相关的路径")
        for step in verifier(check_all.all_quick_steps("D:/ZCode/ZCode.exe", "out-dir")) + \
                verifier(sum(check_all.quick_stages("D:/ZCode/ZCode.exe", "out-dir"), [])):
            self.assertEqual(step[2][-2:], ["--node", "D:/ZCode/ZCode.exe"], "预检 DAG 的两条装配路径都要透传")

    def test_builder_failure_markers_from_the_real_sync_plugin_are_recognised(self):
        # 两个文件各自的用例都绿、合起来却不认得对方就会退回一条笼统的失败：钉住 check_all 的正则与
        # sync_plugin 的真实输出（构建校验失败 / 缺构建脚本两种标记）
        sync = load_module("sync_plugin_for_check_all_markers", ROOT / "sync_plugin.py")
        failing = mock.MagicMock()
        failing.main.return_value = 1
        out = io.StringIO()
        with mock.patch.object(sync, "_load_module", return_value=failing), contextlib.redirect_stdout(out):
            self.assertFalse(sync._maybe_build_bundles(ROOT, check_only=True))
        self.assertEqual(check_all._builder_failure_name("sync_plugin", out.getvalue()), "build_overlay.py --check")
        # 残缺树（一个构建器都没有）：助手按旧语义静默跳过、返回成功——「缺构建脚本」的失败点名在 CLI 层，
        # 由 test_plugin_package 的 test_sync_plugin_check_never_skips_a_missing_builder 守护
        with tempfile.TemporaryDirectory() as tmp:
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertTrue(sync._maybe_build_bundles(tmp, check_only=True))
            self.assertEqual(out.getvalue(), "")
        self.assertIsNone(check_all._builder_failure_name("node-check-overlay.js", out.getvalue()), "别的步骤不做这种归因")

    def test_sync_plugin_builder_failure_is_named_after_the_builder(self):
        # sync_plugin.py --check 在进程内跑构建器：失败要归到具体构建器名下，诊断不混成一条
        # （语法检查全部通过之后的 sync_plugin.py --check）
        failing = (1, "model-puller.cjs 与 src/puller/ 模块源码不一致\n构建校验失败: scripts/build_puller.py --check\n")
        code, out, _, started, _ = self._run(["--quick"], quick_outputs=[(0, _syntax_batch_output()), failing])
        self.assertEqual(code, 1)
        self.assertIn("[失败] build_puller.py --check（后面的检查没有跑）", out)
        self.assertIn("model-puller.cjs 与 src/puller/ 模块源码不一致", out)
        self.assertEqual(started, [])

    def test_userscripts_are_built_checked_and_verified_in_a_scratch_directory(self):
        # 油猴产物不入库：check_all 不读仓库根的 .user.js，而是按当前源码构建到临时目录，
        # 对构建结果做语法检查，再跑一次只读 --check；跑完删掉构建目录。
        out = Path(self._tmp.name) / check_all.USERSCRIPT_DIR
        code, _, calls, started, _ = self._run(["--quick"])
        self.assertEqual((code, started), (0, []))
        build, syntax, check = self._userscript_steps(calls)
        self.assertEqual(len(build), 1)
        self.assertEqual(build[0], [check_all.sys.executable, "-B", check_all.USERSCRIPT_SCRIPT, "--out-dir", str(out)])
        self.assertEqual(syntax, [["node", "--check", str(out / name)] for name in check_all.USERSCRIPTS])
        self.assertEqual(check, [[check_all.sys.executable, "-B", check_all.USERSCRIPT_SCRIPT,
                                  "--check", "--out-dir", str(out)]])
        order = [calls.index(step) for step in (build[0], syntax[0], syntax[1], check[0])]
        self.assertEqual(order, sorted(order), "先构建，再语法检查，最后只读核对")
        sync = next(call for call in calls if "sync_plugin.py" in call)
        self.assertLess(calls.index(sync), order[0], "桌面产物一致性检查在油猴脚本之前")
        self.assertFalse(str(out).startswith(str(check_all.ROOT)), "构建目录在仓库之外")
        self.assertFalse((check_all.ROOT / "zusage-mobile.user.js").exists(), "仓库根不留产物")
        self.assertFalse(Path(self._tmp.name).exists(), "--quick 跑完清掉工作目录")

    def test_userscript_build_directory_is_removed_even_when_test_logs_are_kept(self):
        out = Path(self._tmp.name) / check_all.USERSCRIPT_DIR
        out.mkdir()
        (out / "zusage-mobile.user.js").write_bytes(b"// built\n")
        code, _, _, started, _ = self._run([], test_outputs=GREEN)
        self.assertEqual((code, started), (0, ["node-test", "python-test"]))
        self.assertFalse(out.exists(), "构建产物用完即删")
        self.assertTrue((Path(self._tmp.name) / "node-test.log").is_file(), "测试日志保留在同一工作目录")
        self.assertTrue((Path(self._tmp.name) / "python-test.log").is_file())

    def test_userscript_build_failure_stops_before_syntax_check_and_cleans_up(self):
        # 根产物语法 + 桌面一致性（sync_plugin / UI 棘轮 / UI Lab / 源码约定）通过后，下一条油猴脚本构建失败
        prefix = 1 + len(check_all.consistency_commands())   # 根产物的语法检查合并成一个进程
        code, out, calls, started, _ = self._run(["--quick"], quick_outputs=[(0, _syntax_batch_output())] + [(0, "")] * (prefix - 1)
                                                                + [(1, "mobile 分片命名须匹配\n")])
        self.assertEqual(code, 1)
        self.assertEqual(len(calls), prefix + 1)
        self.assertIn("[失败] build_mobile_userscript.py --out-dir", out)
        self.assertIn("mobile 分片命名须匹配", out)
        self.assertEqual(started, [])
        self.assertFalse(Path(self._tmp.name).exists())

    def test_missing_node_is_a_named_failure_with_a_hint(self):
        # Windows 开发机 PATH 里没有 node：默认 --node 起不来，要给指路而不是一段 WinError 2 的 traceback
        def missing(cmd, cwd, stdout, stderr, env, creationflags):
            raise FileNotFoundError(2, "系统找不到指定的文件。", "node")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = check_all.main(["--quick"], popen=missing)
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --check overlay.js", out.getvalue())
        self.assertIn("--node", out.getvalue())
        self.assertNotIn("Traceback", out.getvalue())

    def test_children_get_electron_run_as_node(self):
        # --node 指向宿主的 ZCode.exe 时，子进程缺 ELECTRON_RUN_AS_NODE=1 会以客户端身份启动
        with mock.patch.dict(check_all.os.environ, {"ELECTRON_RUN_AS_NODE": ""}):
            code, _, _, started, envs = self._run([], test_outputs=GREEN)
            self.assertEqual(check_all.os.environ["ELECTRON_RUN_AS_NODE"], "", "不改 os.environ，只改子进程的环境")
        self.assertEqual((code, started), (0, ["node-test", "python-test"]))
        self.assertGreaterEqual(len(envs), 2)
        self.assertEqual({env["ELECTRON_RUN_AS_NODE"] for env in envs}, {"1"}, "预检与两套测试的每个子进程都带")

    # ---- 结果汇总与严格判定 ----

    def test_gbk_child_output_is_decoded_for_the_summary(self):
        # 默认代码页下的 Python 测试进程按 GBK 写日志：没解析到用例时打印的末尾输出必须是原文。
        # 区域编码钉成 cp936：本用例在任何区域（宿主注入 PYTHONUTF8 的工具 shell、UTF-8 区域的 macOS / Linux）
        # 都有区分力，不依赖跑它的机器恰是中文 Windows
        gbk = "导入失败：模块不存在\n".encode("gbk")
        with mock.patch.object(check_all.locale, "getpreferredencoding", lambda do_setlocale=False: "cp936"):
            code, out, _, _, _ = self._run([], test_outputs={"node-test": (0, GREEN["node-test"][1]),
                                                                 "python-test": (1, "")}, raw={"python-test": gbk})
        self.assertEqual(code, 1)
        self.assertIn("导入失败：模块不存在", out)
        self.assertNotIn("\ufffd", out, "不能读成替换字符")

    def test_cli_survives_a_non_utf8_pipe(self):
        # Windows 非 CJK 代码页的管道上，汇总里的中文（子进程起不来的指引）会让脚本以 traceback 收场：
        # 接管道时编不了的字符转义，失败退出码照旧
        env = {key: os.environ[key] for key in ("PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP") if key in os.environ}
        env.update(PYTHONIOENCODING="cp1252", PYTHONDONTWRITEBYTECODE="1")
        proc = subprocess.run([sys.executable, "-B", str(ROOT / "scripts" / "check_all.py"), "--quick",
                               "--node", str(ROOT / "no-such-node")], cwd=str(ROOT), env=env, stdin=subprocess.DEVNULL,
                              capture_output=True, timeout=60, creationflags=NO_WINDOW)
        self.assertEqual(proc.returncode, 1, proc.stderr.decode("utf-8", "replace"))
        self.assertNotIn("Traceback", proc.stderr.decode("utf-8", "replace"))
        self.assertIn("node --check overlay.js", proc.stdout.decode("utf-8", "replace"))
        self.assertIn("--node", proc.stdout.decode("utf-8", "replace"), "给出指引")

    def test_green_suites_exit_zero_and_report_counts(self):
        outputs = {"node-test": (0, TAP.replace("not ok", "ok").replace("# fail 4", "# fail 0")),
                   "python-test": (0, "Ran 3 tests in 0.001s\n\nOK (skipped=1)\n")}
        code, out, _, started, _ = self._run([], test_outputs=outputs)
        self.assertEqual(code, 0)
        self.assertEqual(started, ["node-test", "python-test"])
        self.assertIn("[通过] node --test：共 8，失败 0，跳过 1，退出码 0", out)
        self.assertIn("[通过] python -m unittest：共 3，失败 0，跳过 1，退出码 0", out)
        self.assertIn("全部通过", out)
        self.assertIn("[结果] FULL PASS", out)
        self.lock_mock.assert_called_once_with("full", check_all.DEFAULT_LOCK_TIMEOUT_S)
        self.assertEqual([lock.released for lock in self.locks], [1, 1], "拿到的两把锁都要各释放一次")

    def test_zero_tests_with_a_zero_exit_code_is_not_a_pass(self):
        # 测试进程正常退出却一个用例都没跑（收集失败、夹具出错后静默跳过）：不能判绿
        code, out, _, _, _ = self._run([], test_outputs={"node-test": (0, "# tests 0\n# pass 0\n# fail 0\n"),
                                                         "python-test": (0, "Ran 0 tests in 0.001s\n\nOK\n")})
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --test：共 0，失败 0，跳过 0，退出码 0", out)
        self.assertIn("没有可信的测试汇总（zero-tests）", out)
        self.assertIn("[结果] FAILED", out)
        self.assertNotIn("FULL PASS", out)

    def test_failing_tests_exit_non_zero_and_name_the_cases(self):
        outputs = {"node-test": (1, TAP), "python-test": (1, UNITTEST)}
        code, out, _, _, _ = self._run([], test_outputs=outputs)
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --test：共 8，失败 3，跳过 1，退出码 1", out)
        self.assertIn("    - second fails", out)
        self.assertIn("    - /r/tests/d.test.cjs", out)
        self.assertIn("[失败] python -m unittest：共 10，失败 2，跳过 2，退出码 1", out)
        self.assertIn("    - FAIL: test_bad (tests.test_x.C.test_bad)", out)
        self.assertIn("有失败", out)

    def test_non_zero_exit_without_parsed_failures_is_still_a_failure(self):
        outputs = {"node-test": (1, "some crash text\n"), "python-test": (0, "Ran 3 tests in 0.001s\n\nOK\n")}
        code, out, _, _, _ = self._run([], test_outputs=outputs)
        self.assertEqual(code, 1)
        self.assertIn("没有解析到失败用例", out)
        self.assertIn("some crash text", out)

    def test_failure_names_are_capped(self):
        names = "".join(f"    not ok {i} - case {i}\n" for i in range(check_all.MAX_FAILURE_NAMES + 5))
        text = names + "# tests 25\n# fail 25\n"
        code, out, _, _, _ = self._run([], test_outputs={"node-test": (1, text), "python-test": (0, "Ran 0 tests in 0.001s\n\nOK\n")})
        self.assertEqual(code, 1)
        self.assertEqual(out.count("    - case "), check_all.MAX_FAILURE_NAMES)
        self.assertIn(f"…另有 5 个", out)

    def test_run_timeout_terminates_every_suite_and_fails(self):
        # 普通运行的整体时限（monotonic）：到点整树终止、这次检查判失败，绝不因为进程被杀就放过
        clock = [1000.0]
        killed, recorder = _kill_recorder()
        procs = {"node-test": _LiveProc(RUNNER), "python-test": _FakeProc(0, pid=PY_ROOT, alive=50)}
        popen, started, _, _ = _fake_popen(GREEN, procs=procs)

        def advancing(cmd, cwd, stdout, stderr, env, creationflags):
            proc = popen(cmd, cwd, stdout, stderr, env, creationflags)
            if _is_python_test(cmd):
                clock[0] += 3600   # 两套测试都已启动之后，时限才到期
            return proc

        out = io.StringIO()
        self._patch("_sleep", side_effect=_sleep_guard())
        self._patch("ps_table", return_value=PY_TABLE)
        self._patch("_monotonic", side_effect=lambda: clock[0])
        with recorder, contextlib.redirect_stdout(out):
            code = check_all.main(["--run-timeout", "600"], popen=advancing)
        self.assertEqual((code, started), (1, ["node-test", "python-test"]))
        self.assertIn("[失败] node --test：超过时限，已整树终止——疑似失控测试，本次没跑完，下面的计数不可信", out.getvalue())
        self.assertIn("[结果] FAILED", out.getvalue())
        self.assertEqual({CHILD, GRANDCHILD} - set(killed), set(), "两棵树都要收干净")

    def test_single_node_runner_uses_batch_timeout_instead_of_file_timeout(self):
        captured = {}
        real_run_stage = check_all._run_stage

        def capture(steps, *args, **kwargs):
            captured.update(kwargs)
            captured["deadline"] = args[4]
            captured["steps"] = steps
            return real_run_stage(steps, *args, **kwargs)

        self._patch("_run_stage", side_effect=capture)
        # 假钟：整体时限＝拿到锁之后的 monotonic ＋ 默认上限。拿真钟减 time.monotonic() 只容 1 秒，
        # main() 在满载机器上多花一秒就假红（全量并行跑红、单跑绿）；钉住时钟后断言精确值。
        clock = [1000.0]
        self._patch("_monotonic", side_effect=lambda: clock[0])
        self._run([], test_outputs=dict(GREEN))
        node_index = next(index for index, step in enumerate(captured["steps"])
                          if step[3] == "node-test")
        self.assertEqual(captured["step_timeouts"],
                         {node_index: check_all.DEFAULT_NODE_BATCH_TIMEOUT_S})
        self.assertFalse(captured["halt_on_step_timeout"])
        self.assertEqual(captured["deadline"], 1000.0 + check_all.DEFAULT_RUN_TIMEOUT_S)

    def test_stale_worktree_invalidates_an_otherwise_green_run(self):
        # 测试期间工作树被改过：即使两套全绿也不能当作当前候选的凭证
        # 四次取指纹：预检前（也是拿锁前的复用快路径）、预检后、拿锁后、测试后（相邻两次相同才说明每一段验证的是同一棵树）
        self.snapshot_mock.side_effect = [{"ok": True, "digest": "1" * 64, "head_sha": "c" * 40}, {"ok": True, "digest": "1" * 64, "head_sha": "c" * 40}, {"ok": True, "digest": "1" * 64, "head_sha": "c" * 40},
                                          {"ok": True, "digest": "2" * 64, "head_sha": "c" * 40}]
        code, out, _, _, _ = self._run([], test_outputs=GREEN)
        self.assertEqual(code, 1)
        self.assertIn("检查期间工作树发生了变化", out)
        self.assertIn("[结果] FAILED（检查期间工作树被修改）", out)
        self.assertNotIn("FULL PASS", out)

    def test_unavailable_fingerprint_is_reported_not_skipped(self):
        # 取不到工作树指纹（不在 Git 仓库里、git 起不来）：没有「检查期间没被改过」的凭证，
        # 要说出去并记为降级，而不是悄悄跳过这项校验
        self.snapshot_mock.side_effect = None
        self.snapshot_mock.return_value = {"ok": False, "digest": None, "head_sha": None, "error": "git_head_unavailable"}
        target = Path(self._scratch.name) / "no-fingerprint.json"
        code, out, _, started, _ = self._run(["--report-json", str(target)], test_outputs=GREEN)
        self.assertEqual((code, started), (0, ["node-test", "python-test"]))
        self.assertIn("[注意] 取不到工作树指纹（git_head_unavailable），无法检测检查期间工作树是否被改过", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["fingerprint_pre"], report["fingerprint_post"]), ("FULL_PASS", None, None))
        self.assertTrue(any(note.startswith("取不到工作树指纹") for note in report["resources"]["degraded"]), report["resources"])
        self.assertEqual(report["resources"]["watchdog"], "degraded")
        # 预检前（也是拿锁前的复用快路径）、预检后与拿锁后各取一次；取不到时测试后不再取（没有可比的前值）
        self.assertEqual(self.snapshot_mock.call_count, 3)

    def test_lock_timeout_is_blocked_and_runs_nothing(self):
        # 另一个 worktree 的重型检查占着锁、等到上限还没放：明确阻塞（退出码 4），不偷偷并行跑。
        # 预检在拿锁之前已经跑完（便宜、大概率能过，失败根本走不到这里）；测试一步都没启动
        self.lock_mock.side_effect = check_all._runtime.LockTimeoutError("lock still busy after 600.0s (holder pid=7)")
        out, err = io.StringIO(), io.StringIO()
        popen, started, calls, _ = _fake_popen(GREEN)
        self._patch("_sleep", side_effect=_sleep_guard())
        self._patch("ps_table", return_value=None)
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = check_all.main([], popen=popen)
        self.assertEqual((code, started), (check_all.BLOCKED_EXIT, []))
        self.assertTrue(calls, "预检在锁前已经跑过")
        self.assertFalse(any("--test" in call for call in calls), "拿不到锁：测试一步都没启动")
        self.assertEqual(check_all.BLOCKED_EXIT, 4)
        self.assertIn("[阻塞] 拿不到跨 worktree 重型检查互斥锁", err.getvalue())
        self.assertIn("[结果] BLOCKED", out.getvalue())

    # ---- 看门狗 ----

    def test_kill_uses_a_portable_signal(self):
        """_kill 直呼路径的信号必须全平台存在：被改回裸 signal.SIGKILL 时，Windows 上
        signal 属性查找先于 os.kill 抛 AttributeError（不在 except OSError 内）——本用例直
        接调 _kill（os.kill 打桩）把它钉死。"""
        killed = []
        with mock.patch.object(check_all.os, "kill", side_effect=lambda pid, sig: killed.append((pid, sig))):
            check_all._kill(4321)
        self.assertEqual(killed, [(4321, check_all._KILL_SIGNAL)])

    def test_one_fat_grandchild_terminates_the_whole_suite_tree(self):
        # 2026-11-28：node --test 的测试子进程失控，只盯运行器看不到它，只杀运行器它还会被过继给 launchd 继续跑
        killed, recorder = _kill_recorder()
        with recorder:
            code, out, _, started, _ = self._run([], test_outputs=GREEN, table=WATCH_TABLE,
                                                 procs={"node-test": _LiveProc(RUNNER)})
        self.assertEqual((code, started), (1, ["node-test", "python-test"]))
        self.assertIn("[失败] node --test：pid 700003 常驻内存 2539 MB 超过上限 2048 MB（…node --test-name-pattern=x "
                      "b.test.cjs），已整树终止——疑似失控测试，本次没跑完，下面的计数不可信", out)
        self.assertIn("[失败] node --test：共 1，失败 0，跳过 0，退出码 -9，用时 0 秒，内存峰值 2539 MB", out)
        self.assertEqual({CHILD, GRANDCHILD} - set(killed), set(), "子进程与孙进程都要杀")
        self.assertTrue({STRANGER, ORPHAN}.isdisjoint(killed), "不属于这棵树的进程不碰")
        self.assertIn("有失败", out)

    def test_tree_is_cleared_before_the_root_is_killed(self):
        # 根先死，后代就被过继给 launchd、再也认不出来：后代（按进程表杀的）必须排在根（proc.kill）之前
        killed, recorder = _kill_recorder()
        root = _LiveProc(RUNNER)
        real_kill = root.kill
        root.kill = lambda: (killed.append(RUNNER), real_kill())
        with recorder:
            code, out, _, _, _ = self._run([], test_outputs=GREEN, table=WATCH_TABLE, procs={"node-test": root})
        self.assertEqual(code, 1)
        self.assertIn("已整树终止", out)
        self.assertEqual(killed[-1], RUNNER, "根排最后：它之前的都应是后代")
        self.assertEqual((killed.count(RUNNER), set(killed[:-1])), (1, {CHILD, GRANDCHILD}))

    def test_mem_mb_option_reaches_the_suite_watchdog(self):
        # --mem-mb 要一路传到两套测试的看门狗：否则用户调小上限只对 --guard 生效，全量仍按 2048 MB
        killed, recorder = _kill_recorder()
        procs = {"node-test": _LiveProc(RUNNER), "python-test": _FakeProc(0, pid=PY_ROOT, alive=3)}
        with recorder:
            code, out, _, started, _ = self._run(["--mem-mb", "200"], test_outputs=GREEN, table=LEAN_TABLE, procs=procs)
        self.assertEqual((code, started), (1, ["node-test", "python-test"]))
        self.assertIn("[失败] node --test：pid 700002 常驻内存 292 MB 超过上限 200 MB（…node a.test.cjs），已整树终止", out)
        self.assertIn("[通过] python -m unittest：共 1，失败 0，跳过 0，退出码 0，用时 0 秒，内存峰值 117 MB", out)

    def test_a_second_interrupt_during_cleanup_does_not_abort_the_sweep(self):
        # 看门狗正在整树终止时又吃了一次 Ctrl-C：第一棵树没收成也要接着收第二棵，最初的中断照抛
        killed, recorder = _kill_recorder()
        procs = {"node-test": _LiveProc(RUNNER), "python-test": _LiveProc(PY_ROOT)}
        real_kill_tree = check_all.kill_tree
        swept = []

        def kill_tree(proc, table):
            swept.append(proc.pid)
            if len(swept) == 1:
                raise KeyboardInterrupt
            real_kill_tree(proc, table)

        with recorder, mock.patch.object(check_all, "kill_tree", side_effect=kill_tree), self.assertRaises(KeyboardInterrupt):
            self._run([], test_outputs=GREEN, table=PY_TABLE, procs=procs)
        self.assertEqual(swept, [RUNNER, RUNNER, PY_ROOT])
        self.assertEqual({CHILD, GRANDCHILD, PY_CHILD} - set(killed), set(), "两棵树的后代都要收干净")
        self.assertTrue(procs["node-test"].killed and procs["python-test"].killed)

    def test_a_suite_that_fails_to_start_still_gets_the_started_one_cleaned_up(self):
        # 第二个套件起不来（资源型失败）时，已经起来的那一个不能留着没人看：整树收干净再把异常抛出去
        killed, recorder = _kill_recorder()
        first = _LiveProc(RUNNER)
        started = []

        def popen(cmd, cwd, stdout, stderr, env, creationflags):
            if "--test" in cmd or _is_python_test(cmd):
                started.append(cmd)
                if "--test" in cmd:
                    return first
                raise OSError(24, "Too many open files")
            if "-e" in cmd:   # 合并后的根产物语法检查：照常给出逐文件「通过」的标记
                stdout.write(_syntax_batch_output())
            return _FakeProc(0)   # 预检步骤照常通过

        self._patch("_sleep", side_effect=_sleep_guard())
        self._patch("ps_table", return_value=WATCH_TABLE)
        with recorder, contextlib.redirect_stdout(io.StringIO()), self.assertRaises(OSError):
            check_all.main([], popen=popen)
        self.assertEqual(len(started), 2)
        self.assertEqual({CHILD, GRANDCHILD} - set(killed), set(), "已启动的那一套要整树收干净")
        self.assertTrue(first.killed)

    def test_a_process_that_refuses_to_die_is_still_reported_as_stopped(self):
        # SIGKILL 杀不动（卡在内核里）时不能围着它空转：等到头就按「已终止」收尾，如实报出没有退出码
        procs = {"node-test": _StuckProc(RUNNER)}
        code, out, _, _, _ = self._run([], test_outputs=GREEN, table=WATCH_TABLE, procs=procs)
        self.assertEqual(code, 1)
        self.assertIn("pid 700003 常驻内存 2539 MB 超过上限 2048 MB", out)
        self.assertIn("[失败] node --test：共 1，失败 0，跳过 0，退出码 None", out)

    def test_a_judged_stuck_process_is_reaped_once_not_every_poll_round(self):
        # 预检的完成轮询（0.02s）比看门狗采样（0.25s）密：判停记录不按轮清空的话，
        # 杀不动的进程会被每拍重复 wait(timeout=5)，把 5 秒阻塞放大成几十秒
        stuck = _CountingStuckProc(RUNNER)
        calls = []

        def popen(cmd, cwd, stdout, stderr, env, creationflags):
            calls.append(cmd)
            if len(calls) == 1:
                stdout.write(_syntax_batch_output())   # 合并后的根产物语法检查：逐文件「通过」的标记
                return _FakeProc(0)
            if len(calls) == 2:
                return stuck   # 一致性阶段的第一步：内存超限被看门狗判停且杀不动
            if len(calls) == 3:
                return _FakeProc(0, alive=40)   # 同阶段并行的第二步还活着：让循环多转几拍
            stdout.flush()
            return _FakeProc(0)   # 其余预检步骤不会被启动（stop_on_fail 已停）

        self._patch("_sleep", side_effect=_sleep_guard())
        self._patch("ps_table", return_value=WATCH_TABLE)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = check_all.main(["--quick"], popen=popen)
        self.assertEqual(code, 1)
        self.assertGreaterEqual(len(calls), 3, "预检至少启动到一致性阶段的前两步")
        self.assertLessEqual(stuck.waits, 1, f"判停进程的收尸 wait 只该发生一次，实际 {stuck.waits} 次")

    def test_suites_under_the_cap_finish_and_report_their_peak(self):
        killed, recorder = _kill_recorder()
        procs = {"node-test": _FakeProc(0, pid=RUNNER, alive=2), "python-test": _FakeProc(0, pid=PY_ROOT, alive=2)}
        with recorder:
            code, out, _, started, _ = self._run([], test_outputs=GREEN, table=LEAN_TABLE, procs=procs)
        self.assertEqual((code, started), (0, ["node-test", "python-test"]))
        self.assertEqual(killed, [])
        self.assertIn("[通过] node --test：共 1，失败 0，跳过 0，退出码 0，用时 0 秒，内存峰值 292 MB", out)
        self.assertIn("[通过] python -m unittest：共 1，失败 0，跳过 0，退出码 0，用时 0 秒，内存峰值 117 MB", out)

    def test_without_a_process_table_the_watchdog_stays_out_of_the_way(self):
        # Windows 或 ps 起不来：测试照常跑（进程还活着的那次采样也不能炸），汇总里不冒出来历不明的「内存峰值」
        killed, recorder = _kill_recorder()
        with recorder:
            code, out, _, _, _ = self._run([], test_outputs=GREEN, table=None,
                                           procs={"node-test": _FakeProc(0, pid=RUNNER, alive=3)})
        self.assertEqual((code, killed), (0, []))
        self.assertNotIn("内存峰值", out)

    def test_interrupt_while_waiting_terminates_every_tree_before_raising(self):
        killed, recorder = _kill_recorder()
        procs = {"node-test": _InterruptedProc(RUNNER, raise_at=2), "python-test": _LiveProc(PY_ROOT)}
        with recorder, self.assertRaises(KeyboardInterrupt):
            self._run([], test_outputs=GREEN, table=PY_TABLE, procs=procs)
        self.assertEqual({CHILD, GRANDCHILD, PY_CHILD} - set(killed), set(), "两套测试的进程树都要收干净")
        self.assertTrue(procs["node-test"].killed and procs["python-test"].killed)

    # ---- --changed 选测模式 ----

    def test_changed_runs_only_the_selected_tests_and_never_claims_full(self):
        # 并发预算随探测到的资源变（CI 下可用内存 < 3072 MB 强制 1）：期望值与 _run 内部各算一次，两次采样之间
        # 可用内存跨过阈值就会错位——2026-12-07 macOS arm64 runner 可用内存 3064 MB 贴着阈值，一次得 1 一次得 2
        # （每日巡检 WDA-126）。整个用例把资源探测钉成常量：期望值与被测代码看到同一份资源。
        with mock.patch.object(check_all._runtime, "detect_cpu_available", return_value=(4, "mock")), \
             mock.patch.object(check_all._runtime, "detect_ram_available_mb", return_value=(32768, "mock")):
            jobs = check_all._runtime.compute_safe_jobs(requested=None)["jobs"]
            with mock.patch.object(check_all, "_plan", return_value=_canned_plan()):
                code, out, calls, started, _ = self._run(["--changed", "--base", "fork/main"], test_outputs=GREEN)
        self.assertEqual((code, started), (0, ["node-test", "python-test"]))
        node_cmd, = [c for c in calls if "--test" in c]
        self.assertEqual(node_cmd[1:], ["--test", f"--test-concurrency={jobs}", "--test-reporter=tap",
                                        f"--test-timeout={check_all.DEFAULT_NODE_STEP_TIMEOUT_S * 1000:g}",
                                        "tests/js-scan.test.cjs"])
        py_cmd, = [c for c in calls if _is_python_test(c)]
        self.assertEqual((py_cmd[2], py_cmd[-1]), ("-c", "tests/test_model_load.py"))
        # 分母是真实发现的测试文件数（随仓库增长），分子是计划选中的数
        self.assertRegex(out, r"\[范围\] Node 选中 1/\d+、Python 选中 1/\d+；未选中的测试没有执行，不计为通过")
        self.assertIn("未选中的测试没有执行，不计为通过", out)
        self.assertIn("[结果] CHANGED PASS（非全量：只验证了选中的测试）", out)
        self.assertIn("选测通过（非全量），总用时", out)
        self.assertNotIn("FULL PASS", out)
        self.assertNotIn("全部通过", out)
        self.lock_mock.assert_called_once_with("changed", check_all.DEFAULT_LOCK_TIMEOUT_S)

    def test_changed_falls_back_to_the_full_discovery_when_the_plan_cannot_prove_coverage(self):
        with mock.patch.object(check_all, "_plan", return_value=_canned_plan("FULL_FALLBACK")):
            code, out, calls, _, _ = self._run(["--changed"], test_outputs=GREEN)
        self.assertEqual(code, 0)
        self.assertIn("[回退] high_risk_path:inject-main.cjs", out)
        self.assertIn("按完整检查执行", out)
        node_cmd, = [c for c in calls if "--test" in c]
        test_files = [part for part in node_cmd if part.startswith("tests/") and part.endswith(".test.cjs")]
        self.assertEqual(sorted(test_files), sorted(check_all.relative_test_paths(check_all.node_test_files())),
                         "回退后与旧版发现同一个完整文件集合")
        py_cmd, = [c for c in calls if _is_python_test(c)]
        # 全量也走带显式文件清单的运行器（这样全量才能分片）：清单必须与旧版 discover 同一份发现集合
        self.assertEqual(py_cmd[1:3], ["-B", "-c"], py_cmd)
        self.assertIn("unittest.main(module=None", py_cmd[3])
        self.assertEqual(py_cmd[4:], check_all._impact.discover_test_files(check_all.ROOT)[1])
        self.assertIn("[结果] FULL PASS", out)
        self.lock_mock.assert_called_once_with("full", check_all.DEFAULT_LOCK_TIMEOUT_S)

    def test_changed_with_no_changes_runs_nothing_and_is_not_a_pass(self):
        with mock.patch.object(check_all, "_plan", return_value=_canned_plan("NO_CHANGES")):
            code, out, calls, started, _ = self._run(["--changed"])
        self.assertEqual((code, calls, started), (0, [], []))
        self.assertIn("[结果] NO_CHANGES", out)
        self.assertIn("这不是通过", out)
        self.assertNotIn("PASS", out)
        self.mkdtemp_mock.assert_not_called()   # 不建工作目录
        self.lock_mock.assert_not_called()

    def test_changed_docs_only_runs_precheck_only(self):
        with mock.patch.object(check_all, "_plan", return_value=_canned_plan("DOCS_ONLY")):
            code, out, calls, started, _ = self._run(["--changed"])
        self.assertEqual((code, started), (0, []))
        self.assertIn("[结果] DOCS_ONLY（纯文档改动，只跑了预检；不是全量通过）", out)
        self.assertNotIn("FULL PASS", out)
        self.assertEqual(len(calls), 1 + len(check_all.consistency_commands()) + 4)   # 根产物的语法检查合并成一个进程
        self.lock_mock.assert_not_called()

    def test_changed_with_only_one_language_selected_skips_the_other_runner(self):
        with mock.patch.object(check_all, "_plan", return_value=_canned_plan(python=())):
            code, _, calls, started, _ = self._run(["--changed"], test_outputs=GREEN)
        self.assertEqual((code, started), (0, ["node-test"]))
        self.assertFalse([c for c in calls if _is_python_test(c)], "没有选中任何 Python 测试就不起 Python 运行器")

    # ---- 结构化报告 / profile ----

    def test_report_json_is_written_atomically_on_success_and_failure(self):
        tmp = self._scratch.name
        target = Path(tmp) / "nested" / "report.json"
        with mock.patch.object(check_all, "_plan", return_value=_canned_plan()):
            code, out, _, _, _ = self._run(["--changed", "--report-json", str(target), "--profile"], test_outputs=GREEN)
        self.assertEqual(code, 0)
        self.assertIn("JSON 报告", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(report["schema_version"], 1)
        self.assertEqual((report["verdict"], report["complete"], report["requested_mode"], report["effective_mode"]),
                         ("CHANGED_PASS", True, "changed", "changed"))
        self.assertEqual(report["selected"], {"node": 1, "python": 1})
        self.assertEqual(report["selection"]["base_sha"], "b" * 40)
        self.assertEqual(report["fingerprint_pre"], "d" * 64)
        self.assertEqual([s["name"] for s in report["suites"]], ["node --test", "python -m unittest"])
        self.assertEqual(report["suites"][0]["tests"], 1)
        self.assertEqual(report["resources"]["lock_waited_seconds"], 0.0)
        self.assertIn("watchdog", report["resources"])
        # 预检每个步骤各有一条耗时记录
        self.assertEqual(sorted(entry["id"] for entry in report["profile"]["quick"]),
                         sorted(step[3] for stage in check_all.quick_stages("node", "<临时目录>") for step in stage))
        self.assertEqual(sorted(p.name for p in target.parent.iterdir()), ["report.json"], "临时文件不残留")
        # 失败路径也要给得出诊断
        target2 = Path(tmp) / "failed.json"
        code, _, _, _, _ = self._run(["--report-json", str(target2)], test_outputs={"node-test": (1, TAP), "python-test": (1, UNITTEST)})
        self.assertEqual(code, 1)
        failed = json.loads(target2.read_text(encoding="utf-8"))
        self.assertEqual((failed["verdict"], failed["complete"]), ("FAILED", True))
        self.assertEqual(failed["suites"][0]["failures"], 3)
        self.assertEqual(failed["suites"][1]["failed_names"][0], "ERROR: test_err (tests.test_x.C.test_err)")
        # 预检失败同样落报告
        target3 = Path(tmp) / "precheck.json"
        code, _, _, _, _ = self._run(["--report-json", str(target3)], quick_outputs=[(1, "bad syntax\n")])
        self.assertEqual((code, json.loads(target3.read_text(encoding="utf-8"))["verdict"]), (1, "FAILED"))

    def test_report_json_never_records_environment_or_secrets(self):
        target = Path(self._scratch.name) / "report.json"
        with mock.patch.dict(check_all.os.environ, {"ZUSAGE_SECRET_TOKEN": "s3cr3t"}):
            self._run(["--quick", "--report-json", str(target)])
            text = target.read_text(encoding="utf-8")
        self.assertNotIn("s3cr3t", text)
        report = json.loads(text)
        self.assertNotIn("environ", report)
        self.assertEqual(report["worktree"], check_all.ROOT.name, "工作树只记目录名，不记绝对路径")
        self.assertNotIn(str(check_all.ROOT), text, "报告里不出现工作树的绝对路径")

    def test_profile_reports_quick_step_and_slow_test_rankings(self):
        slow = ("# Subtest: slow one\nok 1 - slow one\n  ---\n  duration_ms: 4321\n  type: 'test'\n  ...\n"
                "# tests 1\n# pass 1\n# fail 0\n# skipped 0\n# cancelled 0\n")
        code, out, calls, _, _ = self._run(["--profile", "--report-json", str(Path(self._scratch.name) / "profile.json")],
                                           test_outputs={"node-test": (0, slow), "python-test": GREEN["python-test"]})
        self.assertEqual(code, 0)
        self.assertIn("[耗时·预检]", out)
        # 预检耗时榜只打印最慢的 10 步，而 16 步在替身下耗时同为亚毫秒级、名次随调度噪声变：某一步在不在
        # 打印的 10 行里本是概率事件（2026-12-06 满载全量实证偶发红）。成员断言看未截断的报告——榜收录全部
        # 预检步骤；打印的行数不超过 10。
        report = json.loads((Path(self._scratch.name) / "profile.json").read_text(encoding="utf-8"))
        ranked = [item["id"] for item in report["profile"]["quick"]]
        self.assertEqual(sorted(ranked), sorted(step["id"] for step in report["steps"]), "耗时榜收录全部预检步骤")
        self.assertIn("sync_plugin", ranked, "一致性检查在耗时榜里")
        printed = []
        for line in out.split("[耗时·预检]", 1)[1].splitlines()[1:]:
            if not re.match(r"\s+\d+\.\d{3}s  ", line):
                break
            printed.append(line)
        self.assertEqual(len(printed), min(10, len(ranked)), "耗时榜只打印最慢的 10 步")
        self.assertIn("[耗时·最慢测试]", out)
        self.assertIn("4.32s  node    slow one", out)
        # 全量 + --profile 的 Python 也走计时运行器：discover 不写 python-profile.json，慢测排行会整个落空
        py_cmd = next(c for c in calls if _is_python_test(c))
        self.assertEqual(py_cmd[2], "-c", "全量的 --profile 也要 Python 计时（传显式发现集合，执行范围不变）")
        self.assertEqual(len(py_cmd) - 4, len(check_all._impact.discover_test_files(check_all.ROOT)[1]),
                         "计时运行器拿到的文件清单与 discover 的发现集合一致")
        # --profile 不改变执行范围与判定
        self.assertIn("[结果] FULL PASS", out)

    def test_per_file_controlled_mode_when_node_lacks_the_concurrency_flag(self):
        # 目标 Node 不支持 --test-concurrency：逐文件受控执行、汇总合并成一行，每个文件都要跑到
        two_files = _canned_plan(node=("tests/js-scan.test.cjs", "tests/pet-parse.test.cjs"))
        with mock.patch.object(check_all, "_plan", return_value=two_files), \
                mock.patch.object(check_all, "_probe_node", return_value=(False, "v16.0.0")):
            code, out, calls, started, _ = self._run(["--changed"], test_outputs=GREEN)
        node_cmds = [c for c in calls if "--test" in c]
        self.assertEqual(sorted(c[-1] for c in node_cmds), ["tests/js-scan.test.cjs", "tests/pet-parse.test.cjs"])
        self.assertEqual((code, started), (0, ["python-test", "node-test", "node-test"]),
                         "逐文件模式下 Python 运行器排队首，占住一个并发名额")
        self.assertIn("Node 并发不受运行器控制：逐文件受控执行", out)
        self.assertIn("[通过] node --test：共 2，失败 0，跳过 0，退出码 0", out)
        self.assertIn("受控分 2/2 批执行", out)
        # 逐文件模式下有批次失败：合并行判失败并点名失败用例
        out = io.StringIO()
        popen, started, _, _ = _fake_popen({"node-test": (1, "not ok 1 - broken file\n# tests 1\n# fail 1\n"),
                                             "python-test": GREEN["python-test"]})
        self._patch("_sleep", side_effect=_sleep_guard())
        self._patch("ps_table", return_value=None)
        self._patch("_probe_node", return_value=(False, ""))
        self._patch("_plan", return_value=_canned_plan())
        with contextlib.redirect_stdout(out):
            code = check_all.main(["--changed"], popen=popen)
        self.assertEqual(code, 1)
        self.assertIn("    - broken file", out.getvalue())

    def test_per_file_mode_respects_the_jobs_cap_including_the_python_slot(self):
        # --jobs 1 的逐文件模式：Python 排队首独占名额；第一个 Node 文件活着时第二个绝不能启动（总量守在安全并发内）
        two_files = _canned_plan(node=("tests/js-scan.test.cjs", "tests/pet-parse.test.cjs"))
        order, holder = [], {}

        def popen(cmd, cwd, stdout, stderr, env, creationflags):
            if cmd[1:2] == ["--test"]:
                if "node1" not in holder:
                    holder["node1"] = _FakeProc(0, alive=4)   # 占住名额几拍
                    order.append("node1")
                    stdout.write(GREEN["node-test"][1])   # 占名额不等于没跑：日志要有可信汇总
                    stdout.flush()
                    return holder["node1"]
                order.append("node2")
                holder["node2_while_1_alive"] = holder["node1"].poll() is None
                stdout.write(GREEN["node-test"][1])
                stdout.flush()
                return _FakeProc(0)
            if _is_python_test(cmd):
                order.append("python")
                stdout.write(GREEN["python-test"][1])
                stdout.flush()
                return _FakeProc(0)
            if "-e" in cmd:
                stdout.write(_syntax_batch_output())   # 合并后的根产物语法检查：逐文件「通过」的标记
            stdout.flush()
            return _FakeProc(0)

        with mock.patch.object(check_all, "_plan", return_value=two_files), \
                mock.patch.object(check_all, "_probe_node", return_value=(False, "v16.0.0")):
            self._patch("_sleep", side_effect=_sleep_guard())
            self._patch("ps_table", return_value=None)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = check_all.main(["--changed", "--jobs", "1"], popen=popen)
        self.assertEqual(code, 0)
        self.assertEqual(order, ["python", "node1", "node2"], "Python 排队首，两个 Node 文件串行")
        self.assertFalse(holder.get("node2_while_1_alive", True), "jobs=1 时第二个 Node 文件必须等第一个退出")
        # 单元侧同款：逐文件模式的步骤队首是 Python（没有 Python 时不重排）
        steps = check_all.test_commands("node", ["tests/a.test.cjs", "tests/b.test.cjs"], ["tests/test_a.py"],
                                        jobs=2, concurrency_flag=False)
        self.assertEqual(steps[0][3], "python-test")
        node_only = check_all.test_commands("node", ["tests/a.test.cjs", "tests/b.test.cjs"], [], jobs=2,
                                            concurrency_flag=False)
        self.assertEqual([s[3] for s in node_only], ["node-test-001", "node-test-002"])

    def test_batches_that_never_ran_are_not_a_pass(self):
        # 逐文件模式跑到时限：没轮到的批次没有记录，这一套必须判「未全部执行」失败，不能拿已跑的批次充数
        never = _LiveProc(PY_ROOT)

        def popen(cmd, cwd, stdout, stderr, env, creationflags):
            if cmd[1:2] == ["--test"]:
                return _LiveProc(CHILD)
            if _is_python_test(cmd):
                stdout.write(GREEN["python-test"][1])
                stdout.flush()
                return never
            if "-e" in cmd:
                stdout.write(_syntax_batch_output())   # 合并后的根产物语法检查：逐文件「通过」的标记
            stdout.flush()
            return _FakeProc(0)   # 预检步骤照常秒过

        clock = {"t": 1000.0}
        self._patch("_monotonic", side_effect=lambda: clock["t"])
        self._patch("_sleep", side_effect=lambda _s: clock.__setitem__("t", clock["t"] + 0.25))
        self._patch("ps_table", return_value=None)
        self._patch("_probe_node", return_value=(False, ""))
        self._patch("_plan", return_value=_canned_plan(node=("tests/js-scan.test.cjs", "tests/pet-parse.test.cjs")))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = check_all.main(["--changed", "--jobs", "1", "--run-timeout", "1"], popen=popen)
        self.assertEqual(code, 1)
        self.assertIn("未全部执行", out.getvalue())
        self.assertIn("[失败] node --test", out.getvalue())

    def test_degradation_notes_reach_the_terminal_and_the_report_on_short_paths(self):
        # 降级说明不能只活在完整运行的报告里：--quick 的报告同样带 watchdog/degraded，终端要点名
        target = Path(self._scratch.name) / "quick-report.json"
        real_spawn = check_all._spawn

        def spawn_with_note(cmd, handle, popen=subprocess.Popen):
            proc, job, note = real_spawn(cmd, handle, popen)
            return proc, job, note or "注入的降级说明（测试）"

        self._patch("_spawn", side_effect=spawn_with_note)
        # 与同类 main() 用例一致用假进程桩：真 spawn 在预检里要起真 node，Windows 开发机 PATH 没有
        # node 时只会走到「node 起不来」的失败路径（退出码 1），测不到降级说明这条不变量
        popen, _, _, _ = _fake_popen({})
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = check_all.main(["--quick", "--report-json", str(target)], popen=popen)
        self.assertEqual(code, 0)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(report["resources"]["degraded"], ["注入的降级说明（测试）"])
        self.assertEqual(report["resources"]["watchdog"], "degraded")
        self.assertIn("[注意] 注入的降级说明（测试）", err.getvalue())

    @unittest.skipIf(os.name == "nt", "缺进程表降级只在 POSIX 判定（真实 Popen 不吃 POSIX 专属参数，不能钉 os.name）")
    def test_missing_process_table_is_reported_as_a_degradation_with_reason(self):
        # 只有「缺进程表」这一种降级时，degraded 也要给出原因文案，不能空着列表只写状态
        target = Path(self._scratch.name) / "nops.json"
        self._patch("ps_table", return_value=None)
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = check_all.main(["--quick", "--report-json", str(target)])
        self.assertEqual(code, 0)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(report["resources"]["watchdog"], "degraded")
        self.assertEqual(report["resources"]["degraded"], ["取不到进程表（ps 不可用），内存看门狗已按降级运行"])
        self.assertIn("[注意] 取不到进程表", err.getvalue())

    @unittest.skipIf(os.name != "nt", "Windows 上进程表本就不存在，不构成降级（守护 nt 侧的排除分支）")
    def test_windows_without_a_process_table_is_not_counted_as_degraded(self):
        target = Path(self._scratch.name) / "win-nops.json"
        self._patch("ps_table", return_value=None)
        popen, _, _, _ = _fake_popen({})   # 同上：预检里的 node 命令用假进程桩，不依赖 PATH 里有 node
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = check_all.main(["--quick", "--report-json", str(target)], popen=popen)
        self.assertEqual(code, 0)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(report["resources"]["watchdog"], "full", "Windows 没有进程表是常态，不算看门狗降级")
        self.assertEqual(report["resources"]["degraded"], [])

    # ---- 2026-12：结果复用、基线对照、复跑、耗时表、分片完整性、两把锁 ----

    def _reuse_key(self):
        return check_all._reuse_key("d" * 64, "v0.0.0")   # 夹具里的内容指纹与 Node 版本

    def _store_pass(self, run_id="old-run", age=0.0, **extra):
        report = {"schema_version": 1, "run_id": run_id, "verdict": "FULL_PASS", "complete": True, "total_seconds": 12.5,
                  "suites": [{"name": "node --test", "failed_names": ["old-fail"]}],
                  "resources": {"node_version": "v0.0.0", "degraded": []}}
        report.update(extra)
        check_all._store_reusable(self._reuse_key(), report, now=time.time() - age)

    def _main(self, argv, popen):
        out = io.StringIO()
        self._patch("_sleep", side_effect=_sleep_guard())
        self._patch("ps_table", return_value=None)
        with contextlib.redirect_stdout(out):
            code = check_all.main(list(argv), popen=popen)
        return code, out.getvalue()

    def _junit_popen(self, reruns, again):
        """首跑的 Node 运行器按命令行里的 junit 目的地写一份失败报告并报红；复跑是没有 junit 目的地的
        `node --test <单文件>`，命令记进 reruns、输出由 again(文件名) 给。Python 两次都绿。"""
        base = _fake_popen({"node-test": (0, ""), "python-test": GREEN["python-test"]})

        def popen(cmd, cwd, stdout, stderr, env, creationflags):
            if "--test" in cmd:
                dest = [part.split("=", 1)[1] for part in cmd
                        if part.startswith("--test-reporter-destination=") and part != "--test-reporter-destination=stdout"]
                if dest:
                    Path(dest[0]).write_text(JUNIT, encoding="utf-8")
                    stdout.write(TAP)
                    stdout.flush()
                    return _FakeProc(1)
                reruns.append(cmd)
                code, text = again(cmd[-1])
                stdout.write(text)
                stdout.flush()
                return _FakeProc(code)
            return base[0](cmd, cwd, stdout, stderr, env, creationflags)
        return popen

    def test_full_check_reuses_a_fresh_full_pass_without_lock_or_processes(self):
        self._store_pass(run_id="old-run")
        self._patch("_mkdtemp_bounded", side_effect=AssertionError("命中复用时不建工作目录"))
        target = Path(self._scratch.name) / "report.json"
        code, out, calls, started, _ = self._run(["--report-json", str(target)], test_outputs={})
        self.assertEqual((code, calls, started), (0, [], []))
        self.assertIn("[结果] FULL PASS（复用 run-id=old-run 的结果，存入于 ", out)
        self.assertIn("本次未真实执行，--fresh 可强制重跑）", out)
        self.assertIn("全部通过（复用此前结果）", out)
        self.lock_mock.assert_not_called()
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["executed"]), ("FULL_PASS", False))
        self.assertEqual((report["reused_from"]["run_id"], report["reused_from"]["total_seconds"]), ("old-run", 12.5))
        self.assertEqual(report["suites"][0]["failed_names"], ["old-fail"], "复用的是那份报告本身的内容")
        self.assertNotEqual(report["run_id"], "old-run", "本次运行有自己的 run-id")

    def test_baseline_is_still_reported_when_a_fresh_result_is_reused(self):
        # 入库那次的对照是它当时的：没带 --baseline 的复用不该把它原样带进本次报告
        check_all._store_reusable(self._reuse_key(), {
            "schema_version": 1, "run_id": "with-baseline", "verdict": "FULL_PASS", "complete": True,
            "suites": [{"name": "node --test", "failed_names": []}],
            "baseline_diff": {"node --test": {"new": ["stale"], "same": [], "gone": []}},
            "resources": {"node_version": "v0.0.0", "degraded": []}})
        plain = Path(self._scratch.name) / "plain.json"
        code, out, calls, started, _ = self._run(["--report-json", str(plain)], test_outputs={})
        self.assertEqual((code, calls, started), (0, [], []))
        self.assertNotIn("[对照]", out)
        self.assertIsNone(json.loads(plain.read_text(encoding="utf-8"))["baseline_diff"], "上一次的对照不带到本次报告里")
        self._store_pass(run_id="old-run")
        baseline = Path(self._scratch.name) / "baseline.json"
        baseline.write_text(json.dumps({"run_id": "base-run", "suites": [
            {"name": "node --test", "failed_names": ["old-fail", "gone-case"]}]}), encoding="utf-8")
        target = Path(self._scratch.name) / "report.json"
        code, out, calls, started, _ = self._run(["--baseline", str(baseline), "--report-json", str(target)],
                                                 test_outputs={})
        self.assertEqual((code, calls, started), (0, [], []), "对照不改结论：命中复用照常是退出码 0、不起进程")
        self.assertIn("[对照] 本次复用了已有结果，对照的是那一次的失败名单", out)
        self.assertIn(f"[对照] 与基线 {baseline}（run-id=base-run）", out)
        self.assertIn("[对照] node --test：新增失败 0 条，与基线相同 1 条，基线有而本次没有 1 条", out)
        self.assertEqual(json.loads(target.read_text(encoding="utf-8"))["baseline_diff"]["node --test"]["same"], ["old-fail"])

    def test_fresh_flag_runs_for_real_even_with_a_fresh_record(self):
        self._store_pass()
        code, out, _, started, _ = self._run(["--fresh"], test_outputs=GREEN)
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]))
        self.assertNotIn("复用", out)
        self.assertIn("[结果] FULL PASS · run-id=", out)
        self.assertEqual(self.snapshot_mock.call_count, 4, "--fresh 下拿锁前不看结果库：预检前后、拿锁后、测试后各一次")

    def test_stale_record_or_a_selected_run_is_not_reused(self):
        self._store_pass(age=check_all.REUSE_TTL_S + 1)
        code, out, _, started, _ = self._run([], test_outputs=GREEN)
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), "过期的记录不复用")
        self.assertEqual(self.snapshot_mock.call_count, 4, "预检前一次（也是想复用的那一次）+ 预检后、拿锁后、测试后")
        self._store_pass()
        with mock.patch.object(check_all, "_plan", return_value=_canned_plan()):
            code, out, _, started, _ = self._run(["--changed"], test_outputs=GREEN)
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]))
        self.assertIn("[结果] CHANGED PASS", out)
        self.assertNotIn("复用", out)
        self.assertEqual(self.snapshot_mock.call_count, 8, "选测不尝试复用：这一轮取计划前、预检后、拿锁后、测试后四次")

    def test_lock_free_reuse_returns_at_once_when_nothing_changed_since_the_pass(self):
        # 入库记录带全量指纹、现在的全量指纹与它一致：那次通过之后连纯文档都没动过，照旧什么都不做
        self._store_pass(fingerprint_full_post="f" * 64)
        self._patch("_mkdtemp_bounded", side_effect=AssertionError("命中复用时不建工作目录"))
        target = Path(self._scratch.name) / "report.json"
        code, out, calls, started, _ = self._run(["--report-json", str(target)], test_outputs={})
        self.assertEqual((code, calls, started), (0, [], []))
        self.assertNotIn("纯文档有改动", out)
        self.lock_mock.assert_not_called()
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["executed"], report["reused"]), ("FULL_PASS", False, True),
                         "复用报告顶层带 reused: true（机器可读，不必去 reused_from 里找）")

    def test_lock_free_reuse_still_runs_the_preflight_when_only_docs_changed(self):
        # 纯文档不进内容指纹，却是预检的扫描对象：那次通过之后只改了文档，锁前命中不能直接早退
        self._store_pass(fingerprint_full_post="f" * 64)
        self._patch("_full_fingerprint", return_value={"ok": True, "digest": "e" * 64, "head_sha": "c" * 40})
        target = Path(self._scratch.name) / "report.json"
        code, out, calls, started, _ = self._run(["--report-json", str(target)], test_outputs={})
        self.assertEqual((code, started), (0, []), "测试结果仍复用：一个测试进程都不起")
        self.assertTrue(calls, "预检照跑")
        self.assertFalse(any("--test" in call for call in calls))
        self.assertEqual(self.lock_mock.call_count, 1, "预检过了才拿锁，拿锁后的第二次查找命中")
        self.assertIn("纯文档有改动", out)
        self.assertIn("复用 run-id=old-run", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((report["verdict"], report["executed"], report["reused"]), ("FULL_PASS", False, True))
        self.assertTrue(report["preflight"]["ran"], "报告如实记下这次跑过的预检步骤")

    def test_a_docs_change_that_breaks_a_precheck_is_not_covered_by_reuse(self):
        # 文档改动让预检变红：复用的 FULL_PASS 盖不住它，结论是预检失败、锁都不请求
        self._store_pass(fingerprint_full_post="f" * 64)
        self._patch("_full_fingerprint", return_value={"ok": True, "digest": "e" * 64, "head_sha": "c" * 40})
        self.lock_mock.side_effect = AssertionError("预检失败后不应再请求锁")
        code, out, calls, started, _ = self._run([], quick_outputs=[(1, "SyntaxError: boom\n")], test_outputs={})
        self.assertEqual((code, started), (1, []))
        self.assertIn("[结果] FAILED（预检未通过）", out)
        self.assertNotIn("复用 run-id=old-run", out)

    def test_unavailable_full_fingerprint_means_docs_may_have_changed(self):
        # 取不到全量指纹就不知道文档动没动：按「动过」处理（跑预检），不拿不确定的事实早退
        self._store_pass(fingerprint_full_post="f" * 64)
        self._patch("_full_fingerprint", return_value={"ok": False, "digest": None, "error": "git_file_list_failed"})
        target = Path(self._scratch.name) / "report.json"
        code, out, calls, started, _ = self._run(["--report-json", str(target)], test_outputs={})
        self.assertEqual((code, started), (0, []))
        self.assertTrue(calls, "预检照跑")
        self.assertEqual(self.lock_mock.call_count, 1)

    def test_a_record_stored_without_a_usable_full_fingerprint_runs_the_preflight(self):
        # 入库那一刻取不到全量指纹（记成 None）：命中复用时不知道文档动没动，按「动过」处理。
        # 键在而值为 None 与「升级前的记录没有这个键」要分开：后者才沿用旧的快路径
        self._store_pass(fingerprint_full_post=None)
        code, out, calls, started, _ = self._run([], test_outputs={})
        self.assertEqual((code, started), (0, []), "测试结果仍复用：一个测试进程都不起")
        self.assertTrue(calls, "预检照跑")
        self.assertEqual(self.lock_mock.call_count, 1)
        self.assertIn("纯文档有改动", out)

    def test_records_without_a_full_fingerprint_keep_the_old_fast_path(self):
        # 升级前入库的记录没有全量指纹：沿用旧行为（30 分钟内自然过期），不当成「文档动过」
        self._store_pass()
        self._patch("_full_fingerprint", side_effect=AssertionError("没有全量指纹的记录不去取全量指纹"))
        code, out, calls, started, _ = self._run([], test_outputs={})
        self.assertEqual((code, calls, started), (0, [], []))
        self.assertIn("复用 run-id=old-run", out)

    def test_reuse_is_rechecked_once_the_lock_is_acquired(self):
        # 拿锁之前没有可复用的结果；等锁期间别的检查把同一棵树跑绿并入库——拿到锁后再看一次就命中，一个进程都不起
        def acquire_then_store(mode, wait_s):
            self._store_pass(run_id="peer-run")
            return list(self.locks)
        self.lock_mock.side_effect = acquire_then_store
        code, out, calls, started, _ = self._run([], test_outputs={})
        self.assertEqual((code, started), (0, []))
        self.assertFalse(any("--test" in call for call in calls), "命中复用：一个测试进程都不起（预检在锁前已跑完）")
        self.assertIn("复用 run-id=peer-run", out)
        self.assertEqual([lock.released for lock in self.locks], [1, 1], "命中复用也要放掉刚拿到的两把锁")
        self.assertEqual(self.snapshot_mock.call_count, 3, "预检前、预检后、拿锁后（测试没跑，不再取）")

    def test_reuse_requires_the_same_live_suite_scope(self):
        # 调试口在听时缺省摘掉两个真机几何套件。复用要求两次的范围一样：摘过套件的结果不能顶替
        # --allow-live 的真跑，--allow-live 跑出来的结果也不拿去顶替一次缺省范围的检查
        self._patch("live_window_listening", return_value=True)
        key = self._reuse_key()

        def store(run_id, skipped):
            check_all._store_reusable(key, {
                "schema_version": 1, "run_id": run_id, "verdict": "FULL_PASS", "complete": True,
                "skipped_live_suites": skipped, "suites": [], "total_seconds": 3.0,
                "resources": {"node_version": "v0.0.0", "degraded": []}})

        store("default-run", list(check_all.LIVE_SUITES))
        code, out, calls, started, _ = self._run([], test_outputs={})
        self.assertEqual((code, calls, started), (0, [], []), "同样是缺省范围：照常复用")
        self.assertIn("复用 run-id=default-run", out)
        code, out, _, started, _ = self._run(["--allow-live"], test_outputs=GREEN)
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]), "--allow-live 要跑真机套件：摘过套件的结果不能顶替")
        self.assertNotIn("复用", out)
        store("allow-live-run", [])
        code, out, calls, started, _ = self._run(["--allow-live"], test_outputs={})
        self.assertEqual((code, calls, started), (0, [], []), "同样是 --allow-live：照常复用")
        self.assertIn("复用 run-id=allow-live-run", out)
        target = Path(self._scratch.name) / "report.json"
        code, out, _, started, _ = self._run(["--report-json", str(target)], test_outputs=GREEN)
        self.assertEqual(sorted(started), ["node-test", "python-test"], "缺省范围比入库的那次小：不复用，真跑一次")
        self.assertEqual(json.loads(target.read_text(encoding="utf-8"))["skipped_live_suites"], list(check_all.LIVE_SUITES))

    def test_only_a_clean_full_pass_is_stored_for_reuse(self):
        code, *_ = self._run([], test_outputs=GREEN)
        self.assertEqual(code, 0)
        stored = [path.name for path in self.results_dir.glob("*.json")]
        self.assertEqual(stored, [self._reuse_key() + ".json"], "按内容指纹、平台与运行器版本键入")
        record = json.loads((self.results_dir / stored[0]).read_text(encoding="utf-8"))
        self.assertEqual((record["schema"], record["report"]["verdict"], record["report"]["complete"]),
                         (check_all.REUSE_SCHEMA, "FULL_PASS", True))
        self.assertEqual(record["report"]["fingerprint_post"], "d" * 64)
        red = {"node-test": (1, TAP), "python-test": GREEN["python-test"]}
        for label, argv, outputs, plan in (("有失败", [], red, None), ("选测通过", ["--changed"], GREEN, _canned_plan())):
            shutil.rmtree(self.results_dir, ignore_errors=True)
            with mock.patch.object(check_all, "_plan", return_value=plan):
                self._run(argv, test_outputs=outputs)
            with self.subTest(label=label):
                self.assertFalse(self.results_dir.exists(), f"{label}：不入库")
        # 测试期间树被改过：结果作废，同样不入库
        self.snapshot_mock.side_effect = [{"ok": True, "digest": "1" * 64, "head_sha": "c" * 40}] * 3 + [
            {"ok": True, "digest": "2" * 64, "head_sha": "c" * 40}]
        shutil.rmtree(self.results_dir, ignore_errors=True)
        code, *_ = self._run([], test_outputs=GREEN)
        self.assertEqual(code, 1)
        self.assertFalse(self.results_dir.exists(), "作废的结果不入库")

    def test_stored_record_is_the_finalized_report_and_a_reused_one_carries_its_own_duration(self):
        # 总用时与看门狗能力在收尾时才写进报告：入库的必须是收尾后的那一份，不能是初值 0 秒的半成品
        def fake_clock():   # 假时钟：每取一次时间前进 0.5 秒
            ticks = itertools.count(0.0, 0.5)
            return mock.patch.object(check_all, "_monotonic", side_effect=lambda: next(ticks))

        target = Path(self._scratch.name) / "real.json"
        with fake_clock():
            code, *_ = self._run(["--report-json", str(target)], test_outputs=GREEN)
        self.assertEqual(code, 0)
        real = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual((real["reused"], real["executed"]), (False, True), "真跑的报告顶层 reused: false")
        record = json.loads(next(self.results_dir.glob("*.json")).read_text(encoding="utf-8"))
        self.assertEqual(record["report"]["fingerprint_full_post"], "f" * 64, "入库记录带全量指纹，供锁前复用核对纯文档是否改过")
        self.assertGreater(real["total_seconds"], 0.0)
        self.assertEqual((record["report"]["total_seconds"], record["report"]["resources"]["watchdog"],
                          record["report"]["resources"]["degraded"]),
                         (real["total_seconds"], real["resources"]["watchdog"], real["resources"]["degraded"]),
                         "入库的是收尾后的完整报告")
        reused_path = Path(self._scratch.name) / "reused.json"
        with fake_clock():
            code, out, calls, started, _ = self._run(["--report-json", str(reused_path)], test_outputs={})
        self.assertEqual((code, calls, started), (0, [], []))
        reused = json.loads(reused_path.read_text(encoding="utf-8"))
        self.assertEqual(reused["reused_from"]["total_seconds"], real["total_seconds"], "「那次跑了多久」取入库的真实用时")
        self.assertGreater(reused["total_seconds"], 0.0, "复用报告写的是本次自己的用时")
        self.assertNotEqual(reused["total_seconds"], real["total_seconds"])

    def test_an_unwritable_results_directory_never_affects_the_run(self):
        blocker = Path(self._scratch.name) / "blocker"
        blocker.write_text("不是目录", encoding="utf-8")
        patcher = mock.patch.object(check_all._runtime, "results_dir_path", return_value=blocker / "results")
        patcher.start()
        self.addCleanup(patcher.stop)
        code, out, _, started, _ = self._run([], test_outputs=GREEN)
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]))
        self.assertIn("[结果] FULL PASS · run-id=", out)

    def test_write_timings_forces_a_real_run_and_writes_the_table_from_this_run(self):
        self._store_pass()
        table = Path(self._scratch.name) / "check_timings.json"
        self._patch("TIMINGS_PATH", new=table)
        inner = _fake_popen(GREEN)

        def popen(cmd, cwd, stdout, stderr, env, creationflags):
            if _is_python_test(cmd) and env.get("ZUSAGE_PY_PROFILE_OUT"):
                profile = Path(env["ZUSAGE_PY_PROFILE_OUT"])
                profile.write_text(json.dumps([["test_model_load.A.test_1", 250.0], ["test_model_load.A.test_2", 50.0]]),
                                   encoding="utf-8")
            return inner[0](cmd, cwd, stdout, stderr, env, creationflags)
        code, out = self._main(["--write-timings"], popen)
        self.assertEqual(code, 0)
        self.assertIn("[耗时表] 已用本次实测重写 scripts/check_timings.json（1 个文件）", out)
        self.assertNotIn("复用", out, "--write-timings 要的是本次实测，不复用也不入库")
        self.lock_mock.assert_called_once()
        self.assertEqual(json.loads(table.read_text(encoding="utf-8"))["python"], {"test_model_load.py": 300.0})

    def test_baseline_that_cannot_be_loaded_is_a_usage_error_before_anything_starts(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("基线读不了时不应起任何子进程")
        self.lock_mock.side_effect = AssertionError("基线读不了时不应拿锁")
        bad = Path(self._scratch.name) / "bad.json"
        bad.write_text('{"suites": "nope"}', encoding="utf-8")
        for path in (Path(self._scratch.name) / "missing.json", bad):
            with self.subTest(path=path.name), contextlib.redirect_stderr(io.StringIO()) as err:
                self.assertEqual(check_all.main(["--baseline", str(path)], popen=forbidden), 2)
            self.assertIn("--baseline 读不了", err.getvalue())

    def test_baseline_comparison_reports_new_same_and_gone_without_changing_the_verdict(self):
        baseline = Path(self._scratch.name) / "baseline.json"
        baseline.write_text(json.dumps({"run_id": "base-run", "suites": [
            {"name": "node --test", "failed_names": ["second fails", "gone-case", "crashed case", "parent-suite"]},
            {"name": "python -m unittest", "failed_names": []}]}), encoding="utf-8")
        target = Path(self._scratch.name) / "report.json"
        red = {"node-test": (1, TAP), "python-test": GREEN["python-test"]}
        code, out, _, _, _ = self._run(["--baseline", str(baseline), "--report-json", str(target)], test_outputs=red)
        self.assertEqual(code, 1, "对照只做比较：有失败仍是非零")
        self.assertIn(f"[对照] 与基线 {baseline}（run-id=base-run）", out)
        self.assertIn("[对照] node --test：新增失败 1 条，与基线相同 2 条，基线有而本次没有 2 条", out)
        self.assertIn("    + /r/tests/d.test.cjs", out)
        self.assertIn("[对照] python -m unittest：新增失败 0 条，与基线相同 0 条，基线有而本次没有 0 条", out)
        self.assertIn("[结果] FAILED", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(report["baseline_diff"]["node --test"],
                         {"new": ["/r/tests/d.test.cjs"], "same": ["crashed case", "second fails"],
                          "gone": ["gone-case", "parent-suite"], "truncated": False, "missing_in_baseline": False})

    def test_rerun_failed_replays_located_node_files_and_keeps_the_first_verdict(self):
        self._patch("_probe_junit", return_value=True)
        reruns = []
        popen = self._junit_popen(reruns, lambda name: (0, GREEN["node-test"][1]) if "overlay-tps-chip" in name else (1, TAP))
        target = Path(self._scratch.name) / "report.json"
        code, out = self._main(["--rerun-failed", "--report-json", str(target)], popen)
        self.assertEqual(code, 1, "复跑只定责，不改首跑的结论与退出码")
        self.assertEqual([cmd[1:] for cmd in reruns],
                         [["--test", "--test-reporter=tap", "tests/overlay-speed-slot.test.cjs"],
                          ["--test", "--test-reporter=tap", "tests/overlay-tps-chip.test.cjs"]])
        self.assertIn("    失败所在文件：tests/overlay-speed-slot.test.cjs（1 条），tests/overlay-tps-chip.test.cjs（1 条）", out)
        # 夹具里运行器汇总报 3 条失败，junit 按文件数出 2 条：差的那条要点明，不猜原因，也不让人以为文件清单是全的
        self.assertIn("    （按文件共数出 2 条，套件行是 3 条：差的 1 条没能按文件定位，用例名见上）", out)
        self.assertIn("[复跑] tests/overlay-speed-slot.test.cjs：首跑失败 1 条，复跑仍红（3 条）→ 稳定失败", out)
        self.assertIn("[复跑] tests/overlay-tps-chip.test.cjs：首跑失败 1 条，复跑通过 → 偶发", out)
        self.assertIn("[复跑] 1 个文件复跑通过（偶发），1 个仍红，0 个没跑成；结论以上面这一行为准，偶发转绿的也照常披露", out)
        self.assertIn("[结果] FAILED（nonzero-exit）", out)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(report["verdict"], "FAILED")
        self.assertEqual(report["suites"][0]["failed_files"],
                         [{"file": "tests/overlay-speed-slot.test.cjs", "failures": 1},
                          {"file": "tests/overlay-tps-chip.test.cjs", "failures": 1}])
        self.assertEqual([(item["file"], item["first_failures"], item["rerun_ok"]) for item in report["rerun"]["node"]],
                         [("tests/overlay-speed-slot.test.cjs", 1, False), ("tests/overlay-tps-chip.test.cjs", 1, True)])

    def test_rerun_failed_replays_python_failures_through_the_runner(self):
        seen = []
        base = _fake_popen({"node-test": GREEN["node-test"]})

        def popen(cmd, cwd, stdout, stderr, env, creationflags):
            if _is_python_test(cmd):
                seen.append(cmd)
                stdout.write(_unittest_red("test_token_rate", "test_speed_history") if len(seen) == 1
                             else _unittest_red("test_speed_history"))
                stdout.flush()
                return _FakeProc(1)
            return base[0](cmd, cwd, stdout, stderr, env, creationflags)
        code, out = self._main(["--rerun-failed"], popen)
        self.assertEqual(code, 1)
        self.assertEqual(seen[1], [sys.executable, "-B", "-c", check_all._PY_RUNNER,
                                   "tests/test_speed_history.py", "tests/test_token_rate.py"], "复跑只跑定位到的两个文件")
        self.assertIn("    失败所在文件：tests/test_speed_history.py（1 条），tests/test_token_rate.py（1 条）", out)
        self.assertNotIn("按文件共数出", out, "按文件数出的条数与套件失败数一致时不加这行说明")
        self.assertIn("[复跑] tests/test_speed_history.py：首跑失败 1 条，复跑仍红（1 条）→ 稳定失败", out)
        self.assertIn("[复跑] tests/test_token_rate.py：首跑失败 1 条，复跑通过 → 偶发（同批其它文件仍红）", out)

    def test_rerun_failed_does_nothing_without_failures_or_without_a_location(self):
        target = Path(self._scratch.name) / "green.json"
        code, out, _, started, _ = self._run(["--rerun-failed", "--report-json", str(target)], test_outputs=GREEN)
        self.assertEqual((code, len(started)), (0, 2), "首跑没有失败就不复跑")
        self.assertNotIn("[复跑]", out)
        self.assertIsNone(json.loads(target.read_text(encoding="utf-8"))["rerun"])
        red = {"node-test": (1, TAP), "python-test": GREEN["python-test"]}
        # 上一轮全绿的结果刚入库：不加 --fresh 会被复用，这里要看的是真跑
        code, out, _, started, _ = self._run(["--rerun-failed", "--fresh", "--report-json", str(target)], test_outputs=red)
        self.assertEqual((code, len(started)), (1, 2), "目标 Node 不支持 junit、定位不到文件：如实说明，不复跑")
        self.assertIn("未能把失败定位到文件", out)
        self.assertIn("[复跑] 没有定位到失败的文件，未复跑", out)
        rerun = json.loads(target.read_text(encoding="utf-8"))["rerun"]
        self.assertEqual((rerun["node"], rerun["python"], rerun["note"]), ([], [], "没有定位到失败的文件，未复跑"))

    def test_report_carries_the_overlay_refinement_of_the_plan(self):
        plan = dict(_canned_plan(), refine={"changed_parts": ["05-beta.js"], "selected": 3, "excluded": 1},
                    refined_out_node=["tests/live-window-lock.test.cjs"])
        target = Path(self._scratch.name) / "refined.json"
        with mock.patch.object(check_all, "_plan", return_value=plan):
            code, out, _, started, _ = self._run(["--changed", "--report-json", str(target)], test_outputs=GREEN)
        self.assertEqual((code, sorted(started)), (0, ["node-test", "python-test"]))
        selection = json.loads(target.read_text(encoding="utf-8"))["selection"]
        self.assertEqual((selection["refined_out_node"], selection["refine"]["excluded"]),
                         (["tests/live-window-lock.test.cjs"], 1))
        with mock.patch.object(check_all, "_plan", return_value=_canned_plan()):
            code, _, _, _, _ = self._run(["--changed", "--report-json", str(target)], test_outputs=GREEN)
        self.assertEqual(json.loads(target.read_text(encoding="utf-8"))["selection"]["refined_out_node"], [],
                         "计划里没有细化键时按「没细化」记，不报错")

    def test_selected_python_files_are_sharded_and_a_missing_shard_is_incomplete(self):
        plan = _canned_plan("CHANGED", python=("tests/test_model_load.py", "tests/test_deploy_hot.py"))
        patcher = mock.patch.object(check_all._runtime, "compute_python_jobs", return_value={
            "jobs": 2, "recommended": 2, "clamped": False, "reason": "two shards for tests"})
        patcher.start()
        self.addCleanup(patcher.stop)
        with mock.patch.object(check_all, "_plan", return_value=plan):
            code, out, calls, started, _ = self._run(["--changed"], test_outputs=GREEN)
        self.assertEqual(code, 0)
        self.assertEqual(sorted(cmd[4:] for cmd in calls if _is_python_test(cmd)),
                         [["tests/test_deploy_hot.py"], ["tests/test_model_load.py"]])
        self.assertEqual(sorted(started), ["node-test", "python-test", "python-test"])
        self.assertIn("python=2 片", out)
        self.assertIn("[通过] python -m unittest：共 2，失败 0", out, "各片计数合并后与单进程一致")
        real_stage = check_all._run_stage

        def drop_a_shard(steps, *args, **kwargs):
            return [None if record is not None and record["stem"] == "python-test-02" else record
                    for record in real_stage(steps, *args, **kwargs)]
        self._patch("_run_stage", side_effect=drop_a_shard)
        with mock.patch.object(check_all, "_plan", return_value=plan):
            code, out, _, _, _ = self._run(["--changed"], test_outputs=GREEN)
        self.assertEqual(code, 1, "缺一片即整套不完整，不能拿已跑的那片充数")
        self.assertIn("[失败] python -m unittest：共 1，失败 0", out)
        self.assertIn("受控分 1/2 批执行", out)
        self.assertIn("[结果] FAILED（未全部执行）", out)
        self.assertNotIn("CHANGED PASS", out)

    def test_report_names_both_locks_and_sums_the_time_spent_waiting(self):
        self.locks[0].waited_seconds, self.locks[1].waited_seconds = 3.0, 2.0
        target = Path(self._scratch.name) / "report.json"
        code, out, _, _, _ = self._run(["--report-json", str(target)], test_outputs=GREEN)
        self.assertEqual(code, 0)
        report = json.loads(target.read_text(encoding="utf-8"))
        self.assertEqual(report["resources"]["lock_waited_seconds"], 5.0)
        self.assertEqual((report["resources"]["machine_lock_file"], report["resources"]["lock_file"]),
                         ("zusage-check-heavy.lock", "zusage-check-heavy.lock"))
        self.assertIn(" · 等锁 5.0s", out)
        self.assertEqual((report["executed"], report["reused_from"], report["baseline_diff"], report["rerun"]),
                         (True, None, None, None))


class CheckAllPythonRunnerParityTests(unittest.TestCase):
    """选测用的 Python 运行器必须与全量 discover 同一条导入路径、同一套夹具语义。"""

    @staticmethod
    def _module_source(trace, mark):
        return ("import pathlib, unittest\n"
                "TRACE = pathlib.Path(" + repr(str(trace)) + ")\n"
                "def setUpModule():\n"
                "    TRACE.open('a').write('setup " + mark + ":' + __name__ + chr(10))\n"
                "class T(unittest.TestCase):\n"
                "    def test_one(self):\n"
                "        TRACE.open('a').write('case " + mark + "' + chr(10))\n"
                "def tearDownModule():\n"
                "    TRACE.open('a').write('teardown " + mark + "' + chr(10))\n")

    def test_selected_runner_matches_discover_module_identity_and_fixtures(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "tests").mkdir()
            trace = root / "trace.txt"
            for name, mark in (("test_alpha.py", "alpha"), ("test_beta.py", "beta")):
                (root / "tests" / name).write_text(self._module_source(trace, mark), encoding="utf-8")
            env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", PYTHONUTF8="1")
            common = dict(cwd=str(root), env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=60, creationflags=NO_WINDOW)
            full = subprocess.run([sys.executable, "-B", "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"], **common)
            full_trace = trace.read_text(encoding="utf-8").splitlines()
            trace.write_text("", encoding="utf-8")
            both = subprocess.run([sys.executable, "-B", "-c", check_all._PY_RUNNER, "tests/test_alpha.py", "tests/test_beta.py"], **common)
            self.assertEqual((full.returncode, both.returncode), (0, 0), (full.stderr, both.stderr))
            self.assertEqual(trace.read_text(encoding="utf-8").splitlines(), full_trace, "模块名、夹具与用例顺序必须与全量一致")
            self.assertEqual(full_trace, ["setup alpha:test_alpha", "case alpha", "teardown alpha",
                                          "setup beta:test_beta", "case beta", "teardown beta"])
            ran = re.compile(r"^Ran (\d+) tests?", re.M)
            self.assertEqual(ran.search(both.stderr.decode("utf-8")).group(1), ran.search(full.stderr.decode("utf-8")).group(1))
            # 失败照常冒出来：退出码非零、失败名可被 parse_unittest 解析
            (root / "tests" / "test_beta.py").write_text(
                "import unittest\nclass T(unittest.TestCase):\n    def test_bad(self):\n        self.fail('boom')\n", encoding="utf-8")
            bad = subprocess.run([sys.executable, "-B", "-c", check_all._PY_RUNNER, "tests/test_beta.py"], **common)
            self.assertEqual(bad.returncode, 1)
            total, failed, _skipped, names = check_all.parse_unittest(bad.stderr.decode("utf-8"))
            self.assertEqual((total, failed), (1, 1))
            # 括号里的限定名各版本不同：3.8 只到类（test_beta.T），3.11 起带方法名
            self.assertRegex(names[0], r"^FAIL: test_bad \(test_beta\.T(\.test_bad)?\)$")

    def test_profile_runner_only_adds_timing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "tests").mkdir()
            (root / "tests" / "test_alpha.py").write_text(
                "import unittest\nclass T(unittest.TestCase):\n    def test_one(self):\n        self.assertEqual(sorted([2, 1]), [1, 2])\n", encoding="utf-8")
            out = root / "timings.json"
            env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1", ZUSAGE_PY_PROFILE_OUT=str(out))
            timed = subprocess.run([sys.executable, "-B", "-c", check_all._PY_RUNNER, "tests/test_alpha.py"], cwd=str(root), env=env,
                                   stdin=subprocess.DEVNULL, capture_output=True, timeout=60, creationflags=NO_WINDOW)
            self.assertEqual(timed.returncode, 0, timed.stderr)
            self.assertEqual(json.loads(out.read_text(encoding="utf-8")), [["test_alpha.T.test_one", mock.ANY]])
            self.assertIn(b"Ran 1 test", timed.stderr)


class CheckAllStageTests(_HandlerLeakGuard, unittest.TestCase):
    """预检 DAG 的调度引擎（真实轻量子进程）：有界并发、失败后不再启动新步骤、已启动的等它结束。"""

    def setUp(self):
        super().setUp()
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(_cleanup_tempdir, self._tmp)
        self._patch("_install_terminate_handlers")

    @staticmethod
    def _step(tag, body):
        return ("测试", tag, [sys.executable, "-B", "-c", body], "step-" + tag)

    def test_a_failure_stops_launching_but_lets_started_steps_finish(self):
        # 时序断言按「大余量」设计：CI runner 负载下 sleep 会被拉长数倍，绝对上限会随机翻红。
        # 快步 0.1s、失败步与占槽步各 1.2s——失败落地前腾出的槽位被占槽步占住，never-3 才会被 halt 挡住。
        steps = [self._step("quick-ok", "print('quick-ok')"),                                  # 0：先启动，秒完
                 self._step("fails-late", "import time; time.sleep(1.2); raise SystemExit(3)"),  # 1：同时启动，晚失败
                 self._step("slot-holder", "import time; time.sleep(1.2)"),                      # 2：0.1s 时接过快步的槽位
                 self._step("never-3", "print('never-3')")]                                      # 3：失败后不该再启动
        records = check_all._run_stage(steps, 2, subprocess.Popen, self._tmp.name)
        self.assertEqual([r is not None for r in records], [True, True, True, False])
        self.assertEqual((records[0]["code"], records[1]["code"]), (0, 3))
        self.assertEqual(check_all.decode_output(records[0]["log"].read_bytes()).strip(), "quick-ok",
                         "先失败的不打断已启动的步骤：快步跑到了自己的输出")
        self.assertGreater(records[1]["seconds"], 1.0, "sleep 下限（sleep 只会超不会少）")
        self.assertLess(records[0]["seconds"], records[1]["seconds"],
                        "同批启动里 0.1s 与 1.2s 的差距远大于调度噪声：耗时是各自的起止")

    def test_stage_never_exceeds_its_concurrency_limit(self):
        # 每个进程进来时数一数房间里已经有几个人（live- 前缀的文件），把自己的号码留在日志里，走的时候带走自己的文件
        live = Path(self._tmp.name) / "live"
        live.mkdir()
        body = ("import os, time\n"
                "d = " + repr(str(live)) + "\n"
                "n = len([f for f in os.listdir(d) if f.startswith('live-')]) + 1\n"
                "mine = os.path.join(d, 'live-%d' % os.getpid())\n"
                "open(mine, 'w').close()\n"
                "try:\n"
                "    time.sleep(0.25)\n"
                "    print(n)\n"
                "finally:\n"
                "    os.remove(mine)\n")
        steps = [self._step("c%d" % i, body) for i in range(6)]
        records = check_all._run_stage(steps, 2, subprocess.Popen, self._tmp.name)
        self.assertEqual([r["code"] if r else None for r in records], [0] * 6)
        numbers = [int(check_all.decode_output(r["log"].read_bytes()).strip()) for r in records]
        self.assertEqual(max(numbers), 2, "同时最多 2 个进程")
        # 房间从空开始（有人看到自己是第一个人）。谁先到不构成契约：重负载下进程启动顺序会抖，上限才是守护点
        self.assertEqual(min(numbers), 1)

    def test_spawn_error_is_recorded_without_raising_in_precheck_mode(self):
        steps = [("测试", "nope", [str(Path(self._tmp.name) / "no-such-binary"), "--x"], "missing")]
        records = check_all._run_stage(steps, 1, subprocess.Popen, self._tmp.name, stop_on_fail=True)
        self.assertEqual(records[0]["reason"], "spawn-error")
        self.assertIsNone(records[0]["code"])
        self.assertIn("子进程没能启动", records[0]["output"])
        with self.assertRaises(OSError):
            check_all._run_stage(steps, 1, subprocess.Popen, self._tmp.name, stop_on_fail=False)

    def test_deadline_terminates_the_step_tree(self):
        step = self._step("sleepy", "import time; time.sleep(30)")
        began = time.monotonic()
        records = check_all._run_stage([step], 1, subprocess.Popen, self._tmp.name, deadline=time.monotonic() + 0.3)
        self.assertEqual(records[0]["reason"], "超过时限")
        self.assertNotEqual(records[0]["code"], 0)
        self.assertLess(time.monotonic() - began, 10, "到点即整树终止，不等 30 秒")

    def test_per_step_timeout_terminates_the_step_tree(self):
        step = self._step("sleepy", "import time; time.sleep(30)")
        began = time.monotonic()
        records = check_all._run_stage([step], 1, subprocess.Popen, self._tmp.name,
                                       step_timeouts={0: 0.3})
        self.assertEqual(records[0]["reason"], "超过单步时限 0.3 秒")
        self.assertNotEqual(records[0]["code"], 0)
        self.assertLess(time.monotonic() - began, 10)

    def test_per_step_timeout_stops_starting_pending_steps(self):
        steps = [self._step("sleepy", "import time; time.sleep(30)"),
                 self._step("must-not-start", "pass")]
        records = check_all._run_stage(steps, 1, subprocess.Popen, self._tmp.name,
                                       step_timeouts={0: 0.3})
        self.assertEqual(records[0]["reason"], "超过单步时限 0.3 秒")
        self.assertIsNone(records[1])

    def test_per_step_timeout_can_leave_independent_steps_running(self):
        steps = [self._step("sleepy", "import time; time.sleep(30)"),
                 self._step("independent", "pass")]
        records = check_all._run_stage(steps, 1, subprocess.Popen, self._tmp.name,
                                       stop_on_fail=False, step_timeouts={0: 0.3},
                                       halt_on_step_timeout=False)
        self.assertEqual(records[0]["reason"], "超过单步时限 0.3 秒")
        self.assertEqual(records[1]["code"], 0)

    @unittest.skipIf(os.name == "nt", "受控进程组是 POSIX 专属")
    def test_owned_process_group_is_killed_even_after_the_root_exits(self):
        # 根自己先退出、孙进程被过继给 launchd：按进程表已认不出它，独占进程组仍能整组清掉
        pid_file = Path(self._tmp.name) / "grandchild.pid"
        script = ("import subprocess, sys\n"
                  "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
                  "open(" + repr(str(pid_file)) + ", 'w').write(str(p.pid))\n")
        proc, job, note = check_all._spawn([sys.executable, "-B", "-c", script], None)
        self.addCleanup(lambda: _forget(pid_file))
        self.assertTrue(getattr(proc, "_zu_own_group", False), "真实子进程必须独占进程组")
        self.assertEqual((job, note), (None, None))
        self.assertEqual(proc.wait(timeout=15), 0, "根正常退出")
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and not (pid_file.exists() and pid_file.read_text().strip()):
            time.sleep(0.05)
        grandchild = int(pid_file.read_text().strip())
        _assert_alive(grandchild)
        check_all.kill_tree(proc, None)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            try:
                os.kill(grandchild, 0)
            except ProcessLookupError:
                break
            time.sleep(0.05)
        with self.assertRaises(ProcessLookupError):
            os.kill(grandchild, 0)
        # 与本次启动无关的进程不受影响
        bystander = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])

        def _reap(proc):
            proc.kill()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
        self.addCleanup(_reap, bystander)   # 只 kill 不 wait 会留下短命僵尸，ResourceWarning 刷屏
        check_all.kill_tree(proc, None)
        self.assertIsNone(bystander.poll(), "整组清理只碰本次专用进程组")


class CheckAllWindowsSpawnTests(_HandlerLeakGuard, unittest.TestCase):
    """Windows 受控启动分支（假对象驱动，本机是 macOS 真机未验证）：挂入/恢复失败要降级重启，
    中途被打断要就地终止挂起进程并关掉 Job，不能漏下永远挂起的孤儿。"""

    def _nt(self, job, resume=None):
        patcher = mock.patch.object(check_all.os, "name", "nt")
        patcher.start()
        self.addCleanup(patcher.stop)
        for target, value in (("WinJobObject", lambda: job), ("CREATE_SUSPENDED", 0x4)):
            patcher = mock.patch.object(check_all._runtime, target, value, create=True)
            patcher.start()
            self.addCleanup(patcher.stop)
        if resume is not None:
            patcher = mock.patch.object(check_all._runtime, "resume_suspended_process", resume)
            patcher.start()
            self.addCleanup(patcher.stop)

    def _spawn_windows(self, procs):
        """让 _spawn 走「真实」分支：注入的 popen 工厂顶替 subprocess.Popen（popen is subprocess.Popen 才算真实通道）。
        返回 (事件, popen, 已建进程)。"""
        events, created = [], []

        def popen(cmd, cwd, env, creationflags, stdout=None, stderr=None):
            events.append(("spawn", creationflags))
            proc = procs.pop(0)
            created.append(proc)
            return proc
        patcher = mock.patch.object(check_all.subprocess, "Popen", popen)
        patcher.start()
        self.addCleanup(patcher.stop)
        return events, popen, created

    def test_resume_failure_restarts_plain_and_reports_the_note(self):
        job = _FakeJob()
        self._nt(job, resume=lambda handle, pid: (False, "resume-boom"))
        events, popen, created = self._spawn_windows([_HandleProc(pid=4321), _HandleProc(pid=4322)])
        proc, job_out, note = check_all._spawn(["node", "-v"], None, popen)
        self.assertIs(proc, created[1], "恢复失败后按普通方式重启")
        self.assertIsNone(job_out)
        self.assertIn("恢复失败：resume-boom", note)
        self.assertEqual(created[0].kills, 1, "还停在暂停态的进程被终止，不存在逃逸")
        self.assertEqual(job.events, [("assign", 4321), ("terminate",)])
        self.assertEqual([flags for _label, flags in events], [check_all._NO_WINDOW | 0x4, check_all._NO_WINDOW],
                         "第一次挂起态启动，重启走普通通道")

    def test_missing_process_handle_degrades_instead_of_crashing(self):
        job = _FakeJob()
        self._nt(job, resume=lambda handle, pid: (True, "unreachable"))
        events, popen, created = self._spawn_windows([_HandleProc(with_handle=False), _HandleProc(pid=4322)])
        proc, _job_out, note = check_all._spawn(["node", "-v"], None, popen)
        self.assertIs(proc, created[1])
        self.assertIn("拿不到进程句柄", note)
        self.assertEqual(job.events, [("terminate",)], "没有句柄就恢复不了：根本不该去挂入")
        self.assertEqual(created[0].kills, 1)

    def test_interrupt_during_attach_terminates_the_suspended_process_and_closes_the_job(self):
        job = _FakeJob()

        def resume(_handle, _pid):
            raise KeyboardInterrupt
        self._nt(job, resume=resume)
        events, popen, created = self._spawn_windows([_HandleProc(pid=4321)])
        with self.assertRaises(KeyboardInterrupt):
            check_all._spawn(["node", "-v"], None, popen)
        self.assertEqual(len(created), 1, "中断后不再重启新进程")
        self.assertEqual(created[0].kills, 1, "挂起进程就地终止，不留永远挂起的孤儿")
        self.assertEqual(job.events, [("assign", 4321), ("terminate",)])


class CheckAllWatchdogTests(_HandlerLeakGuard, unittest.TestCase):
    """看门狗的纯函数与 --guard：单条命令放进看门狗里跑，排查挂死 / 失控的测试文件。"""

    def _guard(self, argv, proc=None, table=False, clock=None):
        """table=False 表示不碰 ps_table 与 _sleep（跑真实进程的用例）。返回 (退出码, stdout, stderr, [(命令, cwd)])。"""
        out, err, cmds = io.StringIO(), io.StringIO(), []

        def popen(cmd, cwd, env, creationflags):
            cmds.append((cmd, cwd))
            return proc
        if table is not False:
            self._patch("ps_table", return_value=table)
            self._patch("_sleep", side_effect=_sleep_guard())
        if clock is not None:
            self._patch("_monotonic", side_effect=clock)
        self._patch("_install_terminate_handlers")   # 单测跑在测试进程里：不真给它装信号处理器
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = check_all.main(argv, **({"popen": popen} if proc is not None else {}))
        return code, out.getvalue(), err.getvalue(), cmds

    def test_family_follows_parent_links_and_ignores_strangers(self):
        self.assertEqual([pid for pid, _, _ in check_all.ps_family(WATCH_TABLE, RUNNER)], [RUNNER, CHILD, GRANDCHILD])
        self.assertEqual(check_all._fattest(WATCH_TABLE, RUNNER)[0], GRANDCHILD)
        self.assertIsNone(check_all._fattest(WATCH_TABLE, 42), "树里一个进程都没有")
        self.assertEqual(check_all.ps_family([], RUNNER), [])

    def test_descendants_exclude_the_root_by_pid_not_by_position(self):
        # 根在采样之后自己退了：表里没有它，第一项就是真后代，不能被当成根漏掉
        self.assertEqual(check_all.ps_descendants(WATCH_TABLE, RUNNER),
                         [(CHILD, 300_000, "node a.test.cjs"), (GRANDCHILD, 2_600_000, "node --test-name-pattern=x b.test.cjs")])
        gone = WATCH_TABLE[1:]
        self.assertEqual([pid for pid, _, _ in check_all.ps_descendants(gone, RUNNER)], [CHILD, GRANDCHILD])

    def test_family_returns_on_a_pid_reuse_cycle(self):
        # pid 复用可能让一张快照里出现环：根的父是 X、X 的父是孙、孙的父是子、子的父又是根。见过的 pid 不再入栈。
        # 放进线程里跑并限时：写坏了是死循环，用例要红而不是把整个测试进程挂死
        cycle = [(RUNNER, 900, 10, "runner"), (CHILD, RUNNER, 300_000, "child"),
                 (GRANDCHILD, CHILD, 2_600_000, "grandchild"), (900, GRANDCHILD, 5, "reused")]
        done = []

        def run():
            done.append([pid for pid, _, _ in check_all.ps_family(cycle, RUNNER)])

        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        thread.join(timeout=5)
        self.assertFalse(thread.is_alive(), "ps_family 在有环的进程表上没有返回")
        self.assertEqual(done, [[RUNNER, CHILD, GRANDCHILD, 900]])

    def test_windows_has_no_process_table_so_the_watchdog_stays_out(self):
        # 文档写「只在 macOS / Linux 生效」：Windows 上根本不去起 ps，而不是起了再失败
        with mock.patch.object(check_all.os, "name", "nt"), mock.patch.object(check_all.subprocess, "run") as run:
            self.assertIsNone(check_all.ps_table())
        run.assert_not_called()

    @unittest.skipIf(os.name == "nt", "ps_table 是 POSIX 专用（Windows 恒返回 None，不走 ps 解析）")
    def test_process_table_keeps_the_first_row_per_pid(self):
        # 命令文本里带换行时 ps 把它拆到下一行，续行若恰好长得像进程行就与原 pid 重复：同一 pid 只认第一次出现的
        text = (f"{RUNNER} 1 50 node a.test.cjs\n"
                f"{CHILD} {RUNNER} 300000 node 'two\n"
                f"{CHILD} {RUNNER} 999999 lines' test.cjs\n")
        proc = types.SimpleNamespace(returncode=0, stdout=text.encode("utf-8"), stderr=b"")
        with mock.patch.object(check_all.subprocess, "run", return_value=proc):
            rows = check_all.ps_table()
        self.assertEqual([(row[0], row[2]) for row in rows], [(RUNNER, 50), (CHILD, 300000)])

    def test_guard_reports_spawn_degradation_on_stderr(self):
        # --guard 的看门狗能力降级（如挂不上 Job Object）也要说出去，不能静默失去内存防护
        proc = _FakeProc(0)
        with mock.patch.object(check_all, "_spawn", return_value=(proc, None, "Windows Job Object 不可用（测试注入）")):
            code, _, err, _ = self._guard(["--guard", "--", "echo", "hi"], proc=proc)
        self.assertEqual(code, 0)
        self.assertIn("[注意] Windows Job Object 不可用（测试注入）", err)

    def test_guard_rejects_a_non_positive_memory_cap_and_a_negative_timeout(self):
        # --mem-mb 0 或负数会让看门狗见谁都杀，--timeout 负数立即超时：都是误用，按用法错误拒绝，不起任何子进程
        def forbidden(*_args, **_kwargs):
            raise AssertionError("参数非法时不应启动被守护的命令")
        self._patch("_install_terminate_handlers")   # 用法错误也是直调 main()：同样不给测试进程装信号处理器
        cases = [(["--mem-mb", "0", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "必须是正整数"),
                 (["--mem-mb", "-5", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "必须是正整数"),
                 (["--mem-mb", "abc", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "必须是正整数"),
                 (["--timeout", "-5", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "非负的有限秒数"),
                 (["--timeout", "nan", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "非负的有限秒数"),
                 (["--timeout", "inf", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "非负的有限秒数")]
        for argv, message in cases:
            with self.subTest(argv=argv), contextlib.redirect_stderr(io.StringIO()) as err, self.assertRaises(SystemExit) as raised:
                check_all.main(argv, popen=forbidden)
            self.assertEqual((raised.exception.code, "usage:" in err.getvalue(), message in err.getvalue()), (2, True, True))
        # 边界值照常接受：--timeout 0 表示不限
        code, _, _, _ = self._guard(["--timeout", "0", "--guard", "--", "node", "--test", "tests/x.test.cjs"], _FakeProc(7))
        self.assertEqual(code, 7)

    @unittest.skipIf(os.name == "nt", "看门狗只在 POSIX 生效")
    def test_real_process_table_finds_this_process(self):
        row = next(row for row in check_all.ps_table() if row[0] == os.getpid())
        self.assertEqual(row[1], os.getppid())
        self.assertGreater(row[2], 0)

    def test_guard_passes_through_the_command_and_its_exit_code(self):
        code, out, err, cmds = self._guard(["--guard", "--", "node", "--test", "tests/x.test.cjs"], _FakeProc(7))
        self.assertEqual(code, 7)
        self.assertEqual(cmds, [(["node", "--test", "tests/x.test.cjs"], str(ROOT))])
        self.assertEqual((out, err), ("", ""))

    def test_guard_reports_a_runaway_descendant_and_exits_3(self):
        killed, recorder = _kill_recorder()
        proc = _LiveProc(RUNNER)
        with recorder:
            code, _, err, _ = self._guard(["--mem-mb", "512", "--guard", "--", "node", "--test", "b.test.cjs"],
                                          proc, table=WATCH_TABLE)
        self.assertEqual(code, 3, "文档写明的退出码是 3（不能拿常量和它自己比）")
        self.assertIn("[看门狗] pid 700003 常驻内存 2539 MB 超过上限 512 MB", err)
        self.assertEqual({CHILD, GRANDCHILD} - set(killed), set())
        self.assertTrue(proc.killed)

    def test_guard_stops_a_command_that_outlives_the_timeout(self):
        killed, recorder = _kill_recorder()
        proc = _LiveProc(RUNNER)
        with recorder:   # 时钟每次读前进 10 秒：--timeout 1 在第一次看门时就到期
            code, _, err, _ = self._guard(["--timeout", "1", "--guard", "--", "node", "--test", "b.test.cjs"],
                                          proc, table=WATCH_TABLE, clock=itertools.count(1000.0, 10.0).__next__)
        self.assertEqual((code, proc.killed), (3, True))
        self.assertIn("超过时限", err)
        self.assertEqual({CHILD, GRANDCHILD} - set(killed), set())

    @unittest.skipIf(os.name == "nt", "看门狗只在 POSIX 生效")
    def test_sigterm_sweeps_the_guarded_command_tree(self):
        # CI 取消、超时包装、kill 默认发 SIGTERM：它不进 Python 的异常机制，不处理的话被守护的命令整树成为孤儿
        proc = subprocess.Popen([sys.executable, "-B", str(ROOT / "scripts" / "check_all.py"), "--guard", "--", "sleep", "30"],
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        child = None
        try:
            child = _wait_for_child(proc.pid, "sleep 30")
            self.assertIsNotNone(child, "被守护的命令没有起来")
            os.kill(proc.pid, signal.SIGTERM)
            self.assertNotEqual(proc.wait(timeout=10), 0, "被中断的 --guard 不能报成功")
            deadline = time.monotonic() + 5   # 父进程退出后由 launchd 收尸：僵尸消失前 os.kill(pid, 0) 仍会成功
            while time.monotonic() < deadline:
                try:
                    os.kill(child, 0)
                except ProcessLookupError:
                    break
                time.sleep(0.05)
            with self.assertRaises(ProcessLookupError):
                os.kill(child, 0)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            if child is not None:   # 断言失败走到这里时 check_all 已被杀、来不及收拾：别把 sleep 30 留成孤儿
                try:
                    os.kill(child, signal.SIGKILL)
                except ProcessLookupError:
                    pass

    def test_guard_interrupt_terminates_the_command_tree_before_raising(self):
        # 只送到本进程的 Ctrl-C 到不了被守护的命令：先把它整树收干净再把 KeyboardInterrupt 抛出去。
        # --guard 排查的本来就是疑似失控的测试，排查的人按 Ctrl-C 正是不想让它接着跑
        killed, recorder = _kill_recorder()
        proc = _InterruptedProc(RUNNER, raise_at=2)
        with recorder, self.assertRaises(KeyboardInterrupt):
            self._guard(["--guard", "--", "node", "--test", "a.test.cjs b.test.cjs"], proc, table=WATCH_TABLE)
        self.assertEqual({CHILD, GRANDCHILD} - set(killed), set(), "后代先收干净")
        self.assertTrue(proc.killed, "根也要杀")

    def test_kill_tree_rechecks_until_the_tree_is_empty_or_rounds_run_out(self):
        # 清完后代要重新采样复核：第一轮没杀干净的、两次采样之间新起的子进程，都靠复核抓；最多 5 轮，之后照样杀根
        killed, recorder = _kill_recorder()
        root = _LiveProc(RUNNER)
        with recorder, mock.patch.object(check_all, "ps_table", return_value=WATCH_TABLE), \
                mock.patch.object(check_all, "_sleep", _sleep_guard()):
            check_all.kill_tree(root, WATCH_TABLE)
        self.assertEqual(killed, [CHILD, GRANDCHILD] * 5, "复核一直见到后代就一轮一轮再清，5 轮为止")
        self.assertTrue(root.killed, "轮数用完也要把根杀掉")
        # 复核时后代已经不在了：清一轮就收工，不白转
        killed2, recorder2 = _kill_recorder()
        root2 = _LiveProc(RUNNER)
        with recorder2, mock.patch.object(check_all, "ps_table", return_value=[WATCH_TABLE[0]]), \
                mock.patch.object(check_all, "_sleep", _sleep_guard()):
            check_all.kill_tree(root2, WATCH_TABLE)
        self.assertEqual((killed2, root2.killed), ([CHILD, GRANDCHILD], True))

    def test_kill_tree_refuses_to_signal_the_own_process_group(self):
        # 独占进程组清理的护栏：组号等于本进程组时必须拒绝，绝不能 killpg 自己；0 也不是合法组号
        if not hasattr(os, "getpgrp"):
            self.skipTest("本平台没有进程组")
        with self.assertRaises(ValueError):
            check_all._runtime.kill_process_group_safe(os.getpgrp())
        with self.assertRaises(ValueError):
            check_all._runtime.kill_process_group_safe(0)

    def test_guard_without_a_command_is_a_usage_error(self):
        code, _, err, cmds = self._guard(["--guard", "--"], None)
        self.assertEqual((code, cmds), (2, []))
        self.assertIn("--guard -- <命令…>", err)

    @unittest.skipIf(os.name == "nt" or not shutil.which("node"), "需要 POSIX 的 ps 与 PATH 里的 node")
    def test_guard_stops_a_real_runaway_node_process_and_leaves_no_orphan(self):
        # 2026-11-28：一个失控的 node 测试子进程 1 秒吃掉 15 GB，最终把 48 GB 的机器吃到 panic。
        # 脚本自己封顶 1.5 GB：看门狗失灵时它自行退出、用例变红，不拿跑测试的机器冒险
        script = ("const a = []; for (let n = 1; n <= 1536; n++) { a.push(new Uint8Array(1 << 20).fill(1)); "
                  "if (n % 16 === 0) { const until = Date.now() + 15; while (Date.now() < until) {} } }")
        code, _, err, _ = self._guard(["--mem-mb", "150", "--guard", "--", "node", "-e", script])
        self.assertEqual(code, check_all.GUARD_EXIT, err)
        match = re.search(r"pid (\d+) 常驻内存", err)
        self.assertIsNotNone(match, err)
        with self.assertRaises(ProcessLookupError):
            os.kill(int(match.group(1)), 0)


class CheckAllCiWorkflowContractTests(unittest.TestCase):
    """ci.yml 失败产物上传 glob 必须覆盖 check_all 在单/多分片模式下产出的全部日志名（WDA-139）。"""

    @staticmethod
    def _upload_log_globs():
        text = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        marker = "Upload test logs (on failure)"
        start = text.find(marker)
        if start < 0:
            raise AssertionError("ci.yml 缺少 Upload test logs 步骤")
        section = text[start:]
        path_match = re.search(r"path:\s*\|\n((?:\s+\S.*\n)+)", section)
        if not path_match:
            raise AssertionError("ci.yml 缺少 Upload test logs 的 path 块")
        globs = []
        for raw in path_match.group(1).splitlines():
            line = raw.strip()
            if line and "zusage-check-*/" in line:
                globs.append(line.split("zusage-check-*/", 1)[1])
        return globs

    def test_ci_upload_artifact_globs_cover_sharded_test_logs(self):
        globs = self._upload_log_globs()
        self.assertTrue(globs, "ci.yml 应声明至少一条 zusage-check-* 日志上传路径")
        py_files = [ROOT / "tests" / f"test_dummy_{i}.py" for i in range(4)]
        node_files = [ROOT / "tests" / f"dummy-{i}.test.cjs" for i in range(2)]
        stems = set()
        for py_jobs in (1, 2, 3):
            for _cat, _label, _cmd, stem in check_all.test_commands(
                    "node", node_files=node_files, python_files=py_files, python_jobs=py_jobs):
                stems.add(stem)
        for _cat, _label, _cmd, stem in check_all.test_commands(
                "node", node_files=node_files, python_files=None):
            stems.add(stem)
        for _cat, _label, _cmd, stem in check_all.test_commands(
                "node", node_files=node_files, python_files=py_files, concurrency_flag=False):
            stems.add(stem)
        self.assertIn("python-test-01", stems)
        self.assertIn("python-test-02", stems)
        missing = [f"{stem}.log" for stem in sorted(stems)
                   if not any(fnmatch.fnmatch(f"{stem}.log", pat) for pat in globs)]
        self.assertEqual(missing, [], f"ci.yml 上传 glob {globs!r} 漏掉了日志：{missing!r}")


class ImpactRulesQuickIdTests(unittest.TestCase):
    """规则 required_quick 写的是预检「逻辑 id」。写错的名字只有在真跑 --dev 时才以 unknown_quick_id 阻塞项
    暴露（fail-closed，不会漏跑）；这里静态对账，改规则表时单测就点名，不必等到计划阶段。"""

    def test_every_rule_and_special_quick_id_is_a_registered_quick_step(self):
        rules = check_all._impact.load_rules()
        bad = {}
        for rule in rules["rules"]:
            unknown = check_all.unknown_quick_ids(rule.get("required_quick", ()))
            if unknown:
                bad[rule["id"]] = unknown
        for name, special in rules["single_test_specials"].items():
            unknown = check_all.unknown_quick_ids(special.get("required_quick", ()))
            if unknown:
                bad["single_test:" + name] = unknown
        self.assertEqual(bad, {}, "规则 required_quick 里有预检注册表不认识的逻辑 id")


class QuickRequiresContractTests(unittest.TestCase):
    def test_quick_requires_pins_verification_into_sync_closure(self):
        # 变异批 2.2-M20：QUICK_REQUIRES 的内容必须钉死——分片族在 quick 里降档为精准步时，
        # 若闭包漏掉 verify_js_transform，「同步＋转换验证」就被静默拆开（语法检查≠转换验证）
        self.assertEqual(check_all.QUICK_REQUIRES["sync_plugin"],
                         ("sync_workbuddy_plugin", "verify_js_transform"))
        self.assertEqual(set(check_all.QUICK_REQUIRES), {"sync_plugin"},
                         "已知需闭包的步骤只有 sync_plugin；新增条目须连同测试一起登记")


if __name__ == "__main__":
    unittest.main()
