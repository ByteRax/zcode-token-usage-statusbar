# -*- coding: utf-8 -*-
"""macOS launchd app.asar 自愈监听回归（离线临时目录 + mock launchctl）。"""
import base64
import contextlib
import importlib.util
import json
import io
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]


class LaunchdWatcherTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        (self.runtime / "patch_install.py").write_text("# stub\n", encoding="utf-8")
        (self.runtime / "inject-main.cjs").write_text("// stub\n", encoding="utf-8")
        self.asar = self.root / "ZCode.app" / "Contents" / "Resources" / "app.asar"
        self.asar.parent.mkdir(parents=True)
        self.asar.write_bytes(b"asar-placeholder")
        self.home = self.root / "home"
        self.home.mkdir()

        spec = importlib.util.spec_from_file_location("patch_install_watch_test", ROOT / "patch_install.py")
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.pi.set_target(self.asar)
        self.pi.set_runtime(self.runtime)

        out = contextlib.redirect_stdout(io.StringIO())
        out.__enter__()
        self.addCleanup(out.__exit__, None, None, None)

    def test_build_launchd_plist_contains_watchpaths_and_path_env(self):
        xml_text = self.pi.build_launchd_plist(
            self.asar,
            self.runtime,
            python_exe="/opt/homebrew/bin/python3",
            script_path=self.runtime / "patch_install.py",
        )
        data = plistlib.loads(xml_text.encode("utf-8"))
        self.assertEqual(data["Label"], self.pi.LAUNCHD_LABEL)
        prog_args = data["ProgramArguments"]
        self.assertEqual(prog_args[:2], ["/bin/sh", "-c"])
        self.assertIn('exec "$py" "$2" watch-heal --asar "$3" --runtime "$4"', prog_args[2])
        self.assertEqual(
            prog_args[3:],
            [self.pi.LAUNCHD_LABEL, "/opt/homebrew/bin/python3",
             str(self.runtime / "patch_install.py"), str(self.asar), str(self.runtime)],
        )
        self.assertEqual(data["WatchPaths"], [str(self.asar), str(self.asar.parent)])
        self.assertTrue(data["RunAtLoad"])
        self.assertEqual(data["ThrottleInterval"], 15)
        path_parts = data["EnvironmentVariables"]["PATH"].split(":")
        self.assertIn("/opt/homebrew/bin", path_parts)
        self.assertIn("/usr/bin", path_parts)

    @unittest.skipUnless(os.name == "posix", "fallback /bin/sh 链只在 POSIX 实跑（v670 审查修复：从 plist 用例拆出显式留痕，Windows 不再静默缩水）")
    def test_launchd_fallback_shell_runs_system_python(self):
        # Verify fallback shell command runs system/PATH python3 when primary $1 disappears
        marker = self.root / "fallback-ran.txt"
        stub = self.root / "stub_patch.py"
        stub.write_text(
            f"import pathlib, sys\npathlib.Path({str(marker)!r}).write_text(' '.join(sys.argv[1:]), encoding='utf-8')\n",
            encoding="utf-8",
        )
        dead_py = str(self.root / "dead-preinstalled-tools" / "bin" / "python3")
        fallback_xml = self.pi.build_launchd_plist(
            self.asar, self.runtime, python_exe=dead_py, script_path=stub)
        fb_args = plistlib.loads(fallback_xml.encode("utf-8"))["ProgramArguments"]
        res = subprocess.run(fb_args, check=False, capture_output=True, text=True)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertIn("watch-heal", marker.read_text(encoding="utf-8"))

    def test_watch_heal_respects_optout_marker(self):
        (self.runtime / self.pi.OPTOUT_MARKER_NAME).write_text("optout\n", encoding="utf-8")
        with mock.patch.object(self.pi, "install") as m_install:
            ok = self.pi.watch_heal(notify=False)
        self.assertTrue(ok)
        m_install.assert_not_called()

    def test_watch_heal_skips_when_already_injected(self):
        entry = b"console.log(1);" + self.pi.INJECT_LINE.encode()
        with mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=({"size": 100, "mtime_ns": 1}, entry, {})), \
             mock.patch.object(self.pi, "install") as m_install:
            ok = self.pi.watch_heal(notify=False)
        self.assertTrue(ok)
        m_install.assert_not_called()

    def test_watch_heal_runs_quiet_install_and_honors_cooldown(self):
        seen_quiet = []

        def fake_install():
            seen_quiet.append(os.environ.get("ZUSAGE_MONITOR_QUIET"))
            return True

        prev_env = os.environ.pop("ZUSAGE_MONITOR_QUIET", None)
        try:
            with mock.patch.object(self.pi, "_archive_snapshot",
                                   return_value=({"size": 200, "mtime_ns": 999}, b"console.log(1);", {})), \
                 mock.patch.object(self.pi, "client_running", return_value=True), \
                 mock.patch.object(self.pi, "install", side_effect=fake_install) as m_install:
                self.assertTrue(self.pi.watch_heal(cooldown_sec=30.0, notify=False))
                self.assertEqual(m_install.call_count, 1)
                self.assertEqual(seen_quiet, ["1"])
                self.assertIsNone(os.environ.get("ZUSAGE_MONITOR_QUIET"))

                # Same asar snapshot within cooldown should be skipped
                self.assertTrue(self.pi.watch_heal(cooldown_sec=30.0, notify=False))
                self.assertEqual(m_install.call_count, 1)
        finally:
            if prev_env is not None:
                os.environ["ZUSAGE_MONITOR_QUIET"] = prev_env

    def test_watch_heal_failure_stops_repacking_until_asar_changes(self):
        with mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=({"size": 300, "mtime_ns": 111}, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "client_running", return_value=True), \
             mock.patch.object(self.pi, "install", return_value=False) as m_install:
            self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, 1)
            # Same broken asar_key should not retry even with cooldown_sec=0
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, 1)

        # Once app.asar changes (new size/mtime_ns), it retries
        with mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=({"size": 301, "mtime_ns": 222}, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "client_running", return_value=True), \
             mock.patch.object(self.pi, "install", return_value=True) as m_install:
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, 1)

    def test_overlay_install_sync_launchd_watcher(self):
        plugin_dir = ROOT / "plugins" / "zcode-token-usage-statusbar"
        sys.path.insert(0, str(plugin_dir))
        try:
            spec = importlib.util.spec_from_file_location("overlay_install_watch_test", plugin_dir / "overlay_install.py")
            oi = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(oi)
            fake_ok = mock.Mock(returncode=0, stdout="", stderr="")
            with mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": str(self.home)}), \
                 mock.patch.object(self.pi.subprocess, "run", return_value=fake_ok), \
                 mock.patch.object(oi.sys, "platform", "darwin"):
                oi._sync_launchd_watcher(self.runtime, self.pi, enabled=True)
                plist = self.pi.launchd_plist_path(self.home)
                self.assertTrue(plist.is_file())
                oi._sync_launchd_watcher(self.runtime, self.pi, enabled=False)
                self.assertFalse(plist.exists())
                # Opt-out prevents re-registering
                oi.optout_marker(self.runtime).write_text("1", encoding="utf-8")
                oi._sync_launchd_watcher(self.runtime, self.pi, enabled=True)
                self.assertFalse(plist.exists())
        finally:
            if str(plugin_dir) in sys.path:
                sys.path.remove(str(plugin_dir))

    def test_watch_heal_fast_paths_never_probe_asar_parent(self):
        """Guard against 15s infinite WatchPaths loop: fast paths must never call target_writable()."""
        injected_entry = b"console.log(1);" + self.pi.INJECT_LINE.encode()
        with mock.patch.object(self.pi, "target_writable", side_effect=AssertionError("must not write-probe ASAR.parent")), \
             mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=({"size": 100, "mtime_ns": 1}, injected_entry, {})):
            self.assertTrue(self.pi.watch_heal(notify=False))

        # Failed state fast-path must also never call target_writable()
        self.pi._write_watch_state({"asar_key": [str(self.pi.ASAR), 400, 555], "last_attempt": 1.0, "failed": True})
        with mock.patch.object(self.pi, "target_writable", side_effect=AssertionError("must not write-probe on failed fast-path")), \
             mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=({"size": 400, "mtime_ns": 555}, b"console.log(1);", {})):
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))

    def test_watch_heal_clears_stale_pending_and_failed_flags_once_archive_is_healed(self):
        """待替换包由收尾监视进程（或手动）换上去后不经过本模块的状态机：注入已在位时把遗留的
        排定／失败标记销账，否则体检永远报「已排定待替换包」或上一次的失败。清一次即稳态，不再写。"""
        healed = b"console.log(1);" + self.pi.INJECT_LINE.encode()
        for note, stale in (("排定", {"failed": False, "pending": True}),
                            ("失败", {"failed": True, "permanent": True, "fail_count": 1})):
            with self.subTest(note):
                self.pi._write_watch_state(dict({"asar_key": ["older-asar", 1, 2], "last_attempt": 5.0}, **stale))
                with mock.patch.object(self.pi, "_archive_snapshot",
                                       return_value=({"size": 300, "mtime_ns": 111}, healed, {})), \
                     mock.patch.object(self.pi, "install") as m_install:
                    self.assertTrue(self.pi.watch_heal(notify=False))
                    m_install.assert_not_called()
                    state = self.pi._read_watch_state()
                    self.assertFalse(state.get("pending") or state.get("failed"), note)
                    with mock.patch.object(self.pi, "_write_watch_state",
                                           wraps=self.pi._write_watch_state) as m_write:
                        self.assertTrue(self.pi.watch_heal(notify=False))
                    m_write.assert_not_called()

    def test_watch_log_trimmed_in_place_above_cap(self):
        log_file = self.root / "watcher.log"
        payload = (b"A" * (520 * 1024)) + b"TAIL_MARKER_END\n"
        log_file.write_bytes(payload)
        ino_before = log_file.stat().st_ino
        injected_entry = b"console.log(1);" + self.pi.INJECT_LINE.encode()
        with mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=({"size": 100, "mtime_ns": 1}, injected_entry, {})):
            self.assertTrue(self.pi.watch_heal(notify=False, log_path=log_file))
        st_after = log_file.stat()
        self.assertEqual(st_after.st_ino, ino_before)
        self.assertEqual(st_after.st_size, self.pi.WATCH_LOG_KEEP_BYTES)
        self.assertTrue(log_file.read_bytes().endswith(b"TAIL_MARKER_END\n"))

    def test_ensure_launchd_watcher_idempotent_and_refreshes_stale_plist(self):
        fake_ok = mock.Mock(returncode=0, stdout="", stderr="")
        with mock.patch.object(self.pi.subprocess, "run", return_value=fake_ok) as m_run, \
             mock.patch.object(self.pi, "launchd_watcher_alive", return_value=True):
            self.assertTrue(self.pi.ensure_launchd_watcher(self.asar, self.runtime, home_dir=self.home))
            first_calls = m_run.call_count
            # Second call with identical inputs does 0 subprocess calls
            self.assertTrue(self.pi.ensure_launchd_watcher(self.asar, self.runtime, home_dir=self.home))
            self.assertEqual(m_run.call_count, first_calls)
            # Corrupting/staling plist triggers automatic rewrite
            plist = self.pi.launchd_plist_path(self.home)
            plist.write_text("<plist>stale-dead-python</plist>", encoding="utf-8")
            self.assertTrue(self.pi.ensure_launchd_watcher(self.asar, self.runtime, home_dir=self.home))
            self.assertIn(str(self.asar), plist.read_text(encoding="utf-8"))

    @unittest.skipUnless(sys.platform == "darwin", "launchd sudo 安装链（pwd/getpwnam/chown）只在 macOS 实跑")
    def test_sudo_install_uses_real_user_gui_domain_and_chown(self):
        fake_ok = mock.Mock(returncode=0, stdout="", stderr="")
        fake_pw = mock.Mock(pw_uid=502, pw_gid=20)
        import pwd
        with mock.patch.object(self.pi, "sudo_user", return_value="alice"), \
             mock.patch.object(pwd, "getpwnam", return_value=fake_pw), \
             mock.patch.object(self.pi.os, "chown") as m_chown, \
             mock.patch.object(self.pi.subprocess, "run", return_value=fake_ok):
            self.assertEqual(self.pi._launchctl_domain(), "gui/502")
            self.assertTrue(self.pi.install_launchd_watcher(self.asar, self.runtime, home_dir=self.home, quiet=True))
            self.assertTrue(m_chown.called)
            self.assertTrue(all(c.args[1:] == (502, 20) for c in m_chown.call_args_list))

    def test_linux_systemd_units_build_and_lifecycle(self):
        special_asar = self.root / "dir%1" / "app.asar"
        path_txt, svc_txt = self.pi.build_systemd_units(
            special_asar, self.runtime, python_exe="/usr/bin/python3",
            script_path=self.runtime / "patch_install.py", is_system=False,
        )
        self.assertIn("PathChanged=" + str(special_asar).replace("%", "%%"), path_txt)
        self.assertIn("Unit=raxbox-asar-watcher.service", path_txt)
        self.assertIn("WantedBy=default.target", path_txt)
        self.assertIn("Type=oneshot", svc_txt)
        self.assertIn("StartLimitBurst=4", svc_txt)
        self.assertIn(r'exec \"$py\" \"$2\" watch-heal --asar \"$3\" --runtime \"$4\"', svc_txt)

        _, svc_sys_txt = self.pi.build_systemd_units(
            "/opt/ZCode/resources/app.asar", self.runtime, python_exe="/usr/bin/python3", is_system=True)
        self.assertIn("WantedBy=multi-user.target", svc_sys_txt)

        # Lifecycle & idempotence in temp home
        self.assertTrue(self.pi.ensure_systemd_watcher(self.asar, self.runtime, home_dir=self.home))
        path_file, svc_file, is_sys = self.pi.systemd_unit_paths(self.asar, home_dir=self.home)
        self.assertFalse(is_sys)
        self.assertTrue(path_file.is_file())
        self.assertTrue(svc_file.is_file())
        with mock.patch.object(self.pi, "install_systemd_watcher") as m_reinstall, \
             mock.patch.object(self.pi, "systemd_watcher_alive", return_value=True):
            self.assertTrue(self.pi.ensure_systemd_watcher(self.asar, self.runtime, home_dir=self.home))
            m_reinstall.assert_not_called()
        self.assertTrue(self.pi.systemd_watcher_status(home_dir=self.home))
        self.assertTrue(self.pi.remove_systemd_watcher(home_dir=self.home, quiet=True))
        self.assertFalse(path_file.exists())
        self.assertFalse(svc_file.exists())

    def test_windows_schtasks_xml_pythonw_filter_and_lifecycle(self):
        import xml.etree.ElementTree as ET

        # 0-byte WindowsApps stub must be rejected; real pythonw.exe accepted
        store_dir = self.root / "Microsoft" / "WindowsApps"
        store_dir.mkdir(parents=True)
        store_stub = store_dir / "pythonw.exe"
        store_stub.write_bytes(b"")
        self.assertFalse(self.pi._is_valid_win_pythonw(store_stub))

        py_dir = self.root / "Python312"
        py_dir.mkdir()
        console_py = py_dir / "python.exe"
        console_py.write_bytes(b"MZ-console")
        self.assertFalse(self.pi._is_valid_win_pythonw(console_py))
        real_pyw = py_dir / "pythonw.exe"
        real_pyw.write_bytes(b"MZ-windowless")
        self.assertEqual(self.pi._find_win_pythonw(console_py), str(real_pyw))

        special_rt = self.root / "R&D Space" / "runtime"
        xml_text = self.pi.build_schtasks_xml(self.asar, special_rt, real_pyw)
        # Strip UTF-16 declaration header for ElementTree string parse check, and verify UTF-16 encoding works
        self.assertTrue(xml_text.encode("utf-16").startswith(b"\xff\xfe") or xml_text.encode("utf-16").startswith(b"\xfe\xff"))
        root_el = ET.fromstring(xml_text.replace('encoding="UTF-16"', 'encoding="UTF-8"'))
        ns = {"t": "http://schemas.microsoft.com/windows/2004/02/mit/task"}
        self.assertEqual(root_el.find(".//t:MultipleInstancesPolicy", ns).text, "IgnoreNew")
        self.assertEqual(root_el.find(".//t:DisallowStartIfOnBatteries", ns).text, "false")
        self.assertEqual(root_el.find(".//t:Interval", ns).text, "PT10M")
        self.assertEqual(root_el.find(".//t:Command", ns).text, str(real_pyw))

        fake_ok = mock.Mock(returncode=0, stdout=b"", stderr=b"")
        with mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": str(self.home)}), \
             mock.patch.object(self.pi.subprocess, "run", return_value=fake_ok) as m_run, \
             mock.patch.object(self.pi, "schtasks_task_exists", return_value=True):
            self.assertTrue(self.pi.ensure_schtasks_watcher(
                self.asar, self.runtime, python_exe=console_py, quiet=True))
            self.assertEqual(m_run.call_count, 1)
            # Second ensure hits SHA-256 signature cache -> 0 write-path schtasks calls（v670 存活探针已打桩，不计数）
            self.assertTrue(self.pi.ensure_schtasks_watcher(
                self.asar, self.runtime, python_exe=console_py, quiet=True))
            self.assertEqual(m_run.call_count, 1)
            self.assertTrue(self.pi.schtasks_watcher_status())
            self.assertTrue(self.pi.remove_schtasks_watcher(runtime_path=self.runtime, quiet=True))
            self.assertFalse(self.pi._schtasks_sig_path(self.runtime).exists())

    def test_remove_schtasks_reports_failure_when_task_survives(self):
        # v670 审查修复：/Delete 被拒且任务仍注册时如实返回 False（不再伪装成功，
        # 否则残留任务每 10 分钟 heal 一次、RUNTIME.mkdir 会复活刚 rmtree 的数据目录）
        # v671 顺修：补 win32 平台门——POSIX 替身环境 _task_still_there 恒按不存在处理，
        # 原 #770 用例在该分支下断言 False 恒败（单跑对照 e015b655 确认为遗留红灯）
        denied = mock.Mock(returncode=1, stdout=b"", stderr=b"access denied")
        alive = mock.Mock(returncode=0, stdout=b"task\n", stderr=b"")
        with mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": str(self.home)}), \
             mock.patch.object(self.pi.sys, "platform", "win32"), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=[denied, alive]):
            self.assertFalse(self.pi.remove_schtasks_watcher(runtime_path=self.runtime, quiet=True))

    def test_ensure_schtasks_reinstalls_when_task_deleted_but_sig_remains(self):
        # v670 审查修复：sig 工件在而任务已被手动删除 → ensure 必须重装而非假报已就绪
        py_dir = self.root / "Python312b"
        py_dir.mkdir()
        (py_dir / "python.exe").write_bytes(b"MZ-console")
        real_pyw = py_dir / "pythonw.exe"
        real_pyw.write_bytes(b"MZ-windowless")
        fake_ok = mock.Mock(returncode=0, stdout=b"", stderr=b"")
        with mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": str(self.home)}), \
             mock.patch.object(self.pi.subprocess, "run", return_value=fake_ok) as m_run, \
             mock.patch.object(self.pi, "schtasks_task_exists", return_value=False):
            self.assertTrue(self.pi.ensure_schtasks_watcher(
                self.asar, self.runtime, python_exe=py_dir / "python.exe", quiet=True))
            self.assertTrue(self.pi.ensure_schtasks_watcher(
                self.asar, self.runtime, python_exe=py_dir / "python.exe", quiet=True))
            self.assertEqual(m_run.call_count, 2)   # 第二次 ensure 因任务探得不存在而重装

    def _win_pyw(self, tag):
        py_dir = self.root / tag
        py_dir.mkdir()
        console_py = py_dir / "python.exe"
        console_py.write_bytes(b"MZ-console")
        (py_dir / "pythonw.exe").write_bytes(b"MZ-windowless")
        return console_py

    def _win_schtasks(self, run_stub):
        """win32 替身环境：不读真机计划任务，subprocess.run 整个换成 run_stub（Mock：return_value / side_effect 生效）。"""
        stack = contextlib.ExitStack()
        stack.enter_context(mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": str(self.home)}))
        stack.enter_context(mock.patch.object(self.pi.sys, "platform", "win32"))
        stack.enter_context(mock.patch.object(self.pi.subprocess, "run", new=run_stub))
        return stack

    def test_schtasks_register_denied_is_recorded_even_when_quiet(self):
        # issue #955：安装链静默调注册（quiet=True），schtasks /Create 被拒时原先零留痕，体检照旧报
        # 「自愈监听 OK，下次会话启动会自动补注册」。注册没成的原因要落盘（与 quiet 无关），体检据此如实告警。
        console_py = self._win_pyw("PywDenied")
        denied = mock.Mock(return_value=mock.Mock(returncode=1, stdout=b"", stderr="错误: 拒绝访问。".encode("gbk")))
        record = self.pi._watch_register_path(self.runtime)
        with self._win_schtasks(denied):
            self.assertFalse(self.pi.install_schtasks_watcher(
                self.asar, self.runtime, python_exe=console_py, quiet=True))
            self.assertIn(denied.call_count, (1, 2), "/XML 主路径必发；命令行不超长时再试一次 /SC 兜底，两条都被拒")
            state = json.loads(record.read_text(encoding="utf-8"))
            self.assertEqual(state["reason"], "create_failed")
            self.assertIn("schtasks /Create rc=1", state["error"], "带上失败的命令与返回码，体检才有可定位的线索")
            self.assertIn("拒绝访问", state["error"])
            self.assertEqual(state["count"], 1)
            self.assertFalse(self.pi._schtasks_sig_path(self.runtime).exists(), "失败不写签名工件")
            self.assertFalse(self.pi.install_schtasks_watcher(
                self.asar, self.runtime, python_exe=console_py, quiet=True))
            self.assertEqual(json.loads(record.read_text(encoding="utf-8"))["count"], 2, "同一原因再失败只累加次数")

    def test_schtasks_register_exception_is_recorded_too(self):
        console_py = self._win_pyw("PywExc")
        record = self.pi._watch_register_path(self.runtime)
        with self._win_schtasks(mock.Mock(side_effect=self.pi.subprocess.TimeoutExpired("schtasks", 15))):
            self.assertFalse(self.pi.install_schtasks_watcher(
                self.asar, self.runtime, python_exe=console_py, quiet=True))
        state = json.loads(record.read_text(encoding="utf-8"))
        self.assertEqual(state["reason"], "create_failed")
        self.assertIn("TimeoutExpired", state["error"])

    def test_schtasks_register_success_and_removal_clear_the_failure_record(self):
        console_py = self._win_pyw("PywClear")
        record = self.pi._watch_register_path(self.runtime)
        fake_ok = mock.Mock(return_value=mock.Mock(returncode=0, stdout=b"", stderr=b""))
        self.pi._record_watch_register(self.runtime, "create_failed", "错误: 拒绝访问。")
        self.assertTrue(record.is_file())
        with self._win_schtasks(fake_ok):
            self.assertTrue(self.pi.install_schtasks_watcher(
                self.asar, self.runtime, python_exe=console_py, quiet=True))
        self.assertFalse(record.exists(), "注册成功即销账")
        self.pi._record_watch_register(self.runtime, "create_failed", "错误: 拒绝访问。")
        with self._win_schtasks(fake_ok):
            self.assertTrue(self.pi.remove_schtasks_watcher(runtime_path=self.runtime, quiet=True))
        self.assertFalse(record.exists(), "卸载监听即销账")

    def test_schtasks_remove_failure_keeps_the_record(self):
        # 卸载被拒（任务仍注册）时留痕要留着：下一次会话启动还会尝试，体检不能提前报没事
        self._win_pyw("PywKeep")
        record = self.pi._watch_register_path(self.runtime)
        self.pi._record_watch_register(self.runtime, "create_failed", "错误: 拒绝访问。")
        denied = mock.Mock(returncode=1, stdout=b"", stderr=b"access denied")
        alive = mock.Mock(returncode=0, stdout=b"task\n", stderr=b"")
        with self._win_schtasks(mock.Mock(side_effect=[denied, alive])):
            self.assertFalse(self.pi.remove_schtasks_watcher(runtime_path=self.runtime, quiet=True))
        self.assertTrue(record.is_file())

    def test_schtasks_skip_without_pythonw_is_recorded(self):
        py_dir = self.root / "PywNone"
        py_dir.mkdir()
        console_py = py_dir / "python.exe"
        console_py.write_bytes(b"MZ-console")   # 同目录没有 pythonw.exe
        ensure_only = self.root / "runtime-ensure-only"
        with self._win_schtasks(mock.Mock()), \
             mock.patch.object(self.pi, "_find_win_pythonw", return_value=None):
            self.assertFalse(self.pi.install_schtasks_watcher(
                self.asar, self.runtime, python_exe=console_py, quiet=True))
            state = json.loads(self.pi._watch_register_path(self.runtime).read_text(encoding="utf-8"))
            self.assertEqual(state["reason"], "no_pythonw")
            self.assertFalse(self.pi.ensure_schtasks_watcher(
                self.asar, ensure_only, python_exe=console_py, quiet=True))
            state = json.loads(self.pi._watch_register_path(ensure_only).read_text(encoding="utf-8"))
            self.assertEqual(state["reason"], "no_pythonw", "ensure 造不出任务定义的前置分支同样要留痕")

    @unittest.skipUnless(sys.platform == "win32", "仅 Windows：并发读者持有的目标会拒绝 os.replace（POSIX rename 不受影响）")
    def test_register_record_write_survives_a_concurrent_reader(self):
        # 体检进程读着旧留痕时安装链写新留痕：裸 os.replace 在 Windows 上被拒、留痕停在旧值；
        # 必须经 _replace_retrying（与同目录其余落盘点同口径）。
        import time
        record = self.pi._watch_register_path(self.runtime)
        self.pi._record_watch_register(self.runtime, "create_failed", "old")
        # 读者持句柄 80ms（PR #959 终审 O3：原 120ms 对约 190ms 的重试预算余量只有 70ms，满载时读者被
        # 调度饥饿即假红）。首拍在读到 held 后立即发出，照样撞共享冲突；下面的 elapsed 下界钉住
        # 「确实等到了读者放手」——首拍若迟到到手之后，这里先红，裸 os.replace 的变异也逃不掉。
        hold_sec = 0.08
        holder = subprocess.Popen(
            [sys.executable, "-c", "import sys, time\nf = open(sys.argv[1], 'rb')\nprint('held', flush=True)\ntime.sleep(float(sys.argv[2]))\n",
             str(record), str(hold_sec)], stdout=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            self.assertEqual(holder.stdout.readline().strip(), b"held")
            t0 = time.monotonic()
            self.pi._record_watch_register(self.runtime, "create_failed", "new")
            elapsed = time.monotonic() - t0
        finally:
            holder.stdout.close()
            holder.wait(timeout=10)
        state = json.loads(record.read_text(encoding="utf-8"))
        self.assertEqual((state["error"], state["count"]), ("new", 2), "读者持句柄期间写入仍要落盘")
        self.assertGreaterEqual(elapsed, hold_sec / 2, "首拍必须撞上读者持有的窗口，否则这条用例是空跑")
        self.assertLess(elapsed, 1.0)
        self.assertEqual([p.name for p in self.runtime.glob(".asar-watch-*.tmp")], [], "不留临时文件")

    # ---------- issue #955 跟进：launchd / systemd 的「没注册成」与 Windows 同口径留痕 ----------

    @staticmethod
    def _proc(rc=0, out="", err=""):
        return mock.Mock(returncode=rc, stdout=out, stderr=err)

    def _posix_real_home(self, platform, run_stub):
        """macOS / Linux「真实 Home」语义的替身，三平台都能跑、不碰真实家目录。

        注册链只在 home_dir=None 且不带 RAXBOX_LAUNCHD_HOME（is_test_home=False）时才真调
        launchctl / systemctl，所以这里不传 home_dir，改为把落点钉回临时目录：_launchd_home 钉临时
        home、_is_redirected_posix_home 钉 False（POSIX 上否则直接跳过注册段）、systemd 不落系统级
        目录（非系统级、不读真实 XDG_CONFIG_HOME、/usr/lib/raxbox 换成临时目录）、subprocess.run
        整个换成 run_stub。"""
        stack = contextlib.ExitStack()
        stack.enter_context(mock.patch.object(self.pi.sys, "platform", platform))
        stack.enter_context(mock.patch.dict(os.environ))
        for name in ("RAXBOX_LAUNCHD_HOME", "XDG_CONFIG_HOME", "ZUSAGE_NO_MONITOR"):
            os.environ.pop(name, None)
        stack.enter_context(mock.patch.object(self.pi, "_launchd_home", return_value=self.home))
        stack.enter_context(mock.patch.object(self.pi, "_is_redirected_posix_home", return_value=False))
        if platform.startswith("linux"):
            fake_lib = self.root / "usr_lib_raxbox"
            fake_lib.mkdir()
            stack.enter_context(mock.patch.object(self.pi, "SYSTEM_WATCH_SCRIPT_DIR", fake_lib))
        stack.enter_context(mock.patch.object(self.pi, "_is_linux_system_scope", return_value=False))
        stack.enter_context(mock.patch.object(self.pi.subprocess, "run", new=run_stub))
        return stack

    def _nonroot(self):
        """os.geteuid / os.getuid 钉成普通用户（Windows 上没有这两个属性，create=True 临时补上）。"""
        return (mock.patch.object(self.pi.os, "geteuid", return_value=1000, create=True),
                mock.patch.object(self.pi.os, "getuid", return_value=1000, create=True))

    def test_launchd_register_failure_is_recorded_even_when_quiet(self):
        # PR #959 终审 O4：launchctl 注册全败原先只在非 quiet 下打印；安装链静默调注册，体检照旧
        # 「OK，下次会话启动会自动补注册」。失败原因要落盘，与 quiet 无关。
        record = self.pi._watch_register_path(self.runtime)
        denied = mock.Mock(return_value=self._proc(1, "", "Load failed: 5: Input/output error"))
        with self._posix_real_home("darwin", denied) as stack:
            self.assertFalse(self.pi.install_launchd_watcher(self.asar, self.runtime, quiet=True))
            self.assertFalse(self.pi.launchd_plist_path(self.home).exists(), "注册全败不留 plist（v671）")
            state = json.loads(record.read_text(encoding="utf-8"))
            self.assertEqual(state["reason"], "create_failed")
            self.assertIn("launchctl", state["error"])
            self.assertIn("Input/output error", state["error"])
            self.assertEqual(state["count"], 1)
            self.assertFalse(self.pi.ensure_launchd_watcher(self.asar, self.runtime, quiet=True))
            self.assertEqual(json.loads(record.read_text(encoding="utf-8"))["count"], 2,
                             "经 ensure 走同一条路：同一原因再失败只累加次数")
            stack.enter_context(mock.patch.object(self.pi.subprocess, "run", return_value=self._proc()))
            self.assertTrue(self.pi.install_launchd_watcher(self.asar, self.runtime, quiet=True))
        self.assertFalse(record.exists(), "注册成功即销账")
        self.assertTrue(self.pi.launchd_plist_path(self.home).is_file())

    def test_launchd_write_failure_is_recorded_and_still_raises(self):
        # 落盘异常（~/Library 不可写、磁盘满…）原先被安装链的 except Exception: pass 整个吞掉。
        # 照旧上抛（直接调用方仍看得到 traceback），但先留痕。
        record = self.pi._watch_register_path(self.runtime)
        plist = self.pi.launchd_plist_path(self.home)
        real_replace = os.replace

        def replace_refusing_plist(src, dst, *args, **kwargs):
            if Path(dst) == plist:
                raise PermissionError(13, "Permission denied")
            return real_replace(src, dst, *args, **kwargs)

        with self._posix_real_home("darwin", mock.Mock(side_effect=AssertionError("must not call launchctl"))), \
             mock.patch.object(self.pi.os, "replace", side_effect=replace_refusing_plist):
            with self.assertRaises(PermissionError):
                self.pi.ensure_launchd_watcher(self.asar, self.runtime, quiet=True)
        state = json.loads(record.read_text(encoding="utf-8"))
        self.assertEqual(state["reason"], "create_failed")
        self.assertEqual(state["error"], "PermissionError: [Errno 13] Permission denied")

    def test_launchd_ensure_records_why_it_skipped(self):
        record = self.pi._watch_register_path(self.runtime)
        euid, uid = self._nonroot()
        with euid, uid, \
             self._posix_real_home("darwin", mock.Mock(side_effect=AssertionError("must not call launchctl"))), \
             mock.patch.object(self.pi, "_target_user_writable_posix", return_value=False):
            # 非 root 且 app.asar 不可写：自动注册每次都跳过，「下次会话启动会自动补注册」同样是空头承诺
            self.assertFalse(self.pi.ensure_launchd_watcher(self.asar, self.runtime, quiet=True))
            self.assertEqual(json.loads(record.read_text(encoding="utf-8"))["reason"], "asar_not_writable")
            self.assertFalse(self.pi.launchd_plist_path(self.home).exists())
            self.assertFalse(self.pi.ensure_launchd_watcher("", self.runtime, quiet=True))
            state = json.loads(record.read_text(encoding="utf-8"))
            self.assertEqual((state["reason"], state["count"]), ("no_asar", 1),
                             "换了原因就从头计数，不能把别的失败的次数算进来")

    def test_launchd_remove_clears_the_record_only_once_the_plist_is_gone(self):
        record = self.pi._watch_register_path(self.runtime)
        self.pi._record_watch_register(self.runtime, "create_failed", "x")
        plist = self.pi.launchd_plist_path(self.home)
        plist.parent.mkdir(parents=True)
        plist.write_text("<plist/>", encoding="utf-8")
        real_unlink = Path.unlink

        def unlink_refusing_plist(path, *args, **kwargs):
            if path == plist:
                raise PermissionError(13, "Permission denied")
            return real_unlink(path, *args, **kwargs)

        with mock.patch.object(Path, "unlink", unlink_refusing_plist):
            with self.assertRaises(PermissionError):
                self.pi.remove_launchd_watcher(home_dir=self.home, runtime_path=self.runtime, quiet=True)
        self.assertTrue(record.is_file(), "plist 还在就不销账")
        self.assertTrue(self.pi.remove_launchd_watcher(home_dir=self.home, runtime_path=self.runtime, quiet=True))
        self.assertFalse(plist.exists())
        self.assertFalse(record.exists(), "卸载监听即销账")

    def test_systemd_register_failure_is_recorded_even_when_quiet(self):
        record = self.pi._watch_register_path(self.runtime)
        deny = {"enable": True}

        def systemctl(argv, **kwargs):
            if deny["enable"] and argv[:4] == ["systemctl", "--user", "enable", "--now"]:
                return self._proc(1, "", "Failed to enable unit: Access denied")
            return self._proc()

        with self._posix_real_home("linux", systemctl) as stack:
            stack.enter_context(mock.patch.object(self.pi, "_systemctl_available", return_value=True))
            self.assertFalse(self.pi.install_systemd_watcher(self.asar, self.runtime, quiet=True))
            state = json.loads(record.read_text(encoding="utf-8"))
            self.assertEqual(state["reason"], "create_failed")
            self.assertEqual(state["error"], "systemctl enable rc=1: Failed to enable unit: Access denied")
            deny["enable"] = False
            # unit 文件已在盘：探得未启用才重装（v670），重装成功即销账
            stack.enter_context(mock.patch.object(self.pi, "systemd_watcher_alive", return_value=False))
            self.assertTrue(self.pi.ensure_systemd_watcher(self.asar, self.runtime, quiet=True))
        self.assertFalse(record.exists(), "注册成功即销账")

    def test_systemd_skip_without_systemd_is_recorded(self):
        record = self.pi._watch_register_path(self.runtime)
        with self._posix_real_home("linux", mock.Mock(side_effect=AssertionError("no systemd: no subprocess"))) as stack:
            stack.enter_context(mock.patch.object(self.pi, "_systemctl_available", return_value=False))
            self.assertFalse(self.pi.ensure_systemd_watcher(self.asar, self.runtime, quiet=True))
        self.assertEqual(json.loads(record.read_text(encoding="utf-8"))["reason"], "no_systemd")
        self.assertFalse((self.home / ".config").exists(), "跳过时不落任何 unit 文件")

    def test_systemd_failed_root_script_staging_is_recorded(self):
        # 系统级 unit 的 root 属主脚本副本写不进去时 fail-closed 放弃注册（v671）——同样要留痕
        record = self.pi._watch_register_path(self.runtime)
        fake_etc = self.root / "etc_systemd_system"
        fake_etc.mkdir()
        stem = self.pi.SYSTEMD_UNIT_STEM
        with mock.patch.object(self.pi, "systemd_unit_paths",
                               return_value=(fake_etc / f"{stem}.path", fake_etc / f"{stem}.service", True)), \
             mock.patch.object(self.pi, "_stage_system_watch_script", return_value=None):
            self.assertFalse(self.pi.install_systemd_watcher(self.asar, self.runtime, home_dir=self.home, quiet=True))
        self.assertEqual(json.loads(record.read_text(encoding="utf-8"))["reason"], "stage_failed")
        self.assertEqual(list(fake_etc.iterdir()), [])

    def test_systemd_ensure_records_why_it_skipped(self):
        record = self.pi._watch_register_path(self.runtime)
        euid, uid = self._nonroot()
        with euid, uid, \
             self._posix_real_home("linux", mock.Mock(side_effect=AssertionError("must not call systemctl"))), \
             mock.patch.object(self.pi, "_target_user_writable_posix", return_value=False):
            self.assertFalse(self.pi.ensure_systemd_watcher(self.asar, self.runtime, quiet=True))
            self.assertEqual(json.loads(record.read_text(encoding="utf-8"))["reason"], "asar_not_writable")
            self.assertFalse(self.pi.ensure_systemd_watcher("", self.runtime, quiet=True))
            state = json.loads(record.read_text(encoding="utf-8"))
            self.assertEqual((state["reason"], state["count"]), ("no_asar", 1),
                             "换了原因就从头计数，不能把别的失败的次数算进来")

    def test_systemd_ensure_counts_a_system_level_unit_as_registered(self):
        # 非 root 时系统级 unit 已在：监听由它承担，ensure 直接算已注册——不能因为 app.asar 对当前用户
        # 不可写就留下 asar_not_writable 的假留痕（体检会反向告警）
        record = self.pi._watch_register_path(self.runtime)
        fake_etc = self.root / "etc_systemd_system"
        fake_etc.mkdir()
        sys_path_unit = fake_etc / f"{self.pi.SYSTEMD_UNIT_STEM}.path"
        sys_path_unit.write_text("[Unit]\n", encoding="utf-8")
        euid, uid = self._nonroot()
        with euid, uid, \
             self._posix_real_home("linux", mock.Mock(side_effect=AssertionError("must not call systemctl"))), \
             mock.patch.object(self.pi, "_target_user_writable_posix", return_value=False):
            self.assertTrue(self.pi.ensure_systemd_watcher(self.asar, self.runtime, quiet=True, sys_unit_dir=fake_etc))
            self.assertFalse(record.exists(), "系统级 unit 在场时不得留下 asar_not_writable 假留痕")
            sys_path_unit.unlink()
            self.assertFalse(self.pi.ensure_systemd_watcher(self.asar, self.runtime, quiet=True, sys_unit_dir=fake_etc))
            self.assertEqual(json.loads(record.read_text(encoding="utf-8"))["reason"], "asar_not_writable")

    def test_systemd_remove_clears_the_record_only_once_units_are_gone(self):
        record = self.pi._watch_register_path(self.runtime)
        self.pi._record_watch_register(self.runtime, "create_failed", "x")
        fake_etc = self.root / "etc_systemd_system"
        fake_etc.mkdir()
        sys_path_unit = fake_etc / f"{self.pi.SYSTEMD_UNIT_STEM}.path"
        sys_path_unit.write_text("[Unit]\n", encoding="utf-8")
        euid, uid = self._nonroot()
        with euid, uid:
            # 非 root 删不掉系统级监听：如实报失败，留痕也不销
            self.assertFalse(self.pi.remove_systemd_watcher(
                home_dir=self.home, runtime_path=self.runtime, quiet=True, sys_unit_dir=fake_etc))
            self.assertTrue(record.is_file())
            sys_path_unit.unlink()
            self.assertTrue(self.pi.remove_systemd_watcher(
                home_dir=self.home, runtime_path=self.runtime, quiet=True, sys_unit_dir=fake_etc))
        self.assertFalse(record.exists(), "卸载监听即销账")

    def test_unregister_from_install_chain_clears_the_record_on_mac_and_linux(self):
        # 真实调用链：overlay_install._sync_launchd_watcher(enabled=False) → remove_asar_watcher → 平台删除函数。
        # 分发器原先不把 runtime_path 传给 macOS / Linux 的删除函数，留痕无从销账。留痕写在另一个运行目录上：
        # 模块默认 RUNTIME 在 setUp 里恰好也是 self.runtime，用同一个目录的话清错了也看不出。
        plugin_dir = ROOT / "plugins" / "zcode-token-usage-statusbar"
        sys.path.insert(0, str(plugin_dir))
        try:
            spec = importlib.util.spec_from_file_location("overlay_install_watch_unregister", plugin_dir / "overlay_install.py")
            oi = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(oi)
            for platform in ("darwin", "linux"):
                with self.subTest(note=platform):
                    other = self.root / ("runtime-other-" + platform)
                    other.mkdir()
                    self.pi._record_watch_register(other, "create_failed", "x")
                    self.pi._record_watch_register(self.runtime, "create_failed", "x")
                    with self._posix_real_home(platform, mock.Mock(return_value=self._proc())):
                        oi._sync_launchd_watcher(other, self.pi, enabled=False)
                    self.assertFalse(self.pi._watch_register_path(other).exists(),
                                     "分发器必须把 runtime_path 传到平台删除函数，才清得到这次卸载的留痕")
                    self.assertTrue(self.pi._watch_register_path(self.runtime).exists(), "模块默认 RUNTIME 的留痕不归这次卸载管")
        finally:
            if str(plugin_dir) in sys.path:
                sys.path.remove(str(plugin_dir))

    def test_ensure_fast_path_neither_writes_nor_clears_a_record(self):
        # 反向守卫：非 root 且 app.asar 可写、监听已就绪时 ensure 走快路径直接返回 True——不经过安装链。
        # 这时既不能留下 asar_not_writable 的假留痕（体检反向说假话，issue #955 的镜像），也不能顺手销账：
        # 预置一条哨兵留痕，断言它原样保留。
        for platform, install, ensure, alive in (
                ("darwin", self.pi.install_launchd_watcher, self.pi.ensure_launchd_watcher, "launchd_watcher_alive"),
                ("linux", self.pi.install_systemd_watcher, self.pi.ensure_systemd_watcher, "systemd_watcher_alive")):
            with self.subTest(note=platform):
                record = self.pi._watch_register_path(self.runtime)
                euid, uid = self._nonroot()
                with euid, uid, self._posix_real_home(platform, mock.Mock(return_value=self._proc())) as stack:
                    if platform.startswith("linux"):
                        stack.enter_context(mock.patch.object(self.pi, "_systemctl_available", return_value=True))
                    self.assertTrue(install(self.asar, self.runtime, quiet=True))
                    self.assertFalse(record.exists(), "注册成功即销账")
                    sentinel = b'{"reason": "create_failed", "error": "sentinel", "count": 7, "at": 1}\n'
                    record.write_bytes(sentinel)
                    # 存活探针钉「在」：装有 launchctl / systemctl 的真机上它才会真的发子进程，必须替掉
                    stack.enter_context(mock.patch.object(self.pi, alive, return_value=True))
                    stack.enter_context(mock.patch.object(self.pi.subprocess, "run",
                                                          mock.Mock(side_effect=AssertionError("fast path must not spawn"))))
                    # 系统级 unit 的探测目录换成临时 home（里面没有 unit）：装了系统级监听的 Linux 真机会在
                    # 探测处提前返回 True，走不到快路径
                    extra = {"sys_unit_dir": self.home} if platform.startswith("linux") else {}
                    self.assertTrue(ensure(self.asar, self.runtime, quiet=True, **extra))
                self.assertEqual(record.read_bytes(), sentinel, "快路径既不留假留痕也不销账：哨兵留痕应原样保留")

    def test_systemd_remove_keeps_the_record_when_a_unit_cannot_be_unlinked(self):
        # left_behind 守卫：unit 的 unlink 失败被循环吞掉时 unit 还在盘上——留痕不销（卸载并未完成）
        record = self.pi._watch_register_path(self.runtime)
        self.assertTrue(self.pi.ensure_systemd_watcher(self.asar, self.runtime, home_dir=self.home))
        path_file, svc_file, _ = self.pi.systemd_unit_paths(self.asar, home_dir=self.home)
        self.assertTrue(path_file.is_file() and svc_file.is_file())
        real_unlink = Path.unlink
        # 两份都删不掉、或只删掉一份：只要还有 unit 留在盘上就不算卸载完成
        for label, refused in (("两份 unit 都删不掉", (path_file, svc_file)), ("只删得掉 path 单元", (svc_file,))):
            with self.subTest(note=label):

                def unlink_refusing_units(path, *args, **kwargs):
                    if path in refused:
                        raise OSError(13, "Permission denied")
                    return real_unlink(path, *args, **kwargs)

                self.pi._record_watch_register(self.runtime, "create_failed", "x")
                with mock.patch.object(Path, "unlink", unlink_refusing_units):
                    self.assertTrue(self.pi.remove_systemd_watcher(
                        home_dir=self.home, runtime_path=self.runtime, quiet=True))
                self.assertTrue(record.is_file(), "unit 还在盘上就不销账")
        self.assertTrue(svc_file.exists() and not path_file.exists())

    def test_launchd_remove_keeps_the_record_while_the_job_is_still_loaded(self):
        # bootout / unload 的结果被卸载链吞掉：plist 删了但 job 还加载着（孤儿）不算卸载完成，留痕不销
        record = self.pi._watch_register_path(self.runtime)
        self.pi._record_watch_register(self.runtime, "create_failed", "x")
        with mock.patch.object(self.pi, "launchd_watcher_alive", return_value=True):
            self.assertTrue(self.pi.remove_launchd_watcher(home_dir=self.home, runtime_path=self.runtime, quiet=True))
        self.assertFalse(self.pi.launchd_plist_path(self.home).exists())
        self.assertTrue(record.is_file(), "job 仍加载时不销账")
        # 探不到（没有 launchctl 时返回 None）或已卸载（False）才算卸载完成
        self.assertTrue(self.pi.remove_launchd_watcher(home_dir=self.home, runtime_path=self.runtime, quiet=True))
        self.assertFalse(record.exists(), "确认 job 已不在才销账")

    def test_register_record_error_is_a_single_line(self):
        # 留痕里的 error 会被体检整段转述：换行与控制符能在体检输出里伪造出第二条目，bidi / 零宽字符能在
        # 单行内做视觉伪装，落盘前一并压成空格并去掉首尾空白
        record = self.pi._watch_register_path(self.runtime)
        self.pi._record_watch_register(
            self.runtime, "create_failed",
            "\n \x7f第一行\r\n第二行\n\x00[OK] 自愈监听: 伪造\t尾行\x1b[0m\u202e\u200b\x9c尾 ")
        state = json.loads(record.read_text(encoding="utf-8"))
        self.assertEqual(state["error"], "第一行 第二行 [OK] 自愈监听: 伪造 尾行 [0m 尾")
        self.assertNotRegex(state["error"], r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")
        self.assertNotIn("  ", state["error"], "连续的空白只留一个空格")
        self.assertGreater(state["at"], 1_000_000_000, "at 是真实的写入时刻（Unix 秒）")
        # 先压成单行再截 300 字（反过来会先丢掉换行占掉的 50 个位置）；再次写入时 at 不倒退
        self.pi._record_watch_register(self.runtime, "no_asar", "a" * 100 + "\n" * 50 + "b" * 250)
        again = json.loads(record.read_text(encoding="utf-8"))
        self.assertEqual(again["error"], "a" * 100 + " " + "b" * 199)
        self.assertGreaterEqual(again["at"], state["at"])

    def test_launchd_alive_probe_checks_the_real_users_domain_under_sudo(self):
        # sudo 安装后由 root 卸载时，bootout / unload 作用在真实用户的 gui 域；存活探针若固定查 os.getuid()
        # （root 下是 0）就会探错域，把真实用户域里仍加载的 job 当成已卸载、顺手销账
        argvs = []

        def run_stub(argv, **kwargs):
            argvs.append(list(argv))
            return self._proc(0)

        with mock.patch.object(self.pi.shutil, "which", return_value="/usr/bin/launchctl"), \
             mock.patch.object(self.pi.os, "getuid", return_value=0, create=True), \
             mock.patch.object(self.pi, "_real_user_ids", return_value=(502, 20)), \
             mock.patch.object(self.pi.subprocess, "run", new=run_stub):
            self.assertTrue(self.pi.launchd_watcher_alive(label="com.raxbox.asar-watcher"))
        self.assertEqual(argvs, [["launchctl", "print", "gui/502/com.raxbox.asar-watcher"]])

    def test_record_failure_never_replaces_the_original_exception(self):
        # 留痕是尽力而为：连留痕自己炸了（建临时文件抛 RuntimeError），上抛的仍是注册链原本的异常
        record = self.pi._watch_register_path(self.runtime)
        plist = self.pi.launchd_plist_path(self.home)
        real_replace, real_mkstemp = os.replace, self.pi.bounded_mkstemp

        def replace_refusing_plist(src, dst, *args, **kwargs):
            if Path(dst) == plist:
                raise PermissionError(13, "Permission denied")
            return real_replace(src, dst, *args, **kwargs)

        def mkstemp_boom(*args, **kwargs):
            if kwargs.get("prefix") == ".asar-watch-":
                raise RuntimeError("boom")
            return real_mkstemp(*args, **kwargs)

        with self._posix_real_home("darwin", mock.Mock(side_effect=AssertionError("must not call launchctl"))), \
             mock.patch.object(self.pi.os, "replace", side_effect=replace_refusing_plist), \
             mock.patch.object(self.pi, "bounded_mkstemp", side_effect=mkstemp_boom):
            with self.assertRaises(PermissionError):
                self.pi.ensure_launchd_watcher(self.asar, self.runtime, quiet=True)
        self.assertFalse(record.exists(), "留痕没写成，也不能顶替原异常")

    def test_schtasks_xml_file_is_byte_exact_utf16(self):
        # /XML 实参文件必须是逐字节的 UTF-16。其余 schtasks 用例把 subprocess.run 整个换掉，
        # 看不到落盘字节：Windows 上文本模式的临时 fd 会把 UTF-16LE 的换行 0A 00 写成 0D 0A 00，
        # 从声明后的第一个换行起整篇错位，任务计划程序报「不正确的文档语法」并落到 /SC 回退分支。
        py_dir = self.root / "PywXml"
        py_dir.mkdir()
        console_py = py_dir / "python.exe"
        console_py.write_bytes(b"MZ-console")
        real_pyw = py_dir / "pythonw.exe"
        real_pyw.write_bytes(b"MZ-windowless")
        handed = {}

        def fake_run(argv, **kwargs):
            if "/XML" in argv:
                handed["path"] = argv[argv.index("/XML") + 1]
                handed["bytes"] = Path(handed["path"]).read_bytes()   # 调用当刻读回：finally 里会删掉临时文件
            return mock.Mock(returncode=0, stdout=b"", stderr=b"")

        with mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": str(self.home)}), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=fake_run) as m_run:
            self.assertTrue(self.pi.install_schtasks_watcher(
                self.asar, self.runtime, python_exe=console_py, quiet=True))
        self.assertEqual(m_run.call_count, 1)
        _, xml_text, _, _ = self.pi._prepare_schtasks_spec(
            asar_path=self.asar, runtime_path=self.runtime, python_exe=console_py)
        self.assertTrue(handed["bytes"].startswith(b"\xff\xfe"), "UTF-16LE 带 BOM")
        self.assertEqual(handed["bytes"], xml_text.encode("utf-16"), "交给 schtasks 的文件与要注册的 XML 逐字节一致")
        self.assertEqual(handed["bytes"].decode("utf-16"), xml_text)

    def test_windows_pending_file_lock_and_null_stdio_safety(self):
        # Simulate Windows pythonw.exe (stdout/stderr is None) + locked app.asar leaving TMP staged
        def stage_tmp_and_print():
            print("staging pending tmp under pythonw null stdio")
            self.pi.TMP.write_bytes(b"staged-pending-asar")
            return False

        orig_out, orig_err = sys.stdout, sys.stderr
        try:
            with mock.patch.object(self.pi, "_archive_snapshot",
                                   return_value=({"size": 777, "mtime_ns": 888}, b"console.log(1);", {})), \
                 mock.patch.object(self.pi, "install", side_effect=stage_tmp_and_print) as m_install, \
                 mock.patch.object(self.pi, "client_running", return_value=True):
                sys.stdout = None
                sys.stderr = None
                self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False, log_path=self.root / "win.log"))
                sys.stdout, sys.stderr = orig_out, orig_err
                self.assertEqual(m_install.call_count, 1)
                st = self.pi._read_watch_state()
                self.assertTrue(st.get("pending"))
                self.assertFalse(st.get("failed"))
                # While client is still running and TMP exists, subsequent ticks skip repacking
                self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
                self.assertEqual(m_install.call_count, 1)

            # Once ZCode closes (client_running=False), watch_heal runs install() to finalize TMP
            with mock.patch.object(self.pi, "_archive_snapshot",
                                   return_value=({"size": 777, "mtime_ns": 888}, b"console.log(1);", {})), \
                 mock.patch.object(self.pi, "IS_MAC", False), \
                 mock.patch.object(self.pi, "install", return_value=True) as m_finalize, \
                 mock.patch.object(self.pi, "client_running", return_value=False):
                self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
                self.assertEqual(m_finalize.call_count, 1)
        finally:
            sys.stdout, sys.stderr = orig_out, orig_err

    def test_watch_heal_cli_exits_zero_on_handled_background_states(self):
        with mock.patch.object(self.pi, "watch_heal", return_value=False) as m_heal:
            res = self.pi.main(["watch-heal", "--asar", str(self.asar), "--runtime", str(self.runtime)])
        self.assertTrue(res)
        self.assertEqual(m_heal.call_count, 1)

    @unittest.skipUnless(sys.platform.startswith("linux"), "systemd 非 root 行为（geteuid 语义）只在 Linux 实跑")
    def test_linux_nonroot_skips_when_system_unit_present_and_warns_on_remove(self):
        fake_etc = self.root / "etc_systemd_system"
        fake_etc.mkdir()
        sys_path_unit = fake_etc / f"{self.pi.SYSTEMD_UNIT_STEM}.path"
        sys_path_unit.write_text("[Unit]\n", encoding="utf-8")

        with mock.patch.object(self.pi.os, "geteuid", return_value=1000):
            # System unit already present -> do not create duplicate user unit
            self.assertTrue(self.pi.ensure_systemd_watcher(
                self.asar, self.runtime, home_dir=self.home, sys_unit_dir=fake_etc))
            user_path, _, _ = self.pi.systemd_unit_paths(self.asar, home_dir=self.home, system_scope=False)
            self.assertFalse(user_path.exists())

            # Non-root --unwatch detects system unit and refuses to claim "not installed"
            self.assertFalse(self.pi.remove_systemd_watcher(
                home_dir=self.home, quiet=False, sys_unit_dir=fake_etc))

            # Unwritable /opt asar without system unit -> non-root auto-ensure skips
            sys_path_unit.unlink()
            with mock.patch.object(self.pi, "_target_user_writable_posix", return_value=False):
                self.assertFalse(self.pi.ensure_systemd_watcher(
                    self.asar, self.runtime, home_dir=self.home, sys_unit_dir=fake_etc))
                self.assertFalse(user_path.exists())

    def test_windows_userid_lazy_pythonw_and_sc_minute_fallback(self):
        import xml.etree.ElementTree as ET

        py_dir = self.root / "ManagedPy"
        py_dir.mkdir()
        console_py = py_dir / "python.exe"
        console_py.write_bytes(b"MZ-console")
        real_pyw = py_dir / "pythonw.exe"
        real_pyw.write_bytes(b"MZ-windowless")

        # Direct hit must short-circuit before scanning PATH via shutil.which
        with mock.patch.object(self.pi.shutil, "which", side_effect=AssertionError("must not scan PATH on direct hit")):
            self.assertEqual(self.pi._find_win_pythonw(console_py), str(real_pyw))

        with mock.patch.dict(os.environ, {"USERDOMAIN": "WORKPC", "USERNAME": "Alice"}):
            self.assertEqual(self.pi._current_win_userid(), r"WORKPC\Alice")
            xml_text = self.pi.build_schtasks_xml(self.asar, self.runtime, real_pyw)
        root_el = ET.fromstring(xml_text.replace('encoding="UTF-16"', 'encoding="UTF-8"'))
        ns = {"t": "http://schemas.microsoft.com/windows/2004/02/mit/task"}
        self.assertEqual(root_el.find(".//t:LogonTrigger/t:UserId", ns).text, r"WORKPC\Alice")
        self.assertEqual(root_el.find(".//t:Principal/t:UserId", ns).text, r"WORKPC\Alice")

        with mock.patch.dict(os.environ, {"USERDOMAIN": "NT AUTHORITY", "USERNAME": "SYSTEM"}):
            self.assertEqual(self.pi._current_win_userid(), "")

        # XML import blocked -> falls back to /SC MINUTE /MO 10 when command fits <= 260 chars
        with tempfile.TemporaryDirectory(dir=tempfile.gettempdir()) as short_base:   # v670 审查修复：/tmp 在 Windows 不存在（WinError 3），改平台临时目录
            sb = Path(short_base)
            short_pyw = sb / "pythonw.exe"
            short_pyw.write_bytes(b"MZ")
            short_rt = sb / "rt"
            short_rt.mkdir()
            (short_rt / "patch_install.py").write_text("# stub\n", encoding="utf-8")
            fail_xml = mock.Mock(returncode=1, stdout=b"", stderr=b"access denied")
            ok_sc = mock.Mock(returncode=0, stdout=b"", stderr=b"")
            with mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": str(self.home)}), \
                 mock.patch.object(self.pi.subprocess, "run", side_effect=[fail_xml, ok_sc]) as m_run:
                self.assertTrue(self.pi.install_schtasks_watcher(
                    Path("C:/Z/app.asar"), short_rt, python_exe=short_pyw, quiet=True))
                self.assertEqual(m_run.call_count, 2)
                self.assertIn("/SC", m_run.call_args_list[1].args[0])

    def _install_schtasks_and_capture_task_xml(self, *, legacy_mkstemp=False):
        """跑一遍 install_schtasks_watcher，截获它交给 schtasks /XML 的临时文件原始字节。"""
        py_dir = self.root / ("LegacyPy" if legacy_mkstemp else "Python312c")
        py_dir.mkdir()
        (py_dir / "python.exe").write_bytes(b"MZ-console")
        real_pyw = py_dir / "pythonw.exe"
        real_pyw.write_bytes(b"MZ-windowless")
        expected = self.pi.build_schtasks_xml(self.asar, self.runtime, real_pyw)
        seen = {}

        def fake_run(cmd, **kwargs):
            if "/XML" in cmd:
                seen["xml"] = Path(cmd[cmd.index("/XML") + 1]).read_bytes()
            return mock.Mock(returncode=0, stdout=b"", stderr=b"")

        def text_mode_mkstemp(prefix, dir=None, suffix=""):
            # 被同步链保留的旧 runtime_lock 形态：os.open 不带 O_BINARY（Windows 默认文本模式）
            name = os.path.join(os.fspath(dir), prefix + "legacy" + suffix)
            return os.open(name, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600), name

        with contextlib.ExitStack() as stack:
            stack.enter_context(mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": str(self.home)}))
            stack.enter_context(mock.patch.object(self.pi.subprocess, "run", side_effect=fake_run))
            if legacy_mkstemp:
                stack.enter_context(mock.patch.object(self.pi, "bounded_mkstemp", side_effect=text_mode_mkstemp))
            self.assertTrue(self.pi.install_schtasks_watcher(
                self.asar, self.runtime, python_exe=py_dir / "python.exe", quiet=True))
        return expected, seen["xml"]

    def test_schtasks_task_xml_on_disk_is_exact_utf16(self):
        """交给 schtasks /XML 的临时文件必须逐字节等于声明的 UTF-16：ElementTree 按声明编码与
        BOM 解析，内容错位即抛。"""
        import xml.etree.ElementTree as ET
        expected, raw = self._install_schtasks_and_capture_task_xml()
        self.assertTrue(raw.startswith(b"\xff\xfe"))
        self.assertEqual(raw.decode("utf-16"), expected)
        ns = {"t": "http://schemas.microsoft.com/windows/2004/02/mit/task"}
        self.assertEqual(ET.fromstring(raw).find(".//t:Interval", ns).text, "PT10M")

    @unittest.skipUnless(sys.platform == "win32", "os.open 默认文本模式是 Windows 独有语义")
    def test_schtasks_task_xml_survives_text_mode_mkstemp(self):
        """Windows 的裸 os.write 落到文本模式 fd 会把换行改写成 CRLF；UTF-16 的换行是 0A 00，一被
        改写整份 XML 从声明后错位，schtasks 报 (1,41) 语法错误。运行目录里的 runtime_lock 可能是
        被同步链保留的旧版，计划任务 XML 的写入不能依赖 fd 模式。"""
        expected, raw = self._install_schtasks_and_capture_task_xml(legacy_mkstemp=True)
        self.assertEqual(raw, expected.encode("utf-16"))

    @unittest.skipUnless(sys.platform == "win32", "COM Schedule.Service（任务计划程序）只在 Windows 有")
    def test_schtasks_task_xml_is_accepted_by_task_scheduler_parser(self):
        """免注册的真实校验：把 install_schtasks_watcher 交给 schtasks /XML 的同一份落盘字节再交给任务
        计划程序自己的解析器——COM ITaskDefinition.XmlText 赋值即按任务架构校验、不写任务库，报错文本与
        schtasks 一致。桩掉 schtasks 的用例证明不了「真实接受」。"""
        powershell = shutil.which("powershell")
        if not powershell:
            self.skipTest("powershell 不可用")
        _, raw = self._install_schtasks_and_capture_task_xml()
        xml_path = self.root / "task-under-test.xml"
        xml_path.write_bytes(raw)
        script = (
            "$ErrorActionPreference = 'Stop';"
            "try { $svc = New-Object -ComObject Schedule.Service; $svc.Connect() }"
            "catch { 'ENV ' + $_.Exception.Message; exit 0 };"
            "try { $task = $svc.NewTask(0);"
            "  $task.XmlText = [IO.File]::ReadAllText($env:ZUSAGE_TASK_XML, [Text.Encoding]::Unicode);"
            "  'OK ' + $task.Triggers.Count + ' ' + $task.Actions.Count }"
            "catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; 'XML ' + $e.Message }"
        )
        encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
        result = subprocess.run(
            [powershell, "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
            capture_output=True, timeout=120,
            env=dict(os.environ, ZUSAGE_TASK_XML=str(xml_path)),
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        lines = [line.strip() for line in result.stdout.decode("ascii", "replace").splitlines()]
        verdict = next((line for line in lines if line.startswith(("OK ", "XML ", "ENV "))), "")
        if not verdict.startswith(("OK ", "XML ")):
            self.skipTest(f"任务计划程序 COM 在本环境不可用：{verdict or result.stderr[-200:]!r}")
        self.assertEqual(verdict, "OK 2 1", f"任务计划程序拒绝了这个任务 XML：{verdict}")

    # ---------- 计划任务解释器：不把会轮换的托管资源目录写进持久化的任务定义 ----------

    def _managed_python_layout(self):
        """宿主托管 Python 的目录形态：发布根下的 bin/ 入口稳定，tools/<工具>/versions/<id>/ 随宿主轮换退役。"""
        release = self.root / "preinstalled-tools" / "production"
        entry = release / "bin" / "zcode-python.exe"
        entry.parent.mkdir(parents=True)
        entry.write_bytes(b"MZ-console-entry")
        managed = release / "tools" / "python" / "versions" / "python-3.12.16-x64" / "overlay" / "Scripts" / "python.exe"
        managed.parent.mkdir(parents=True)
        managed.write_bytes(b"MZ-console")
        managed.with_name("pythonw.exe").write_bytes(b"MZ-windowless")
        return entry, managed

    def _system_pythonw(self, name, marker=None, venv_version=None):
        py_dir = self.root / name
        scripts = py_dir / "Scripts" if venv_version else py_dir
        scripts.mkdir(parents=True)
        (scripts / "python.exe").write_bytes(b"MZ-console")
        (scripts / "pythonw.exe").write_bytes(b"MZ-windowless")
        if marker:
            (scripts / marker).write_bytes(b"MZ-shared-library")
        if venv_version:
            (py_dir / "pyvenv.cfg").write_text("home = C:\\Python311\nversion = %s\n" % venv_version,
                                               encoding="utf-8")
        return scripts / "pythonw.exe"

    def test_win_pythonw_skips_managed_resource_dir_when_stable_python_exists(self):
        """计划任务把解释器路径写进持久化的任务定义。hook 跑在宿主托管解释器下时 sys.executable 位于
        preinstalled-tools/<release>/tools/python/versions/<id>/…，宿主轮换托管资源后该目录退役
        （d21eab28 同根因），任务启动即找不到解释器——恰好是监听唯一能发挥作用的窗口。此时改选
        PATH 上版本达标的系统 pythonw。"""
        entry, managed = self._managed_python_layout()
        stable = self._system_pythonw("Python312", marker="python312.dll")
        with mock.patch.object(self.pi.runtime_lock, "stable_managed_python", return_value=str(entry)), \
             mock.patch.object(self.pi.sys, "executable", str(managed)), \
             mock.patch.object(self.pi.shutil, "which", return_value=str(stable)):
            self.assertEqual(self.pi._find_win_pythonw(), str(stable))

    def test_win_pythonw_keeps_sys_executable_sibling_without_scanning_path(self):
        pyw = self._system_pythonw("Python313", marker="python313.dll")
        with mock.patch.object(self.pi.runtime_lock, "stable_managed_python", return_value=None), \
             mock.patch.object(self.pi.sys, "executable", str(pyw.with_name("python.exe"))), \
             mock.patch.object(self.pi.shutil, "which",
                               side_effect=AssertionError("must not scan PATH on direct hit")):
            self.assertEqual(self.pi._find_win_pythonw(), str(pyw))

    def test_win_pythonw_managed_is_last_resort_without_a_verified_system_python(self):
        entry, managed = self._managed_python_layout()
        managed_pyw = str(managed.with_name("pythonw.exe"))
        cases = {
            "PATH 上没有 pythonw": None,
            "版本过旧（python27.dll）": str(self._system_pythonw("Python27", marker="python27.dll")),
            "认不出版本（无 python3NN.dll 也无 pyvenv.cfg）": str(self._system_pythonw("UnknownPython")),
        }
        for note, on_path in cases.items():
            with self.subTest(note), \
                 mock.patch.object(self.pi.runtime_lock, "stable_managed_python", return_value=str(entry)), \
                 mock.patch.object(self.pi.sys, "executable", str(managed)), \
                 mock.patch.object(self.pi.shutil, "which", return_value=on_path):
                self.assertEqual(self.pi._find_win_pythonw(), managed_pyw)

    def test_win_pythonw_accepts_venv_launcher_with_pyvenv_version(self):
        entry, managed = self._managed_python_layout()
        venv_pyw = self._system_pythonw("venv311", venv_version="3.11.9")
        with mock.patch.object(self.pi.runtime_lock, "stable_managed_python", return_value=str(entry)), \
             mock.patch.object(self.pi.sys, "executable", str(managed)), \
             mock.patch.object(self.pi.shutil, "which", return_value=str(venv_pyw)):
            self.assertEqual(self.pi._find_win_pythonw(), str(venv_pyw))

    # ---------- 自愈失败：有界退避重试，不可写才永久停止 ----------

    _SNAPSHOT = {"size": 300, "mtime_ns": 111}

    def test_watch_heal_retries_transient_failure_after_backoff_and_clears_state(self):
        """failed 不再是永久闩锁：安装目录可写却失败（与 hook 争目标锁超时、杀软瞬时占用等）按退避重试，
        成功后清掉失败状态；退避窗口内不重打包。"""
        clock = {"now": 1000.0}
        with mock.patch.object(self.pi.time, "time", side_effect=lambda: clock["now"]), \
             mock.patch.object(self.pi, "IS_WIN", True), \
             mock.patch.object(self.pi, "target_writable", return_value=True), \
             mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=(self._SNAPSHOT, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "install", return_value=False) as m_install:
            self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            state = self.pi._read_watch_state()
            self.assertEqual(state.get("fail_count"), 1)
            self.assertFalse(state.get("permanent"))
            self.assertEqual(state.get("retry_at"), 1000.0 + self.pi.WATCH_FAIL_BACKOFF_SEC[0])
            clock["now"] = 1000.0 + self.pi.WATCH_FAIL_BACKOFF_SEC[0] - 1
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, 1, "退避窗口内不得重打包")
            clock["now"] += 2
            m_install.return_value = True
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, 2)
            state = self.pi._read_watch_state()
            self.assertFalse(state.get("failed"), "成功后清掉失败状态，体检不再报旧失败")
            self.assertEqual(state.get("fail_count"), 0)

    def test_watch_heal_gives_up_after_bounded_retries(self):
        clock = {"now": 1000.0}
        expected_attempts = len(self.pi.WATCH_FAIL_BACKOFF_SEC) + 1
        with mock.patch.object(self.pi.time, "time", side_effect=lambda: clock["now"]), \
             mock.patch.object(self.pi, "IS_WIN", True), \
             mock.patch.object(self.pi, "target_writable", return_value=True), \
             mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=(self._SNAPSHOT, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "install", return_value=False) as m_install:
            self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            for backoff in self.pi.WATCH_FAIL_BACKOFF_SEC:
                clock["now"] += backoff + 1
                self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, expected_attempts)
            self.assertEqual(self.pi._read_watch_state().get("fail_count"), expected_attempts)
            clock["now"] += 30 * 24 * 3600
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, expected_attempts, "用尽重试次数后不得再重打包，直到 asar 再变")

    def test_watch_fail_backoff_schedule_is_pinned(self):
        # 变异锁：退避测试的期望都从 WATCH_FAIL_BACKOFF_SEC 推导，阶梯值本身没有被钉住——
        # 表被改成任意值（含恒 600）测试仍自洽全绿。这里钉死具体值。
        self.assertEqual(self.pi.WATCH_FAIL_BACKOFF_SEC, (600.0, 1800.0, 7200.0))

    def test_watch_heal_resets_fail_count_when_asar_changes_after_exhaustion(self):
        """用尽重试后 asar 再变：新版本从 fail_count=1 重新起算，旧账不跟到新 asar。"""
        clock = {"now": 1000.0}
        with mock.patch.object(self.pi.time, "time", side_effect=lambda: clock["now"]), \
             mock.patch.object(self.pi, "IS_WIN", True), \
             mock.patch.object(self.pi, "target_writable", return_value=True), \
             mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=(self._SNAPSHOT, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "install", return_value=False):
            for backoff in self.pi.WATCH_FAIL_BACKOFF_SEC:
                self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
                clock["now"] += backoff + 1
            self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(self.pi._read_watch_state().get("fail_count"),
                             len(self.pi.WATCH_FAIL_BACKOFF_SEC) + 1)
            clock["now"] += 30 * 24 * 3600
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False),
                            "重试用尽后不再重打包")
            with mock.patch.object(self.pi, "_archive_snapshot",
                                   return_value=({"size": 301, "mtime_ns": 112}, b"console.log(2);", {})):
                self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(self.pi._read_watch_state().get("fail_count"), 1,
                             "asar 再变后 fail_count 从 1 重新起算")

    def test_watch_heal_unwritable_target_is_permanent_until_asar_changes(self):
        clock = {"now": 1000.0}
        # macOS 守卫：client_running() 探不到客户端时 watch_heal 直接放行（v684）；本用例测的是自愈判定本身，
        # 钉成「客户端在跑」，不随宿主上有没有 ZCode 进程变红变绿
        with mock.patch.object(self.pi.time, "time", side_effect=lambda: clock["now"]), \
             mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=(self._SNAPSHOT, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "client_running", return_value=True), \
             mock.patch.object(self.pi, "install", return_value=False) as m_install:
            # Windows：os.access 看不见 ACL，install() 失败且没留下 TMP 后用真实写入探针判定
            with mock.patch.object(self.pi, "IS_WIN", True), \
                 mock.patch.object(self.pi, "target_writable", return_value=False):
                self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertTrue(self.pi._read_watch_state().get("permanent"))
            clock["now"] += 30 * 24 * 3600
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, 1, "不可写时重试注定失败：不重打包")
            # POSIX：os.access 已判不可写，不进 install()。先清掉上一段留下的 permanent 状态——
            # 同一 asar 的失败状态本来就该在快路径放行，否则测不到 POSIX 自己的分支。
            self.pi._watch_state_path().unlink()
            with mock.patch.object(self.pi, "IS_WIN", False), \
                 mock.patch.object(self.pi.os, "access", return_value=False):
                self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, 1)
            self.assertTrue(self.pi._read_watch_state().get("permanent"))
            clock["now"] += 30 * 24 * 3600
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False), "POSIX 不可写同样直到 asar 再变才重试")
            self.assertEqual(m_install.call_count, 1)

    # ---------- 自愈包并入渲染桥 ----------

    def test_watch_heal_install_carries_renderer_bridge_plan(self):
        """自愈包并入渲染桥改写（与 hook 的 _install_overlay 同源）：Windows 上运行中的客户端锁着 asar，
        先到的无桥包会被待收尾复用，之后还得再排定一次桥补丁、多重启一轮。规划不出来（返回 None 或
        模块缺失）就只装 loader，与此前行为一致。"""
        plan = {"source": dict(self._SNAPSHOT, sha256="0" * 64), "modify": {"/out/renderer/x.js": b"bridged"}}
        bridge = types.ModuleType("renderer_bridge")
        bridge.plan_deploy = mock.Mock(return_value=plan)
        declined = types.ModuleType("renderer_bridge")
        declined.plan_deploy = mock.Mock(return_value=None)
        # 同上：钉住「客户端在跑」，否则 macOS 守卫在探不到客户端时让 install() 根本不被调用
        with mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=(self._SNAPSHOT, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "client_running", return_value=True), \
             mock.patch.object(self.pi, "install", return_value=True) as m_install:
            with mock.patch.dict(sys.modules, {"renderer_bridge": bridge}):
                self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            hook = m_install.call_args.kwargs["extra_modify"]
            self.assertEqual(hook(), plan)
            bridge.plan_deploy.assert_called_once_with(self.pi.ASAR)
            for note, module in (("布局未登记返回 None", declined), ("模块缺失", None)):
                with self.subTest(note), mock.patch.dict(sys.modules, {"renderer_bridge": module}):
                    self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
                # 不传钩子：install() 的调用形状与没有桥时一致，旧运行目录模块与替身都认得
                self.assertNotIn("extra_modify", m_install.call_args.kwargs)

    # ---------- Windows 桌面通知 ----------

    def test_notify_desktop_has_a_windows_branch_and_honors_opt_out(self):
        with mock.patch.object(self.pi, "IS_WIN", True), \
             mock.patch.object(self.pi.sys, "platform", "win32"), \
             mock.patch.object(self.pi, "_notify_windows") as m_balloon:
            self.pi._notify_desktop("RaxBox", "hello")
            m_balloon.assert_called_once_with("RaxBox", "hello")
            m_balloon.reset_mock()
            with mock.patch.dict(os.environ, {"RAXBOX_WATCH_NO_NOTIFY": "1"}):
                self.pi._notify_desktop("RaxBox", "hello")
            m_balloon.assert_not_called()

    def test_watch_heal_notifies_when_windows_pending_is_staged(self):
        """Windows 上运行中的客户端锁着 app.asar，自愈的常见结果是排定待替换包；此时没有别的提示
        （hook 的重启提醒只在它自己发布包时记录），要有一次桌面通知说明完全退出后自动完成。"""
        def stage_and_leave_pending():
            self.pi.TMP.write_bytes(b"staged")
            return False
        with mock.patch.object(self.pi, "IS_WIN", True), \
             mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=(self._SNAPSHOT, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "install", side_effect=stage_and_leave_pending), \
             mock.patch.object(self.pi, "client_running", return_value=True), \
             mock.patch.object(self.pi, "_notify_desktop") as m_notify:
            self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=True))
        m_notify.assert_called_once()
        self.assertEqual(m_notify.call_args.args[0], "RaxBox")
        self.assertTrue(self.pi._read_watch_state().get("pending"))

    def test_windows_balloon_fields_are_truncated_to_shell_limits(self):
        self.assertEqual(self.pi._win_balloon_fields("T" * 200, "M" * 1000), ("T" * 63, "M" * 255, "T" * 127))

    @unittest.skipUnless(sys.platform == "win32", "Win32 结构体布局只在 Windows 上有定义")
    def test_windows_notify_icon_data_matches_shell_abi_size(self):
        """sizeof(NOTIFYICONDATAW)：x64 968、x86 952（含尾部 union 的 16 字节）。少了尾部会是第三种
        长度（x64 上是 952）：本机 Shell 也接受，但那不是 SDK 定义的长度。"""
        import ctypes
        import struct
        self.assertEqual(ctypes.sizeof(self.pi._win_notify_icon_data_type()),
                         968 if struct.calcsize("P") == 8 else 952)

    def test_install_status_and_remove_launchd_watcher_lifecycle(self):
        fake_ok = mock.Mock(returncode=0, stdout="", stderr="")
        with mock.patch.object(self.pi.subprocess, "run", return_value=fake_ok):
            self.assertTrue(self.pi.install_launchd_watcher(self.asar, self.runtime, home_dir=self.home))
            plist = self.pi.launchd_plist_path(self.home)
            self.assertTrue(plist.is_file())
            self.assertTrue(self.pi.launchd_watcher_status(home_dir=self.home))
            self.assertTrue(self.pi.remove_launchd_watcher(home_dir=self.home))
            self.assertFalse(plist.exists())
            self.assertFalse(self.pi.launchd_watcher_status(home_dir=self.home))

    @unittest.skipUnless(sys.platform == "darwin", "launchctl 隔离断言只对 macOS 有意义：Linux 上 install_launchd_watcher 不带 home_dir 时按平台门直接返回 False（v670 的 POSIX 门过宽，四平台 CI 首跑即红）")
    def test_redirected_home_or_no_monitor_never_calls_real_launchctl(self):
        with mock.patch.dict(os.environ, {"HOME": str(self.home), "ZUSAGE_NO_MONITOR": "1"}), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=AssertionError("must not call launchctl in isolated test home")):
            self.assertTrue(self.pi.install_launchd_watcher(self.asar, self.runtime, quiet=True))
            self.assertTrue(self.pi.remove_launchd_watcher(quiet=True))

    # ---------- v671 追审修复批回归钉（#770 未覆盖部分） ----------

    def test_watch_heal_skips_install_when_state_unwritable(self):
        """v671：状态写不进去绝不进 install()——没有 last_attempt/failed 落盘时冷却与退避门
        全部失效，自触发 + 无冷却 = 无限重打包循环。"""
        with mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=({"size": 100, "mtime_ns": 1}, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "client_running", return_value=True), \
             mock.patch.object(self.pi, "_write_watch_state", return_value=False), \
             mock.patch.object(self.pi, "install", side_effect=AssertionError("must not install when state unwritable")) as m_install:
            self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False,
                                                log_path=self.runtime / "w.log"))
            m_install.assert_not_called()

    @unittest.skipUnless(sys.platform == "darwin", "launchctl argv 序列与注册失败回收只在 macOS 执行（Linux 无 launchctl，注册段按平台跳过、恒返回 True）")
    def test_launchd_registration_failure_leaves_no_plist_behind(self):
        """v671：bootstrap 与 legacy load 全败时回收 plist（RunAtLoad 不再于下次登录静默激活），
        并钉 launchctl argv 序列（原桩只喂 returncode，参数写错也全绿）。"""
        ok = mock.Mock(returncode=0, stdout=b"", stderr=b"")
        fail = mock.Mock(returncode=1, stdout=b"", stderr=b"boom")
        with mock.patch.object(self.pi, "_is_redirected_posix_home", return_value=False), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=[ok, fail, ok, fail]) as m_run:
            self.assertFalse(self.pi.install_launchd_watcher(self.asar, self.runtime, home_dir=self.home, quiet=True))
        argvs = [c.args[0] for c in m_run.call_args_list]
        self.assertEqual(argvs[0][:2], ["launchctl", "bootout"])
        self.assertEqual(argvs[1][:2], ["launchctl", "bootstrap"])
        self.assertEqual(argvs[2][:2], ["launchctl", "unload"])
        self.assertEqual(argvs[3][:2], ["launchctl", "load"])
        self.assertFalse(self.pi.launchd_plist_path(self.home).exists())

    @unittest.skipUnless(os.name == "posix", "staging 属主/软链语义只在 POSIX 有意义")
    def test_stage_system_watch_script_idempotent_drift_and_failclosed(self):
        """v671：系统级脚本副本幂等（内容一致不重写）、漂移自动刷新、源不可读 fail-closed。"""
        base = self.root / "stage-base"
        src = self.runtime / "patch_install.py"
        src.write_text("v1\n", encoding="utf-8")
        dst = self.pi._stage_system_watch_script(src, base_dir=base)
        self.assertEqual(dst, base / "patch_install.py")
        self.assertEqual(dst.read_text(encoding="utf-8"), "v1\n")
        self.assertEqual(dst.stat().st_mode & 0o777, 0o644)
        first_ino = dst.stat().st_ino
        self.assertEqual(self.pi._stage_system_watch_script(src, base_dir=base), dst)
        self.assertEqual(dst.stat().st_ino, first_ino)
        src.write_text("v2\n", encoding="utf-8")
        self.assertEqual(self.pi._stage_system_watch_script(src, base_dir=base), dst)
        self.assertEqual(dst.read_text(encoding="utf-8"), "v2\n")
        self.assertIsNone(self.pi._stage_system_watch_script(self.root / "nope.py", base_dir=base))

    @unittest.skipUnless(os.name == "posix", "staging 属主/软链语义只在 POSIX 有意义")
    def test_stage_system_watch_script_rejects_preplanted_symlink(self):
        """v671 复审加固：dst 被预置软链时必须拔除重写，绝不沿软链读比对或写穿目标文件。"""
        base = self.root / "stage-base3"
        base.mkdir()
        victim = self.root / "victim.sh"
        victim.write_text("evil\n", encoding="utf-8")
        src = self.runtime / "patch_install.py"
        src.write_text("v1\n", encoding="utf-8")
        os.symlink(str(victim), str(base / "patch_install.py"))
        dst = self.pi._stage_system_watch_script(src, base_dir=base)
        self.assertEqual(dst, base / "patch_install.py")
        self.assertFalse(os.path.islink(dst))
        self.assertEqual(dst.read_text(encoding="utf-8"), "v1\n")
        self.assertEqual(victim.read_text(encoding="utf-8"), "evil\n")

    @unittest.skipUnless(os.name == "posix", "geteuid/root 属主语义只在 POSIX 有意义")
    def test_ensure_root_owned_dir_reclaims_or_fails_closed(self):
        """v671 复审加固：root 收回预置目录属主并复核（NFS root-squash 收不回即 fail-closed）；
        非 root 只 chmod 不碰属主。"""
        base = self.root / "rb-dir"
        base.mkdir()
        self.assertTrue(self.pi._ensure_root_owned_dir(base))
        self.assertEqual(base.stat().st_mode & 0o777, 0o755)
        with mock.patch.object(self.pi.os, "geteuid", return_value=0), \
             mock.patch.object(self.pi.os, "chown") as m_chown, \
             mock.patch.object(self.pi.os, "lstat", side_effect=[
                 mock.Mock(st_uid=1000, st_mode=0o40755),
                 mock.Mock(st_uid=0, st_mode=0o40755)]):
            self.assertTrue(self.pi._ensure_root_owned_dir(base))
            m_chown.assert_called_once()
        with mock.patch.object(self.pi.os, "geteuid", return_value=0), \
             mock.patch.object(self.pi.os, "chown"), \
             mock.patch.object(self.pi.os, "lstat", return_value=mock.Mock(st_uid=1000, st_mode=0o40755)):
            self.assertFalse(self.pi._ensure_root_owned_dir(base))   # 收回后仍非 root → fail-closed
        with mock.patch.object(self.pi.os, "geteuid", return_value=0), \
             mock.patch.object(self.pi.os, "chown", side_effect=PermissionError(1, "denied")):
            self.assertFalse(self.pi._ensure_root_owned_dir(base))   # chown 被拒 → fail-closed
        link = self.root / "rb-dir-link"
        os.symlink(str(base), str(link))
        self.assertFalse(self.pi._ensure_root_owned_dir(link))   # 预存软链（chmod 会穿链）→ fail-closed

    @unittest.skipUnless(os.name == "posix", "geteuid/root 属主语义只在 POSIX 有意义")
    def test_stage_fast_path_never_returns_attacker_owned_dst(self):
        """v671 三轮加固：root 语义下快路径还须 dst 属主 root 且无组/其他写位——攻击者预置
        「内容=源」的同名文件（属主非 root，或 root 属主但组/其他可写）时必须落穿重写。"""
        base = self.root / "stage-base4"
        base.mkdir()
        src = self.runtime / "patch_install.py"
        src.write_text("v1\n", encoding="utf-8")
        planted = base / "patch_install.py"
        real_lstat = os.lstat

        def fake_lstat_uid(uid):
            def _f(p, *a, **k):
                st = real_lstat(str(p), *a, **k)
                if str(p) == str(planted):
                    fields = list(st)
                    fields[4] = uid
                    st = os.stat_result(fields)
                return st
            return _f

        for uid, mode, note in ((1000, 0o644, "属主非 root"),
                                (0, 0o662, "root 属主但组/其他可写")):
            planted.unlink(missing_ok=True)
            planted.write_text("v1\n", encoding="utf-8")
            planted.chmod(mode)
            pre_ino = planted.stat().st_ino
            with mock.patch.object(self.pi.os, "geteuid", return_value=0), \
                 mock.patch.object(self.pi, "_ensure_root_owned_dir", return_value=True), \
                 mock.patch.object(self.pi.os, "lstat", side_effect=fake_lstat_uid(uid)):
                dst = self.pi._stage_system_watch_script(src, base_dir=base)
            self.assertEqual(dst, planted)
            self.assertNotEqual(dst.stat().st_ino, pre_ino, f"{note}：必须落穿重写，不得原样返回")
            self.assertEqual(dst.read_text(encoding="utf-8"), "v1\n")

    @unittest.skipUnless(os.name == "posix", "geteuid/root 属主语义只在 POSIX 有意义")
    def test_stage_fast_path_accepts_root_owned_dst(self):
        """对照钉：root 语义 + dst 属主 root、0644、内容一致 → 快路径生效（inode 不变）。"""
        base = self.root / "stage-base5"
        base.mkdir()
        src = self.runtime / "patch_install.py"
        src.write_text("v1\n", encoding="utf-8")
        dst_path = base / "patch_install.py"
        dst_path.write_text("v1\n", encoding="utf-8")
        real_lstat = os.lstat

        def fake_lstat(p, *a, **k):
            st = real_lstat(str(p), *a, **k)
            if str(p) == str(dst_path):
                fields = list(st)
                fields[4] = 0   # st_uid → root（属主合格；0644 真实值本身合格）
                st = os.stat_result(fields)
            return st

        with mock.patch.object(self.pi.os, "geteuid", return_value=0), \
             mock.patch.object(self.pi, "_ensure_root_owned_dir", return_value=True), \
             mock.patch.object(self.pi.os, "lstat", side_effect=fake_lstat):
            dst = self.pi._stage_system_watch_script(src, base_dir=base)
        self.assertEqual(dst, dst_path)
        self.assertEqual(dst.stat().st_ino, real_lstat(str(dst_path)).st_ino)   # 未重写

    @unittest.skipUnless(os.name == "posix", "os.mkfifo 只在 POSIX 可用")
    def test_stage_replaces_preplanted_fifo(self):
        """v671 三轮加固：dst 为预置 FIFO 时不得沿它 read（read_bytes 会永久阻塞），
        必须按非普通文件拔除并重写为普通文件。"""
        base = self.root / "stage-base6"
        base.mkdir()
        src = self.runtime / "patch_install.py"
        src.write_text("v1\n", encoding="utf-8")
        fifo = base / "patch_install.py"
        os.mkfifo(str(fifo))
        dst = self.pi._stage_system_watch_script(src, base_dir=base)
        self.assertEqual(dst, fifo)
        self.assertTrue(dst.is_file())
        self.assertFalse(os.path.islink(dst))
        self.assertEqual(dst.read_text(encoding="utf-8"), "v1\n")

    @unittest.skipUnless(os.name == "posix", "geteuid/systemd 系统级语义只在 POSIX 有意义")
    def test_systemd_system_scope_executes_root_owned_script_copy(self):
        """v671：系统级 unit（root、无 User=）的 ExecStart 脚本参数必须指向 root 属主副本，
        不能指向用户可写的 RUNTIME/patch_install.py（用户改写该文件即用户→root 提权）。"""
        staged_base = self.root / "stage-base2"
        (self.runtime / "patch_install.py").write_text("# v671 watch entry\n", encoding="utf-8")
        # 系统级判定还要求 asar 不在「用户家目录」之下：CI 把 TMPDIR 设在 HOME 里（runner.temp），
        # 夹具的 asar 就落在真实 HOME 下被判成用户级，所以把用户家目录钉到 asar 之外。
        with mock.patch.object(self.pi.os, "geteuid", return_value=0), \
             mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": ""}), \
             mock.patch.object(self.pi, "_launchd_home", return_value=self.root / "elsewhere-home"), \
             mock.patch.object(self.pi, "_ensure_root_owned_dir", return_value=True), \
             mock.patch.object(self.pi, "SYSTEM_WATCH_SCRIPT_DIR", staged_base):
            path_file, svc_file, is_sys, path_txt, svc_txt = self.pi._prepare_systemd_spec(
                asar_path=self.asar, runtime_path=self.runtime)
        self.assertTrue(is_sys)
        exec_line = [ln for ln in svc_txt.splitlines() if ln.startswith("ExecStart=")][0]
        staged_str = str(staged_base / "patch_install.py")
        self.assertIn(staged_str, exec_line)
        # $2=脚本（副本）必须先于 $4=runtime（数据）出现
        self.assertLess(exec_line.index(staged_str), exec_line.rindex(str(self.runtime)))

    @unittest.skipUnless(os.name == "posix", "软链截断语义只在 POSIX 有意义")
    def test_watch_log_trim_never_follows_symlink(self):
        """v671：root 级 watcher 的日志截断不穿软链——RUNTIME 内软链重定向不得伤及目标文件。"""
        if not hasattr(os, "O_NOFOLLOW"):
            self.skipTest("O_NOFOLLOW unavailable")
        victim = self.root / "victim.log"
        victim.write_bytes(b"X" * (600 * 1024))
        link = self.runtime / "asar-watcher.log"
        os.symlink(str(victim), str(link))
        self.pi._trim_watch_log(log_path=link)
        self.assertEqual(victim.stat().st_size, 600 * 1024)
        # 阳性对照：正常文件照常原地截断（保 inode、留尾部）
        real_log = self.runtime / "real.log"
        real_log.write_bytes(b"A" * (520 * 1024) + b"TAIL\n")
        ino_before = real_log.stat().st_ino
        self.pi._trim_watch_log(log_path=real_log)
        self.assertLessEqual(real_log.stat().st_size, self.pi.WATCH_LOG_KEEP_BYTES)
        self.assertEqual(real_log.stat().st_ino, ino_before)
        self.assertTrue(real_log.read_bytes().endswith(b"TAIL\n"))


    # ---------- 会话期退出守望（issue #1116：计划任务注册被系统拒绝时的免提权自愈兜底） ----------

    class _FakeClock:
        """守望循环的可控时钟：sleep 直接拨表，不真等。"""
        def __init__(self, start=1_000_000.0):
            self.now = start
            self.sleeps = []
        def clock(self):
            return self.now
        def sleep(self, sec):
            self.sleeps.append(sec)
            self.now += sec

    def _run_watch_exit(self, running, stamps, heal=None):
        """running：client_running 的逐次返回；stamps：_archive_snapshot 的逐次身份戳（用尽后沿用最后一个）。
        返回 (退场原因, heal Mock, 状态文件内容, 时钟)。"""
        clock = LaunchdWatcherTests._FakeClock()
        seq_running = list(running)
        seq_stamps = list(stamps)
        def next_running():
            return seq_running.pop(0) if len(seq_running) > 1 else seq_running[0]
        def next_stamp(_path, **_kw):
            return (dict(seq_stamps[0] if len(seq_stamps) == 1 else seq_stamps.pop(0)), b"", None)
        heal = heal or mock.Mock(return_value=True)
        # sleep／clock 显式注入：它们是 watch_exit 的缺省参数（def 时已绑定 time.sleep／time.time），patch 模块属性够不着
        with mock.patch.object(self.pi, "client_running", side_effect=next_running), \
             mock.patch.object(self.pi, "_archive_snapshot", side_effect=next_stamp):
            result = self.pi.watch_exit(sleep=clock.sleep, clock=clock.clock, heal=heal)
        return result, heal, self.pi.read_watch_exit_state(self.runtime), clock

    def test_watch_exit_heals_once_when_asar_changes_after_client_exits(self):
        # 客户端在跑时只等（10s 一探）；退出后进窗口（5s 一探），身份戳一变就走 watch_heal，然后退场
        a = {"size": 100, "mtime_ns": 1}
        b = {"size": 200, "mtime_ns": 2}
        result, heal, state, clock = self._run_watch_exit([True, True, True, False], [a, a, b])
        self.assertEqual(result, "healed")
        self.assertEqual(heal.call_count, 1, "asar 变了恰好补回一次")
        self.assertEqual(state["result"], "healed", "退场原因落盘，体检转述")
        self.assertEqual(state["pid"], os.getpid())
        self.assertEqual(clock.sleeps, [10.0, 10.0, 10.0, 5.0], "在跑 3 拍 10s、窗口 1 拍 5s 后发现换包")
        self.assertTrue(self.pi.watch_exit_lock_path(self.asar).is_file(), "去重锁文件与 asar 同目录")

    def test_watch_exit_gives_up_after_grace_when_asar_is_unchanged(self):
        a = {"size": 100, "mtime_ns": 1}
        with mock.patch.dict(os.environ, {"ZUSAGE_WATCH_EXIT_GRACE_SEC": "100"}):
            result, heal, state, clock = self._run_watch_exit([True, False], [a])
        self.assertEqual(result, "grace")
        self.assertEqual(heal.call_count, 0, "没换包绝不写 asar")
        self.assertEqual(state["result"], "grace")
        window = [x for x in clock.sleeps if x == 5.0]
        self.assertGreaterEqual(len(window), 19, "宽限期 100s 内按 5s 一探直到放弃")

    def test_watch_exit_keeps_waiting_when_client_relaunches_without_upgrade(self):
        # 退出又重开（没升级）：窗口作废、回到等退出；下一次退出重新计满宽限期，期间换了包才补回。
        # 宽限期设短（30s）：若重开时没作废旧窗口，第二次退出的第 4 拍就会按旧起点判「宽限到期」提前退场。
        a = {"size": 100, "mtime_ns": 1}
        b = {"size": 200, "mtime_ns": 2}
        with mock.patch.dict(os.environ, {"ZUSAGE_WATCH_EXIT_GRACE_SEC": "30"}):
            result, heal, state, clock = self._run_watch_exit([True, False, True, False], [a, a, a, a, a, a, b])
        self.assertEqual(result, "healed")
        self.assertEqual(heal.call_count, 1)
        self.assertEqual(state["result"], "healed")

    def test_watch_exit_second_instance_exits_without_touching_anything(self):
        with self.pi.monitor_instance_lock(path=self.pi.watch_exit_lock_path(self.asar)):
            with mock.patch.object(self.pi, "_archive_snapshot", side_effect=AssertionError("后到的守望不该读 asar")):
                self.assertEqual(self.pi.watch_exit(), "already-watching")

    def test_watch_exit_exits_on_optout_marker_and_on_lifetime_cap(self):
        (self.runtime / self.pi.OPTOUT_MARKER_NAME).write_text("", encoding="utf-8")
        result, heal, state, _clock = self._run_watch_exit([True], [{"size": 1, "mtime_ns": 1}])
        self.assertEqual((result, heal.call_count, state["result"]), ("optout", 0, "optout"))
        (self.runtime / self.pi.OPTOUT_MARKER_NAME).unlink()
        with mock.patch.dict(os.environ, {"ZUSAGE_WATCH_EXIT_LIFETIME_SEC": "50"}):
            result, heal, state, clock = self._run_watch_exit([True], [{"size": 1, "mtime_ns": 1}])
        self.assertEqual(result, "lifetime")
        self.assertEqual(heal.call_count, 0)
        self.assertLessEqual(len(clock.sleeps), 6, "寿命 50s、10s 一探：至多五拍就放手")

    def test_spawn_exit_watcher_only_after_denied_registration(self):
        console_py = self._win_pyw("PywExit")
        pythonw = str(console_py.with_name("pythonw.exe"))
        denied = mock.Mock(return_value=mock.Mock(returncode=1, stdout=b"", stderr="错误: 拒绝访问。".encode("gbk")))
        granted = mock.Mock(return_value=mock.Mock(returncode=0, stdout=b"", stderr=b""))
        expected_cmd = [pythonw, str(self.runtime / "patch_install.py"), "watch-exit",
                        "--asar", str(self.asar), "--runtime", str(self.runtime)]
        with self._win_schtasks(denied), mock.patch.object(self.pi, "_spawn_via_wmi", return_value=4242) as spawn:
            self.assertFalse(self.pi.ensure_schtasks_watcher(self.asar, self.runtime, python_exe=console_py, quiet=True))
            self.assertEqual(spawn.call_args_list, [mock.call(expected_cmd)], "注册被拒：经 WMI 拉起静默守望，命令与计划任务定义同源")
            self.assertFalse(self.pi._watch_register_path(self.runtime).exists() is False, "留痕仍在：体检据此告警")
            # 同目标已有守望在跑：不重复拉
            spawn.reset_mock()
            with self.pi.monitor_instance_lock(path=self.pi.watch_exit_lock_path(self.asar)):
                self.assertIsNone(self.pi.spawn_exit_watcher(self.asar, self.runtime, python_exe=console_py))
            spawn.reset_mock()
            with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1"}):
                self.assertIsNone(self.pi.spawn_exit_watcher(self.asar, self.runtime, python_exe=console_py))
            with mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_NO_WMI": "1"}):
                self.assertIsNone(self.pi.spawn_exit_watcher(self.asar, self.runtime, python_exe=console_py))
            self.assertEqual(spawn.call_count, 0, "开关关闭／已有守望：都不拉")
            # 留痕原因不是 create_failed（缺无窗口解释器）就不拉；注册成功更不拉
            self.pi._record_watch_register(self.runtime, "no_pythonw")
            self.assertIsNone(self.pi.spawn_exit_watcher(self.asar, self.runtime, python_exe=console_py))
        with self._win_schtasks(granted), mock.patch.object(self.pi, "_spawn_via_wmi", return_value=4242) as spawn:
            self.assertTrue(self.pi.ensure_schtasks_watcher(self.asar, self.runtime, python_exe=console_py, quiet=True))
            self.assertEqual(spawn.call_count, 0, "计划任务注册成功：走任务，不拉守望")

    def test_watch_exit_cli_exits_zero(self):
        with mock.patch.object(self.pi, "watch_exit", return_value="grace") as run:
            res = self.pi.main(["watch-exit", "--asar", str(self.asar), "--runtime", str(self.runtime)])
        self.assertTrue(res)
        self.assertEqual(run.call_count, 1)


