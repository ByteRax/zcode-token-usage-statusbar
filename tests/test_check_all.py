# -*- coding: utf-8 -*-
"""scripts/check_all.py 的行为测试：输出解析、通配展开、退出码汇总、看门狗。除一条真实失控进程外全部用替身。

契约见 specs/dev-loop-speed.md：任一步失败即非零退出；--list 不起子进程；子进程起不来算那一条失败；
子进程输出按字节读、UTF-8 解不开再按区域代码页解；Node 子进程自带 ELECTRON_RUN_AS_NODE=1；
看门狗按父子关系盯整棵进程树，任一进程超限即整树终止；--guard 透传退出码、被终止为 3。
"""
import contextlib
import io
import itertools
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
from tests.helpers.py_test_support import load_module  # noqa: E402

check_all = load_module("check_all_under_test", ROOT / "scripts" / "check_all.py")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0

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


def _proc(code, out="", err=""):
    return types.SimpleNamespace(returncode=code, stdout=out, stderr=err)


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


def _sleep_guard(limit=50):
    """替下 time.sleep：看门狗循环采样超过 limit 次还没收敛就让用例红掉，而不是挂住整个测试进程。"""
    calls = []

    def sleep(seconds):
        calls.append(seconds)
        assert len(calls) <= limit, f"看门狗循环采样 {limit} 次后仍在转：终止没有落地，或者进程一直没退出"
    return sleep


def _fake_popen(outputs, raw=None, procs=None):
    """outputs：{"node-test": (退出码, 文本), "python-test": (退出码, 文本)}，记录被启动的套件；
    raw：{"python-test": 字节} 时改按原始字节写（模拟按 GBK 写管道的子进程）；
    procs：{"node-test": 进程替身} 时该套件改用指定的替身。"""
    started, envs = [], []

    def popen(cmd, cwd, stdout, stderr, env, creationflags):
        key = "node-test" if "--test" in cmd else "python-test"
        envs.append(env)
        if raw and key in raw:
            stdout.flush()
            stdout.buffer.write(raw[key])
        else:
            stdout.write(outputs[key][1])
            stdout.flush()
        started.append(key)
        return (procs or {}).get(key) or _FakeProc(outputs[key][0])
    return popen, started, envs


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


GREEN = {"node-test": (0, "# tests 1\n# pass 1\n# fail 0\n# skipped 0\n"),
         "python-test": (0, "Ran 1 test in 0.001s\n\nOK\n")}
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
        node, py = check_all.test_commands("node")
        self.assertIn("--test-reporter=tap", node[2])
        self.assertTrue(all(arg.endswith(".test.cjs") for arg in node[2][4:]), "通配在脚本里展开成具体文件")
        self.assertGreater(len(node[2]) - 4, 100, "应收集到仓库里的全部 Node 测试文件")
        self.assertEqual(py[2][:5], [check_all.sys.executable, "-B", "-m", "unittest", "discover"])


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


