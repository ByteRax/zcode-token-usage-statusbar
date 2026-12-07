# -*- coding: utf-8 -*-
"""macOS launchd app.asar 自愈监听回归（离线临时目录 + mock launchctl）。"""
import contextlib
import importlib.util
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
             mock.patch.object(self.pi, "install", return_value=False) as m_install:
            self.assertFalse(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, 1)
            # Same broken asar_key should not retry even with cooldown_sec=0
            self.assertTrue(self.pi.watch_heal(cooldown_sec=0.0, notify=False))
            self.assertEqual(m_install.call_count, 1)

        # Once app.asar changes (new size/mtime_ns), it retries
        with mock.patch.object(self.pi, "_archive_snapshot",
                               return_value=({"size": 301, "mtime_ns": 222}, b"console.log(1);", {})), \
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
        denied = mock.Mock(returncode=1, stdout=b"", stderr=b"access denied")
        alive = mock.Mock(returncode=0, stdout=b"task\n", stderr=b"")
        with mock.patch.dict(os.environ, {"RAXBOX_LAUNCHD_HOME": str(self.home)}), \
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

    @unittest.skipUnless(os.name == "posix", "launchd 安装在非 POSIX 平台门下本就不启用，隔离断言只在 POSIX 有意义（v670 随批顺修 #769 用例的 Windows ERROR）")
    def test_redirected_home_or_no_monitor_never_calls_real_launchctl(self):
        with mock.patch.dict(os.environ, {"HOME": str(self.home), "ZUSAGE_NO_MONITOR": "1"}), \
             mock.patch.object(self.pi.subprocess, "run", side_effect=AssertionError("must not call launchctl in isolated test home")):
            self.assertTrue(self.pi.install_launchd_watcher(self.asar, self.runtime, quiet=True))
            self.assertTrue(self.pi.remove_launchd_watcher(quiet=True))


if __name__ == "__main__":
    unittest.main()