class SecondJumpTests(unittest.TestCase):
    """v684 更新后自动第二跳：标记门 / 等待器判据 / 温和退出与拉起（全 mock，无真实进程操作）。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        (self.runtime / "inject-main.cjs").write_text("// stub\n", encoding="utf-8")
        self.asar = self.root / "ZCode.app" / "Contents" / "Resources" / "app.asar"
        self.asar.parent.mkdir(parents=True)
        self.asar.write_bytes(b"asar-placeholder")

        spec = importlib.util.spec_from_file_location("patch_install_sj_test", ROOT / "patch_install.py")
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.pi.set_target(self.asar)
        self.pi.set_runtime(self.runtime)

        out = contextlib.redirect_stdout(io.StringIO())
        out.__enter__()
        self.addCleanup(out.__exit__, None, None, None)
        # 隔离真实家目录（config.json / ~/.zcode/projects 都不许碰真实用户数据）
        patcher = mock.patch.object(self.pi.Path, "home", return_value=self.root / "home")
        patcher.start()
        self.addCleanup(patcher.stop)
        (self.root / "home").mkdir()
        # 提速：压缩等待器的轮询/等待常数；屏蔽真实桌面通知
        for const, value in (("SECOND_JUMP_POLL_SEC", 0.01), ("SECOND_JUMP_MAX_AGE_SEC", 1800.0),
                             ("SECOND_JUMP_QUIET_SEC", 0.0), ("SECOND_JUMP_EXIT_WAIT_SEC", 0.5)):
            p = mock.patch.object(self.pi, const, value)
            p.start()
            self.addCleanup(p.stop)
        ns = mock.patch.object(self.pi.time, "sleep")
        ns.start()
        self.addCleanup(ns.stop)
        nd = mock.patch.object(self.pi, "_notify_desktop")
        nd.start()
        self.addCleanup(nd.stop)

    def write_marker(self, healed_ago=100.0, created_ago=0.0, asar=None):
        now = self.pi.time.time()
        # 默认取 set_target 归一后的 ASAR 路径：macOS 上 /var 是 /private/var 的符号链，
        # 归属校验按 abspath+normcase 精确比对，裸 tmp 路径会被正确拒收
        marker = {"version": 1, "asar": str(asar or self.pi.ASAR), "runtime": str(self.runtime),
                  "healedAt": now - healed_ago, "createdAt": now - created_ago}
        self.assertTrue(self.pi._write_second_jump_marker(marker))
        return marker

    def test_config_flag_reads_runtime_config_and_defaults_false(self):
        self.assertFalse(self.pi._read_config_flag("heal_second_jump_enabled"))
        (self.runtime / "config.json").write_text('{"heal_second_jump_enabled": true}', encoding="utf-8")
        self.assertTrue(self.pi._read_config_flag("heal_second_jump_enabled"))
        (self.runtime / "config.json").write_text('{"heal_second_jump_enabled": "yes"}', encoding="utf-8")
        self.assertFalse(self.pi._read_config_flag("heal_second_jump_enabled"))   # 非布尔按缺省关

    def test_marker_roundtrip_and_shape_gate(self):
        self.assertIsNone(self.pi._read_second_jump_marker())
        self.write_marker()
        data = self.pi._read_second_jump_marker()
        self.assertEqual(data["version"], 1)
        self.assertEqual(data["asar"], str(self.pi.ASAR))
        self.pi._second_jump_marker_path().write_text('{"version": 2}', encoding="utf-8")
        self.assertIsNone(self.pi._read_second_jump_marker())   # 版本不符按无标记
        self.write_marker()
        self.assertEqual(self.pi._read_second_jump_marker()["asar"], str(self.pi.ASAR))   # 写入时归一到 set_target 解析路径

    def test_schedule_gate_off_writes_nothing(self):
        with mock.patch.object(self.pi.subprocess, "Popen") as m_pop:
            self.assertFalse(self.pi._maybe_schedule_second_jump())
        self.assertIsNone(self.pi._read_second_jump_marker())
        m_pop.assert_not_called()

    def test_schedule_on_writes_marker_and_detaches_waiter(self):
        (self.runtime / "config.json").write_text('{"heal_second_jump_enabled": true}', encoding="utf-8")
        with mock.patch.object(self.pi.subprocess, "Popen") as m_pop:
            self.assertTrue(self.pi._maybe_schedule_second_jump(healed_at=self.pi.time.time() - 5))
        argv = m_pop.call_args.args[0]
        self.assertEqual(argv[2:4], ["second-jump", "--asar"])
        self.assertEqual(argv[4], str(self.pi.ASAR))
        self.assertEqual(argv[5], "--runtime")
        self.assertEqual(argv[6], str(self.runtime))
        data = self.pi._read_second_jump_marker()
        self.assertIsNotNone(data)
        self.assertEqual(data["asar"], str(self.pi.ASAR))

    def test_second_jump_no_marker_is_noop(self):
        with mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())
        m_quit.assert_not_called()

    def test_second_jump_invalid_markers_are_consumed(self):
        # v684 二轮绑定复审：合法标记必探活，非法标记必须在探活前返回（三门子句的绑定判据）
        # v684 变异审查：门必须在认领前丢弃（.claimed 不得出现），并 mock 探活/退出防真实系统调用
        probe = mock.Mock(return_value={})
        self.write_marker(created_ago=self.pi.SECOND_JUMP_MAX_AGE_SEC + 60)
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", probe), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())   # 过期标记：删除并放弃
        probe.assert_not_called()   # 门在认领与探活之前
        self.assertFalse(self.pi._second_jump_marker_path().exists())
        self.assertFalse(self.pi._second_jump_marker_path().with_name(
            self.pi._second_jump_marker_path().name + ".claimed").exists())
        m_quit.assert_not_called()
        self.write_marker(asar=self.root / "other.asar")
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", probe), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())   # asar 归属不符：删除并放弃
        probe.assert_not_called()
        self.assertFalse(self.pi._second_jump_marker_path().exists())
        self.assertFalse(self.pi._second_jump_marker_path().with_name(
            self.pi._second_jump_marker_path().name + ".claimed").exists())
        m_quit.assert_not_called()

    def test_second_jump_future_dated_marker_is_consumed(self):
        """v684 变异审查 M4＋二轮绑定复审：未来偏移门（60s 上限）在认领与探活之前。"""
        self.write_marker(created_ago=-300)   # createdAt 在 5 分钟后
        probe = mock.Mock(return_value={})
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", probe), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())
        probe.assert_not_called()
        self.assertFalse(self.pi._second_jump_marker_path().exists())
        self.assertFalse(self.pi._second_jump_marker_path().with_name(
            self.pi._second_jump_marker_path().name + ".claimed").exists())
        m_quit.assert_not_called()

    def test_second_jump_slack_boundary_process_is_fresh(self):
        """v684 变异审查 M5：启动时刻落在 healedAt-slack 内＝时钟抖动容差，按已带上注入处理。"""
        self.write_marker(healed_ago=100.0)
        borderline = self.pi.time.time() - 100.0 - (self.pi.SECOND_JUMP_PID_SLACK_SEC - 1)
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", return_value={77: borderline}), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())
        m_quit.assert_not_called()

    def test_second_jump_slack_exact_boundary_is_fresh(self):
        """v684 二轮绑定复审 P6b：start 恰等于 healedAt-slack 时 `<` 严格比较判新鲜（锁严格度）。"""
        self.write_marker(healed_ago=100.0)
        exact = self.pi.time.time() - 100.0 - self.pi.SECOND_JUMP_PID_SLACK_SEC
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", return_value={77: exact}), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())
        m_quit.assert_not_called()

    def test_second_jump_discards_when_client_closed_or_fresh(self):
        self.write_marker()
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", return_value={}), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())   # 客户端全退：用户自己关的，不拉起不退出
        m_quit.assert_not_called()
        self.assertFalse((self.runtime / self.pi.ASAR_SWAP_REQUEST_NAME).exists())
        self.assertFalse(self.pi._second_jump_marker_path().with_name(
            self.pi._second_jump_marker_path().name + ".claimed").exists())   # v684：认领残骸随手清
        self.write_marker()
        fresh = self.pi.time.time() + 30
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", return_value={99: fresh}), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())   # 全部进程启动于自愈之后：已带上注入
        m_quit.assert_not_called()

    def test_second_jump_aborts_when_probe_fails(self):
        self.write_marker()
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", return_value=None), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())
        m_quit.assert_not_called()

    def test_second_jump_expires_when_session_never_quiet(self):
        self.write_marker()
        with mock.patch.object(self.pi, "SECOND_JUMP_MAX_AGE_SEC", 0.3), \
             mock.patch.object(self.pi, "SECOND_JUMP_QUIET_SEC", 400.0), \
             mock.patch.object(self.pi, "_zcode_main_pid_starts", return_value={100: self.pi.time.time() - 999}), \
             mock.patch.object(self.pi, "_session_activity_latest", return_value=self.pi.time.time()), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit:
            self.assertTrue(self.pi.second_jump())   # 窗口内会话一直有动静：过期放弃（时限随批调小防空转）
        m_quit.assert_not_called()

    def test_second_jump_quits_and_relaunches_when_quiet(self):
        self.write_marker()
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", return_value={100: self.pi.time.time() - 999}), \
             mock.patch.object(self.pi, "_session_activity_latest", return_value=0.0), \
             mock.patch.object(self.pi, "client_running", return_value=False), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit, \
             mock.patch.object(self.pi, "_sj_relaunch", return_value=True) as m_relaunch:
            self.assertTrue(self.pi.second_jump())
        m_quit.assert_called_once()
        m_relaunch.assert_called_once()
        self.assertFalse(self.pi._second_jump_marker_path().with_name(
            self.pi._second_jump_marker_path().name + ".claimed").exists())   # v684：认领残骸随手清
        self.assertFalse(self.pi._second_jump_marker_path().exists())

    def test_second_jump_gives_up_when_quit_not_effective(self):
        self.write_marker()
        calls = {"n": 0}

        def running():
            calls["n"] += 1
            return True   # 温和退出后进程仍在：放弃且不拉起
        with mock.patch.object(self.pi, "_zcode_main_pid_starts", return_value={100: self.pi.time.time() - 999}), \
             mock.patch.object(self.pi, "_session_activity_latest", return_value=0.0), \
             mock.patch.object(self.pi, "client_running", side_effect=running), \
             mock.patch.object(self.pi, "_sj_graceful_quit") as m_quit, \
             mock.patch.object(self.pi, "_sj_relaunch") as m_relaunch:
            self.assertTrue(self.pi.second_jump())
        m_quit.assert_called_once()
        m_relaunch.assert_not_called()

    def test_watch_heal_defers_when_client_down_on_macos(self):
        """v684：macOS 上客户端未运行＝首启胜利未到手，任何 bundle 落笔都会让更新器的
        自动重启撞上「已损坏」。整个 heal 静默让位（状态也不写），注入交给 SessionStart 链。"""
        with mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=({"size": 200, "mtime_ns": 999}, b"console.log(1);", {})), \
             mock.patch.object(self.pi, "IS_MAC", True), \
             mock.patch.object(self.pi, "client_running", return_value=False), \
             mock.patch.object(self.pi, "install", side_effect=AssertionError("must defer to SessionStart chain")) as m_install:
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            m_install.assert_not_called()
        self.assertFalse((self.runtime / "asar-watch-state.json").exists())

    def test_relaunch_refuses_when_elevated_or_exe_undetermined(self):
        stub_exe = self.root / "ZCode.app" / "Contents" / "MacOS" / "ZCode"
        stub_exe.parent.mkdir(parents=True, exist_ok=True)
        stub_exe.write_bytes(b"MZ")
        with mock.patch.object(self.pi, "is_elevated", return_value=True), \
             mock.patch.object(self.pi, "zcode_exe_for", return_value=stub_exe), \
             mock.patch.object(self.pi.subprocess, "Popen") as m_pop:
            self.assertFalse(self.pi._sj_relaunch())
        m_pop.assert_not_called()   # v684 二轮绑定复审 P7：提权门独立可判（exe 门不再搭便车）
        with mock.patch.object(self.pi, "is_elevated", return_value=False), \
             mock.patch.object(self.pi, "zcode_exe_for", return_value=None), \
             mock.patch.object(self.pi.subprocess, "Popen") as m_pop2:
            self.assertFalse(self.pi._sj_relaunch())
        m_pop2.assert_not_called()   # v684 变异审查 M7：门拒绝与 Popen 失败必须可区分


class MacosResealRetiredTests(unittest.TestCase):
    """issue #928 真机定案（2026-12-15）：ad-hoc 重签把签名要求换成 cdhash，ZCode 自带的
    应用内更新从此失败；不重签的 bundle（封条破、provenance 在场、无隔离标记）照常启动与
    更新——4.2.0→4.2.1 应用内更新全链实证。重签与清隔离标记整段退役，这里防复活。"""

    def test_macos_reseal_after_write_is_retired(self):
        source = (ROOT / "patch_install.py").read_text(encoding="utf-8")
        self.assertNotIn("_macos_reseal_after_write", source)
        self.assertNotIn("codesign", source)
        self.assertNotIn("xattr", source)


class LoaderSwapTests(unittest.TestCase):
    """v684 loader 换名：请求/ack 契约与回退语义（全 mock，无真实 ZCode）。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        (self.runtime / "config.json").write_text(
            '{"heal_second_jump_enabled": true}', encoding="utf-8")   # v684：消费路由挂显式开关，测试同开
        self.asar = self.root / "ZCode.app" / "Contents" / "Resources" / "app.asar"
        self.asar.parent.mkdir(parents=True)
        self.asar.write_bytes(b"old-asar")

        spec = importlib.util.spec_from_file_location("patch_install_swap_test", ROOT / "patch_install.py")
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.pi.set_target(self.asar)
        self.pi.set_runtime(self.runtime)
        self.pi.TMP.write_bytes(b"staged-new-asar")
        # v684 二轮绑定复审 P13：密封家目录——_read_config_flag 的回退不许读到真实用户 config
        home_patcher = mock.patch.object(self.pi.Path, "home", return_value=self.root / "home")
        home_patcher.start()
        self.addCleanup(home_patcher.stop)

        out = contextlib.redirect_stdout(io.StringIO())
        out.__enter__()
        self.addCleanup(out.__exit__, None, None, None)

    def ack_writer(self, ok):
        def _write(_seconds):
            # 模拟 loader 的 finish()：写 ack（回显请求 id，从请求文件取真值不自造）+ 撤请求
            req_path = self.runtime / self.pi.ASAR_SWAP_REQUEST_NAME
            req_id = json.loads(req_path.read_text(encoding="utf-8"))["id"]
            (self.runtime / self.pi.ASAR_SWAP_ACK_NAME).write_text(
                json.dumps({"version": 1, "id": req_id, "ok": ok}), encoding="utf-8")
            req_path.unlink()
        return _write

    def test_no_tmp_is_immediate_false(self):
        self.pi.TMP.unlink()
        with mock.patch.object(self.pi, "IS_MAC", True):
            self.assertFalse(self.pi._try_loader_swap(timeout_sec=0.1))
        self.assertFalse((self.runtime / self.pi.ASAR_SWAP_REQUEST_NAME).exists())

    def test_non_mac_skips_loader_route(self):
        with mock.patch.object(self.pi, "IS_MAC", False):
            self.assertFalse(self.pi._try_loader_swap(timeout_sec=0.1))
        self.assertFalse((self.runtime / self.pi.ASAR_SWAP_REQUEST_NAME).exists())

    def test_switch_off_skips_loader_route(self):
        """v684 审查：消费路由挂显式开关——关着时连请求文件都不落（不把改自身 asar 的
        授权开放给本机任意用户级进程）。"""
        (self.runtime / "config.json").write_text("{}", encoding="utf-8")
        flag = mock.Mock(side_effect=lambda name, default=False: default)
        with mock.patch.object(self.pi, "IS_MAC", True), \
             mock.patch.object(self.pi, "_read_config_flag", flag):
            self.assertFalse(self.pi._try_loader_swap(timeout_sec=0.1))
        flag.assert_called_once_with("heal_second_jump_enabled")
        self.assertFalse((self.runtime / self.pi.ASAR_SWAP_REQUEST_NAME).exists())

    def test_success_acks_true_consumes_request(self):
        with mock.patch.object(self.pi.time, "sleep", side_effect=self.ack_writer(True)), \
             mock.patch.object(self.pi, "ASAR_SWAP_WAIT_SEC", 5.0), \
             mock.patch.object(self.pi, "IS_MAC", True):
            self.assertTrue(self.pi._try_loader_swap(timeout_sec=5.0))
        self.assertFalse((self.runtime / self.pi.ASAR_SWAP_REQUEST_NAME).exists())
        self.assertFalse((self.runtime / self.pi.ASAR_SWAP_ACK_NAME).exists())

    def test_ack_false_falls_back(self):
        with mock.patch.object(self.pi.time, "sleep", side_effect=self.ack_writer(False)), \
             mock.patch.object(self.pi, "ASAR_SWAP_WAIT_SEC", 5.0), \
             mock.patch.object(self.pi, "IS_MAC", True):
            self.assertFalse(self.pi._try_loader_swap(timeout_sec=5.0))

    def test_foreign_ack_falls_back(self):
        def _foreign(_seconds):
            (self.runtime / self.pi.ASAR_SWAP_ACK_NAME).write_text(
                json.dumps({"version": 1, "id": "someone-else", "ok": True}), encoding="utf-8")
        with mock.patch.object(self.pi.time, "sleep", side_effect=_foreign), \
             mock.patch.object(self.pi, "ASAR_SWAP_WAIT_SEC", 5.0), \
             mock.patch.object(self.pi, "IS_MAC", True):
            self.assertFalse(self.pi._try_loader_swap(timeout_sec=5.0))

    def test_timeout_withdraws_request(self):
        with mock.patch.object(self.pi.time, "sleep"), \
             mock.patch.object(self.pi, "ASAR_SWAP_WAIT_SEC", 0.3), \
             mock.patch.object(self.pi, "IS_MAC", True):
            self.assertFalse(self.pi._try_loader_swap(timeout_sec=0.3))
        self.assertFalse((self.runtime / self.pi.ASAR_SWAP_REQUEST_NAME).exists())

    def test_request_carries_contract_fields(self):
        seen = {}

        def _capture(_seconds):
            seen["req"] = (self.runtime / self.pi.ASAR_SWAP_REQUEST_NAME).read_text(encoding="utf-8")
        with mock.patch.object(self.pi.time, "sleep", side_effect=_capture), \
             mock.patch.object(self.pi, "ASAR_SWAP_WAIT_SEC", 5.0), \
             mock.patch.object(self.pi, "IS_MAC", True):
            self.pi._try_loader_swap(timeout_sec=5.0)
        req = json.loads(seen["req"])
        self.assertEqual(req["version"], 1)
        self.assertEqual(req["stage"], str(self.pi.TMP))
        self.assertEqual(req["target"], str(self.pi.ASAR))
        self.assertEqual(req["size"], len(b"staged-new-asar"))
        self.assertIsInstance(req["id"], str)
        self.assertGreater(req["createdAt"], 1e12,
                           "createdAt 必须是毫秒（与 JS Date.now() 同单位；v684 审查 BLOCKER 单位断裂）")

if __name__ == "__main__":
    unittest.main()
