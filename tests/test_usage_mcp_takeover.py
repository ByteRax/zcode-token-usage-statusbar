# -*- coding: utf-8 -*-
"""usage_mcp.py 同父单实例守卫的定向测试。

背景（2026-12-09 实测）：宿主 CLI 在每个会话轮次把本服务整套重新 spawn，旧实例被弃用
但 stdio 套接字由父进程持有不关，进程永驻——每轮泄漏一份。守卫两层：POSIX 启动时 ps
扫描「同父 + 同为本服务」的同辈即收；锁文件 + 看护线程让被接班者在 5s 内自退（覆盖
Windows 无 ps 与 spawn 竞态）。

集成用例真起两个子进程：它们同为本测试进程的子进程（同父），正是接管的实况；锁目录经
ZUSAGE_MCP_LOCK_DIR 指到临时目录（child_env 会剥 ZUSAGE_*，须在其之后再注入），与其余
用例和并行文件互不波及。"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

import usage_mcp   # noqa: E402  # 纯函数直接单测
from tests.helpers.usage_mcp_stdio_harness import (   # noqa: E402
    RUNTIME, Session, child_env)


class ParsePsPeersTests(unittest.TestCase):
    PS_LINE = "  {pid}  {ppid}  {cmd}"

    def line(self, pid, ppid, cmd):
        return self.PS_LINE.format(pid=pid, ppid=ppid, cmd=cmd)

    def test_picks_same_parent_same_script_peer_only(self):
        text = "\n".join([
            self.line(111, 22, f"/usr/bin/python /cache/zcode-token-usage-statusbar/1.5.31/{'usage_mcp.py'}"),
            self.line(999, 22, f"/usr/bin/python /cache/zcode-token-usage-statusbar/1.5.32/{'usage_mcp.py'}"),   # 自己
            self.line(112, 33, f"/usr/bin/python /cache/zcode-token-usage-statusbar/1.5.32/{'usage_mcp.py'}"),   # 异父
            self.line(113, 22, f"/usr/bin/python /cache/workbuddy-token-usage/1.0.0/{'usage_mcp.py'}"),          # 同名异插件
            self.line(114, 22, "/usr/bin/python /somewhere/else.py"),                                            # 无关进程
            "  bad line without columns",
            "",
        ])
        self.assertEqual(usage_mcp._parse_ps_peers(text, 999, 22), [111])

    def test_survives_truncated_command_without_marker(self):
        self.assertEqual(usage_mcp._parse_ps_peers(
            self.line(111, 22, "/usr/bin/python /very/long/path/truncat"), 999, 22), [])

    def test_cross_param_markers_in_different_args_not_matched(self):
        """两串分属不同参数（bash -c 里 grep 的两个词）不算本服务路径——相邻性判据
        防止误杀同父的 shell/grep 类辅助进程。"""
        cmd = 'bash -c "grep zcode-token-usage-statusbar xxx usage_mcp.py"'
        self.assertEqual(usage_mcp._parse_ps_peers(self.line(115, 22, cmd), 999, 22), [])


class PidAliveTests(unittest.TestCase):
    def test_self_is_alive_and_reaped_child_is_not(self):
        self.assertTrue(usage_mcp._pid_alive(os.getpid()))
        proc = subprocess.Popen([sys.executable, "-c", "pass"])
        proc.wait()
        self.assertFalse(usage_mcp._pid_alive(proc.pid))
        self.assertFalse(usage_mcp._pid_alive(0))
        self.assertFalse(usage_mcp._pid_alive(-1))

    def test_agrees_with_runtime_lock_process_alive(self):
        """与安装链 runtime_lock.process_alive（同款两段式探活）同口径——两处各自自包含
        （usage_mcp 随插件分发、不带 runtime_lock），用对照测试防漂移。"""
        import runtime_lock
        self.assertTrue(runtime_lock.process_alive(os.getpid()))
        self.assertTrue(usage_mcp._pid_alive(os.getpid()))
        proc = subprocess.Popen([sys.executable, "-c", "pass"])   # 已退出、句柄未关
        proc.wait()
        self.assertFalse(runtime_lock.process_alive(proc.pid))
        self.assertFalse(usage_mcp._pid_alive(proc.pid))

    @unittest.skipIf(os.name != "nt", "PID 截断别名只存在于 Win32 探活分支")
    def test_windows_pid_above_dword_is_not_aliased(self):
        """c_uint32 把 2**32+X 静默截成 X：不设上界会把自己的 pid 报成存活。"""
        self.assertFalse(usage_mcp._pid_alive(2 ** 32 + os.getpid()))

    def test_windows_probe_contract_with_fake_kernel32(self):
        """Windows 探活分支契约（假 kernel32，各平台同跑）：已终止进程即使 OpenProcess
        返回句柄也须因 WaitForSingleObject==0 判死；ERROR_ACCESS_DENIED(5) 走只读退出码
        兜底，判不出时对称 POSIX EPERM 判活；句柄必然 CloseHandle；bool 与超出 DWORD 的
        pid 在入口被拒、不触达 OpenProcess。"""
        import ctypes
        import types

        def run_case(open_seq, wait_rc=0, last_err=0, exit_code=259, exit_ok=1, pid=4321):
            opens = iter(open_seq)
            opened, closed = [], []

            def open_process(access, inherit, want):
                opened.append(want)
                return next(opens, 0)

            def get_exit_code(handle, code_ptr):
                code_ptr._obj.value = exit_code
                return exit_ok

            fake_k32 = types.SimpleNamespace(
                OpenProcess=open_process,
                WaitForSingleObject=lambda handle, ms: wait_rc,
                GetExitCodeProcess=get_exit_code,
                CloseHandle=lambda handle: (closed.append(handle), 1)[1],
            )
            fake_ctypes = types.SimpleNamespace(
                WinDLL=lambda name, use_last_error=False: fake_k32,
                get_last_error=lambda: last_err,
                c_uint32=ctypes.c_uint32, c_int=ctypes.c_int, c_void_p=ctypes.c_void_p,
                POINTER=ctypes.POINTER, byref=ctypes.byref,
            )
            with mock.patch.object(os, "name", "nt"), \
                 mock.patch.dict(sys.modules, {"ctypes": fake_ctypes}):
                alive = usage_mcp._pid_alive(pid)
            return alive, opened, closed

        alive, opened, closed = run_case([101], wait_rc=0)                  # WAIT_OBJECT_0：已退出
        self.assertFalse(alive)
        self.assertEqual(opened, [4321])
        self.assertEqual(closed, [101])
        alive, _, closed = run_case([102], wait_rc=0x102)                  # WAIT_TIMEOUT：存活
        self.assertTrue(alive)
        self.assertEqual(closed, [102])
        alive, _, closed = run_case([105], wait_rc=0xFFFFFFFF)             # WAIT_FAILED：按存活
        self.assertTrue(alive)
        self.assertEqual(closed, [105])
        alive, _, closed = run_case([0], last_err=87)                      # 进程对象不在
        self.assertFalse(alive)
        self.assertEqual(closed, [])
        alive, _, closed = run_case([0, 201], last_err=5, exit_code=0)     # 拒绝访问→只读兜底：已退出
        self.assertFalse(alive)
        self.assertEqual(closed, [201])
        alive, _, closed = run_case([0, 202], last_err=5, exit_code=259)   # 拒绝访问→只读兜底：仍在运行
        self.assertTrue(alive)
        self.assertEqual(closed, [202])
        alive, _, closed = run_case([0, 203], last_err=5, exit_ok=0)       # 退出码读不出：宁可信其在
        self.assertTrue(alive)
        self.assertEqual(closed, [203])
        alive, _, closed = run_case([0, 0], last_err=5)                    # 两次均拒绝访问：存在但不归当前用户
        self.assertTrue(alive)
        self.assertEqual(closed, [])
        for bad in (True, False, 0, -1, 2 ** 32 + 4321, 10 ** 100):        # 入口拒绝：不触达 OpenProcess
            alive, opened, closed = run_case([301], pid=bad)
            self.assertFalse(alive, bad)
            self.assertEqual(opened, [], bad)
            self.assertEqual(closed, [], bad)
        self.assertEqual(run_case([0], last_err=87, pid=0xFFFFFFFF)[1], [0xFFFFFFFF])   # DWORD 内原样传递

        # 等待查询抛异常时句柄照样关闭，探活按「不在」保守处理
        def boom(handle, ms):
            raise ValueError("simulated wait failure")

        closed = []
        opens = iter([104])
        crashing_ctypes = types.SimpleNamespace(
            WinDLL=lambda name, use_last_error=False: types.SimpleNamespace(
                OpenProcess=lambda access, inherit, want: next(opens, 0),
                WaitForSingleObject=boom,
                CloseHandle=lambda handle: (closed.append(handle), 1)[1]),
            c_uint32=ctypes.c_uint32, c_int=ctypes.c_int, c_void_p=ctypes.c_void_p)
        with mock.patch.object(os, "name", "nt"), \
             mock.patch.dict(sys.modules, {"ctypes": crashing_ctypes}):
            self.assertFalse(usage_mcp._pid_alive(4321))
        self.assertEqual(closed, [104])


class LockDecisionTests(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="usage-mcp-takeover-"))
        self.addCleanup(shutil.rmtree, str(self.dir), True)

    def write(self, payload):
        path = self.dir / "zusage-usage-mcp-22.lock"
        path.write_text(payload if isinstance(payload, str) else json.dumps(payload),
                        encoding="utf-8")
        return path

    def test_corrupt_and_missing_lock_read_as_none(self):
        self.assertIsNone(usage_mcp._read_lock(self.dir / "absent.lock"))
        path = self.write("{not json")
        self.assertIsNone(usage_mcp._read_lock(path))

    def test_successor_decision_requires_all_conditions(self):
        my_script = "/cache/zcode-token-usage-statusbar/1.5.32/usage_mcp.py"
        alive = {"pid": os.getpid(), "ppid": 22, "script": my_script}          # 存活接班者
        self.assertTrue(usage_mcp._lock_names_live_successor(alive, 111, 22, my_script))
        self.assertFalse(usage_mcp._lock_names_live_successor(dict(alive, ppid=33), 111, 22, my_script))   # 异父
        self.assertFalse(usage_mcp._lock_names_live_successor(dict(alive, pid=111), 111, 22, my_script))   # 是自己
        self.assertFalse(usage_mcp._lock_names_live_successor(dict(alive, script="/x/usage_mcp.py"), 111, 22, my_script))  # 异脚本
        self.assertFalse(usage_mcp._lock_names_live_successor({"pid": "x"}, 111, 22, my_script))           # 脏 pid
        proc = subprocess.Popen([sys.executable, "-c", "pass"])                # 已收尸的死 pid
        proc.wait()
        self.assertFalse(usage_mcp._lock_names_live_successor(dict(alive, pid=proc.pid), 111, 22, my_script))

    def test_write_lock_is_atomic_json_and_readable(self):
        path = self.dir / "zusage-usage-mcp-22.lock"
        usage_mcp._write_lock(path)
        data = usage_mcp._read_lock(path)
        self.assertEqual(data["pid"], os.getpid())
        self.assertEqual(data["ppid"], os.getppid())
        self.assertEqual(data["script"], str(Path(usage_mcp.__file__).resolve()))
        self.assertEqual(list(self.dir.glob("*.tmp")), [])   # 无临时文件残渣

    def test_torn_write_leaves_previous_lock_intact(self):
        """写到一半失败：临时文件被丢弃、旧锁原样保留（原子接班语义）。"""
        path = self.dir / "zusage-usage-mcp-22.lock"
        usage_mcp._write_lock(path)
        old = usage_mcp._read_lock(path)
        real_write = os.write

        def torn_write(fd, data):
            real_write(fd, bytes(data[:5]))
            raise OSError(28, "simulated torn write")

        with mock.patch("os.write", side_effect=torn_write):
            usage_mcp._write_lock(path)
        self.assertEqual(usage_mcp._read_lock(path), old)
        self.assertEqual(list(self.dir.glob("*.tmp")), [])   # 失败路径也清掉临时文件


    # 守卫只在「宿主不按会话管 MCP」时执行：钉掉环境里的宿主版本（测试进程可能跑在 ZCode 的 shell 里、带着 ZCODE_APP_VERSION）
    @mock.patch.dict(os.environ, {"ZCODE_APP_VERSION": ""})
    def test_enforce_single_instance_wires_all_layers(self):
        """三层接线（ps 收尸 / 接班写锁 / 看护线程）缺一不可——集成用例只兜两条
        端到端路径，这里在单元级咬住「某一层被静默摘除」的回归。"""
        with mock.patch.object(usage_mcp, "_terminate_same_parent_peers") as scan, \
             mock.patch.object(usage_mcp, "_write_lock") as wl, \
             mock.patch("threading.Thread") as th:
            usage_mcp.enforce_single_instance()
        scan.assert_called_once_with()
        wl.assert_called_once_with(usage_mcp._mcp_lock_path())
        th.assert_called_once()
        th.return_value.start.assert_called_once_with()   # 光构造线程不 start 等于没起看护

    @mock.patch.dict(os.environ, {"ZCODE_APP_VERSION": ""})
    def test_enforce_single_instance_swallows_lock_and_thread_errors(self):
        """不变量：任何守卫失败只写 stderr，绝不以未捕获异常击穿 MCP 启动。"""
        import io
        err = io.StringIO()
        with mock.patch.object(usage_mcp, "_terminate_same_parent_peers"), \
             mock.patch.object(usage_mcp, "_mcp_lock_path", side_effect=FileNotFoundError("no tmp")), \
             mock.patch("sys.stderr", err):
            usage_mcp.enforce_single_instance()
        self.assertIn("mcp takeover skipped", err.getvalue())

        err2 = io.StringIO()
        with mock.patch.object(usage_mcp, "_terminate_same_parent_peers"), \
             mock.patch.object(usage_mcp, "_write_lock"), \
             mock.patch("threading.Thread") as th, \
             mock.patch("sys.stderr", err2):
            th.return_value.start.side_effect = RuntimeError("can't start new thread")
            usage_mcp.enforce_single_instance()
        self.assertIn("mcp takeover skipped", err2.getvalue())


class SessionHostGateTests(unittest.TestCase):
    """按会话起 MCP 的宿主（ZCode ≥ 4.2.1）上整段守卫不执行：同一父进程下的同辈是别的会话正在用的实例，
    收掉它们＝那些会话的工具调用断线（2026-12-19 实证）。更早的宿主与不带 ZCODE_APP_VERSION 的启动方保持原守卫。"""

    def test_version_gate_table(self):
        gate = usage_mcp._host_manages_mcp_lifecycle
        cases = [("4.2.1", True), ("4.2.2", True), ("4.3.0", True), ("5.0.0", True), ("4.10.0", True), ("4.2.1-beta.3", True), (" 4.2.1 ", True),
                 ("4.2.0", False), ("4.1.2", False), ("3.18.2", False), ("4.2", False), ("v4.2.1", False), ("", False), (None, False), ("x.y.z", False)]
        for raw, expected in cases:
            with self.subTest(raw=raw):
                self.assertIs(gate({} if raw is None else {"ZCODE_APP_VERSION": raw}), expected)

    def test_enforce_is_noop_on_session_managing_host(self):
        with mock.patch.dict(os.environ, {"ZCODE_APP_VERSION": "4.2.1"}), \
             mock.patch.object(usage_mcp, "_terminate_same_parent_peers") as scan, \
             mock.patch.object(usage_mcp, "_write_lock") as wl, \
             mock.patch("threading.Thread") as th:
            usage_mcp.enforce_single_instance()
        scan.assert_not_called()
        wl.assert_not_called()
        th.assert_not_called()

    def test_enforce_still_wires_all_layers_on_older_host(self):
        for version in ("4.2.0", "4.1.2", ""):
            with self.subTest(version=version), \
                 mock.patch.dict(os.environ, {"ZCODE_APP_VERSION": version}), \
                 mock.patch.object(usage_mcp, "_terminate_same_parent_peers") as scan, \
                 mock.patch.object(usage_mcp, "_write_lock") as wl, \
                 mock.patch("threading.Thread") as th:
                usage_mcp.enforce_single_instance()
            scan.assert_called_once_with()
            wl.assert_called_once_with(usage_mcp._mcp_lock_path())
            th.assert_called_once()

    def test_two_segment_version_is_rejected_even_if_it_would_clear_the_threshold(self):
        """「4.2」没有修订段：认不出就是认不出——哪怕把它补成 4.2.0 会跨过阈值，也不放行
        （守卫只对认得出「主.次.修订」的版本让路；阈值修订段不是 0 时这条与真值表等价，单独钉住）。"""
        with mock.patch.object(usage_mcp, "_MCP_SESSION_HOST_MIN", (4, 2, 0)):
            self.assertIs(usage_mcp._host_manages_mcp_lifecycle({"ZCODE_APP_VERSION": "4.2"}), False)


class TakeoverIntegrationTests(unittest.TestCase):
    """真起 A、B 两个实例：同父（都是本测试进程的子进程），B 接班后 A 必须退场、B 照常服务。
    运行目录放在含「zcode-token-usage-statusbar」的子路径下——ps 扫描的路径模式判据
    （插件名与 usage_mcp.py 相邻）才能确定性命中，两条用例分别钉死两条退场路径。"""

    def setUp(self):
        self.home = Path(tempfile.mkdtemp(prefix="usage-mcp-takeover-run-"))
        self.addCleanup(shutil.rmtree, str(self.home), True)
        self.runtime = self.home / "zcode-token-usage-statusbar" / "runtime"
        self.runtime.mkdir(parents=True)
        for name in RUNTIME:
            shutil.copy2(REPO / name, self.runtime / name)
        (self.runtime / "config.json").write_text('{"pricing": {"fetch": false}}', encoding="utf-8")
        self.locks = self.home / "locks"
        self.locks.mkdir()
        self.env = child_env(self.home)
        self.env["ZUSAGE_MCP_LOCK_DIR"] = str(self.locks)
        self.server = self.runtime / "usage_mcp.py"

    def open_session(self):
        session = Session([sys.executable, "-B", str(self.server)], self.home, env=self.env)
        self.addCleanup(session.stop)
        session.send(jsonrpc="2.0", id=1, method="initialize", params={
            "protocolVersion": "2024-11-05", "capabilities": {},
            "clientInfo": {"name": "stdio-test", "version": "0"}})
        session.response(1)
        session.send(jsonrpc="2.0", method="notifications/initialized")
        return session

    def wait_exit(self, proc, timeout=15.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                return True
            time.sleep(0.1)
        return False

    @unittest.skipIf(os.name == "nt", "Windows 无 ps，接管路径靠看护线程，时限在慢 CI 上不稳")
    def test_successor_kills_predecessor_and_serves(self):
        first = self.open_session()
        second = self.open_session()   # 接班：ps 扫描当场 SIGTERM 掉 first（路径含插件名，判据可命中）
        self.assertTrue(self.wait_exit(first.proc),
                        "接班后旧实例没有退场；stderr=%r" % b"".join(first.errors)[-300:])
        self.assertEqual(first.proc.returncode, -15,
                         "本用例钉 ps 收尸路径：first 必须死于 SIGTERM（-15=看护自退说明 ps 层失灵）")
        second.send(jsonrpc="2.0", id=2, method="ping", params={})
        self.assertEqual(second.response(2)["result"], {})
        lock = usage_mcp._read_lock(self.locks / f"zusage-usage-mcp-{os.getpid()}.lock")
        self.assertIsNotNone(lock)
        self.assertEqual(lock["pid"], second.proc.pid)
        self.assertEqual(second.close(), 0)

    def test_watch_exits_when_lock_names_live_successor(self):
        # first 经 runpy 包装拉起：脚本路径藏在环境变量里、argv 不含 usage_mcp.py，
        # ps 扫描看不见它——本用例钉死「看护线程看锁自退」这层（退场码 0=os._exit）。
        wrapper = "import os, runpy; runpy.run_path(os.environ['ZUSAGE_TEST_ENTRY'], run_name='__main__')"
        env = dict(self.env)
        env["ZUSAGE_TEST_ENTRY"] = str(self.server)
        first = Session([sys.executable, "-B", "-c", wrapper], self.home, env=env)
        self.addCleanup(first.stop)
        first.send(jsonrpc="2.0", id=1, method="initialize", params={
            "protocolVersion": "2024-11-05", "capabilities": {},
            "clientInfo": {"name": "stdio-test", "version": "0"}})
        first.response(1)
        first.send(jsonrpc="2.0", method="notifications/initialized")
        second = self.open_session()
        self.assertTrue(self.wait_exit(first.proc, timeout=20.0),
                        "看护线程没有让被接班者自退；stderr=%r" % b"".join(first.errors)[-300:])
        self.assertEqual(first.proc.returncode, 0,
                         "本用例钉看护自退路径：first 必须以 0 退出（-15=死于 ps 扫描说明隔离失效）")
        second.send(jsonrpc="2.0", id=2, method="ping", params={})
        self.assertEqual(second.response(2)["result"], {})
        self.assertEqual(second.close(), 0)

    def test_session_host_instances_coexist(self):
        """按会话起 MCP 的宿主（环境里 ZCODE_APP_VERSION ≥ 4.2.1）：同一父进程下的两个实例互不接管——
        真机上它们属于两个会话，谁后启动谁把对方收掉，对方会话里的工具就断了（2026-12-19）。
        不用固定 sleep 等「不会发生的事」：守卫若执行，收同辈与写接班锁都在后启动实例的启动段里、
        先于它应答第一个请求——它应答了 initialize，先启动实例的去留与锁文件的有无就已经定局。"""
        self.env["ZCODE_APP_VERSION"] = "4.2.1"
        first = self.open_session()
        second = self.open_session()
        self.assertFalse((self.locks / f"zusage-usage-mcp-{os.getpid()}.lock").exists(),
                         "不写接班锁（没有看护线程会据此自退）")
        for session, rid in ((first, 2), (second, 3)):
            self.assertIsNone(session.proc.poll(),
                              "按会话管 MCP 的宿主上，后启动的实例不得接管先启动的；stderr=%r" % b"".join(session.errors)[-300:])
            session.send(jsonrpc="2.0", id=rid, method="ping", params={})
            self.assertEqual(session.response(rid)["result"], {})
        self.assertEqual(first.close(), 0)
        self.assertEqual(second.close(), 0)


if __name__ == "__main__":
    unittest.main()