class CheckAllMainTests(_HandlerLeakGuard, unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        patcher = mock.patch.object(check_all.tempfile, "mkdtemp", return_value=self._tmp.name)
        patcher.start()
        self.addCleanup(patcher.stop)
        super().setUp()

    def _run(self, argv, quick_outputs=(), test_outputs=None, raw=None, table=False, procs=None):
        """quick_outputs：快检查各命令的 (退出码, 输出)，按调用顺序取；缺省全过。
        table：喂给看门狗的进程表；False 表示不碰 ps_table（既有用例的进程替身 pid 取不到，等于没看门狗）。"""
        out = io.StringIO()
        queue = list(quick_outputs)
        calls = []

        def run(cmd, cwd, capture_output, env, creationflags):
            calls.append(cmd)
            code, text = queue.pop(0) if queue else (0, "")
            return _proc(code, text, "")

        popen, started, envs = _fake_popen(test_outputs or {}, raw, procs)
        patches = [mock.patch.object(check_all, "_sleep", _sleep_guard()),
                   mock.patch.object(check_all, "_install_terminate_handlers")]   # 单测跑在测试进程里：不真给它装信号处理器
        if table is not False:
            patches.append(mock.patch.object(check_all, "ps_table", return_value=table))
        with contextlib.redirect_stdout(out), contextlib.ExitStack() as stack:
            for patcher in patches:
                stack.enter_context(patcher)
            code = check_all.main(list(argv), run=run, popen=popen)
        return code, out.getvalue(), calls, started, envs

    def test_list_prints_commands_and_starts_nothing(self):
        def forbidden(*_args, **_kwargs):
            raise AssertionError("--list 不应起任何子进程")
        code, out, calls, started, _ = self._run(["--list"])
        self.assertEqual((code, calls, started), (0, [], []))
        lines = out.splitlines()
        self.assertEqual(sum(1 for line in lines if line.startswith("node --check ")),
                         len(check_all.SYNTAX_TARGETS) + len(check_all.USERSCRIPTS))
        self.assertEqual(sum(1 for line in lines if "--check" in line and "node" not in line), 9)   # 主干 4 条 + build_sysmon.py --check + build_pet.py --check + UI 一致性棘轮 + UI Lab 同源校验
        self.assertEqual(sum(1 for line in lines if "--test-reporter=tap" in line), 1)
        self.assertEqual(sum(1 for line in lines if "unittest discover" in line), 1)
        # 油猴脚本三步只列命令：目录用占位串，不为列命令建临时目录，也不指向仓库根的产物
        userscript = [line for line in lines if "build_mobile_userscript.py" in line]
        self.assertEqual(len(userscript), 2)
        self.assertTrue(all("<临时目录>" in line for line in userscript), userscript)
        self.assertTrue(any(line.startswith("node --check <临时目录>") for line in lines), lines)
        self.assertNotIn(str(self._tmp.name), out, "--list 不建临时目录")

    def test_quick_failure_stops_and_exits_non_zero(self):
        code, out, calls, started, _ = self._run(["--quick"], quick_outputs=[(0, ""), (1, "SyntaxError: boom\n")])
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --check inject-main.cjs", out)
        self.assertIn("SyntaxError: boom", out)
        self.assertEqual(len(calls), 2, "第一条失败之后不再跑后面的快检查")
        self.assertEqual(started, [])

    def test_quick_pass_exits_zero_without_tests(self):
        code, out, _, started, _ = self._run(["--quick"])
        self.assertEqual(code, 0)
        self.assertIn("fastfetch-manager.cjs", check_all.SYNTAX_TARGETS)
        self.assertIn("pet-library.cjs", check_all.SYNTAX_TARGETS)
        self.assertEqual(len(check_all.SYNTAX_TARGETS), 7)
        root_syntax = len(check_all.syntax_commands("node"))
        self.assertIn(f"[通过] 语法检查 {root_syntax + 2} 项，构建与副本一致性 9 项，油猴脚本构建 1 项", out)   # 7 个根产物语法 + 2 油猴脚本；桌面一致性 9 条
        self.assertIn("全部通过", out)
        self.assertEqual(started, [])

    def _userscript_steps(self, calls):
        """快检查里与油猴脚本有关的 (构建, [语法检查…], 核对) 三组命令，按各自脚本名辨认。"""
        script = "scripts/build_mobile_userscript.py"
        build = [call for call in calls if script in call and "--check" not in call]
        check = [call for call in calls if script in call and "--check" in call]
        syntax = [call for call in calls if call[1:2] == ["--check"] and any(
            call[-1].endswith(name) for name in check_all.USERSCRIPTS)]
        return build, syntax, check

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
        outputs = {"node-test": (0, "# tests 0\n# pass 0\n# fail 0\n# skipped 0\n"),
                   "python-test": (0, "Ran 0 tests in 0.001s\n\nOK\n")}
        code, _, _, started, _ = self._run([], test_outputs=outputs)
        self.assertEqual((code, started), (0, ["node-test", "python-test"]))
        self.assertFalse(out.exists(), "构建产物用完即删")
        self.assertTrue((Path(self._tmp.name) / "node-test.log").is_file(), "测试日志保留在同一工作目录")

    def test_userscript_build_failure_stops_before_syntax_check_and_cleans_up(self):
        # 根产物语法（含 sysmon-client.cjs、fastfetch-manager.cjs）+ 桌面一致性（含 build_sysmon.py / build_pet.py --check、UI 一致性棘轮与 UI Lab 同源校验）通过后，下一条油猴脚本构建失败
        prefix = len(check_all.syntax_commands("node")) + len(check_all.consistency_commands())
        code, out, calls, started, _ = self._run(["--quick"], quick_outputs=[(0, "")] * prefix + [(1, "mobile 分片命名须匹配\n")])
        self.assertEqual(code, 1)
        self.assertEqual(len(calls), prefix + 1)
        self.assertIn("[失败] build_mobile_userscript.py --out-dir", out)
        self.assertIn("mobile 分片命名须匹配", out)
        self.assertEqual(started, [])
        self.assertFalse(Path(self._tmp.name).exists())

    def test_missing_node_is_a_named_failure_with_a_hint(self):
        # Windows 开发机 PATH 里没有 node：默认 --node 起不来，要给指路而不是一段 WinError 2 的 traceback
        def missing(cmd, cwd, capture_output, env, creationflags):
            raise FileNotFoundError(2, "系统找不到指定的文件。", "node")
        out = io.StringIO()
        with mock.patch.object(check_all, "_install_terminate_handlers"), contextlib.redirect_stdout(out):   # 单测跑在测试进程里：不真给它装信号处理器
            code = check_all.main(["--quick"], run=missing, popen=None)
        self.assertEqual(code, 1)
        self.assertIn("[失败] node --check overlay.js", out.getvalue())
        self.assertIn("--node", out.getvalue())
        self.assertNotIn("Traceback", out.getvalue())

    def test_children_get_electron_run_as_node(self):
        # --node 指向宿主的 ZCode.exe 时，子进程缺 ELECTRON_RUN_AS_NODE=1 会以客户端身份启动
        outputs = {"node-test": (0, "TAP version 13\n# tests 0\n# pass 0\n# fail 0\n# skipped 0\n"),
                   "python-test": (0, "Ran 0 tests in 0.001s\n\nOK\n")}
        with mock.patch.dict(check_all.os.environ, {"ELECTRON_RUN_AS_NODE": ""}):
            code, _, _, started, envs = self._run([], test_outputs=outputs)
            self.assertEqual(check_all.os.environ["ELECTRON_RUN_AS_NODE"], "", "不改 os.environ，只改子进程的环境")
        self.assertEqual((code, started), (0, ["node-test", "python-test"]))
        self.assertEqual([env["ELECTRON_RUN_AS_NODE"] for env in envs], ["1", "1"])

    def test_gbk_child_output_is_decoded_for_the_summary(self):
        # 默认代码页下的 Python 测试进程按 GBK 写日志：没解析到用例时打印的末尾输出必须是原文。
        # 区域编码钉成 cp936：本用例在任何区域（宿主注入 PYTHONUTF8 的工具 shell、UTF-8 区域的 macOS / Linux）
        # 都有区分力，不依赖跑它的机器恰是中文 Windows
        gbk = "导入失败：模块不存在\n".encode("gbk")
        with mock.patch.object(check_all.locale, "getpreferredencoding", lambda do_setlocale=False: "cp936"):
            code, out, _, started, _ = self._run([], test_outputs={"node-test": (0, "# tests 0\n# fail 0\n"),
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
        code, out, _, _, _ = self._run([], test_outputs={"node-test": (1, text), "python-test": (0, "OK\n")})
        self.assertEqual(code, 1)
        self.assertEqual(out.count("    - case "), check_all.MAX_FAILURE_NAMES)
        self.assertIn(f"…另有 5 个", out)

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
        # 收拾到一半又吃了一次 Ctrl-C：第一棵树没收成也要接着收第二棵，最初的中断照抛
        killed, recorder = _kill_recorder()
        procs = {"node-test": _InterruptedProc(RUNNER, raise_at=2), "python-test": _LiveProc(PY_ROOT)}
        real_kill_tree = check_all.kill_tree
        swept = []

        def kill_tree(proc, table):
            swept.append(proc.pid)
            if len(swept) == 1:
                raise KeyboardInterrupt
            real_kill_tree(proc, table)

        with recorder, mock.patch.object(check_all, "kill_tree", side_effect=kill_tree), self.assertRaises(KeyboardInterrupt):
            self._run([], test_outputs=GREEN, table=PY_TABLE, procs=procs)
        self.assertEqual(swept, [RUNNER, PY_ROOT], "第一棵收拾失败也要接着收第二棵")
        self.assertTrue(procs["python-test"].killed)

    def test_a_suite_that_fails_to_start_still_gets_the_started_one_cleaned_up(self):
        # 第二个套件起不来（资源型失败）时，已经起来的那一个不能留着没人看：整树收干净再把异常抛出去
        killed, recorder = _kill_recorder()
        first = _LiveProc(RUNNER)
        started = []

        def popen(cmd, cwd, stdout, stderr, env, creationflags):
            started.append(cmd)
            if "--test" in cmd:
                return first
            raise OSError(24, "Too many open files")

        with recorder, mock.patch.object(check_all, "_sleep", _sleep_guard()), \
                mock.patch.object(check_all, "ps_table", return_value=WATCH_TABLE), \
                mock.patch.object(check_all, "_install_terminate_handlers"), \
                contextlib.redirect_stdout(io.StringIO()), self.assertRaises(OSError):
            check_all.main([], run=lambda *args, **kwargs: _proc(0, ""), popen=popen)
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


class CheckAllWatchdogTests(_HandlerLeakGuard, unittest.TestCase):
    """看门狗的纯函数与 --guard：单条命令放进看门狗里跑，排查挂死 / 失控的测试文件。"""

    def _guard(self, argv, proc=None, table=False, clock=None):
        """table=False 表示不碰 ps_table 与 _sleep（跑真实进程的用例）。返回 (退出码, stdout, stderr, [(命令, cwd)])。"""
        out, err, cmds = io.StringIO(), io.StringIO(), []

        def popen(cmd, cwd, env, creationflags):
            cmds.append((cmd, cwd))
            return proc
        patches = [mock.patch.object(check_all, "_install_terminate_handlers")]   # 同上
        if table is not False:
            patches += [mock.patch.object(check_all, "ps_table", return_value=table),
                        mock.patch.object(check_all, "_sleep", _sleep_guard())]
        if clock is not None:
            patches.append(mock.patch.object(check_all.time, "time", side_effect=clock))
        with contextlib.ExitStack() as stack:
            stack.enter_context(contextlib.redirect_stdout(out))
            stack.enter_context(contextlib.redirect_stderr(err))
            for patcher in patches:
                stack.enter_context(patcher)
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

    def test_guard_rejects_a_non_positive_memory_cap_and_a_negative_timeout(self):
        # --mem-mb 0 或负数会让看门狗见谁都杀，--timeout 负数立即超时：都是误用，按用法错误拒绝，不起任何子进程
        def forbidden(*_args, **_kwargs):
            raise AssertionError("参数非法时不应启动被守护的命令")
        cases = [(["--mem-mb", "0", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "必须是正整数"),
                 (["--mem-mb", "-5", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "必须是正整数"),
                 (["--mem-mb", "abc", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "必须是正整数"),
                 (["--timeout", "-5", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "非负的有限秒数"),
                 (["--timeout", "nan", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "非负的有限秒数"),
                 (["--timeout", "inf", "--guard", "--", "node", "--test", "tests/x.test.cjs"], "非负的有限秒数")]
        for argv, message in cases:
            with self.subTest(argv=argv), mock.patch.object(check_all, "_install_terminate_handlers"), \
                    contextlib.redirect_stderr(io.StringIO()) as err, self.assertRaises(SystemExit) as raised:   # 同上：不真装信号处理器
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


if __name__ == "__main__":
    unittest.main()
