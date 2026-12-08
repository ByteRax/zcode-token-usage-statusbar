# -*- coding: utf-8 -*-
import base64
import importlib.util
import io
import contextlib
import ctypes
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import types
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]


def module(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


class QuietMonitorTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.home.mkdir()
        home = mock.patch.dict(os.environ, {"HOME": str(self.home), "USERPROFILE": str(self.home)})
        home.start()
        self.addCleanup(home.stop)
        self.asar = self.root / "app.asar"
        self.asar.write_bytes(b"official version")
        self.tmp = self.root / "app.asar.zusage.tmp"
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        with mock.patch.object(sys, "argv", ["install_monitor.py", "0", str(self.asar), str(self.runtime)]), \
                mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_QUIET": "1"}):
            self.monitor = module("quiet_monitor_test", ROOT / "install_monitor.py")
        self.patch = module("quiet_patch_test", ROOT / "patch_install.py")
        self.patch.set_target(self.asar)
        self.patch.set_runtime(self.runtime)

    def pending(self, data=b"verified package", operation="install"):
        source = self.patch.source_fingerprint(self.asar)
        self.tmp.write_bytes(data)
        with mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "syntax_check", return_value=True):
            self.patch.write_tmp_metadata(source, operation)

    def test_quiet_monitor_launches_without_console_and_with_no_monitor_flag(self):
        env = {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1"}
        # WMI 通道按不可用处理：Windows 上避免真实拉起进程（POSIX 本就不走该分支）
        with mock.patch.dict(os.environ, env), \
                mock.patch.object(self.patch, "_spawn_via_wmi", return_value=None), \
                mock.patch.object(self.patch.subprocess, "Popen") as spawn:
            self.patch.launch_monitor(0)
        self.assertEqual(spawn.call_count, 1)
        # cmd[1] 必须指向同目录 install_monitor.py（issue #163 review 加固：兄弟不变式
        # 由 RUNTIME_FILES 清单与 copy_runtime 同目录复制保证，此处断言防改名/换目录回归）
        self.assertTrue(spawn.call_args.args[0][1].endswith("install_monitor.py"))
        kwargs = spawn.call_args.kwargs
        self.assertEqual(kwargs["stdout"], self.patch.subprocess.DEVNULL)
        self.assertEqual(kwargs["stdin"], self.patch.subprocess.DEVNULL)
        if os.name == "nt":
            # Windows 无窗口收尾：CREATE_NO_WINDOW + 尝试脱离父进程 Job（监控不能随
            # agent 会话清理被杀）；具体位由下方 Windows 用例逐位断言。
            self.assertTrue(kwargs["creationflags"])
            self.assertNotIn("start_new_session", kwargs)
        else:
            self.assertTrue(kwargs["start_new_session"])

    def test_explicit_no_monitor_still_disables_interactive_monitor(self):
        with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""}), \
                mock.patch.object(self.patch.subprocess, "Popen") as spawn:
            self.patch.launch_monitor(0)
        spawn.assert_not_called()

    def test_monitor_lock_is_exclusive_and_released_after_use(self):
        # issue #120：同目标的监控实例锁必须互斥，释放后可重新获取（进程退出等价释放）。
        with self.patch.monitor_instance_lock() as first:
            self.assertTrue(first)
            with self.patch.monitor_instance_lock() as second:
                self.assertFalse(second)
        with self.patch.monitor_instance_lock() as third:
            self.assertTrue(third)

    def test_launch_monitor_skips_spawn_while_another_monitor_holds_lock(self):
        # issue #120：同目标的存活监控已持有实例锁时，不再拉起新监控进程；
        # 锁释放后恢复正常拉起。
        with self.patch.monitor_instance_lock() as held:
            self.assertTrue(held)
            with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1"}), \
                    mock.patch.object(self.patch, "_spawn_via_wmi", return_value=None), \
                    mock.patch.object(self.patch.subprocess, "Popen") as spawn:
                self.patch.launch_monitor(0)
            spawn.assert_not_called()
        with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1"}), \
                mock.patch.object(self.patch, "_spawn_via_wmi", return_value=None), \
                mock.patch.object(self.patch.subprocess, "Popen") as spawn:
            self.patch.launch_monitor(0)
        self.assertEqual(spawn.call_count, 1)

    def test_second_monitor_instance_exits_without_running_the_loop(self):
        # issue #120：SessionStart 每次自动安装都会尝试拉起监控；已有实例持锁时
        # 后来者必须立即退出，不得随会话数线性堆积，也不得碰待收尾包。
        # self_check 须 mock：夹具 TMP 是非 asar 裸字节，去重守卫一旦被删（回归），
        # 真实 self_check 会在 zcode_pids 之前抛 PendingTmpError 静默返回，可观测
        # 状态与守卫早退完全一致，本用例会空转（review 变异 M10）。
        self.pending()
        with self.patch.monitor_instance_lock() as held:
            self.assertTrue(held)
            with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                    mock.patch.object(self.patch, "self_check", return_value=True), \
                    mock.patch.object(self.monitor, "zcode_pids", side_effect=[set(), set()]) as pids, \
                    mock.patch.object(self.patch, "finalize_tmp") as finalize:
                self.monitor.main()
            pids.assert_not_called()
            finalize.assert_not_called()
            self.assertEqual(self.asar.read_bytes(), b"official version")

    def test_lock_file_unavailable_degrades_to_legacy_behavior(self):
        # 变异 M8 补强（issue #120 review）：锁文件无法创建（只读目录等）时按持有
        # 处理——不挡收尾主职责，launch_monitor 照常拉起，与无去重的旧行为一致。
        with mock.patch.object(self.patch.os, "open", side_effect=OSError("fixture denied")), \
                self.patch.monitor_instance_lock() as held:
            self.assertTrue(held)
        with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1"}), \
                mock.patch.object(self.patch, "_spawn_via_wmi", return_value=None), \
                mock.patch.object(self.patch.os, "open", side_effect=OSError("fixture denied")), \
                mock.patch.object(self.patch.subprocess, "Popen") as spawn:
            self.patch.launch_monitor(0)
        self.assertEqual(spawn.call_count, 1)

    def test_quiet_monitor_exits_immediately_without_pending_package(self):
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor.time, "sleep") as sleep:
            self.monitor.main()
        sleep.assert_not_called()

    def test_waits_for_client_exit_then_self_checks_and_finalizes(self):
        self.pending()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", side_effect=[{"1"}, set(), set(), set(), set(), set()]), \
                mock.patch.object(self.monitor.time, "sleep") as sleep, \
                mock.patch.object(self.patch, "self_check", return_value=True) as check:
            self.monitor.main()
        # 等待路径平台分歧（POSIX 睡眠 / Windows 句柄不可得立即返回），不断言 sleep 次数；
        # sleep 仍须 mock，避免 POSIX 上真睡一个轮询周期。
        check.assert_called_once_with(self.tmp, expect=True)
        self.assertEqual(self.asar.read_bytes(), b"verified package")
        self.assertFalse(self.tmp.exists())

    def test_invalid_pending_package_is_never_installed(self):
        self.pending(b"invalid")
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "self_check", return_value=False):
            self.monitor.main()
        self.assertEqual(self.asar.read_bytes(), b"official version")

    def test_client_upgrade_while_waiting_cancels_old_package_replacement(self):
        self.pending(b"older patched version")
        def upgrade(*_args):
            self.asar.write_bytes(b"new official version")
            os.utime(self.asar, ns=(1, 1))
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value={"1"}), \
                mock.patch.object(self.monitor, "wait_any_exit", side_effect=upgrade), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "finalize_tmp") as finalize:
            self.monitor.main()
        finalize.assert_not_called()
        self.assertEqual(self.asar.read_bytes(), b"new official version")

    def test_upgrade_before_monitor_starts_does_not_roll_back(self):
        self.pending(b"old patched version")
        self.asar.write_bytes(b"new official version")
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "self_check", return_value=True):
            self.monitor.main()
        self.assertEqual(self.asar.read_bytes(), b"new official version")
        self.assertTrue(self.tmp.exists())

    def test_oserror_retries_until_success_without_rehashing_every_poll(self):
        self.pending()
        replace = self.patch.os.replace
        attempts = []
        def locked(src, dst):
            attempts.append((src, dst))
            if len(attempts) < 3:
                raise PermissionError("still locked")
            return replace(src, dst)
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.monitor.time, "sleep") as sleep, \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "source_fingerprint", wraps=self.patch.source_fingerprint) as hashes, \
                mock.patch.object(self.patch.os, "replace", side_effect=locked):
            self.monitor.main()
        self.assertEqual(len(attempts), 3)
        self.assertEqual(sleep.call_count, 2)
        self.assertEqual(hashes.call_count, 2)
        self.assertEqual(self.asar.read_bytes(), b"verified package")

    def test_missing_sidecar_leaves_unknown_package_untouched(self):
        self.tmp.write_bytes(b"unknown package")
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.monitor.time, "sleep") as sleep:
            self.monitor.main()
        sleep.assert_not_called()
        self.assertEqual(self.asar.read_bytes(), b"official version")
        self.assertEqual(self.tmp.read_bytes(), b"unknown package")

    def test_waiting_prewarms_once_and_retries_have_one_day_deadline(self):
        self.pending()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value={"1"}), \
                mock.patch.object(self.monitor.time, "monotonic", side_effect=[0, 1, 2, 86400]), \
                mock.patch.object(self.monitor.time, "sleep") as sleep, \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "source_fingerprint", wraps=self.patch.source_fingerprint) as hashes:
            self.monitor.main()
        # 等待期预校验焐热缓存（issue #72）：大包只 hash 一轮（ASAR+TMP 各一次），
        # 后续轮询 stat 命中缓存不再重 hash；一天期限后停止重试。等待路径的平台分歧
        # （POSIX 睡眠 / Windows 句柄不可得立即返回）不影响这两个核心断言。
        # self_check 须 mock：夹具 TMP 是非 asar 裸字节，真 self_check 会在首轮预热即抛
        # PendingTmpError 提前取消收尾——那样第 2、3 个 monotonic 值从未消费，
        # 「此后轮询命中缓存」与「一天期限」两段就没有真正执行过（review F1）。
        self.assertEqual(hashes.call_count, 2)

    def test_exit_window_finalize_is_prewarmed_stat_and_rename_only(self):
        # 回归（issue #72）：退出窗口只有数秒且新实例亚秒级重开 asar，窗口内
        # finalize 不得再 hash 大包——哈希必须在等待期完成，进程全退后只剩 rename。
        self.pending()
        events = []
        real_hash = self.patch.source_fingerprint
        real_replace = self.patch.os.replace
        pids_iter = iter([{"1"}] + [set()] * 6)
        seen_exit = []
        def pids_recorder():
            pids = next(pids_iter)
            if not pids and not seen_exit:
                seen_exit.append(True)   # 只记首次观察到进程全退，后续 client_closed 复查不重复记
                events.append("exit")
            return pids
        def hash_recorder(path, *args, **kwargs):
            events.append("hash")
            return real_hash(path, *args, **kwargs)
        def replace_recorder(src, dst):
            events.append("replace")
            return real_replace(src, dst)
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", side_effect=pids_recorder), \
                mock.patch.object(self.monitor, "wait_any_exit"), \
                mock.patch.object(self.monitor.time, "sleep") as sleep, \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "source_fingerprint", side_effect=hash_recorder), \
                mock.patch.object(self.patch.os, "replace", side_effect=replace_recorder):
            self.monitor.main()
        # 哈希必须全部发生在等待轮（客户端仍在跑）：首次观察到进程全退（exit）之后
        # 不得再出现 hash——若把哈希挪进退出窗口，事件序会变成 exit 在前（review F2）。
        self.assertEqual(events, ["hash", "hash", "exit", "replace"])
        self.assertEqual(self.asar.read_bytes(), b"verified package")
        self.assertFalse(self.tmp.exists())

    def test_visible_monitor_prewarms_once_during_waiting(self):
        # 回归（issue #72 复审）：可见监控 main() 的等待轮与 quiet_finalize 同款预热；
        # 若该路径回退为 stat-only（哈希推迟到首次 finalize），等待期 hash 数为 0，
        # 本用例必须红——此前没有任何测试锁定 main() 这处调用（review F3）。
        self.pending()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "zcode_pids", side_effect=[{"1"}] * 3 + [KeyboardInterrupt]), \
                mock.patch.object(self.monitor, "wait_any_exit"), \
                mock.patch.object(self.monitor.time, "monotonic", side_effect=[0, 1, 2, 3]), \
                mock.patch.object(self.monitor.time, "sleep"), \
                mock.patch.object(self.monitor, "draw"), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "source_fingerprint", wraps=self.patch.source_fingerprint) as hashes:
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        # 启动采集与两轮完整等待（第三轮在进程探测处中断）中只有首轮 hash 一轮
        # （ASAR+TMP 各一次），此后 stat 命中缓存。
        self.assertEqual(hashes.call_count, 2)

    def test_prewarm_cache_revalidates_new_sidecar_generation(self):
        # issue #72 复审：verified 缓存键=完整 sidecar meta。新一代 sidecar（如 SessionStart
        # 重建 TMP）必须令缓存失配并重新全量 hash+self_check，不得沿用旧世代的结论
        # （review F4：缓存键若退化为 is None，旧缓存会跳过新世代的重校验）。
        self.pending(b"first generation")
        verified = {}
        with mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "source_fingerprint", wraps=self.patch.source_fingerprint) as hashes:
            self.patch.pending_tmp(operation=None, verify_hash=True, verified=verified)
            first_round = hashes.call_count
        self.pending(b"second generation")
        with mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "source_fingerprint", wraps=self.patch.source_fingerprint) as hashes:
            self.patch.pending_tmp(operation=None, verify_hash=True, verified=verified)
            second_round = hashes.call_count
        self.assertEqual(first_round, 2)
        self.assertEqual(second_round, 2)   # 新世代重新全量校验，而非命中旧缓存
        self.assertEqual(verified["metadata"]["tmp"]["sha256"],
                         self.patch.source_fingerprint(self.tmp)["sha256"])

    def test_changed_package_cancels_after_oserror_without_retry(self):
        self.pending()
        def tamper(_):
            self.tmp.write_bytes(b"tampered package")
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.monitor.time, "sleep", side_effect=tamper) as sleep, \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch.os, "replace", side_effect=PermissionError("locked")) as replace:
            self.monitor.main()
        replace.assert_called_once()
        sleep.assert_called_once()
        self.assertEqual(self.asar.read_bytes(), b"official version")

    def relaunch_request(self, **overrides):
        exe = self.root / "ZCode.exe"
        exe.write_bytes(b"stub executable")
        payload = {
            "version": 1,
            "asar": str(self.asar.resolve()),
            "argv": [str(exe), "--flag"],
            "cwd": str(self.root),
            "pid": 4242,
            "createdAt": time.time() * 1000,
        }
        payload.update(overrides)
        request = self.runtime / "relaunch-request.json"
        request.write_text(json.dumps(payload), encoding="utf-8")
        return exe, request

    def test_maybe_relaunch_spawns_the_recorded_client_after_finalize(self):
        exe, request = self.relaunch_request()
        popen_saw_request = []

        def spawn_recording_order(*args, **kwargs):
            # review：spec 规则 4——先删请求再拉起，Popen 时请求必须已不在。
            popen_saw_request.append(request.exists())
            return mock.DEFAULT

        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "is_elevated", return_value=False), \
                mock.patch.object(self.patch, "zcode_exe_for", return_value=exe), \
                mock.patch.object(self.monitor.subprocess, "Popen",
                                  side_effect=spawn_recording_order) as spawn:
            self.assertTrue(self.monitor._maybe_relaunch())
        self.assertFalse(request.exists())
        self.assertEqual(popen_saw_request, [False])
        spawn.assert_called_once()
        args, kwargs = spawn.call_args
        # review 安全审查：拉起一律裸启动推导出的客户端 exe——请求 argv 尾部不消费
        # （提权监控进程里 --inspect-brk/--gpu-launcher 等任意参数可构成提权代码执行面）。
        self.assertEqual(args[0], [str(exe)])
        self.assertEqual(kwargs["cwd"], str(self.root))
        self.assertEqual(kwargs["stdin"], self.monitor.subprocess.DEVNULL)
        self.assertEqual(kwargs["stdout"], self.monitor.subprocess.DEVNULL)
        self.assertEqual(kwargs["stderr"], self.monitor.subprocess.DEVNULL)
        if os.name == "nt":
            self.assertTrue(kwargs["creationflags"])   # DETACHED_PROCESS|CREATE_NEW_PROCESS_GROUP
        else:
            self.assertTrue(kwargs["start_new_session"])
        self.assertTrue(kwargs["close_fds"])
        self.assertIn("relaunch ok",
                      (self.runtime / "install-monitor.log").read_text(encoding="utf-8"))

    def test_maybe_relaunch_never_spawns_while_the_client_is_running(self):
        exe, request = self.relaunch_request()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value={"1"}), \
                mock.patch.object(self.patch, "zcode_exe_for", return_value=exe), \
                mock.patch.object(self.monitor.subprocess, "Popen") as spawn:
            self.assertFalse(self.monitor._maybe_relaunch())
        spawn.assert_not_called()
        self.assertFalse(request.exists())
        self.assertIn("client still running",
                      (self.runtime / "install-monitor.log").read_text(encoding="utf-8"))

    def test_maybe_relaunch_rejects_invalid_requests_without_spawning(self):
        cases = [
            ({"asar": str(self.root / "other.asar")}, "asar mismatch"),
            ({"createdAt": 0}, "stale request"),
            ({"version": 99}, "invalid request"),
            # review 安全审查：未来时间戳不得绕过 15 分钟有效期窗。
            ({"createdAt": (time.time() + 3600) * 1000}, "stale request"),
            # review 安全审查：argv 尾部不消费，指针到别处的 argv 不再构成拒绝/放行依据。
            ({"argv": ["C:\\evil\\tool.exe", "--inspect-brk=127.0.0.1:9229"]}, None),
        ]
        cases += [
            # review 变异 M9：未来容差 60s 的两侧边界——30s 内放行、91s 拒绝。
            ({"createdAt": (time.time() + 30) * 1000}, None),
            ({"createdAt": (time.time() + 91) * 1000}, "stale request"),
        ]
        for overrides, reason in cases:
            exe, request = self.relaunch_request(**overrides)
            with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                    mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                    mock.patch.object(self.patch, "is_elevated", return_value=False), \
                    mock.patch.object(self.patch, "zcode_exe_for", return_value=exe), \
                    mock.patch.object(self.monitor.subprocess, "Popen") as spawn:
                if reason is None:
                    # 恶意 argv 尾部被无视：仍按推导 exe 裸启动，绝不出现在命令行里。
                    self.assertTrue(self.monitor._maybe_relaunch())
                    spawn.assert_called_once()
                    self.assertEqual(spawn.call_args.args[0], [str(exe)])
                else:
                    self.assertFalse(self.monitor._maybe_relaunch())
                    spawn.assert_not_called()
            if reason is not None:
                self.assertFalse(request.exists())
                self.assertIn(reason,
                              (self.runtime / "install-monitor.log").read_text(encoding="utf-8"))

    def test_maybe_relaunch_skips_on_elevated_monitor_or_unknown_exe(self):
        # review 安全审查：提权监控不拉起（不以管理员令牌拉起 GUI 宿主、封死提权链
        # 参数注入面）；zcode_exe_for 推导失败时不做 basename 同名回退（可指向任意
        # 同名二进制）。
        exe, request = self.relaunch_request()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "is_elevated", return_value=True), \
                mock.patch.object(self.patch, "zcode_exe_for", return_value=exe), \
                mock.patch.object(self.monitor.subprocess, "Popen") as spawn:
            self.assertFalse(self.monitor._maybe_relaunch())
        spawn.assert_not_called()
        self.assertFalse(request.exists())
        self.assertIn("elevated monitor",
                      (self.runtime / "install-monitor.log").read_text(encoding="utf-8"))
        exe2, request2 = self.relaunch_request()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "is_elevated", return_value=False), \
                mock.patch.object(self.patch, "zcode_exe_for", return_value=None), \
                mock.patch.object(self.monitor.subprocess, "Popen") as spawn:
            self.assertFalse(self.monitor._maybe_relaunch())
        spawn.assert_not_called()
        self.assertFalse(request2.exists())
        self.assertIn("executable undetermined",
                      (self.runtime / "install-monitor.log").read_text(encoding="utf-8"))

    def test_maybe_relaunch_never_spawns_when_pid_probe_unavailable(self):
        # review 变异 P5：zcode_pids() 为 None（tasklist/pgrep 不可用）时无法确认
        # 客户端已退出——绝不拉起，与「客户端仍在跑」同一安全侧。
        exe, request = self.relaunch_request()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=None), \
                mock.patch.object(self.patch, "is_elevated", return_value=False), \
                mock.patch.object(self.patch, "zcode_exe_for", return_value=exe), \
                mock.patch.object(self.monitor.subprocess, "Popen") as spawn:
            self.assertFalse(self.monitor._maybe_relaunch())
        spawn.assert_not_called()
        self.assertFalse(request.exists())

    def test_visible_monitor_relaunches_and_reports_after_install_finalize(self):
        # review 变异 P13：可见监控收尾成功后整条拉起链——Popen 恰一次、请求消费、
        # 终屏提示「已按重启请求自动重新启动 ZCode」。
        self.pending()
        exe, request = self.relaunch_request()
        screens = []
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "draw",
                                  side_effect=lambda lines: screens.append("\n".join(lines))), \
                mock.patch.object(self.monitor, "zcode_pids",
                                  side_effect=[set()] * 12 + [KeyboardInterrupt]), \
                mock.patch.object(self.monitor.time, "sleep", lambda *_: None), \
                mock.patch.object(self.patch, "is_elevated", return_value=False), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "zcode_exe_for", return_value=exe), \
                mock.patch.object(self.monitor.subprocess, "run"), \
                mock.patch.object(self.monitor.subprocess, "Popen") as spawn:
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()   # _run 无自然退出路径，用 KI 收束（拉起断言在其后）
        spawn.assert_called_once()
        self.assertEqual(spawn.call_args.args[0], [str(exe)])
        self.assertFalse(request.exists())
        self.assertTrue(screens)
        self.assertTrue(any("已按重启请求自动重新启动" in line for line in screens))

    def test_finalize_then_relaunch_in_one_quiet_run(self):
        # issue #372：quit-only 应用内重启的真实收尾链——TMP 替换后同一轮消费请求并拉起。
        self.pending()
        exe, request = self.relaunch_request()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "is_elevated", return_value=False), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "zcode_exe_for", return_value=exe), \
                mock.patch.object(self.monitor.subprocess, "Popen") as spawn:
            self.monitor.main()
        self.assertEqual(self.asar.read_bytes(), b"verified package")
        self.assertFalse(self.tmp.exists())
        self.assertFalse(request.exists())
        spawn.assert_called_once()
        self.assertEqual(spawn.call_args.args[0], [str(exe)])

    def test_remove_finalize_does_not_consume_relaunch_request(self):
        # review 一致性：与可见监控同一门控——remove 收尾不消费应用内重启交接请求。
        self.pending(operation="remove")
        exe, request = self.relaunch_request()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "zcode_exe_for", return_value=exe), \
                mock.patch.object(self.monitor.subprocess, "Popen") as spawn:
            self.monitor.main()
        self.assertEqual(self.asar.read_bytes(), b"verified package")   # remove 包替换后的字节
        self.assertFalse(self.tmp.exists())
        self.assertTrue(request.exists())
        spawn.assert_not_called()

    def sidecar(self):
        return json.loads(self.tmp.with_name(self.tmp.name + ".json").read_text(encoding="utf-8"))

    def write_sidecar(self, meta):
        self.tmp.with_name(self.tmp.name + ".json").write_text(json.dumps(meta), encoding="utf-8")

    def flip_to_publishing_journal(self):
        # _publish_pending 的 journal 中间态（issue #228）：cancelled+publishing=True
        meta = self.sidecar()
        meta["operation"] = "cancelled"
        meta["publishing"] = True
        self.write_sidecar(meta)

    def flip_back_to_install(self):
        try:
            meta = self.sidecar()
        except FileNotFoundError:
            return   # 收尾已完成、sidecar 已删（完成路径的 sleep 复用本夹具时）
        meta.pop("publishing", None)
        meta["operation"] = "install"
        self.write_sidecar(meta)

    def test_quiet_monitor_rides_through_publishing_journal_window(self):
        # issue #228：补桥链 publish 的 journal 窗口（cancelled+publishing，期间要全量
        # hash 大包，秒级以上）恰逢轮询时，监控读到的是瞬时态，应重试续守到新世代并
        # 照常收尾，而不是按「来源失效」退出让位——退出后 launch_monitor 的去重认定
        # 「已有监控在等」不再拉新监控，pending 成孤儿，之后每次「完全退出」都不再
        # 触发替换（报告案例拖了 3 轮重启）。
        self.pending()
        self.flip_to_publishing_journal()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", side_effect=[{"1"}] + [set()] * 8), \
                mock.patch.object(self.monitor, "wait_any_exit"), \
                mock.patch.object(self.monitor.time, "sleep",
                                  side_effect=lambda *_args: self.flip_back_to_install()), \
                mock.patch.object(self.patch, "self_check", return_value=True):
            self.monitor.main()
        self.assertEqual(self.asar.read_bytes(), b"verified package")
        self.assertFalse(self.tmp.exists())

    def test_visible_monitor_survives_publishing_journal_window(self):
        # 同上，窗口模式：journal 窗口画「发布中」等待屏继续值守，绝不画「取消收尾」
        # 终屏退出。
        self.pending()
        self.flip_to_publishing_journal()
        screens = []
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "draw",
                                  side_effect=lambda lines: screens.append("\n".join(lines))), \
                mock.patch.object(self.monitor, "zcode_pids", side_effect=[{"1"}, {"1"}, KeyboardInterrupt]), \
                mock.patch.object(self.monitor, "wait_any_exit"), \
                mock.patch.object(self.monitor.time, "monotonic", side_effect=[0, 1, 2, 3, 4]), \
                mock.patch.object(self.monitor.time, "sleep",
                                  side_effect=lambda *_args: self.flip_back_to_install()), \
                mock.patch.object(self.patch, "self_check", return_value=True):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        self.assertTrue(screens)
        self.assertIn("正在发布", screens[0])   # 首屏即「发布中」等待，而非「请重启」/「失效」
        self.assertNotIn("失效", "\n".join(screens))

    def test_visible_monitor_finalize_phase_busy_keeps_waiting(self):
        # 预检通过后、收尾前 sidecar 翻成发布中 journal（并发 publish 的亚秒窗口）：
        # 收尾本轮让位，但不画「替换失败/已失效」误导屏（其手动指引同样会被 Busy
        # 拒绝），下轮按「发布中」等待屏续守到发布完成再收尾（issue #228 review 补强）。
        self.pending()
        screens = []
        finalize_calls = []
        real_finalize = self.monitor.finalize_tmp
        def finalize_once(verified=None):
            finalize_calls.append(True)
            if len(finalize_calls) == 1:
                self.flip_to_publishing_journal()
                raise self.patch.PendingTmpBusy("pending publish in progress")
            return real_finalize(verified=verified)
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "draw",
                                  side_effect=lambda lines: screens.append("\n".join(lines))), \
                mock.patch.object(self.monitor, "zcode_pids",
                                  side_effect=[{"1"}, {"1"}] + [set()] * 6 + [KeyboardInterrupt]), \
                mock.patch.object(self.monitor, "wait_any_exit"), \
                mock.patch.object(self.monitor.time, "monotonic", side_effect=[0, 1, 2, 3, 4, 5, 6]), \
                mock.patch.object(self.monitor.time, "sleep",
                                  side_effect=lambda *_args: self.flip_back_to_install()), \
                mock.patch.object(self.monitor, "finalize_tmp", side_effect=finalize_once), \
                mock.patch.object(self.patch, "self_check", return_value=True):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        joined = "\n".join(screens)
        self.assertNotIn("失效", joined)
        self.assertNotIn("占用", joined)   # 不误报「替换失败（文件仍被占用？）」终屏
        self.assertIn("正在发布", joined)
        self.assertEqual(len(finalize_calls), 2)   # 发布完成后收尾重试成功
        self.assertEqual(self.asar.read_bytes(), b"verified package")

    def test_visible_monitor_publishing_journal_respects_one_day_deadline(self):
        # 发布方死在 journal 写后遗留的卡死 pending（发布中进程被杀/os.replace 被占用）：
        # 窗口模式 Busy 轮同样受一天期限约束，不无限值守持锁（issue #228 review 补强）。
        self.pending()
        self.flip_to_publishing_journal()
        screens = []
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "draw",
                                  side_effect=lambda lines: screens.append("\n".join(lines))), \
                mock.patch.object(self.monitor, "zcode_pids", side_effect=[{"1"}, {"1"}]), \
                mock.patch.object(self.monitor.time, "monotonic", side_effect=[0, 86401]), \
                mock.patch.object(self.monitor.time, "sleep"), \
                mock.patch.object(self.patch, "self_check", return_value=True):
            self.monitor.main()
        joined = "\n".join(screens)
        self.assertIn("超过一天", joined)
        self.assertNotIn("失效", joined)

    def test_windows_quiet_launch_uses_no_window_flag(self):
        flags = {"CREATE_NO_WINDOW": 0x08000000, "CREATE_BREAKAWAY_FROM_JOB": 0x01000000}
        # WMI 通道不可用时的树内回退：无窗口 + 优先尝试脱离 Job（会话清理不连带杀掉收尾监控）
        with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1"}), \
                mock.patch.object(self.patch, "IS_WIN", True), \
                mock.patch.object(self.patch, "_spawn_via_wmi", return_value=None), \
                mock.patch.multiple(self.patch.subprocess, create=True, **flags), \
                mock.patch.object(self.patch.subprocess, "Popen") as spawn:
            self.patch.launch_monitor(0)
        self.assertEqual(spawn.call_count, 1)
        self.assertEqual(spawn.call_args.kwargs["creationflags"], 0x08000000 | 0x01000000)
        self.assertFalse(spawn.call_args.kwargs.get("start_new_session"))

    def test_windows_breakaway_denied_falls_back_to_plain_flags(self):
        flags = {"CREATE_NO_WINDOW": 0x08000000, "CREATE_BREAKAWAY_FROM_JOB": 0x01000000}
        with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1"}), \
                mock.patch.object(self.patch, "IS_WIN", True), \
                mock.patch.object(self.patch, "_spawn_via_wmi", return_value=None), \
                mock.patch.multiple(self.patch.subprocess, create=True, **flags), \
                mock.patch.object(self.patch.subprocess, "Popen",
                                  side_effect=[OSError("job object does not allow breakaway"),
                                               mock.DEFAULT]) as spawn, \
                contextlib.redirect_stderr(io.StringIO()) as err:
            self.patch.launch_monitor(0)
        self.assertEqual(spawn.call_count, 2)
        self.assertEqual(spawn.call_args_list[0].kwargs["creationflags"], 0x08000000 | 0x01000000)
        self.assertEqual(spawn.call_args_list[1].kwargs["creationflags"], 0x08000000)
        # 降级不能静默（issue #208 修复建议 1）：留痕只许走 stderr。
        # 关键词取两语言文案共有的 "issue #208"——fixture 异常消息含 "breakaway"，
        # 用它断言会靠 {e} 插值蒙混过关，锁不住实现文案。
        self.assertIn("issue #208", err.getvalue())

    def test_windows_quiet_launch_prefers_wmi_detached_spawn(self):
        # issue #208：hook/插件宿主场景的 Job 常拒绝 breakaway，树内监控活不过宿主
        # 回收——静默收尾优先经 WMI（父进程 WmiPrvSE）脱离调用方进程树拉起。
        flags = {"CREATE_NO_WINDOW": 0x08000000, "CREATE_BREAKAWAY_FROM_JOB": 0x01000000}
        with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1"}), \
                mock.patch.object(self.patch, "IS_WIN", True), \
                mock.patch.object(self.patch, "_wmi_interpreter", return_value=r"C:\Py\pythonw.exe"), \
                mock.patch.object(self.patch, "_spawn_via_wmi", return_value=4321) as wmi, \
                mock.patch.multiple(self.patch.subprocess, create=True, **flags), \
                mock.patch.object(self.patch.subprocess, "Popen") as spawn:
            result = self.patch.launch_monitor(1.5)
        self.assertEqual(result, 4321)
        wmi.assert_called_once()
        wmi_cmd = wmi.call_args.args[0]
        self.assertEqual(wmi_cmd[0], r"C:\Py\pythonw.exe")   # WMI 无创建标志位：必须 pythonw
        # cmd[1] 同目录不变式与树内通道一致（issue #163）
        self.assertTrue(wmi_cmd[1].endswith("install_monitor.py"))
        self.assertEqual(wmi_cmd[2], "1.500")
        self.assertEqual(wmi_cmd[3], str(self.patch.ASAR))
        self.assertEqual(wmi_cmd[4], str(self.patch.RUNTIME))
        self.assertEqual(wmi_cmd[5], "--quiet")   # WMI 不继承环境：静默开关随命令行传达
        spawn.assert_not_called()

    def test_windows_wmi_channel_disabled_by_env(self):
        # ZUSAGE_MONITOR_NO_WMI=1：排查/测试出口，直接走树内拉起。
        # _wmi_interpreter 必须显式桩为可用：否则 POSIX 上真实探测返回 None、门体
        # 根本执行不到，NO_WMI 出口被删也不会红。
        flags = {"CREATE_NO_WINDOW": 0x08000000, "CREATE_BREAKAWAY_FROM_JOB": 0x01000000}
        env = {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1", "ZUSAGE_MONITOR_NO_WMI": "1"}
        with mock.patch.dict(os.environ, env), \
                mock.patch.object(self.patch, "IS_WIN", True), \
                mock.patch.object(self.patch, "_wmi_interpreter", return_value=r"C:\Py\pythonw.exe"), \
                mock.patch.object(self.patch, "_spawn_via_wmi") as wmi, \
                mock.patch.multiple(self.patch.subprocess, create=True, **flags), \
                mock.patch.object(self.patch.subprocess, "Popen") as spawn:
            self.patch.launch_monitor(0)
        wmi.assert_not_called()
        self.assertEqual(spawn.call_count, 1)

    def test_windows_wmi_skipped_without_pythonw(self):
        # 无 pythonw.exe（venv 等）不得用 python.exe 顶替：WMI 创建没有标志位可用，
        # 会在交互会话闪现控制台窗——宁缺毋滥，跳过 WMI 走树内回退。
        flags = {"CREATE_NO_WINDOW": 0x08000000, "CREATE_BREAKAWAY_FROM_JOB": 0x01000000}
        with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1"}), \
                mock.patch.object(self.patch, "IS_WIN", True), \
                mock.patch.object(self.patch, "_wmi_interpreter", return_value=None), \
                mock.patch.object(self.patch, "_spawn_via_wmi") as wmi, \
                mock.patch.multiple(self.patch.subprocess, create=True, **flags), \
                mock.patch.object(self.patch.subprocess, "Popen") as spawn:
            self.patch.launch_monitor(0)
        wmi.assert_not_called()
        self.assertEqual(spawn.call_count, 1)

    def _visible_win_launch(self, popen_side_effect=None, wmi_pid=None, extra_env=None):
        """Windows 可见（手动安装）监控拉起夹具：返回 (结果, Popen mock, WMI mock, stdout, stderr)。"""
        flags = {"CREATE_NEW_CONSOLE": 0x10, "CREATE_BREAKAWAY_FROM_JOB": 0x01000000}
        env = {"ZUSAGE_NO_MONITOR": "", "ZUSAGE_MONITOR_QUIET": "", "ZUSAGE_MONITOR_NO_WMI": ""}
        env.update(extra_env or {})
        with mock.patch.dict(os.environ, env), \
                mock.patch.object(self.patch, "IS_WIN", True), \
                mock.patch.object(self.patch, "_wmi_interpreter", return_value=r"C:\Py\pythonw.exe"), \
                mock.patch.object(self.patch, "_spawn_via_wmi", return_value=wmi_pid) as wmi, \
                mock.patch.multiple(self.patch.subprocess, create=True, **flags), \
                mock.patch.object(self.patch.subprocess, "Popen", side_effect=popen_side_effect) as spawn, \
                contextlib.redirect_stdout(io.StringIO()) as out, \
                contextlib.redirect_stderr(io.StringIO()) as err:
            result = self.patch.launch_monitor(1.5)
        return result, spawn, wmi, out.getvalue(), err.getvalue()

    def test_windows_visible_breakaway_denied_hands_over_to_wmi_survivor(self):
        # 手动安装（可见监控）与 issue #208 同源：breakaway 被拒时树内窗口会随 ZCode
        # 退出一起消失；改走 WMI 脱离的静默监控，不再留注定被回收的树内监控。
        result, spawn, wmi, out, err = self._visible_win_launch(
            popen_side_effect=OSError("job object does not allow breakaway"), wmi_pid=4321)
        self.assertEqual(result, 4321)
        self.assertEqual(spawn.call_count, 1)   # 只试过一次 breakaway，没有树内回退
        wmi.assert_called_once()
        wmi_cmd = wmi.call_args.args[0]
        self.assertEqual(wmi_cmd[0], r"C:\Py\pythonw.exe")
        self.assertTrue(wmi_cmd[1].endswith("install_monitor.py"))
        self.assertEqual(wmi_cmd[2:], ["1.500", str(self.patch.ASAR), str(self.patch.RUNTIME), "--quiet"])
        self.assertIn("没有监控窗口", out)   # 文案如实：不再让用户找窗口
        self.assertEqual(err, "")

    def test_windows_visible_breakaway_denied_and_wmi_unavailable_falls_back_in_tree(self):
        result, spawn, wmi, out, err = self._visible_win_launch(
            popen_side_effect=[OSError("job object does not allow breakaway"), mock.DEFAULT],
            wmi_pid=None)
        self.assertEqual(spawn.call_count, 2)
        self.assertEqual(spawn.call_args_list[0].kwargs["creationflags"], 0x10 | 0x01000000)
        self.assertEqual(spawn.call_args_list[1].kwargs["creationflags"], 0x10)
        wmi.assert_called_once()
        self.assertIn("issue #208", err)   # 最后一级回退保留 #208 留痕
        self.assertNotIn("没有监控窗口", out)

    def test_windows_visible_breakaway_success_never_uses_wmi(self):
        result, spawn, wmi, out, err = self._visible_win_launch(wmi_pid=4321)
        self.assertEqual(spawn.call_count, 1)
        self.assertEqual(spawn.call_args.kwargs["creationflags"], 0x10 | 0x01000000)
        wmi.assert_not_called()
        self.assertEqual(out, "")

    def test_windows_visible_wmi_survivor_respects_no_wmi_switch(self):
        result, spawn, wmi, out, err = self._visible_win_launch(
            popen_side_effect=[OSError("denied"), mock.DEFAULT], extra_env={"ZUSAGE_MONITOR_NO_WMI": "1"})
        wmi.assert_not_called()
        self.assertEqual(spawn.call_count, 2)

    def test_visible_launch_reports_existing_monitor_but_quiet_launch_stays_silent(self):
        # 同目标已有监控持锁：可见模式如实告知"没有新窗口"；静默模式（hook，机器协议
        # stdout）一个字都不输出。
        with self.patch.monitor_instance_lock() as held:
            self.assertTrue(held)
            with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "", "ZUSAGE_MONITOR_QUIET": ""}), \
                    mock.patch.object(self.patch.subprocess, "Popen") as spawn, \
                    contextlib.redirect_stdout(io.StringIO()) as visible:
                self.patch.launch_monitor(0)
            spawn.assert_not_called()
            self.assertIn("已有监控", visible.getvalue())
            with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "1"}), \
                    mock.patch.object(self.patch.subprocess, "Popen") as spawn, \
                    contextlib.redirect_stdout(io.StringIO()) as quiet:
                self.patch.launch_monitor(0)
            spawn.assert_not_called()
            self.assertEqual(quiet.getvalue(), "")

    def test_wmi_spawn_encodes_full_command_line(self):
        # -EncodedCommand 承载 UTF-16LE base64：命令行经 list2cmdline 整体嵌入
        # PS 单引号串（内嵌单引号翻倍），任何失败不得抛出。
        cmd = ["C:/Program Bin/pythonw.exe", str(ROOT / "install_monitor.py"), "1.5",
               r"D:\a b\app.asar", r"C:\rt x'q", "--quiet"]
        with mock.patch.object(self.patch.subprocess, "run") as run:
            run.return_value = mock.Mock(returncode=0, stdout=b"4321")
            pid = self.patch._spawn_via_wmi(cmd)
        self.assertEqual(pid, 4321)
        argv = run.call_args.args[0]
        self.assertEqual(argv[:4], ["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand"])
        # 同步阻塞在 hook 进程内：必须有超时，且输出必须被捕获（不污染协议 stdout）
        self.assertEqual(run.call_args.kwargs["timeout"], self.patch.WMI_TIMEOUT)
        self.assertTrue(run.call_args.kwargs["capture_output"])
        script = base64.b64decode(argv[4]).decode("utf-16-le")
        expected = subprocess.list2cmdline(cmd)
        self.assertIn(expected.replace("'", "''"), script)
        self.assertIn("Win32_Process", script)
        # 创建失败必须在 PS 侧退出非零（缺了它 [int]$null 求值为 0，会被当成功
        # PID 返回，回退链被绕过——issue #208 的「无人收尾」以假成功复现）
        self.assertIn("ReturnValue -ne 0", script)
        self.assertIn("exit 1", script)
        self.assertIn("$r.ProcessId", script)

    def test_windows_client_running_probe_hides_console(self):
        # issue #221：hook 由无控制台宿主拉起时，tasklist 这类控制台程序会被分配
        # 可见新终端（Windows Terminal 弹空白标签）——SessionStart 每次都走的高频主源。
        flags = {"CREATE_NO_WINDOW": 0x08000000}
        probe = mock.Mock(return_value=mock.Mock(returncode=0, stdout="INFO: No tasks are running"))
        with mock.patch.object(self.patch, "IS_WIN", True), \
                mock.patch.multiple(self.patch.subprocess, create=True, **flags), \
                mock.patch.object(self.patch.subprocess, "run", probe):
            self.assertFalse(self.patch.client_running())
        self.assertEqual(probe.call_args.kwargs["creationflags"], 0x08000000)

    def test_windows_wmi_powershell_probe_hides_console(self):
        # issue #221：WMI 拉起通道本身经 powershell -EncodedCommand，同样会弹窗。
        flags = {"CREATE_NO_WINDOW": 0x08000000}
        probe = mock.Mock(return_value=mock.Mock(returncode=0, stdout=b"4321"))
        with mock.patch.multiple(self.patch.subprocess, create=True, **flags), \
                mock.patch.object(self.patch.subprocess, "run", probe):
            self.assertEqual(self.patch._spawn_via_wmi(["pythonw", "monitor.py"]), 4321)
        self.assertEqual(probe.call_args.kwargs["creationflags"], 0x08000000)

    def test_windows_monitor_tasklist_probe_hides_console(self):
        # issue #221：静默监控（WMI pythonw / CREATE_NO_WINDOW 拉起，无控制台）
        # 每 10s 轮询 zcode_pids——不加标志就是「无限弹黑框」的第二来源。
        flags = {"CREATE_NO_WINDOW": 0x08000000}
        probe = mock.Mock(return_value=mock.Mock(returncode=0, stdout=b""))
        with mock.patch.object(os, "name", "nt"), \
                mock.patch.multiple(self.monitor.subprocess, create=True, **flags), \
                mock.patch.object(self.monitor.subprocess, "run", probe):
            self.assertEqual(self.monitor.zcode_pids(), set())
        self.assertEqual(probe.call_args.kwargs["creationflags"], 0x08000000)

    def test_windows_monitor_pid_starts_probe_hides_console(self):
        # issue #221：PowerShell Get-Process 探测同_tasklist；可见监控窗口的子进程
        # 继承控制台不受影响，加标志只是堵住无控制台调用路径（防御未来静默复用）。
        flags = {"CREATE_NO_WINDOW": 0x08000000}
        filetime = int((time.time() + 11644473600) * 10000000)
        probe = mock.Mock(return_value=mock.Mock(returncode=0,
                                                 stdout=f"123|{filetime}\n".encode("ascii")))
        with mock.patch.object(os, "name", "nt"), \
                mock.patch.multiple(self.monitor.subprocess, create=True, **flags), \
                mock.patch.object(self.monitor.subprocess, "run", probe):
            starts = self.monitor.zcode_pid_starts({"123"})
        self.assertEqual(probe.call_args.kwargs["creationflags"], 0x08000000)
        self.assertEqual(list(starts), ["123"])

    def _overlay_install_module(self):
        return module("quiet_overlay_install_test",
                      ROOT / "plugins" / "zcode-token-usage-statusbar" / "overlay_install.py")

    def test_windows_verifier_timeout_taskkill_hides_console(self):
        # issue #227：验收器挂起超时后的 taskkill 收尾在无控制台宿主里同样会
        # 分配新控制台弹空白终端标签（与 #221 同机制，仅超时路径才走到，低频）。
        overlay = self._overlay_install_module()
        flags = {"CREATE_NO_WINDOW": 0x08000000}
        process = mock.Mock(pid=4321, returncode=1)
        process.communicate.side_effect = [subprocess.TimeoutExpired(["node"], 10), (b"", b"")]
        probe = mock.Mock(return_value=mock.Mock(returncode=0))
        with mock.patch.object(os, "name", "nt"), \
                mock.patch.object(overlay.subprocess, "Popen", return_value=process), \
                mock.patch.multiple(overlay.subprocess, create=True, **flags), \
                mock.patch.object(overlay.subprocess, "run", probe):
            with self.assertRaises(subprocess.TimeoutExpired):
                overlay._run_verifier(["node", "-e", "1"], {})
        self.assertEqual(probe.call_args.args[0][:2], ["taskkill", "/T"])
        self.assertEqual(probe.call_args.kwargs["creationflags"], 0x08000000)

    def test_verifier_popen_hides_console_for_console_fallback_candidates(self):
        # issue #227 边界：_node_candidates 首选 GUI 子系统的 ZCode.exe 不受影响，
        # 但启动失败会回退 PATH 上的 node.exe（控制台子系统）——无控制台宿主里
        # 同步验收本身就会弹窗；标志对 GUI 候选与 POSIX 均无副作用，一并覆盖。
        overlay = self._overlay_install_module()
        flags = {"CREATE_NO_WINDOW": 0x08000000}
        process = mock.Mock(returncode=0)
        process.communicate.return_value = (b"ok", b"")
        with mock.patch.object(os, "name", "nt"), \
                mock.patch.object(overlay.subprocess, "Popen", return_value=process) as popen, \
                mock.patch.multiple(overlay.subprocess, create=True, **flags):
            result = overlay._run_verifier(["node", "-e", "1"], {})
        self.assertEqual(popen.call_args.kwargs["creationflags"], 0x08000000)
        self.assertFalse(popen.call_args.kwargs["start_new_session"])
        self.assertEqual(result.stdout, "ok")

    def test_wmi_interpreter_probe(self):
        # pythonw.exe 探测本体：命中同目录文件返回其路径；缺失返回 None（绝不回退
        # python.exe，WMI 无标志位会闪控制台窗）；sys.executable 为空（嵌入式场景）
        # 不抛异常、直接 None。
        with tempfile.TemporaryDirectory() as td:
            exe = Path(td) / "python.exe"
            pythonw = Path(td) / "pythonw.exe"
            pythonw.write_bytes(b"")
            with mock.patch.object(sys, "executable", str(exe)):
                self.assertEqual(self.patch._wmi_interpreter(), str(pythonw))
            pythonw.unlink()
            with mock.patch.object(sys, "executable", str(exe)):
                self.assertIsNone(self.patch._wmi_interpreter())
            with mock.patch.object(sys, "executable", ""):
                self.assertIsNone(self.patch._wmi_interpreter())

    def test_wmi_spawn_failure_modes_return_none(self):
        cmd = ["pythonw", "install_monitor.py", "0", "a", "b", "--quiet"]
        with mock.patch.object(self.patch.subprocess, "run",
                               return_value=mock.Mock(returncode=1, stdout=b"")):
            self.assertIsNone(self.patch._spawn_via_wmi(cmd))
        with mock.patch.object(self.patch.subprocess, "run", side_effect=OSError("no powershell")):
            self.assertIsNone(self.patch._spawn_via_wmi(cmd))
        with mock.patch.object(self.patch.subprocess, "run",
                               side_effect=subprocess.TimeoutExpired(cmd=["powershell"], timeout=15)):
            self.assertIsNone(self.patch._spawn_via_wmi(cmd))
        # 含 surrogate 的路径在 encode("utf-16-le") 抛 UnicodeEncodeError（ValueError 子类）：
        # 逃逸会击穿 launch_monitor 的 OSError 兜底，必须在此转 None 走树内回退
        with mock.patch.object(self.patch.subprocess, "run", side_effect=ValueError("encoding")):
            self.assertIsNone(self.patch._spawn_via_wmi(cmd))
        with mock.patch.object(self.patch.subprocess, "run",
                               return_value=mock.Mock(returncode=0, stdout=b"not-a-pid")):
            self.assertIsNone(self.patch._spawn_via_wmi(cmd))

    def test_monitor_quiet_flag_parses_without_env(self):
        # WMI 拉起不继承调用方环境：--quiet 必须独立等效于 ZUSAGE_MONITOR_QUIET=1，
        # 且不影响位置参数（epoch/asar/runtime）的解析。
        argv = ["install_monitor.py", "0", str(self.asar), str(self.runtime), "--quiet"]
        with mock.patch.object(sys, "argv", argv), \
                mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_QUIET": ""}):
            flagged = module("quiet_flag_test", ROOT / "install_monitor.py")
        self.assertTrue(flagged.QUIET)
        self.assertEqual(flagged.ASAR, self.asar)
        self.assertEqual(flagged.RUNTIME_DIR, self.runtime)
        with mock.patch.object(sys, "argv", argv[:-1]), \
                mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_QUIET": ""}):
            plain = module("quiet_noflag_test", ROOT / "install_monitor.py")
        self.assertFalse(plain.QUIET)

    @staticmethod
    def _query_process_image(kernel32, handle):
        """Windows：查询句柄对应的可执行映像路径；进程已退出或查询失败返回 None。"""
        buf = ctypes.create_unicode_buffer(1024)
        size = ctypes.c_uint(len(buf))
        fn = kernel32.QueryFullProcessImageNameW
        fn.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_wchar_p, ctypes.POINTER(ctypes.c_uint)]
        fn.restype = ctypes.c_int
        if not fn(ctypes.c_void_p(handle), 0, buf, ctypes.byref(size)):
            return None
        return buf.value

    @staticmethod
    def _get_process_exit_code(kernel32, handle):
        code = ctypes.c_uint(0)
        fn = kernel32.GetExitCodeProcess
        fn.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint)]
        fn.restype = ctypes.c_int
        if not fn(ctypes.c_void_p(handle), ctypes.byref(code)):
            return None
        return code.value

    def _verify_wmi_monitor_exit(self, pid, interpreter, log_path, *, kernel32=None,
                                 query_image=None, get_exit_code=None,
                                 wait_ms=30000, log_timeout=5.0):
        """验证 WMI 脱离拉起的 quiet 监控真正执行并干净退出（WDA-140）。

        Win32_Process.Create 是异步的：无 pending 包的 pythonw 往往在 powershell 回传 PID
        前就已跑完退出，OpenProcess(pid) 因而返回 NULL（或更糟，并发下 PID 被无关进程复用）。
        因此：①句柄可开时先核对映像路径防误杀复用 PID、只对确认的 pythonw 等待与查退出码；
        ②无论句柄是否赶上存活窗，均以 install-monitor.log 里的 [<pid>] 记录作正面执行证据。
        """
        if kernel32 is None:
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        if query_image is None:
            query_image = lambda h: self._query_process_image(kernel32, h)
        if get_exit_code is None:
            get_exit_code = lambda h: self._get_process_exit_code(kernel32, h)
        open_fn = kernel32.OpenProcess
        if hasattr(open_fn, "restype"):
            open_fn.argtypes = [ctypes.c_uint, ctypes.c_int, ctypes.c_uint]
            open_fn.restype = ctypes.c_void_p
        # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE
        handle = open_fn(0x00101001, False, pid)
        if handle:
            try:
                image = query_image(handle)
                same_image = (image is not None and
                              os.path.normcase(os.path.abspath(image))
                              == os.path.normcase(os.path.abspath(interpreter)))
                if image is None or same_image:
                    wait_fn = kernel32.WaitForSingleObject
                    if hasattr(wait_fn, "argtypes"):
                        wait_fn.argtypes = [ctypes.c_void_p, ctypes.c_uint]
                        wait_fn.restype = ctypes.c_uint
                    if wait_fn(ctypes.c_void_p(handle), wait_ms) != 0:   # WAIT_OBJECT_0
                        if same_image:
                            term_fn = kernel32.TerminateProcess
                            if hasattr(term_fn, "argtypes"):
                                term_fn.argtypes = [ctypes.c_void_p, ctypes.c_uint]
                                term_fn.restype = ctypes.c_int
                            term_fn(ctypes.c_void_p(handle), 1)
                        self.fail("监控未在 30s 内干净退出")
                    exit_code = get_exit_code(handle)
                    if exit_code is not None:
                        self.assertEqual(exit_code, 0, f"监控非零退出：exit_code={exit_code}")
            finally:
                close_fn = kernel32.CloseHandle
                if hasattr(close_fn, "argtypes"):
                    close_fn.argtypes = [ctypes.c_void_p]
                    close_fn.restype = ctypes.c_int
                close_fn(ctypes.c_void_p(handle))
        marker = f"[{pid}] no relaunch request"
        deadline = time.monotonic() + log_timeout
        content = ""
        while True:
            if log_path.exists():
                content = log_path.read_text(encoding="utf-8", errors="replace")
                if marker in content:
                    return
            if time.monotonic() >= deadline:
                break
            time.sleep(0.05)
        self.fail(f"监控日志未出现预期退出记录 {marker!r}（log_exists={log_path.exists()}, tail={content[-200:]!r}）")

    def test_wmi_monitor_verifier_accepts_fast_exit_proven_by_monitor_log(self):
        # WDA-140 回归：子监控在 powershell 回传 PID 前已干净退出（OpenProcess 返回 NULL），
        # 只要 install-monitor.log 留下同 PID 的退出记录即判通过，不再误红。
        log_path = self.runtime / "install-monitor.log"
        log_path.write_text("2026-12-08 22:00:00 [4321] no relaunch request (finalize without in-app restart)\n",
                            encoding="utf-8")
        fake_k32 = mock.Mock()
        fake_k32.OpenProcess.return_value = 0
        self._verify_wmi_monitor_exit(4321, r"C:\Py\pythonw.exe", log_path,
                                      kernel32=fake_k32, log_timeout=0.2)
        fake_k32.WaitForSingleObject.assert_not_called()
        fake_k32.TerminateProcess.assert_not_called()
        # 反证：日志缺失该 PID 记录时仍必须失败，不能对无效/崩溃拉起假绿
        with self.assertRaises(AssertionError):
            self._verify_wmi_monitor_exit(9999, r"C:\Py\pythonw.exe", log_path,
                                          kernel32=fake_k32, log_timeout=0.05)

    def test_wmi_monitor_verifier_never_terminates_reused_unrelated_pid(self):
        # WDA-140 回归：并发下旧 PID 被无关进程复用时，绝不能等待或 TerminateProcess 误杀它。
        log_path = self.runtime / "install-monitor.log"
        log_path.write_text("2026-12-08 22:00:00 [4321] no relaunch request (finalize without in-app restart)\n",
                            encoding="utf-8")
        fake_k32 = mock.Mock()
        fake_k32.OpenProcess.return_value = 99
        self._verify_wmi_monitor_exit(4321, r"C:\Py\pythonw.exe", log_path,
                                      kernel32=fake_k32,
                                      query_image=lambda _h: r"C:\Windows\System32\notepad.exe",
                                      log_timeout=0.2)
        fake_k32.WaitForSingleObject.assert_not_called()
        fake_k32.TerminateProcess.assert_not_called()
        fake_k32.CloseHandle.assert_called_once()

    @unittest.skipIf(os.name != "nt", "WMI 实机拉起仅在 Windows 验证")
    def test_windows_wmi_spawn_real_monitor_exits_cleanly(self):
        # 行为级实机验证：真实 WMI 创建 pythonw 监控（无待收尾包 → quiet_finalize
        # 立即返回），进程应干净退出——证明脱离式通道 + --quiet + 导入链完整可用。
        interpreter = self.patch._wmi_interpreter()
        if interpreter is None:
            self.skipTest("pythonw.exe 不可用")
        pid = self.patch._spawn_via_wmi(
            [interpreter, str(ROOT / "install_monitor.py"), "0", str(self.asar), str(self.runtime), "--quiet"])
        self.assertIsNotNone(pid)
        self._verify_wmi_monitor_exit(pid, interpreter, self.runtime / "install-monitor.log")

    def test_oserror_retry_stops_at_one_day_deadline(self):
        self.pending()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.monitor.time, "monotonic", side_effect=[0, 1, 2, 86400]), \
                mock.patch.object(self.monitor.time, "sleep") as sleep, \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch.os, "replace", side_effect=PermissionError("locked")) as replace:
            self.monitor.main()
        replace.assert_called_once()
        sleep.assert_called_once_with(self.monitor.POLL)
        self.assertTrue(self.tmp.exists())

    def test_quiet_monitor_gives_up_on_unwritable_target_after_replace_failure(self):
        # issue #130：无提权 monitor 在受保护目录上 replace 重试注定失败（恒
        # PermissionError），空转一天还占着实例锁、挡住提权重跑重建收尾——
        # replace 失败且目标不可写时必须立即退出（锁随进程释放，不进入下一轮睡眠）。
        self.pending()
        attempts = []
        def denied(src, dst):
            attempts.append((src, dst))
            raise PermissionError("protected directory")
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "target_writable", return_value=False), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.monitor.time, "sleep",
                                  side_effect=AssertionError("unwritable target must not retry")), \
                mock.patch.object(self.patch.os, "replace", side_effect=denied):
            self.monitor.main()
        self.assertEqual(len(attempts), 1)
        self.assertTrue(self.tmp.exists())
        with self.patch.monitor_instance_lock() as acquired:
            self.assertTrue(acquired)   # 锁已释放：提权重跑能立即拉起新监控接管

    def test_visible_monitor_reports_unwritable_target_and_stops_retrying(self):
        # issue #130：客户端已退出但 replace 因权限失败时，「文件仍被占用？」与
        # 继续重试都是错误导向——受保护目录上应显示管理员指引并退出（仅保留 BYE
        # 提示停留，不再进入 POLL 重试循环）。
        self.pending()
        def no_retry(seconds):
            if seconds == self.monitor.POLL:
                raise AssertionError("unwritable target must not retry")
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "target_writable", return_value=False), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.monitor, "draw") as draw, \
                mock.patch.object(self.monitor.time, "sleep", side_effect=no_retry), \
                mock.patch.object(self.patch.os, "replace",
                                  side_effect=PermissionError("protected directory")):
            self.monitor.main()
        output = "\n".join(draw.call_args.args[0])
        self.assertIn("管理员", output)
        self.assertNotIn("仍被占用", output)

    def test_visible_monitor_pending_footer_warns_when_elevated(self):
        # issue #130：提权 monitor 是受保护目录上唯一能收尾的进程，「本窗口可随时
        # 关闭，不影响安装结果」在此不成立——关窗即杀死唯一收尾者且系统不会重建。
        # issue #163：非提权同样不能保留原文案——独立链没有 SessionStart hook，
        # 关窗后 pending 无人收尾会永久搁浅（插件链也要等下次会话才重建）。页脚
        # 按提权身份区分重建门槛，且警告仅限有待收尾包时（review 变异 M9：合取项
        # `pending is not None` 若缺失，安装完成等待重启等无 pending 态也会误警告）。
        def stop(_):
            raise KeyboardInterrupt
        def draw_once(with_pending, elevated):
            if with_pending:
                self.pending()
            else:
                self.tmp.unlink(missing_ok=True)   # 清掉上一轮的夹具包，确保 pending=None
                self.patch.TMP_META.unlink(missing_ok=True)
            with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                    mock.patch.object(self.monitor, "QUIET", False), \
                    mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                    mock.patch.object(self.monitor, "zcode_pids", return_value={"1"}), \
                    mock.patch.object(self.monitor, "wait_any_exit", side_effect=KeyboardInterrupt), \
                    mock.patch.object(self.monitor.time, "monotonic", return_value=0), \
                    mock.patch.object(self.patch, "is_elevated", return_value=elevated), \
                    mock.patch.object(self.patch, "self_check", return_value=True), \
                    mock.patch.object(self.monitor, "draw") as draw, \
                    mock.patch.object(self.monitor.time, "sleep", side_effect=stop):
                with self.assertRaises(KeyboardInterrupt):
                    self.monitor.main()
            return "\n".join(draw.call_args.args[0])
        for elevated in (True, False):
            with self.subTest(elevated=elevated, pending=True):
                output = draw_once(True, elevated)
                self.assertNotIn("可随时关闭", output)
                self.assertIn("保持本窗口", output)
                if elevated:
                    self.assertIn("管理员", output)
                else:
                    self.assertIn("重新运行安装", output)
                    self.assertNotIn("管理员", output)
        for elevated in (True, False):
            with self.subTest(elevated=elevated, pending=False):
                output = draw_once(False, elevated)
                self.assertIn("可随时关闭", output)
                self.assertNotIn("保持本窗口", output)

    def test_visible_monitor_footer_is_benign_once_finalize_finished(self):
        # review 2026-10-31：提权 monitor 完成 asar 替换后的成功屏上，「收尾未完成前请
        # 保持本窗口开启」是自相矛盾文案——收尾已落定，关窗不再影响结果。
        self.pending()
        draws = []
        def stop(_):
            raise KeyboardInterrupt
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "is_elevated", return_value=True), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.monitor, "draw", side_effect=lambda lines: draws.append("\n".join(lines))), \
                mock.patch.object(self.monitor.time, "sleep", side_effect=stop):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        self.assertTrue(draws, "at least one frame drawn")
        output = draws[-1]
        self.assertIn("替换完成", output)
        self.assertIn("可随时关闭", output)
        self.assertNotIn("保持本窗口", output)

    def test_visible_monitor_footer_is_benign_when_finalize_denied(self):
        # finalize_denied 终屏的指引是「以管理员身份重跑安装」：本窗口已确定无法收尾，
        # 「保持本窗口开启」在此既矛盾又错误（关窗不会停止任何东西）。
        self.pending()
        draws = []
        def stop(_):
            raise KeyboardInterrupt
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "is_elevated", return_value=True), \
                mock.patch.object(self.patch, "target_writable", return_value=False), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch.os, "replace",
                                  side_effect=PermissionError("protected directory")), \
                mock.patch.object(self.monitor, "draw", side_effect=lambda lines: draws.append("\n".join(lines))), \
                mock.patch.object(self.monitor.time, "sleep", side_effect=stop):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        self.assertTrue(draws, "at least one frame drawn")
        output = draws[-1]
        self.assertIn("管理员", output)
        self.assertIn("可随时关闭", output)
        self.assertNotIn("保持本窗口", output)

    def test_visible_oserror_retries_cached_validation_until_success(self):
        self.pending()
        replace = self.patch.os.replace
        attempts = []
        def locked(src, dst):
            attempts.append((src, dst))
            if len(attempts) == 1:
                raise PermissionError("locked")
            return replace(src, dst)
        def stop(_):
            if not self.tmp.exists():
                raise KeyboardInterrupt
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "source_fingerprint", wraps=self.patch.source_fingerprint) as hashes, \
                mock.patch.object(self.patch.os, "replace", side_effect=locked), \
                mock.patch.object(self.monitor, "draw"), \
                mock.patch.object(self.monitor.time, "sleep", side_effect=stop) as sleep:
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        self.assertEqual(len(attempts), 2)
        self.assertEqual(hashes.call_count, 2)
        self.assertEqual(sleep.call_count, 2)

    def test_visible_monitor_rejects_old_source_and_unknown_packages(self):
        for known in (False, True):
            with self.subTest(known=known):
                if known:
                    self.pending()
                    self.asar.write_bytes(b"upgraded official version")
                else:
                    self.tmp.write_bytes(b"unknown package")
                with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                        mock.patch.object(self.monitor, "QUIET", False), \
                        mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                        mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                        mock.patch.object(self.patch, "self_check", return_value=True), \
                        mock.patch.object(self.monitor, "draw"), \
                        mock.patch.object(self.monitor.time, "sleep", side_effect=AssertionError("invalid TMP must cancel")), \
                        mock.patch.object(self.monitor.os, "replace") as replace:
                    self.monitor.main()
                replace.assert_not_called()

    def test_failed_syntax_is_not_activated_by_quiet_or_visible_monitor(self):
        from tests.helpers.py_test_support import make_asar
        for quiet in (True, False):
            for operation in ("install", "remove"):
                with self.subTest(quiet=quiet, operation=operation):
                    entry = b"const broken = ;"
                    if operation == "remove":
                        entry += self.patch.INJECT_LINE.encode()
                    make_asar(self.asar, entry)
                    original = self.asar.read_bytes()
                    (self.runtime / "inject-main.cjs").write_text("// fixture")
                    with mock.patch.object(self.patch, "syntax_check", return_value=False), \
                            mock.patch.object(self.patch, "client_running", return_value=False):
                        with contextlib.redirect_stdout(io.StringIO()):
                            self.assertFalse(getattr(self.patch, operation)())
                    # A later monitor must not authorize the rejected package even if
                    # its own syntax checker is unavailable or now accepts it.
                    with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                            mock.patch.object(self.monitor, "QUIET", quiet), \
                            mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                            mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                            mock.patch.object(self.patch, "self_check", return_value=True), \
                            mock.patch.object(self.patch, "syntax_check", return_value=True), \
                            mock.patch.object(self.monitor, "draw"), \
                            mock.patch.object(self.monitor.time, "sleep", side_effect=KeyboardInterrupt):
                        try:
                            self.monitor.main()
                        except KeyboardInterrupt:
                            pass
                    self.assertEqual(self.asar.read_bytes(), original)

    def test_visible_monitor_finishes_remove_metadata_without_reinjecting(self):
        self.pending(b"removed package", operation="remove")
        def stop(_):
            raise KeyboardInterrupt
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.patch, "self_check", return_value=True) as check, \
                mock.patch.object(self.monitor, "draw"), \
                mock.patch.object(self.monitor.time, "sleep", side_effect=stop):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        check.assert_called_once_with(self.tmp, expect=False)
        self.assertEqual(self.asar.read_bytes(), b"removed package")

    def test_visible_monitor_fallback_hint_includes_asar_path(self):
        # 回归（issue #14 同款根因，复审后追加 --runtime）：窗口模式"也可手动执行"提示若不带
        # --asar/--runtime，standalone 跑该命令会用默认猜测路径、且会被 sidecar 来源授权
        # 校验拒绝；patch_install.py 自身三处同文案已有专门测试，这里补窗口监控拼接的这处。
        # issue #163：脚本还要指向运行目录副本，clone 删除后裸文件名无处可解析。
        self.tmp.write_bytes(b"pending")
        def stop(_):
            raise KeyboardInterrupt
        with mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "patch_module", return_value=self.patch), \
                mock.patch.object(self.patch, "pending_tmp", return_value={"operation": "install"}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.monitor, "finalize_tmp", return_value=False), \
                mock.patch.object(self.monitor, "draw") as draw, \
                mock.patch.object(self.monitor.time, "sleep", side_effect=stop):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        lines = draw.call_args.args[0]
        output = "\n".join(lines)
        tool = self.monitor.RUNTIME_DIR / "patch_install.py"
        self.assertIn(f'--asar "{self.asar}"', output)
        self.assertIn(f'--runtime "{self.patch.RUNTIME}"', output)
        self.assertIn(f'"{sys.executable}" "{tool}"', output)

    def test_visible_monitor_upgrade_hint_points_at_runtime_copy(self):
        # issue #163 review（变异 M9 守护）：「已重启但未检测到注入加载」的请重新运行
        # 提示同样要指向运行目录副本，裸文件名在 clone 删除后无法执行。
        # 进程序列：启动采集 {"1"}（旧实例），随后新实例 {"2"}（与采集不相交）；
        # 时间序列：t0=100 → 轮1 now=100（记 new_since，显示「正在确认」）→ 轮2 now=221
        # （超过 CONFIRM_WAIT=120，进入升级提示分支）；sleep 首次放行、二次中断收帧。
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "patch_module", return_value=self.patch), \
                mock.patch.object(self.monitor, "zcode_pids", side_effect=[{"1"}, {"2"}, {"2"}]), \
                mock.patch.object(self.monitor.time, "time", side_effect=[100, 100, 221]), \
                mock.patch.object(self.monitor, "draw") as draw, \
                mock.patch.object(self.monitor.time, "sleep", side_effect=[None, KeyboardInterrupt()]):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        output = "\n".join(draw.call_args.args[0])
        tool = self.monitor.RUNTIME_DIR / "patch_install.py"
        self.assertIn("请重新运行", output)
        self.assertIn(f'"{sys.executable}" "{tool}"', output)
        self.assertNotIn('python patch_install.py', output)

    def test_visible_monitor_remove_fallback_hint_has_no_runtime_flag(self):
        # remove 不走来源授权的 runtime 校验，提示不该带这个用不上的参数。
        self.tmp.write_bytes(b"pending")
        def stop(_):
            raise KeyboardInterrupt
        with mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "patch_module", return_value=self.patch), \
                mock.patch.object(self.patch, "pending_tmp", return_value={"operation": "remove"}), \
                mock.patch.object(self.monitor, "zcode_pids", return_value=set()), \
                mock.patch.object(self.monitor, "finalize_tmp", return_value=False), \
                mock.patch.object(self.monitor, "draw") as draw, \
                mock.patch.object(self.monitor.time, "sleep", side_effect=stop):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        output = "\n".join(draw.call_args.args[0])
        self.assertIn(f'remove --asar "{self.asar}"', output)
        self.assertNotIn("--runtime", output)

    def test_visible_monitor_upgrade_reinstall_hint_includes_asar_path(self):
        # 回归：ZCode 官方升级覆盖 asar 后提示"重新运行 install"（无 --finalize，不涉及
        # sidecar，不需要 --runtime），同样必须带 --asar 才能 standalone 跑通。
        with mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(sys, "argv", ["install_monitor.py", "0"]), \
                mock.patch.object(self.monitor, "zcode_pids", side_effect=[{"1"}, {"2"}, {"2"}]), \
                mock.patch.object(self.monitor, "diag_fresh", return_value=None), \
                mock.patch.object(self.monitor, "CONFIRM_WAIT", -1), \
                mock.patch.object(self.monitor, "draw") as draw, \
                mock.patch.object(self.monitor.time, "sleep", side_effect=KeyboardInterrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        output = "\n".join(draw.call_args.args[0])
        self.assertIn(f'--asar "{self.asar}"', output)


class PendingWaitPanelTests(unittest.TestCase):
    """issue #185：Windows 关窗后客户端驻留托盘/后台，pending 收尾等不到进程全退的
    空档。等待画面要点名「关窗不等于退出」并显示最早进程启动时刻与补丁排定的先后；
    进程启动时间探测只在 PID 集合变化时查询（PowerShell 冷启动慢）。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.home.mkdir()
        home = mock.patch.dict(os.environ, {"HOME": str(self.home), "USERPROFILE": str(self.home)})
        home.start()
        self.addCleanup(home.stop)
        self.asar = self.root / "app.asar"
        self.asar.write_bytes(b"official version")
        self.tmp = self.root / "app.asar.zusage.tmp"
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        self.epoch = 1740000000.0
        with mock.patch.object(sys, "argv", ["install_monitor.py", str(int(self.epoch)), str(self.asar), str(self.runtime)]), \
                mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_QUIET": "1"}):
            self.monitor = module("pid_starts_monitor_test", ROOT / "install_monitor.py")
        self.patch = module("pid_starts_patch_test", ROOT / "patch_install.py")
        self.patch.set_target(self.asar)
        self.patch.set_runtime(self.runtime)

    def en_monitor(self):
        (self.runtime / "config.json").write_text('{"lang": "en"}', encoding="utf-8")
        with mock.patch.object(sys, "argv", ["install_monitor.py", str(int(self.epoch)), str(self.asar), str(self.runtime)]):
            return module("pid_starts_monitor_en", ROOT / "install_monitor.py")

    def pending(self, data=b"verified package", operation="install"):
        source = self.patch.source_fingerprint(self.asar)
        self.tmp.write_bytes(data)
        with mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "syntax_check", return_value=True):
            self.patch.write_tmp_metadata(source, operation)

    def draw_pending(self, monitor, pids, starts):
        self.pending()
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(sys, "argv", ["install_monitor.py", str(int(self.epoch)), str(self.asar), str(self.runtime)]), \
                mock.patch.object(monitor, "QUIET", False), \
                mock.patch.object(monitor, "zcode_pids", return_value=pids), \
                mock.patch.object(monitor, "zcode_pid_starts", return_value=starts), \
                mock.patch.object(monitor, "wait_any_exit", side_effect=KeyboardInterrupt), \
                mock.patch.object(monitor.time, "monotonic", return_value=0), \
                mock.patch.object(self.patch, "is_elevated", return_value=False), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(monitor, "draw") as draw:
            with self.assertRaises(KeyboardInterrupt):
                monitor.main()
        return "\n".join(draw.call_args.args[0])

    def test_pending_panel_names_window_quit_and_shows_oldest_process(self):
        output = self.draw_pending(self.monitor, {"101", "102"},
                                   {"101": self.epoch - 3600, "102": self.epoch - 60})
        self.assertIn("当前 ZCode 进程数：2", output)
        self.assertIn("关闭窗口不等于退出", output)
        self.assertIn("最早进程", output)
        self.assertIn("早于补丁排定", output)
        self.assertIn("托盘", output)
        self.assertIn("任务管理器", output)
        # 时间值本身也要锁（review 变异：%H:%M:%S 改成 %M:%H 时分颠倒不红）。
        self.assertIn(time.strftime("%H:%M:%S", time.localtime(self.epoch - 3600)), output)
        self.assertIn(time.strftime("%H:%M:%S", time.localtime(self.epoch)), output)

    def test_pending_panel_uses_earliest_process_not_latest(self):
        # 「最早」语义：混合早晚夹具必须取最早值（min 被换成 max 会落进中性分支、
        # 显示排定之后的晚进程时刻——那批进程根本不是收尾要等的目标）。
        output = self.draw_pending(self.monitor, {"101", "102"},
                                   {"101": self.epoch - 3600, "102": self.epoch + 60})
        self.assertIn("早于补丁排定", output)
        self.assertIn(time.strftime("%H:%M:%S", time.localtime(self.epoch - 3600)), output)
        self.assertNotIn(time.strftime("%H:%M:%S", time.localtime(self.epoch + 60)), output)

    def test_pending_panel_english_copy(self):
        output = self.draw_pending(self.en_monitor(), {"101"},
                                   {"101": self.epoch - 3600})
        self.assertIn("closing the window is not quitting", output)
        self.assertIn("before the patch was scheduled", output)
        self.assertIn("tray", output)

    def test_pending_panel_oldest_not_before_epoch_is_neutral(self):
        # 最早进程不早于补丁排定（排定后旧进程曾全退、又开了新进程）：
        # 只客观并列两个时刻，不得误报「早于」。
        output = self.draw_pending(self.monitor, {"101"}, {"101": self.epoch + 60})
        self.assertIn("最早进程", output)
        self.assertIn("补丁排定", output)
        self.assertNotIn("早于补丁排定", output)

    def test_pending_panel_without_process_starts_still_hints_tray(self):
        # 启动时间探测不可用（命令缺失等）时只隐去该行，托盘指引仍在。
        output = self.draw_pending(self.monitor, {"101", "102"}, None)
        self.assertNotIn("最早进程", output)
        self.assertIn("托盘", output)

    def test_pid_starts_queried_only_when_pid_set_changes(self):
        # 集合不变不重查：PowerShell 冷启动可达数秒，逐轮轮询调用会拖慢画面刷新。
        # zcode_pids 第一跳被 pids0 启动采集吃掉，故给 4 个值跑 3 帧。
        self.pending()
        draws = []
        with mock.patch.dict(sys.modules, {"patch_install": self.patch}), \
                mock.patch.object(sys, "argv", ["install_monitor.py", str(int(self.epoch)), str(self.asar), str(self.runtime)]), \
                mock.patch.object(self.monitor, "QUIET", False), \
                mock.patch.object(self.monitor, "zcode_pids",
                                  side_effect=[{"101"}, {"101"}, {"101"}, {"102"}]), \
                mock.patch.object(self.monitor, "zcode_pid_starts",
                                  return_value={"101": self.epoch - 60}) as starts, \
                mock.patch.object(self.monitor, "wait_any_exit",
                                  side_effect=[None, None, KeyboardInterrupt]), \
                mock.patch.object(self.monitor.time, "monotonic", return_value=0), \
                mock.patch.object(self.patch, "is_elevated", return_value=False), \
                mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.monitor, "draw",
                                  side_effect=lambda lines: draws.append("\n".join(lines))):
            with self.assertRaises(KeyboardInterrupt):
                self.monitor.main()
        self.assertTrue(draws, "at least one frame drawn")
        self.assertEqual(starts.call_count, 2)

    def test_zcode_pid_starts_parses_powershell_filetime(self):
        calls = []
        def fake_run(argv, capture_output=None, timeout=None, creationflags=None):
            calls.append((list(argv), timeout))
            return types.SimpleNamespace(stdout=b"101|134000000000000000\r\n102|134000000060000000\r\n")
        fake = types.SimpleNamespace(run=fake_run, TimeoutExpired=subprocess.TimeoutExpired)
        with mock.patch.object(self.monitor, "os", types.SimpleNamespace(name="nt")), \
                mock.patch.object(self.monitor, "subprocess", fake):
            starts = self.monitor.zcode_pid_starts({"101", "102"})
        self.assertEqual(starts, {"101": 13400000000.0 - 11644473600,
                                  "102": 13400000006.0 - 11644473600})
        # 命令形状（review 复审补强）：timeout 缺了挂死的 PowerShell 会无限阻塞
        # 收尾监控（issue #130 场景 hook 重建不了它）；进程名口径须与 zcode_pids
        # 的 tasklist "IMAGENAME eq ZCode.exe" 一致。
        argv, timeout = calls[0]
        self.assertEqual(timeout, 20)
        self.assertIn("-NoProfile", argv)
        self.assertIn("Get-Process ZCode", " ".join(argv))

    def test_zcode_pid_starts_parses_ps_lstart(self):
        # 显式钉住 posix 分支：Windows 宿主上不钉会落到 nt 分支（fake 无 timeout
        # 形参直接 TypeError），本仓库的 Python 回归在 Windows 也要保持双平台绿。
        calls = []
        def fake_run(argv, capture_output=None, env=None):
            calls.append((list(argv), env))
            return types.SimpleNamespace(stdout=b"  101 Mon Nov  3 10:19:58 2026\n  102 Sun Nov  2 09:00:00 2026\n")
        fake = types.SimpleNamespace(run=fake_run, TimeoutExpired=subprocess.TimeoutExpired)
        with mock.patch.object(self.monitor, "os", types.SimpleNamespace(name="posix", environ=os.environ)), \
                mock.patch.object(self.monitor, "subprocess", fake):
            starts = self.monitor.zcode_pid_starts({"102", "101"})
        self.assertEqual(starts["101"], time.mktime(time.strptime("Mon Nov  3 10:19:58 2026", "%a %b %d %H:%M:%S %Y")))
        self.assertEqual(starts["102"], time.mktime(time.strptime("Sun Nov  2 09:00:00 2026", "%a %b %d %H:%M:%S %Y")))
        argv, env = calls[0]
        self.assertIn("-p", argv)
        self.assertIn("101,102", argv)
        self.assertEqual(env["LC_ALL"], "C")

    def test_zcode_pid_starts_unavailable_or_garbage_returns_none(self):
        def boom(*args, **kwargs):
            raise OSError("detection command unavailable")
        fake = types.SimpleNamespace(run=boom, TimeoutExpired=subprocess.TimeoutExpired)
        with mock.patch.object(self.monitor, "subprocess", fake):
            self.assertIsNone(self.monitor.zcode_pid_starts({"101"}))
        # PowerShell 挂死到 timeout=20 也必须返回 None，不能让未捕获异常杀死整个
        # 收尾监控进程（受保护目录场景 hook 重建不了它，issue #130）。
        def hang(*args, **kwargs):
            raise subprocess.TimeoutExpired(cmd="powershell", timeout=20)
        hung = types.SimpleNamespace(run=hang, TimeoutExpired=subprocess.TimeoutExpired)
        with mock.patch.object(self.monitor, "os", types.SimpleNamespace(name="nt")), \
                mock.patch.object(self.monitor, "subprocess", hung):
            self.assertIsNone(self.monitor.zcode_pid_starts({"101"}))
        garbage = types.SimpleNamespace(
            run=lambda *args, **kwargs: types.SimpleNamespace(stdout=b"nonsense\n"),
            TimeoutExpired=subprocess.TimeoutExpired)
        with mock.patch.object(self.monitor, "subprocess", garbage):
            self.assertIsNone(self.monitor.zcode_pid_starts({"101"}))
        stub = mock.Mock()
        with mock.patch.object(self.monitor, "subprocess", stub):
            self.assertEqual(self.monitor.zcode_pid_starts(set()), {})
            stub.run.assert_not_called()


class WaitAnyExitTests(unittest.TestCase):
    """Windows 句柄等待分支：用假 kernel32 在任意平台覆盖分支逻辑。"""

    def setUp(self):
        with mock.patch.object(sys, "argv", ["install_monitor.py", "0", "app.asar", "."]):
            self.monitor = module("wait_any_exit_test", ROOT / "install_monitor.py")

    def wait(self, opened, error):
        kernel32 = mock.Mock()
        kernel32.OpenProcess.side_effect = lambda access, inherit, pid: opened.get(pid, 0)
        with mock.patch.object(self.monitor, "os", types.SimpleNamespace(name="nt")), \
                mock.patch.object(ctypes, "WinDLL", create=True, return_value=kernel32), \
                mock.patch.object(ctypes, "get_last_error", create=True, return_value=error), \
                mock.patch.object(self.monitor.time, "sleep") as sleep:
            self.monitor.wait_any_exit(["11", "12"], 10)
        return kernel32, sleep

    def test_waits_on_every_handle_and_closes_them(self):
        kernel32, sleep = self.wait({11: 101, 12: 102}, error=0)
        count, handles, wait_all, timeout = kernel32.WaitForMultipleObjects.call_args.args
        self.assertEqual((count, list(handles), wait_all, timeout), (2, [101, 102], False, 10000))
        self.assertEqual([c.args for c in kernel32.CloseHandle.call_args_list], [(101,), (102,)])
        sleep.assert_not_called()

    def test_pid_gone_since_sampling_returns_immediately(self):
        # 采集后已退出（ERROR_INVALID_PARAMETER）：「任一退出」已发生，不能再等或睡，
        # 否则正好错过「退出→立即重启」空档。
        kernel32, sleep = self.wait({11: 101}, error=87)
        kernel32.WaitForMultipleObjects.assert_not_called()
        sleep.assert_not_called()
        kernel32.CloseHandle.assert_called_once_with(101)

    def test_inaccessible_processes_sleep_one_full_interval(self):
        # 进程都在但全部无权等待（ERROR_ACCESS_DENIED）：按轮询间隔睡，不忙转。
        kernel32, sleep = self.wait({}, error=5)
        kernel32.WaitForMultipleObjects.assert_not_called()
        sleep.assert_called_once_with(10)


if __name__ == "__main__":
    unittest.main()
