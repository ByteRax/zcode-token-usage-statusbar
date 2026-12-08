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


if __name__ == "__main__":
    unittest.main()
