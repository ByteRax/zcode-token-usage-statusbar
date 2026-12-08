# -*- coding: utf-8 -*-
"""macOS launchd app.asar 自愈监听回归（离线临时目录 + mock launchctl）。"""
import contextlib
import importlib.util
import json
import io
import os
import plistlib
import subprocess
import sys
import tempfile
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


class MacosResealTests(unittest.TestCase):
    """v684 更新后 Gatekeeper「已损坏」修复：改写 asar 后清隔离并 ad-hoc 重签（全 mock）。"""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.asar = self.root / "ZCode.app" / "Contents" / "Resources" / "app.asar"
        self.asar.parent.mkdir(parents=True)
        self.asar.write_bytes(b"asar-placeholder")
        (self.root / "ZCode.app" / "Contents").mkdir(exist_ok=True)

        spec = importlib.util.spec_from_file_location("patch_install_reseal_test", ROOT / "patch_install.py")
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.pi.set_target(self.asar)

    def test_skipped_when_not_macos(self):
        with mock.patch.object(self.pi, "IS_MAC", False), \
             mock.patch.object(self.pi.subprocess, "run") as m_run:
            self.pi._macos_reseal_after_write()
        m_run.assert_not_called()

    def test_skipped_when_asar_not_in_app_bundle(self):
        loose = self.root / "loose" / "app.asar"
        loose.parent.mkdir(parents=True)
        loose.write_bytes(b"x")
        self.pi.set_target(loose)
        with mock.patch.object(self.pi.subprocess, "run") as m_run:
            self.pi._macos_reseal_after_write()
        m_run.assert_not_called()
        # v684 变异审查 M8＋二轮绑定复审 P10：Fake.app 层级要真实（bundle=asar.parent.parent.parent），
        # 让 suffix 门通过、Contents 半门独立暴露
        fake = self.root / "Fake.app" / "nested" / "deeper" / "app.asar"
        fake.parent.mkdir(parents=True)
        fake.write_bytes(b"x")
        self.pi.set_target(fake)
        with mock.patch.object(self.pi.subprocess, "run") as m_run:
            self.pi._macos_reseal_after_write()
        m_run.assert_not_called()

    def test_signs_when_seal_broken_and_skips_when_valid(self):
        ok = mock.Mock(returncode=0)
        marked = mock.Mock(returncode=0, stdout=b"com.apple.quarantine\ncom.apple.provenance\n")
        broken = mock.Mock(returncode=1, stderr=b"seal")
        with mock.patch.object(self.pi, "IS_MAC", True), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=[marked, ok, broken, ok]) as m_run:
            self.pi._macos_reseal_after_write()
        cmds = [c.args[0] for c in m_run.call_args_list]
        self.assertEqual(cmds[0][:2], ["xattr", str(self.pi.ASAR.parent.parent.parent)])
        self.assertEqual(cmds[1][:2], ["xattr", "-cr"])
        self.assertEqual(cmds[2][:2], ["codesign", "--verify"])
        self.assertEqual(cmds[3][:3], ["codesign", "--force", "--deep"])
        self.assertEqual(cmds[3][3:5], ["-s", "-"])
        # 封条完好：绝不动厂商签名
        with mock.patch.object(self.pi, "IS_MAC", True), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=[marked, ok, ok]) as m_run2:
            self.pi._macos_reseal_after_write()
        self.assertEqual(m_run2.call_count, 3)

    def test_single_quarantine_mark_still_reseals(self):
        """v684 变异审查 M9：只带 quarantine 也必须走清属性+重签（and→or 变异的杀手）。"""
        ok = mock.Mock(returncode=0)
        single = mock.Mock(returncode=0, stdout=b"com.apple.quarantine\n")
        broken = mock.Mock(returncode=1, stderr=b"seal")
        with mock.patch.object(self.pi, "IS_MAC", True), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=[single, ok, broken, ok]) as m_run:
            self.pi._macos_reseal_after_write()
        self.assertEqual(m_run.call_count, 4)

    def test_skips_reseal_when_no_download_marks(self):
        # 无隔离/来源标记的旧 bundle：破封条照常启动，不动厂商签名＝零钥匙串再认证
        clean = mock.Mock(returncode=0, stdout=b"com.apple.macl\n")
        with mock.patch.object(self.pi, "IS_MAC", True), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=[clean]) as m_run:
            self.pi._macos_reseal_after_write()
        self.assertEqual(m_run.call_count, 1)

    def test_silent_on_tool_failure(self):
        with mock.patch.object(self.pi.subprocess, "run", side_effect=OSError("no codesign")):
            self.pi._macos_reseal_after_write()   # 不抛异常即通过

    def test_resign_failure_prints_hint_without_notify_or_deeplink(self):
        """v684 弹窗引导拆除回归钉（变异审查 M2 杀手）：重签失败只留 stderr 提示，
        不得复活 App Management 通知/深链——subprocess 恰好 4 次（xattr 探测/清标记/
        codesign verify/codesign force），无第 5 次 open，_notify_desktop 零调用。"""
        ok = mock.Mock(returncode=0)
        marked = mock.Mock(returncode=0, stdout=b"com.apple.quarantine\n")
        verify_fail = mock.Mock(returncode=1, stderr=b"seal broken")
        resign_fail = mock.Mock(returncode=1, stderr=b"replace failed")
        notify = mock.Mock()
        with mock.patch.object(self.pi, "IS_MAC", True), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=[marked, ok, verify_fail, resign_fail]) as m_run, \
             mock.patch.object(self.pi, "_notify_desktop", notify):
            self.pi._macos_reseal_after_write()
        self.assertEqual(m_run.call_count, 4)
        notify.assert_not_called()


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
