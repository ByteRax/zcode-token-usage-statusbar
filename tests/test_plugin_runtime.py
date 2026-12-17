# -*- coding: utf-8 -*-
"""插件运行时同步的隔离测试：不读取真实 asar，不写用户运行时目录。"""
import ast
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock


INSTALLER_PATH = (Path(__file__).resolve().parents[1] / "plugins" /
                  "zcode-token-usage-statusbar" / "overlay_install.py")
spec = importlib.util.spec_from_file_location("plugin_overlay_install", str(INSTALLER_PATH))
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)
notice_spec = importlib.util.spec_from_file_location("restart_notice_fixture", str(INSTALLER_PATH.parent / "restart_notice.py"))
notice = importlib.util.module_from_spec(notice_spec)
notice_spec.loader.exec_module(notice)


def notice_context(runtime=None, **kwargs):
    """reminder() 的 context 文案；无提醒时空串。"""
    got = notice.reminder(runtime, **kwargs)
    return got["context"] if got else ""


class PluginRuntimeTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        notice_patcher = mock.patch.dict(sys.modules, {"restart_notice": notice})
        notice_patcher.start()
        self.addCleanup(notice_patcher.stop)
        patcher = mock.patch.object(notice, "installation_status", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.plugin = self.root / "plugin"
        self.runtime = self.root / "runtime"
        self.timestamp = 1600000000
        self.make_plugin(self.plugin)
        patcher = mock.patch.object(installer, "PLUGIN_ROOT", self.plugin)
        patcher.start()
        self.addCleanup(patcher.stop)
        updater = mock.Mock()
        updater.start_auto_update = mock.Mock()
        self.updater = updater
        patcher = mock.patch.dict(sys.modules, {"plugin_auto_update": updater})
        patcher.start()
        self.addCleanup(patcher.stop)
        @contextlib.contextmanager
        def fixture_verifier(runtime, target_asar=None):
            yield lambda: None
        patcher = mock.patch.object(installer, "_sync_verifier", fixture_verifier)
        patcher.start()
        self.addCleanup(patcher.stop)

    def patch_install_stub(self):
        pi = mock.Mock()
        pi.ASAR = self.root / "app.asar"
        pi._target_lock.side_effect = contextlib.nullcontext
        return pi

    def make_plugin(self, root, version="1.0.0", prefix="original"):
        for folder, value in ((".zcode-plugin", version), (".claude-plugin", "9.0.0")):
            manifest = root / folder / "plugin.json"
            manifest.parent.mkdir(parents=True, exist_ok=True)
            manifest.write_text(json.dumps({"version": value}), encoding="utf-8")
        for name in installer.RUNTIME_FILES:
            self.write_file(root / name, (prefix + ":" + name).encode("utf-8"))

    def write_file(self, path, data, mtime=None):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        timestamp = self.timestamp if mtime is None else mtime
        os.utime(str(path), (timestamp, timestamp))

    def set_version(self, version):
        (self.plugin / ".zcode-plugin" / "plugin.json").write_text(
            json.dumps({"version": version}), encoding="utf-8")

    def record(self):
        return json.loads((self.runtime / "plugin-runtime.json").read_text(encoding="utf-8"))

    def digest(self, path):
        return hashlib.sha256(path.read_bytes()).hexdigest()

    def sync(self):
        output, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            result = installer.sync_runtime(self.runtime)
        self.assertEqual(output.getvalue(), "")
        return result, errors.getvalue()

    def run_main(self, command, **environment):
        output, errors = io.StringIO(), io.StringIO()
        env = {"ZUSAGE_PLUGIN_RUNTIME": str(self.runtime)}
        env.update(environment)
        with mock.patch.dict(os.environ, env), mock.patch.object(sys, "argv", ["overlay_install.py", command]), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            installer.main()
        return output.getvalue(), errors.getvalue()

    def test_first_sync_records_preferred_manifest_and_all_hashes(self):
        result, errors = self.sync()
        self.assertEqual(result["changed"], installer.RUNTIME_FILES)
        self.assertEqual(result["skipped"], [])
        self.assertEqual(result["preserved"], [])
        self.assertEqual(result["version"], "1.0.0")
        self.assertEqual(result["plugin_root"], str(self.plugin.resolve()))
        self.assertEqual(self.record(), result)
        self.assertEqual(errors, "")
        for name in installer.RUNTIME_FILES:
            self.assertEqual((self.runtime / name).read_bytes(), (self.plugin / name).read_bytes())
            self.assertEqual(result["hashes"][name], self.digest(self.runtime / name))
            self.assertEqual((self.runtime / name).stat().st_mtime, self.timestamp)
        self.assertIn("plugin-updater.cjs", result["hashes"])

    def test_identical_files_skip_without_replacing_runtime_files(self):
        self.sync()
        destination = self.runtime / "overlay.js"
        os.utime(str(destination), (self.timestamp + 200, self.timestamp + 200))
        with mock.patch.object(installer, "_atomic_write", wraps=installer._atomic_write) as atomic:
            result, _ = self.sync()
        self.assertEqual(result["changed"], [])
        self.assertEqual(result["skipped"], installer.RUNTIME_FILES)
        self.assertEqual(result["preserved"], [])
        self.assertEqual(destination.stat().st_mtime, self.timestamp + 200)
        self.assertEqual(atomic.call_count, 1)
        self.assertEqual(atomic.call_args[0][0], self.runtime / "plugin-runtime.json")

    def test_steady_state_sync_skips_verifier_and_record_rewrite(self):
        self.sync()
        self.sync()   # 记录 changed=[] 的稳态基线（首次→二次的 changed 列表不同，必不稳态）
        record_before = (self.runtime / "plugin-runtime.json").read_bytes()
        calls = []

        @contextlib.contextmanager
        def counting_verifier(runtime, target_asar=None):
            def verify():
                calls.append("verify")
            yield verify

        with mock.patch.object(installer, "_sync_verifier", counting_verifier), \
                mock.patch.object(installer, "_atomic_write", wraps=installer._atomic_write) as atomic:
            result, _ = self.sync()
        self.assertEqual(result["changed"], [])
        self.assertEqual(calls, [])   # 无写入计划时不拉起 node 验收进程
        self.assertEqual(atomic.call_count, 0)   # 记录内容未变，不重复落盘
        self.assertEqual((self.runtime / "plugin-runtime.json").read_bytes(), record_before)

    def test_changed_file_sync_still_verifies_identity(self):
        self.sync()
        self.make_plugin(self.plugin, prefix="updated")
        calls = []

        @contextlib.contextmanager
        def counting_verifier(runtime, target_asar=None):
            def verify():
                calls.append("verify")
            yield verify

        with mock.patch.object(installer, "_sync_verifier", counting_verifier):
            result, _ = self.sync()
        self.assertNotEqual(result["changed"], [])
        self.assertTrue(calls)   # 有写入计划时写入前后仍执行验收

    def test_initial_migration_preserves_newer_and_equal_mtime_edits(self):
        for index, name in enumerate(("overlay.js", "zusage.py")):
            self.write_file(self.runtime / name, b"user hotfix", self.timestamp + index)
        result, errors = self.sync()
        self.assertEqual(result["preserved"], ["overlay.js", "zusage.py"])
        self.assertEqual(self.record()["preserved"], result["preserved"])
        for name in ("overlay.js", "zusage.py"):
            self.assertIn(name, result["skipped"])
            self.assertNotIn(name, result["hashes"])
            self.assertEqual((self.runtime / name).read_bytes(), b"user hotfix")
        self.assertIn("跳过", errors)

    def test_initial_migration_replaces_older_file(self):
        self.write_file(self.runtime / "overlay.js", b"old runtime", self.timestamp - 1)
        result, _ = self.sync()
        self.assertIn("overlay.js", result["changed"])
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), (self.plugin / "overlay.js").read_bytes())

    def test_upgrade_overwrites_managed_file_even_with_newer_runtime_mtime(self):
        self.sync()
        destination = self.runtime / "overlay.js"
        os.utime(str(destination), (self.timestamp + 1000, self.timestamp + 1000))
        self.set_version("1.1.0")
        self.write_file(self.plugin / "overlay.js", b"upgrade", self.timestamp - 1000)
        result, _ = self.sync()
        self.assertEqual(result["changed"], ["overlay.js"])
        self.assertEqual(result["preserved"], [])
        self.assertEqual(destination.read_bytes(), b"upgrade")
        self.assertEqual(self.record()["version"], "1.1.0")
        self.assertEqual(result["hashes"]["overlay.js"], self.digest(destination))

    def test_version_order_is_numeric_and_release_follows_prerelease(self):
        versions = ("1.9.0", "1.10.0", "2.0.0-beta.2", "2.0.0-beta.10", "2.0.0")
        for index, version in enumerate(versions):
            self.set_version(version)
            self.write_file(self.plugin / "overlay.js", version.encode("utf-8"), self.timestamp - index)
            if (self.runtime / "overlay.js").exists():
                os.utime(str(self.runtime / "overlay.js"), (self.timestamp + 1000, self.timestamp + 1000))
            result, _ = self.sync()
            self.assertIn("overlay.js", result["changed"])
            self.assertEqual((self.runtime / "overlay.js").read_text(encoding="utf-8"), version)

    def test_downgrade_cannot_overwrite_or_lower_recorded_version(self):
        self.set_version("2.0.0")
        self.sync()
        original = self.record()
        (self.runtime / "install_monitor.py").unlink()
        old_plugin = self.root / "old-plugin"
        self.make_plugin(old_plugin, "1.0.0", "older")
        for name in installer.RUNTIME_FILES:
            os.utime(str(old_plugin / name), (self.timestamp + 1000, self.timestamp + 1000))
        with mock.patch.object(installer, "PLUGIN_ROOT", old_plugin):
            result, _ = self.sync()
            self.assertEqual(result["version"], "1.0.0")
            self.assertEqual(result["plugin_root"], str(old_plugin.resolve()))
            self.assertEqual(result["changed"], [])
            self.assertEqual(result["skipped"], installer.RUNTIME_FILES)
            self.assertEqual(result["preserved"], [])
            self.assertEqual(self.record()["preserved"], [])
            self.assertEqual(self.record()["version"], "2.0.0")
            self.assertEqual(self.record()["plugin_root"], original["plugin_root"])
            self.assertEqual(self.record()["hashes"], original["hashes"])
            self.assertFalse((self.runtime / "install_monitor.py").exists())
            (old_plugin / ".zcode-plugin" / "plugin.json").write_text(
                json.dumps({"version": "1.5.0"}), encoding="utf-8")
            self.assertEqual(self.sync()[0]["changed"], [])
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), (self.plugin / "overlay.js").read_bytes())

    def test_downgrade_does_not_adopt_manual_content_matching_old_package(self):
        self.set_version("2.0.0")
        self.sync()
        baseline = self.record()["hashes"]["overlay.js"]
        old_plugin = self.root / "old-plugin"
        self.make_plugin(old_plugin, "1.0.0", "older")
        self.write_file(self.runtime / "overlay.js", (old_plugin / "overlay.js").read_bytes(),
                        self.timestamp + 1000)
        with mock.patch.object(installer, "PLUGIN_ROOT", old_plugin):
            result, _ = self.sync()
        self.assertEqual(result["hashes"]["overlay.js"], baseline)
        self.set_version("3.0.0")
        self.write_file(self.plugin / "overlay.js", b"new release")
        result, _ = self.sync()
        self.assertIn("overlay.js", result["skipped"])
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), (old_plugin / "overlay.js").read_bytes())

    def test_upgrade_keeps_newer_manual_edit_and_does_not_adopt_its_hash(self):
        self.sync()
        baseline = self.record()["hashes"]["overlay.js"]
        self.write_file(self.runtime / "overlay.js", b"manual hotfix", self.timestamp + 1000)
        for version in ("1.1.0", "1.2.0"):
            self.set_version(version)
            self.write_file(self.plugin / "overlay.js", version.encode("utf-8"), self.timestamp + 1)
            result, errors = self.sync()
            self.assertIn("overlay.js", result["skipped"])
            self.assertEqual(result["preserved"], ["overlay.js"])
            self.assertEqual((self.runtime / "overlay.js").read_bytes(), b"manual hotfix")
            self.assertEqual(result["hashes"]["overlay.js"], baseline)
            self.assertIn("跳过", errors)

    def test_upgrade_preserves_recorded_manual_edit_with_older_mtime(self):
        self.sync()
        baseline = self.record()["hashes"]["overlay.js"]
        self.write_file(self.runtime / "overlay.js", b"manual hotfix", self.timestamp - 1000)
        self.set_version("1.1.0")
        self.write_file(self.plugin / "overlay.js", b"new release")
        result, errors = self.sync()
        self.assertIn("overlay.js", result["skipped"])
        self.assertEqual(result["preserved"], ["overlay.js"])
        self.assertEqual(self.record()["preserved"], ["overlay.js"])
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), b"manual hotfix")
        self.assertEqual(result["hashes"]["overlay.js"], baseline)
        self.assertIn("hash", errors)

    def test_upgrade_without_hash_baseline_keeps_migration_mtime_strategy(self):
        self.write_file(self.runtime / "overlay.js", b"untracked hotfix", self.timestamp + 1000)
        self.sync()
        self.assertNotIn("overlay.js", self.record()["hashes"])
        self.set_version("1.1.0")
        result, _ = self.sync()
        self.assertEqual(result["preserved"], ["overlay.js"])
        os.utime(str(self.runtime / "overlay.js"), (self.timestamp - 1000, self.timestamp - 1000))
        self.set_version("1.2.0")
        result, _ = self.sync()
        self.assertIn("overlay.js", result["changed"])
        self.assertEqual(result["preserved"], [])

    def test_same_version_preserves_manual_edit_with_older_mtime(self):
        self.sync()
        baseline = self.record()["hashes"]["overlay.js"]
        self.write_file(self.runtime / "overlay.js", b"manual hotfix", self.timestamp - 1000)
        result, _ = self.sync()
        self.assertNotIn("overlay.js", result["changed"])
        self.assertEqual(result["preserved"], ["overlay.js"])
        self.assertEqual(result["hashes"]["overlay.js"], baseline)
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), b"manual hotfix")

    def test_same_version_replaces_managed_file_despite_older_source_mtime(self):
        self.sync()
        destination = self.runtime / "overlay.js"
        before = destination.stat().st_mtime_ns
        self.write_file(self.plugin / "overlay.js", b"same-version package change", self.timestamp - 1)
        result, _ = self.sync()
        self.assertIn("overlay.js", result["changed"])
        self.assertEqual(result["preserved"], [])
        self.assertEqual(destination.read_bytes(), b"same-version package change")
        self.assertNotEqual(destination.stat().st_mtime_ns, before)

    def test_missing_optional_updater_is_skipped(self):
        (self.plugin / "plugin-updater.cjs").unlink()
        result, _ = self.sync()
        self.assertEqual(result["skipped"], ["plugin-updater.cjs"])
        self.assertEqual(result["preserved"], [])
        self.assertNotIn("plugin-updater.cjs", result["hashes"])
        self.assertFalse((self.runtime / "plugin-updater.cjs").exists())

    def test_manifest_falls_back_only_when_preferred_is_missing(self):
        (self.plugin / ".zcode-plugin" / "plugin.json").unlink()
        self.assertEqual(self.sync()[0]["version"], "9.0.0")

    def test_copy_and_record_use_same_directory_atomic_replace(self):
        real_replace = os.replace
        destinations = []

        def inspect_replace(source, destination):
            source, destination = Path(source), Path(destination)
            self.assertEqual(source.parent, destination.parent)
            self.assertNotEqual(source, destination)
            self.assertTrue(source.is_file())
            if destination.name in installer.RUNTIME_FILES:
                self.assertEqual(source.read_bytes(), (self.plugin / destination.name).read_bytes())
            elif destination.name == notice.MARKER:
                marker = json.loads(source.read_text(encoding="utf-8"))
                # quota-client.cjs（v95）、model-puller.cjs（v129，主进程 require）、python-runtime.cjs
                # （统一解析器热模块）与 account-remote.cjs（远控身份桥）同属需完全重启的冷文件；
                # main-supervisor.cjs（主进程监督核）与 domain-git.cjs（业务域，重启标记口径同热主模块）同列；
                # theme 域（v799）：domain-theme.cjs 与四个随行模块（契约／JSON／存储／worker）同列；
                # 主题按需下载（specs/theme-on-demand.md §13.2）：信任根 theme-trust.cjs 同列冷文件
                self.assertEqual(set(marker["hashes"]), {"inject-main.cjs", "main-supervisor.cjs", "domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs", "domain-usage-detail.cjs", "domain-project-icons.cjs", "domain-market-settings.cjs", "domain-resmon.cjs", "domain-enhance.cjs", "domain-quota-detail.cjs", "domain-settings.cjs", "domain-sysmon.cjs", "domain-stats-pump.cjs", "domain-supporters.cjs", "domain-performance.cjs", "domain-theme.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store.cjs", "theme-store-worker.py", "theme-trust.cjs", "account-core.cjs", "account-quota.cjs", "account-remote.cjs", "plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs", "quota-client.cjs", "model-puller.cjs", "engine-patch.cjs", "sysmon-client.cjs", "python-runtime.cjs", "pet-library.cjs"})

                self.assertFalse(any((self.runtime / name).exists() for name in installer.RUNTIME_FILES))
            elif destination.name == "plugin-runtime-pending.json":
                self.assertEqual(set(json.loads(source.read_text())["targets"]), set(installer.RUNTIME_FILES))
            else:
                self.assertEqual(json.loads(source.read_text(encoding="utf-8"))["version"], "1.0.0")
            destinations.append(destination.name)
            real_replace(source, destination)

        with mock.patch.object(installer.os, "replace", side_effect=inspect_replace):
            self.sync()
        self.assertEqual(destinations, ["plugin-runtime-pending.json", notice.MARKER] + installer.RUNTIME_FILES + ["plugin-runtime.json"])
        self.assertEqual(sorted(path.name for path in self.runtime.iterdir()),
                         sorted([name for name in destinations if name != "plugin-runtime-pending.json"] + ["plugin-runtime.lock", "plugin-restart.lock"]))

    def test_failed_file_replace_preserves_destination_and_cleans_temporary_file(self):
        destination = self.runtime / "inject-main.cjs"
        self.write_file(destination, b"old bytes", self.timestamp - 1)
        with mock.patch.object(installer.os, "replace", side_effect=OSError("replace denied")):
            with self.assertRaisesRegex(OSError, "replace denied"):
                installer.sync_runtime(self.runtime)
        self.assertEqual(destination.read_bytes(), b"old bytes")
        self.assertEqual(sorted(path.name for path in self.runtime.iterdir()),
                         sorted([destination.name, "plugin-runtime.lock"]))

    def test_failed_record_replace_does_not_return_success_or_clobber_record(self):
        self.sync()
        record_path = self.runtime / "plugin-runtime.json"
        previous = record_path.read_bytes()
        self.set_version("1.1.0")
        real_replace = os.replace

        def fail_record(source, destination):
            if Path(destination) == record_path:
                raise OSError("record denied")
            real_replace(source, destination)

        with mock.patch.object(installer.os, "replace", side_effect=fail_record):
            with self.assertRaisesRegex(OSError, "record denied"):
                installer.sync_runtime(self.runtime)
        self.assertEqual(record_path.read_bytes(), previous)
        self.assertFalse(list(self.runtime.glob(".plugin-runtime.json.*")))

    def test_sync_does_not_touch_config_optout_or_nudge(self):
        preserved = ("config.json", ".plugin-overlay-optout", ".plugin-overlay-nudge")
        for name in preserved:
            self.write_file(self.runtime / name, b"user settings", self.timestamp + 1000)
            self.write_file(self.plugin / name, b"packaged settings")
        before = {name: ((self.runtime / name).read_bytes(), (self.runtime / name).stat().st_mtime_ns)
                  for name in preserved}
        self.sync()
        self.set_version("2.0.0")
        self.sync()
        for name in preserved:
            self.assertEqual(((self.runtime / name).read_bytes(), (self.runtime / name).stat().st_mtime_ns),
                             before[name])

    def test_sync_cli_emits_only_json_and_never_resolves_asar(self):
        with mock.patch.object(installer, "resolve_paths", side_effect=AssertionError("asar accessed")), \
                mock.patch.object(installer, "load_patch_install", side_effect=AssertionError("patch imported")):
            output, errors = self.run_main("sync", ZUSAGE_PLUGIN_ASAR=str(self.root / "missing.asar"))
        result = json.loads(output)
        self.assertEqual(len(output.splitlines()), 1)
        self.assertEqual(result, self.record())
        self.assertEqual(result["changed"], installer.RUNTIME_FILES)
        self.assertEqual(errors, "")
        self.write_file(self.runtime / "overlay.js", b"manual hotfix", self.timestamp + 1000)
        output, errors = self.run_main("sync")
        result = json.loads(output)
        self.assertIn("overlay.js", result["skipped"])
        self.assertEqual(result["preserved"], ["overlay.js"])
        self.assertEqual(result, self.record())
        self.assertIn("跳过", errors)

    def test_sync_cli_record_failure_exits_nonzero_without_success_json(self):
        self.sync()
        self.set_version("1.1.0")
        output, errors = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {"ZUSAGE_PLUGIN_RUNTIME": str(self.runtime)}), \
                mock.patch.object(sys, "argv", ["overlay_install.py", "sync"]), \
                mock.patch.object(installer.os, "replace", side_effect=OSError("record denied")), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            with self.assertRaises(SystemExit) as failure:
                installer.main()
        self.assertEqual(failure.exception.code, 1)
        self.assertEqual(output.getvalue(), "")
        self.assertIn("同步失败", errors.getvalue())

    def test_real_sync_subcommand_runs_without_patch_module_or_asar(self):
        (self.plugin / "patch_install.py").unlink()
        environment = os.environ.copy()
        environment.update({"ZUSAGE_PLUGIN_RUNTIME": str(self.runtime),
                            "ZUSAGE_PLUGIN_ASAR": str(self.root / "missing.asar"),
                            "PYTHONDONTWRITEBYTECODE": "1"})
        command = ("import contextlib, importlib.util; from pathlib import Path; "
                   "s=importlib.util.spec_from_file_location('overlay_install', {!r}); "
                   "m=importlib.util.module_from_spec(s); s.loader.exec_module(m); "
                   "m._sync_verifier=lambda runtime, target_asar=None: contextlib.nullcontext(lambda: None); "
                   "m.PLUGIN_ROOT=Path({!r}); m.main()".format(str(INSTALLER_PATH), str(self.plugin)))
        result = subprocess.run([sys.executable, "-c", command, "sync"], env=environment,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["skipped"], ["patch_install.py"])
        self.assertEqual(len(result.stdout.splitlines()), 1)
        self.assertEqual(result.stderr, "")

    def test_install_still_syncs_installs_and_clears_markers(self):
        self.write_file(self.runtime / ".plugin-overlay-optout", b"1")
        self.write_file(self.runtime / ".plugin-overlay-nudge", b"1")
        patch_install = self.patch_install_stub()
        patch_install.install.return_value = True
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)):
            with self.assertRaises(SystemExit) as exit_code:
                self.run_main("install")
        self.assertEqual(exit_code.exception.code, 0)
        patch_install.install.assert_called_once_with(before_publish=mock.ANY)
        self.assertTrue((self.runtime / "plugin-runtime.json").exists())
        self.assertFalse((self.runtime / ".plugin-overlay-optout").exists())
        self.assertFalse((self.runtime / ".plugin-overlay-nudge").exists())

    def test_install_passes_the_bridge_hook_only_to_capable_modules(self):
        # 旧运行目录模块/替身没有 EXTRA_MODIFY=True：install() 的调用形状保持不变
        for capable, extra in ((False, {}), (True, {"extra_modify": mock.ANY})):
            with self.subTest(capable=capable):
                patch_install = self.patch_install_stub()
                patch_install.install.return_value = True
                if capable:
                    patch_install.EXTRA_MODIFY = True
                with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)):
                    with self.assertRaises(SystemExit) as exit_code:
                        self.run_main("install")
                self.assertEqual(exit_code.exception.code, 0)
                patch_install.install.assert_called_once_with(before_publish=mock.ANY, **extra)

    def test_bridge_hook_is_wired_to_plan_deploy_and_deferred_to_the_installer(self):
        patch_install = self.patch_install_stub()
        patch_install.EXTRA_MODIFY = True
        patch_install.install.return_value = True
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                mock.patch.object(installer, "_plan_bridge", return_value={"planned": True}) as plan:
            self.assertTrue(installer._install_overlay(self.runtime, patch_install))
            plan.assert_not_called()   # 只有确需生成新包时 patch_install 才调用钩子
            hook = patch_install.install.call_args.kwargs["extra_modify"]
            self.assertEqual(hook(), {"planned": True})
        plan.assert_called_once_with(patch_install)

    def test_bridge_plan_failures_never_break_the_install(self):
        planner = mock.Mock(side_effect=RuntimeError("planner exploded"))
        for label, outcome in (("raises", planner), ("no plan", mock.Mock(return_value=None))):
            with self.subTest(label=label):
                patch_install = self.patch_install_stub()
                patch_install.EXTRA_MODIFY = True
                patch_install.install.return_value = True
                errors = io.StringIO()
                with mock.patch.dict(sys.modules, {"renderer_bridge": mock.Mock(plan_deploy=outcome)}), \
                        mock.patch.object(installer, "resolve_paths",
                                          return_value=(self.runtime, patch_install)), \
                        contextlib.redirect_stderr(errors):
                    self.assertTrue(installer._install_overlay(self.runtime, patch_install))
                    hook = patch_install.install.call_args.kwargs["extra_modify"]
                    self.assertIsNone(hook())
                self.assertEqual("renderer bridge plan failed" in errors.getvalue(), label == "raises")

    def test_install_deploys_renderer_bridge_and_remove_strips_it(self):
        bridge = mock.Mock()
        bridge.ensure_deployed.return_value = {"status": "patched", "version": "3.16.1", "detail": ""}
        bridge.remove_deployed.return_value = {"status": "removed", "version": "3.16.1", "detail": ""}
        patch_install = self.patch_install_stub()
        patch_install.install.return_value = True
        patch_install.remove.return_value = True
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge}), \
                mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)):
            with self.assertRaises(SystemExit) as exit_code:
                self.run_main("install")
            self.assertEqual(exit_code.exception.code, 0)
            bridge.ensure_deployed.assert_called_once_with(patch_install.ASAR)
            with self.assertRaises(SystemExit) as exit_code2:
                self.run_main("remove")
            self.assertEqual(exit_code2.exception.code, 0)
            bridge.remove_deployed.assert_called_once_with(patch_install.ASAR)

    def test_remove_clears_the_main_process_generation_cache(self):
        # 卸载清掉主进程业务域的代际缓存（就绪清单、快照、证据）：卸载后不再有待激活的清单；用户配置不动
        self.runtime.mkdir()
        cache = self.runtime / ".main-gen" / "git" / "boot-1"
        cache.mkdir(parents=True)
        self.write_file(cache / "domain-git.cjs", b"x")
        self.write_file(self.runtime / ".main-gen" / "evidence.json", b"{}")
        self.write_file(self.runtime / ".main-gen" / "deploy-origin.json", b"{}")
        self.write_file(self.runtime / "config.json", b"{}")
        bridge = mock.Mock()
        patch_install = self.patch_install_stub()
        patch_install.remove.return_value = True
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge}), \
                mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)):
            with self.assertRaises(SystemExit) as exit_code:
                self.run_main("remove")
        self.assertEqual(exit_code.exception.code, 0)
        self.assertFalse((self.runtime / ".main-gen").exists())
        self.assertTrue((self.runtime / "config.json").exists(), "不删 config / 用户数据")

    def test_renderer_bridge_failure_never_breaks_install_or_hook(self):
        bridge = mock.Mock()
        bridge.ensure_deployed.side_effect = RuntimeError("bridge boom")
        patch_install = self.patch_install_stub()
        patch_install.install.return_value = True
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge}), \
                mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)):
            with self.assertRaises(SystemExit) as exit_code:
                self.run_main("install")
            self.assertEqual(exit_code.exception.code, 0)   # 安装照常成功
            bridge.ensure_deployed.assert_called_once()
        # 已注入路径的 hook 同样不被桥故障拖垮
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge}), \
                mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.patch_install_stub())), \
                mock.patch.object(installer, "injected_status", return_value=True):
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                result = installer.run_hook()
        self.assertTrue(result["suppressOutput"] or "hookSpecificOutput" in result)
        self.assertEqual(output.getvalue(), "")   # stdout 协议不被污染
        self.assertEqual(bridge.ensure_deployed.call_count, 2)

    def test_hook_automatic_install_also_deploys_bridge(self):
        bridge = mock.Mock()
        bridge.ensure_deployed.return_value = {"status": "present", "version": "3.16.1", "detail": ""}
        patch_install = self.patch_install_stub()
        patch_install.install.return_value = True
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge}), \
                mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                mock.patch.object(installer, "injected_status", side_effect=[False, True]):
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                result = installer.run_hook()
        self.assertEqual(result, {"suppressOutput": True})   # v172 安装成功不再注入会话文字（红点承载）；精确锁形防夹带键
        bridge.ensure_deployed.assert_called_with(patch_install.ASAR)

    def test_check_still_checks_asar_without_syncing(self):
        patch_install = self.patch_install_stub()
        patch_install.ASAR = self.root / "app.asar"
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                mock.patch.object(installer, "injected_status", return_value=True), \
                mock.patch.object(installer, "sync_runtime", side_effect=AssertionError("unexpected sync")):
            output, _ = self.run_main("check")
        self.assertIn("injected: 是", output)
        patch_install.check.assert_called_once_with()

    def test_remove_still_sets_optout_marker(self):
        patch_install = self.patch_install_stub()
        patch_install.remove.return_value = True
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)):
            with self.assertRaises(SystemExit) as exit_code:
                self.run_main("remove")
        self.assertEqual(exit_code.exception.code, 0)
        patch_install.remove.assert_called_once_with()
        self.assertTrue((self.runtime / ".plugin-overlay-optout").exists())

    def test_bridge_removal_hook_is_wired_to_plan_remove_and_deferred_to_the_uninstaller(self):
        # issue #860：卸载与安装对称——剥桥作为并入钩子交给卸载器，只有确需生成新包时卸载器才调用它
        patch_install = self.patch_install_stub()
        patch_install.REMOVE_EXTRA_MODIFY = True
        patch_install.remove.return_value = True
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                mock.patch.object(installer, "_plan_bridge_removal", return_value={"planned": True}) as plan:
            self.assertTrue(installer._remove_overlay(patch_install))
            hook = patch_install.remove.call_args.kwargs["extra_modify"]
            self.assertEqual(hook(), {"planned": True})
        plan.assert_called_once_with(patch_install)

    def test_bridge_removal_plan_failures_never_break_the_uninstall(self):
        # 桥是旁路增强：计划抛异常或给不出计划时只是不并入，卸载照常进行
        raising = mock.Mock(side_effect=RuntimeError("planner exploded"))
        for label, outcome in (("raises", raising), ("no plan", mock.Mock(return_value=None))):
            with self.subTest(label=label):
                patch_install = self.patch_install_stub()
                patch_install.REMOVE_EXTRA_MODIFY = True
                patch_install.remove.return_value = True
                errors = io.StringIO()
                with mock.patch.dict(sys.modules, {"renderer_bridge": mock.Mock(plan_remove=outcome)}), \
                        mock.patch.object(installer, "resolve_paths",
                                          return_value=(self.runtime, patch_install)), \
                        contextlib.redirect_stderr(errors):
                    self.assertTrue(installer._remove_overlay(patch_install))
                    hook = patch_install.remove.call_args.kwargs["extra_modify"]
                    self.assertIsNone(hook())
                self.assertEqual("renderer bridge remove plan failed" in errors.getvalue(), label == "raises")

    def test_staged_removal_without_the_merge_capability_still_records_optout_and_starts_the_finalizer(self):
        # 旧运行目录模块或测试替身没有 REMOVE_EXTRA_MODIFY：调用形状不变，但卸载已受理的三件事一样不少——
        # 退出码 3、豁免标记、收尾监控（issue #860）
        patch_install = self.patch_install_stub()
        patch_install.remove.return_value = False
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(SystemExit) as exit_code:
                self.run_main("remove")
        patch_install.remove.assert_called_once_with()
        self.assertEqual(exit_code.exception.code, installer.EXIT_PENDING)
        self.assertTrue((self.runtime / ".plugin-overlay-optout").exists())
        patch_install.launch_monitor.assert_called_once()

    def test_hook_update_notification_and_no_stdout(self):
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.patch_install_stub())), \
                mock.patch.object(installer, "injected_status", return_value=True):
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                result = installer.run_hook()
                unchanged = installer.run_hook()
        self.assertTrue(result["suppressOutput"])
        # v172：已注入无会话文字——冷文件变更记入 marker，红点由 restartRequired 推送承载
        self.assertNotIn("systemMessage", result)
        self.assertTrue((self.runtime / ".plugin-restart-required").is_file())
        self.assertEqual(unchanged, {"suppressOutput": True})
        self.assertEqual(output.getvalue(), "")

    def test_hook_updater_only_update_requests_restart(self):
        self.sync()
        self.set_version("1.1.0")
        self.write_file(self.plugin / "plugin-updater.cjs", b"updated updater")
        output = io.StringIO()
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.patch_install_stub())), \
                mock.patch.object(installer, "injected_status", return_value=True), \
                contextlib.redirect_stdout(output):
            result = installer.run_hook()
        self.assertEqual(self.record()["changed"], ["plugin-updater.cjs"])
        self.assertNotIn("systemMessage", result)   # v172：变更已记入 marker 等待红点，无会话文字
        self.assertTrue((self.runtime / ".plugin-restart-required").is_file())
        self.assertEqual(output.getvalue(), "")

    def test_hook_hot_update_does_not_request_restart(self):
        self.sync()
        (self.runtime / notice.MARKER).unlink()  # 模拟基线已由新 loader 确认
        self.set_version("1.1.0")
        self.write_file(self.plugin / "overlay.js", b"hot update")
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.patch_install_stub())), \
                mock.patch.object(installer, "injected_status", return_value=True):
            result = installer.run_hook()
        self.assertEqual(self.record()["changed"], ["overlay.js"])
        self.assertEqual(result, {"suppressOutput": True})

    def test_hook_automatic_install_keeps_protocol_output_clean(self):
        patch_install = self.patch_install_stub()

        def install_overlay(before_publish=None):
            import runtime_lock
            installation = {"asar": str(patch_install.ASAR), "entryHash": "a" * 64}
            before_publish(installation)
            with runtime_lock.publish_install(self.runtime, installation):
                pass
            print("human-readable install log")
            return True

        patch_install.install.side_effect = install_overlay
        output, errors = io.StringIO(), io.StringIO()
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                mock.patch.object(installer, "injected_status", side_effect=[False, True]), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            result = installer.run_hook()
        self.assertEqual(result, {"suppressOutput": True})   # v172 安装成功不再注入会话文字；精确锁形防夹带键
        self.assertEqual(output.getvalue(), "")
        self.assertIn("human-readable install log", errors.getvalue())

    def test_hook_monitor_flags_are_scoped_and_restored_on_success_or_failure(self):
        for previous in ({}, {"ZUSAGE_NO_MONITOR": "custom", "ZUSAGE_MONITOR_QUIET": "0"}):
            for fail in (False, True):
                with self.subTest(previous=previous, fail=fail):
                    patch_install = self.patch_install_stub()

                    def install_overlay(before_publish=None):
                        self.assertEqual(os.environ["ZUSAGE_NO_MONITOR"], "1")
                        self.assertEqual(os.environ["ZUSAGE_MONITOR_QUIET"], "1")
                        if fail:
                            raise RuntimeError("install failed")
                        import runtime_lock
                        installation = {"asar": str(patch_install.ASAR), "entryHash": "a" * 64}
                        before_publish(installation)
                        with runtime_lock.publish_install(self.runtime, installation):
                            pass
                        return True

                    patch_install.install.side_effect = install_overlay
                    # 清空环境时仍须给 hook 保留可解析的家目录（Windows 的 Path.home()
                    # 依赖 USERPROFILE，缺失会 RuntimeError）与系统关键变量。
                    environment = dict(previous,
                                       HOME=str(self.root), USERPROFILE=str(self.root),
                                       ZUSAGE_PLUGIN_RUNTIME=str(self.runtime),
                                       **{name: os.environ[name] for name in
                                          ("SystemRoot", "TEMP", "TMP")
                                          if os.name == "nt" and name in os.environ})
                    with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                            mock.patch.object(installer, "injected_status", side_effect=[False, True]), \
                            mock.patch.dict(os.environ, environment, clear=True), \
                            contextlib.redirect_stderr(io.StringIO()):
                        result = installer.run_hook()
                        for name in ("ZUSAGE_NO_MONITOR", "ZUSAGE_MONITOR_QUIET"):
                            self.assertEqual(os.environ.get(name), previous.get(name))
                    if fail:
                        self.assertIn("自检失败", result["systemMessage"])
                    else:
                        self.assertNotIn("systemMessage", result)   # v172 成功安装无会话文字

    def lock_stub(self, acquired):
        @contextlib.contextmanager
        def lock():
            yield acquired
        return lock

    def revive_fixture(self, patch_install, injected=True, bridge_status="present"):
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                mock.patch.object(installer, "injected_status", return_value=injected), \
                mock.patch.object(installer, "ensure_renderer_bridge",
                                  return_value={"status": bridge_status}), \
                mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_QUIET": ""}), \
                contextlib.redirect_stderr(io.StringIO()) as errors:
            result = installer.run_hook()
        return result, errors.getvalue()

    def test_hook_revives_orphan_pending_when_no_monitor_watches(self):
        # issue #228 自愈：合法 pending + 实例锁空闲 = 孤儿（publish 后旧监控让位退出、
        # 新监控被去重跳过未拉起），SessionStart 必须补拉静默监控接管收尾。
        patch_install = self.patch_install_stub()
        patch_install.pending_operation.return_value = "install"
        patch_install.monitor_instance_lock.side_effect = self.lock_stub(True)
        patch_install.target_writable.return_value = True
        captured = {}
        def launch(epoch):
            captured["quiet"] = os.environ.get("ZUSAGE_MONITOR_QUIET")
        patch_install.launch_monitor.side_effect = launch
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                mock.patch.object(installer, "injected_status", return_value=True), \
                mock.patch.object(installer, "ensure_renderer_bridge", return_value={"status": "present"}), \
                mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_QUIET": ""}), \
                contextlib.redirect_stderr(io.StringIO()):
            result = installer.run_hook()
            self.assertEqual(os.environ.get("ZUSAGE_MONITOR_QUIET"), "")   # 开关用完即还原
        self.assertEqual(patch_install.launch_monitor.call_count, 1)
        self.assertEqual(captured["quiet"], "1")   # SessionStart 静默接管，不弹监控黑窗
        self.assertEqual(result, {"suppressOutput": True})

    def test_hook_revive_skips_when_a_monitor_already_watches(self):
        # 已有监控在值守（实例锁被持有）：不叠加进程。
        patch_install = self.patch_install_stub()
        patch_install.pending_operation.return_value = "install"
        patch_install.monitor_instance_lock.side_effect = self.lock_stub(False)
        result, _ = self.revive_fixture(patch_install)
        patch_install.launch_monitor.assert_not_called()
        self.assertEqual(result, {"suppressOutput": True})

    def test_hook_skips_revive_on_the_fresh_publish_path(self):
        # 本轮刚 publish（status=pending）的链路已自带 launch：自愈不在 publish 当轮
        # 重复拉起——新监控（WMI 通道秒级）尚未持锁时会被锁空闲探测误判成孤儿。
        patch_install = self.patch_install_stub()
        patch_install.pending_operation.return_value = "install"
        patch_install.monitor_instance_lock.side_effect = self.lock_stub(True)
        patch_install.target_writable.return_value = True
        result, _ = self.revive_fixture(patch_install, bridge_status="pending")
        patch_install.launch_monitor.assert_not_called()
        self.assertTrue(result["suppressOutput"])
        # 旧版桥 pending → 归档补装让位：推送开关未开启（缺省）
        # 时不发会话文字（issue #455），重启需求由 ⚙ 红点标记承载。开启后的对照见
        # tests/test_mobile_relay_install.py 的 hook 链用例与 tests/test_bridge_pending.py
        self.assertNotIn("systemMessage", result)

    def test_hook_revive_skips_without_legal_pending_operation(self):
        for op in (None, "cancelled"):
            with self.subTest(operation=op):
                patch_install = self.patch_install_stub()
                patch_install.pending_operation.return_value = op
                patch_install.monitor_instance_lock.side_effect = self.lock_stub(True)
                patch_install.target_writable.return_value = True
                self.revive_fixture(patch_install)
                patch_install.launch_monitor.assert_not_called()

    def test_hook_revive_skips_on_unwritable_target(self):
        # issue #130：受保护目录上 hook 无提权收不了尾，补拉只会得到立即退出的监控
        # ——该场景由提权重跑链负责，不自愈。
        patch_install = self.patch_install_stub()
        patch_install.pending_operation.return_value = "install"
        patch_install.monitor_instance_lock.side_effect = self.lock_stub(True)
        patch_install.target_writable.return_value = False
        self.revive_fixture(patch_install)
        patch_install.launch_monitor.assert_not_called()

    def test_hook_revive_failure_never_breaks_hook_output(self):
        patch_install = self.patch_install_stub()
        patch_install.pending_operation.side_effect = RuntimeError("probe boom")
        result, errors = self.revive_fixture(patch_install)
        self.assertEqual(result, {"suppressOutput": True})
        self.assertIn("probe boom", errors)

    def test_hook_optout_and_record_failure_are_preserved(self):
        self.write_file(self.runtime / ".plugin-overlay-optout", b"1")
        patch_install = self.patch_install_stub()
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, patch_install)), \
                mock.patch.object(installer, "injected_status", return_value=False):
            self.assertEqual(installer.run_hook(), {"suppressOutput": True})
            with mock.patch.object(installer.os, "replace", side_effect=OSError("record denied")):
                result = installer.run_hook()
        patch_install.install.assert_not_called()
        self.assertEqual(result, {"suppressOutput": True})

    def test_uninstalled_hook_installs_despite_legacy_nudge(self):
        # v172：自动安装恒开——旧 .plugin-overlay-nudge 与遗留 env 都不再有任何语义；
        # 未注入时 hook 每次都尝试安装，通用失败维持重试提示。
        self.write_file(self.runtime / ".plugin-overlay-nudge", b"1")
        pi = self.patch_install_stub()
        pi.install.return_value = False
        pi.pending_tmp.side_effect = Exception("no valid pending package")
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, pi)), \
                mock.patch.object(installer, "injected_status", return_value=False):
            for _ in range(3):
                result = installer.run_hook()
                self.assertIn("自动安装未完成", result["systemMessage"])
                self.assertIn("install-overlay", result["hookSpecificOutput"]["additionalContext"])
                self.assertNotIn("请完全退出 ZCode", result["systemMessage"])
        self.assertEqual(pi.install.call_count, 3)

    def test_failed_automatic_install_repeats_actionable_context(self):
        pi = self.patch_install_stub()
        pi.install.return_value = False
        # 通用失败（无有效待收尾包，issue #120 的判据不成立）：维持重试提示。
        pi.pending_tmp.side_effect = Exception("no valid pending package")
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, pi)), \
                mock.patch.object(installer, "injected_status", return_value=False):
            for _ in range(2):
                result = installer.run_hook()
                self.assertIn("自动安装未完成", result["systemMessage"])
                self.assertNotIn("只出现一次", result["systemMessage"])
                self.assertIn("install-overlay", result["hookSpecificOutput"]["additionalContext"])

    def test_optout_suppresses_hook_output_even_with_existing_injection(self):
        self.write_file(self.runtime / ".plugin-overlay-optout", b"1")
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.patch_install_stub())), \
                mock.patch.object(installer, "injected_status", return_value=True):
            self.assertEqual(installer.run_hook(), {"suppressOutput": True})

    def test_invalid_hash_record_fails_before_any_write_or_false_preservation(self):
        self.sync()
        record_path = self.runtime / "plugin-runtime.json"
        for invalid in ("broken", 1, None, "g" * 64):
            with self.subTest(invalid=invalid):
                record = self.record()
                record["hashes"]["overlay.js"] = invalid
                record_path.write_text(json.dumps(record), encoding="utf-8")
                self.write_file(self.plugin / "overlay.js", b"upgrade", self.timestamp + 1000)
                before = {p.name: p.read_bytes() for p in self.runtime.iterdir() if p.is_file()}
                with mock.patch.object(installer, "_atomic_write") as write:
                    with self.assertRaisesRegex(ValueError, "hash 损坏"):
                        self.sync()
                write.assert_not_called()
                self.assertEqual(before, {p.name: p.read_bytes() for p in self.runtime.iterdir() if p.is_file()})

    def test_same_mtime_changes_stamp_even_when_clock_equals_old_stamp(self):
        self.sync()
        for name in ("overlay.js", "zusage.py"):
            destination = self.runtime / name
            before = destination.stat().st_mtime_ns
            self.write_file(self.plugin / name, b"updated:" + name.encode(), self.timestamp)
            with mock.patch.object(installer.time, "time_ns", return_value=before):
                result, _ = self.sync()
            self.assertIn(name, result["changed"])
            self.assertGreater(destination.stat().st_mtime_ns, before)
            self.assertNotEqual(destination.stat().st_mtime_ns // 1000000, before // 1000000)

    def test_hot_reload_disabled_records_overlay_and_zusage_but_not_tools(self):
        self.sync()
        (self.runtime / notice.MARKER).unlink()
        (self.runtime / "config.json").write_text('{"hot_reload": false}', encoding="utf-8")
        for name in ("overlay.js", "zusage.py", "patch_install.py", "install_monitor.py", "runtime_lock.py"):
            self.write_file(self.plugin / name, b"updated:" + name.encode())
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.patch_install_stub())), \
                mock.patch.object(installer, "injected_status", return_value=True):
            output = installer.run_hook()
            unchanged = installer.run_hook()
        marker = json.loads((self.runtime / notice.MARKER).read_text())
        self.assertEqual(set(marker["hashes"]), {"overlay.js", "zusage.py"})
        for name, digest in marker["hashes"].items():
            self.assertEqual(digest, self.digest(self.runtime / name))
        # v172：hot_reload 关闭的变更同样只记 marker（红点承载），无会话文字
        self.assertNotIn("systemMessage", output)
        self.assertEqual(unchanged, {"suppressOutput": True})
        self.assertTrue(self.record()["restartRecorded"])

    def test_fastfetch_manager_update_records_restart_only_when_hot_reload_disabled(self):
        import runtime_lock
        for setting in (None, True, False):
            with self.subTest(hot_reload=setting):
                self.sync()
                marker_path = self.runtime / notice.MARKER
                if marker_path.exists():
                    marker_path.unlink()
                config = {} if setting is None else {"hot_reload": setting}
                (self.runtime / "config.json").write_text(json.dumps(config), encoding="utf-8")
                name = "fastfetch-manager.cjs"
                self.write_file(self.plugin / name, ("updated:" + str(setting)).encode())
                result, _ = self.sync()
                self.assertEqual(result["changed"], [name])
                if setting is not False:
                    self.assertFalse(marker_path.exists())
                    continue
                marker = json.loads(marker_path.read_text(encoding="utf-8"))
                digest = self.digest(self.runtime / name)
                self.assertEqual(marker["hashes"], {name: digest})
                self.assertTrue(runtime_lock.ack_restart(self.runtime, {
                    "_loadedAt": marker["createdAt"] * 1000 + 1, name: digest,
                })["cleared"])

    def test_mobile_relay_update_records_restart_only_when_hot_reload_disabled(self):
        import runtime_lock
        for setting in (None, True, False):
            with self.subTest(hot_reload=setting):
                self.sync()
                marker_path = self.runtime / notice.MARKER
                if marker_path.exists():
                    marker_path.unlink()
                config = {} if setting is None else {"hot_reload": setting}
                (self.runtime / "config.json").write_text(json.dumps(config), encoding="utf-8")
                name = "mobile-relay.cjs"
                self.write_file(self.plugin / name, ("updated:" + str(setting)).encode())
                result, _ = self.sync()
                self.assertEqual(result["changed"], [name])
                if setting is not False:
                    self.assertFalse(marker_path.exists())
                    continue
                marker = json.loads(marker_path.read_text(encoding="utf-8"))
                digest = self.digest(self.runtime / name)
                self.assertEqual(marker["hashes"], {name: digest})
                self.assertEqual(self.record()["hashes"][name], digest)
                self.assertIn("用户可见·重启提醒", notice_context(self.runtime))
                self.assertFalse(runtime_lock.ack_restart(self.runtime, {
                    "_loadedAt": marker["createdAt"] * 1000 - 1, name: digest,
                })["cleared"])
                self.assertTrue(marker_path.exists())
                self.assertTrue(runtime_lock.ack_restart(self.runtime, {
                    "_loadedAt": marker["createdAt"] * 1000 + 1, name: digest,
                })["cleared"])

    def test_mobile_relay_preserved_update_does_not_create_restart_marker(self):
        self.sync()
        (self.runtime / notice.MARKER).unlink()
        (self.runtime / "config.json").write_text('{"hot_reload": false}', encoding="utf-8")
        name = "mobile-relay.cjs"
        self.write_file(self.runtime / name, b"local hotfix")
        self.write_file(self.plugin / name, b"package update")
        result, _ = self.sync()
        self.assertIn(name, result["preserved"])
        self.assertNotIn(name, result["changed"])
        self.assertEqual((self.runtime / name).read_bytes(), b"local hotfix")
        self.assertFalse((self.runtime / notice.MARKER).exists())

    def test_tool_only_update_with_hot_reload_disabled_does_not_create_marker(self):
        self.sync()
        (self.runtime / notice.MARKER).unlink()
        (self.runtime / "config.json").write_text('{"hot_reload": false}', encoding="utf-8")
        for name in ("patch_install.py", "install_monitor.py", "runtime_lock.py"):
            self.write_file(self.plugin / name, b"tool update")
        result, _ = self.sync()
        self.assertEqual(set(result["changed"]), {"patch_install.py", "install_monitor.py", "runtime_lock.py"})
        self.assertFalse((self.runtime / notice.MARKER).exists())

    def test_marker_failure_blocks_all_runtime_replacements(self):
        self.sync()
        self.write_file(self.plugin / "inject-main.cjs", b"new loader")
        before = {p.name: p.read_bytes() for p in self.runtime.iterdir() if p.is_file()}
        with mock.patch.object(notice, "_record_restart", side_effect=OSError("marker denied")):
            with self.assertRaisesRegex(OSError, "marker denied"):
                self.sync()
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.runtime.iterdir()
                                  if p.is_file() and p.name != "plugin-runtime-pending.json"})
        self.assertTrue((self.runtime / "plugin-runtime-pending.json").is_file())

    def test_loader_ack_during_sync_is_not_overwritten_by_hook_postwrite(self):
        import runtime_lock
        self.sync()
        (self.runtime / notice.MARKER).unlink()
        self.write_file(self.plugin / "inject-main.cjs", b"new loader")
        real_write = installer._atomic_write

        def acknowledge_after_write(destination, data, source=None):
            real_write(destination, data, source)
            if destination.name == "inject-main.cjs":
                runtime_lock.ack_restart(self.runtime, {"inject-main.cjs": self.digest(destination)})

        with mock.patch.object(installer, "_atomic_write", side_effect=acknowledge_after_write), \
                mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.patch_install_stub())), \
                mock.patch.object(installer, "injected_status", return_value=True):
            self.assertEqual(installer.run_hook(), {"suppressOutput": True})
        self.assertFalse((self.runtime / notice.MARKER).exists())

    def test_partial_file_failure_same_package_retry_commits_without_false_hotfix(self):
        self.sync()
        self.set_version("1.1.0")
        self.write_file(self.plugin / "overlay.js", b"updated overlay")
        self.write_file(self.plugin / "zusage.py", b"updated python")
        real_write = installer._atomic_write

        def fail_second(destination, data, source=None):
            if destination.name == "zusage.py":
                raise OSError("python denied")
            real_write(destination, data, source)

        with mock.patch.object(installer, "_atomic_write", side_effect=fail_second):
            with self.assertRaisesRegex(OSError, "python denied"):
                self.sync()
        self.assertEqual(self.record()["version"], "1.0.0")
        result, _ = self.sync()
        self.assertEqual(result["preserved"], [])
        self.assertEqual(result["changed"], ["zusage.py"])
        self.assertEqual(self.record()["version"], "1.1.0")
        for name in ("overlay.js", "zusage.py"):
            self.assertEqual(self.record()["hashes"][name], self.digest(self.runtime / name))

    def test_record_failure_same_package_retry_commits_deployed_hashes(self):
        self.sync()
        self.set_version("1.1.0")
        self.write_file(self.plugin / "overlay.js", b"updated overlay")
        real_write = installer._atomic_write

        def fail_record(destination, data, source=None):
            if destination.name == "plugin-runtime.json":
                raise OSError("record denied")
            real_write(destination, data, source)

        with mock.patch.object(installer, "_atomic_write", side_effect=fail_record):
            with self.assertRaisesRegex(OSError, "record denied"):
                self.sync()
        result, _ = self.sync()
        self.assertEqual(result["changed"], [])
        self.assertEqual(result["preserved"], [])
        self.assertEqual(self.record()["version"], "1.1.0")
        self.assertEqual(result["hashes"]["overlay.js"], self.digest(self.runtime / "overlay.js"))

    def test_edit_after_planning_is_preserved_and_partial_transaction_recovers(self):
        self.sync()
        self.set_version("1.1.0")
        self.write_file(self.plugin / "inject-main.cjs", b"new loader")
        self.write_file(self.plugin / "overlay.js", b"new overlay")
        real_write = installer._atomic_write
        def edit_next(destination, data, source=None):
            real_write(destination, data, source)
            if destination.name == "inject-main.cjs":
                (self.runtime / "overlay.js").write_bytes(b"user edited after planning")
        with mock.patch.object(installer, "_atomic_write", side_effect=edit_next):
            with self.assertRaisesRegex(ValueError, "规划后发生变化"):
                self.sync()
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), b"user edited after planning")
        self.assertTrue((self.runtime / "plugin-runtime-pending.json").exists())
        result, _ = self.sync()
        self.assertEqual(result["preserved"], ["overlay.js"])
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), b"user edited after planning")
        self.assertFalse((self.runtime / "plugin-runtime-pending.json").exists())

    def test_record_failure_cross_version_retry_recovers_synchronizer_hashes(self):
        self.sync()
        self.set_version("1.1.0")
        self.write_file(self.plugin / "overlay.js", b"release 1.1 overlay")
        real_write = installer._atomic_write

        def fail_record(destination, data, source=None):
            if destination.name == "plugin-runtime.json":
                raise OSError("record denied")
            real_write(destination, data, source)

        with mock.patch.object(installer, "_atomic_write", side_effect=fail_record):
            with self.assertRaisesRegex(OSError, "record denied"):
                self.sync()
        self.set_version("1.2.0")
        self.write_file(self.plugin / "overlay.js", b"release 1.2 overlay")
        result, _ = self.sync()
        self.assertEqual(result["preserved"], [])
        self.assertEqual((self.runtime / "overlay.js").read_bytes(), b"release 1.2 overlay")
        self.assertEqual(self.record()["hashes"]["overlay.js"], self.digest(self.runtime / "overlay.js"))

    def test_partial_cross_version_retry_keeps_real_hotfix_across_later_upgrades(self):
        self.sync()
        baseline = self.record()["hashes"]["overlay.js"]
        self.set_version("1.1.0")
        self.write_file(self.plugin / "overlay.js", b"release 1.1 overlay")
        self.write_file(self.plugin / "zusage.py", b"release 1.1 python")
        real_write = installer._atomic_write

        def fail_second(destination, data, source=None):
            if destination.name == "zusage.py":
                raise OSError("python denied")
            real_write(destination, data, source)

        with mock.patch.object(installer, "_atomic_write", side_effect=fail_second):
            with self.assertRaisesRegex(OSError, "python denied"):
                self.sync()
        self.write_file(self.runtime / "overlay.js", b"real user hotfix", self.timestamp - 100)
        for version in ("1.2.0", "1.3.0"):
            self.set_version(version)
            self.write_file(self.plugin / "overlay.js", version.encode())
            result, _ = self.sync()
            self.assertEqual(result["preserved"], ["overlay.js"])
            self.assertEqual(result["hashes"]["overlay.js"], baseline)
            self.assertEqual((self.runtime / "overlay.js").read_bytes(), b"real user hotfix")

    def test_partial_cross_version_retry_recovers_written_file_and_updates_unwritten_file(self):
        self.sync()
        self.set_version("1.1.0")
        for name in ("overlay.js", "zusage.py"):
            self.write_file(self.plugin / name, b"release 1.1:" + name.encode())
        real_write = installer._atomic_write

        def fail_second(destination, data, source=None):
            if destination.name == "zusage.py":
                raise OSError("python denied")
            real_write(destination, data, source)

        with mock.patch.object(installer, "_atomic_write", side_effect=fail_second):
            with self.assertRaisesRegex(OSError, "python denied"):
                self.sync()
        self.set_version("1.2.0")
        for name in ("overlay.js", "zusage.py"):
            self.write_file(self.plugin / name, b"release 1.2:" + name.encode())
        result, _ = self.sync()
        self.assertEqual(result["preserved"], [])
        for name in ("overlay.js", "zusage.py"):
            self.assertEqual((self.runtime / name).read_bytes(), b"release 1.2:" + name.encode())

    def test_failed_sync_marker_never_claims_success_in_prompt_context(self):
        real_write = installer._atomic_write

        def fail_first(destination, data, source=None):
            if destination.name == "inject-main.cjs":
                raise OSError("loader denied")
            real_write(destination, data, source)

        with mock.patch.object(installer, "_atomic_write", side_effect=fail_first):
            with self.assertRaisesRegex(OSError, "loader denied"):
                self.sync()
        self.assertTrue((self.runtime / notice.MARKER).is_file())
        self.assertFalse((self.runtime / "inject-main.cjs").exists())
        context = notice_context(self.runtime)
        self.assertNotIn("已成功", context)
        self.assertNotIn("已自动安装", context)
        self.assertIn("同步尚未完成", context)
        json.loads(json.dumps({"hookSpecificOutput": {"additionalContext": context}}, ensure_ascii=False))

    def test_explicit_install_with_existing_injection_retains_target_hash_marker(self):
        self.sync()
        (self.runtime / notice.MARKER).unlink()
        self.write_file(self.plugin / "plugin-updater.cjs", b"updated updater")
        pi = self.patch_install_stub()
        pi.install.return_value = True
        output = io.StringIO()
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, pi)), \
                mock.patch.object(installer, "injected_status", return_value=True), \
                mock.patch.object(sys, "argv", ["overlay_install.py", "install"]), \
                contextlib.redirect_stdout(output):
            with self.assertRaises(SystemExit) as exited:
                installer.main()
        self.assertEqual(exited.exception.code, 0)
        self.assertIn(notice.MESSAGE, output.getvalue())
        marker = json.loads((self.runtime / notice.MARKER).read_text())
        self.assertEqual(marker["hashes"], {"plugin-updater.cjs": self.digest(self.runtime / "plugin-updater.cjs")})

    def test_incomplete_sync_retry_unifies_hook_and_cli_messages(self):
        self.sync()
        (self.runtime / notice.MARKER).unlink()
        self.write_file(self.plugin / "inject-main.cjs", b"new loader")
        real_write = installer._atomic_write

        def fail_loader(destination, data, source=None):
            if destination.name == "inject-main.cjs":
                raise OSError("loader denied")
            real_write(destination, data, source)

        with mock.patch.object(installer, "_atomic_write", side_effect=fail_loader):
            with self.assertRaisesRegex(OSError, "loader denied"):
                self.sync()
        self.write_file(self.runtime / "inject-main.cjs", b"manual hotfix")
        pi = self.patch_install_stub()
        pi.install.return_value = True  # 已有注入：底层不调用发布回调。
        output = io.StringIO()
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, pi)), \
                mock.patch.object(installer, "injected_status", return_value=True), \
                contextlib.redirect_stderr(io.StringIO()):
            result = installer.run_hook()
            self.assertEqual(self.record()["preserved"], ["inject-main.cjs"])
            self.assertEqual(result, {"suppressOutput": True})   # v172 已注入 hook 不再注入文字
            with mock.patch.object(sys, "argv", ["overlay_install.py", "install"]), \
                    contextlib.redirect_stdout(output):
                with self.assertRaises(SystemExit) as exited:
                    installer.main()
        self.assertEqual(exited.exception.code, 0)
        cli_notice = notice_context(self.runtime, injected=True)
        self.assertIn("install-overlay", cli_notice)
        self.assertNotIn("请完全退出 ZCode", cli_notice)
        # CLI stdout 打印的是 message 本体（模型可见 context 由 reminder()["context"] 承载）
        self.assertTrue(output.getvalue().strip().endswith(notice.reminder(self.runtime, injected=True)["message"]))
        self.assertNotIn("已安装或更新", output.getvalue())

    def test_optout_errors_are_stderr_only_without_probe_or_config_write(self):
        self.write_file(self.runtime / ".plugin-overlay-optout", b"1")
        for error in (OSError("read-only runtime"), TimeoutError("lock busy"), ValueError("bad record")):
            with self.subTest(error=error), \
                    mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.patch_install_stub())), \
                    mock.patch.object(installer, "sync_runtime", side_effect=error), \
                    mock.patch.object(installer, "injected_status", side_effect=AssertionError("probe")), \
                    mock.patch.object(installer, "save_runtime_config", side_effect=AssertionError("config write")), \
                    contextlib.redirect_stderr(io.StringIO()) as errors:
                self.assertEqual(installer.run_hook(), {"suppressOutput": True})
                self.assertIn(str(error), errors.getvalue())
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.patch_install_stub())), \
                mock.patch.object(installer, "injected_status", side_effect=AssertionError("probe")), \
                mock.patch.object(installer, "save_runtime_config", side_effect=AssertionError("config write")):
            self.assertEqual(installer.run_hook(), {"suppressOutput": True})

    def test_actual_process_transaction_blocks_old_hook_until_new_baseline_commits(self):
        self.sync()
        newer, older = self.root / "newer", self.root / "older"
        self.make_plugin(newer, "3.0.0", "newest")
        self.make_plugin(older, "2.0.0", "outdated")
        entered, attempted, baseline_read, release = [self.root / name for name in
                                                     ("entered", "attempted", "baseline-read", "release")]
        script = r'''
import contextlib, importlib.util, json, sys, time
from pathlib import Path
spec = importlib.util.spec_from_file_location("process_installer", sys.argv[1])
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
@contextlib.contextmanager
def fixture_verifier(runtime, target_asar=None):
    yield lambda: None
m._sync_verifier = fixture_verifier
m.PLUGIN_ROOT = Path(sys.argv[2]); runtime = Path(sys.argv[3]); mode = sys.argv[4]
entered, attempted, baseline_read, release = map(Path, sys.argv[5:9])
read = Path.read_text
if mode == "new":
    def gated_read(path, *args, **kwargs):
        if path == runtime / "plugin-runtime.json":
            entered.write_text("1")
            deadline = time.monotonic() + 8
            while not release.exists():
                if time.monotonic() > deadline: raise TimeoutError("test release")
                time.sleep(.01)
        return read(path, *args, **kwargs)
    Path.read_text = gated_read
else:
    lock = m.file_lock
    @contextlib.contextmanager
    def attempted_lock(path, timeout=10.0):
        attempted.write_text("1")
        with lock(path, timeout): yield
    m.file_lock = attempted_lock
    def observed_read(path, *args, **kwargs):
        if path == runtime / "plugin-runtime.json": baseline_read.write_text("1")
        return read(path, *args, **kwargs)
    Path.read_text = observed_read
print(json.dumps(m.sync_runtime(runtime)), flush=True)
'''
        common = [sys.executable, "-c", script, str(INSTALLER_PATH)]
        markers = list(map(str, (entered, attempted, baseline_read, release)))
        environment = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        new = subprocess.Popen(common + [str(newer), str(self.runtime), "new"] + markers,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", env=environment)
        old = None
        try:
            deadline = time.monotonic() + 5
            while not entered.exists() and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertTrue(entered.exists(), "new process did not reach baseline read")
            old = subprocess.Popen(common + [str(older), str(self.runtime), "old"] + markers,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", env=environment)
            while not attempted.exists() and time.monotonic() < deadline:
                time.sleep(.01)
            self.assertTrue(attempted.exists())
            time.sleep(.15)
            self.assertFalse(baseline_read.exists(), "old hook read a stale baseline outside transaction lock")
            self.assertIsNone(old.poll())
            release.write_text("1")
            new_out, new_err = new.communicate(timeout=10)
            old_out, old_err = old.communicate(timeout=10)
            self.assertEqual(new.returncode, 0, new_err)
            self.assertEqual(old.returncode, 0, old_err)
            self.assertEqual(json.loads(new_out)["changed"], installer.RUNTIME_FILES)
            self.assertEqual(json.loads(old_out)["changed"], [])
            self.assertEqual(self.record()["version"], "3.0.0")
            for name in installer.RUNTIME_FILES:
                self.assertEqual((self.runtime / name).read_bytes(), (newer / name).read_bytes())
            self.assertTrue((self.runtime / "plugin-runtime.lock").is_file())
        finally:
            release.write_text("1")
            for process in (new, old):
                if process is not None:
                    if process.poll() is None:
                        process.kill()
                    process.communicate(timeout=5)

    @unittest.skipUnless(shutil.which("node"), "Node is needed for actual loader integration")
    def test_same_source_mtime_sync_reloads_actual_loader_overlay_and_python(self):
        self.write_file(self.plugin / "overlay.js", b"globalThis.overlayRevision = 1;")
        self.write_file(self.plugin / "zusage.py", b"# revision 1\n")
        # 常驻查询泵域给真字节：loader 从同步后的运行目录装配它（其余域文件仍是夹具占位，装配失败即停用，不影响本用例）
        self.write_file(self.plugin / "domain-stats-pump.cjs", (INSTALLER_PATH.parents[2] / "domain-stats-pump.cjs").read_bytes())
        self.sync()
        script = r'''
const fs = require("fs"), path = require("path"), vm = require("vm"), assert = require("assert/strict");
const runtime = process.argv[1], source = fs.readFileSync(process.argv[2], "utf8"), root = path.dirname(process.argv[2]);
const intervals = [], windows = [], injected = []; let killed = 0, spawned = 0;
/* 常驻 Python 替身：经泵域的 startResident() 由 spawn 桩交出；热更拍发现 zusage.py 变了就 kill 它 */
const resident = { on() {}, stdout: { on() {} }, stderr: { on() {} }, stdin: { on() {}, writable: true }, kill: () => killed++ };
const sandbox = { __dirname: runtime, console: { error() {} }, module: { exports: {} },
  process: { uptime: () => 1, platform: process.platform, resourcesPath: runtime, execPath: process.execPath },
  setInterval: (fn, ms) => intervals.push({ fn, ms }), setTimeout: () => 1, clearTimeout() {}, clearInterval() {},
  /* issue #926 T2：字节码缓存预热走可替换接缝（泵域按 globalThis.__zusagePycWarm 取）。这里换成空实现——
     运行目录是真文件系统，不替换会多起一个编译进程，撞下面的 spawned 计数；常驻预热本身的断言不动。 */
  __zusagePycWarm() {},
  require(id) {
    if (id === "fs") return Object.assign({}, fs, { watch: () => ({ on() {} }) });
    if (["path", "url", "crypto"].includes(id)) return require(id);
    if (id === "child_process") return { execFile: (a,b,c,cb) => cb(null), spawn() { spawned++; return resident; } };
    if (id === "electron") return { app: { getPath: () => runtime, on() {} }, webContents: { getAllWebContents: () => windows }, ipcMain: { on() {} } };
    if (id === "./plugin-updater.cjs") return { createUpdater: () => ({ status: () => ({}), tick: async () => {}, request: async () => {} }) };
    if (id === "./main-supervisor.cjs") return require(path.join(root, id));   // 主进程代际监督核（真实模块）：常驻查询泵经它装配
    if (id === "./account-core.cjs" || id === "./account-quota.cjs") return require(path.join(root, id));   // 账号管家引擎（真实加载）
    throw Error(id);
  } };
vm.createContext(sandbox); vm.runInContext(source, sandbox);
const hot = intervals.find(i => i.ms === 5000); assert.ok(hot);
windows.push({ getType: () => "window", isDestroyed: () => false,
  getURL: () => "file://" + runtime + "/index.html",   // 数据面门控要求宿主本地 file: 页（isLocalHostPage）
  executeJavaScript: async src => { injected.push(src); }, on() {}, isLoading: () => false });
hot.fn();   // 先挂窗口再跑第一拍：规则 28下没有可见窗口的热更拍整体暂停，
            // 不会记 zusage.py 的 mtime 基线；常驻 Python 只在有窗口时才会启动，无窗口先跑一拍不是真实状态
vm.runInContext("startResident()", sandbox);   // 预热常驻 Python（替身）：实现在常驻查询泵域，内核留的是同名转发
assert.equal(spawned, 1, "resident python was not warmed up through the pump domain");
process.stdout.write("ready\n");
process.stdin.once("data", async () => {
  try {
    hot.fn(); await new Promise(resolve => setImmediate(resolve));
    assert.ok(injected.some(src => src.includes("globalThis.overlayRevision = 2;") && src.includes("__zusageDispose")), "actual loader did not re-inject changed overlay after cleanup");
    assert.equal(killed, 1, "actual loader did not restart changed resident Python");
    assert.equal(spawned, 1, "resident python was respawned outside the hot tick");
    console.log(JSON.stringify({ overlayReloaded: true, pythonRestarted: true }));
  } catch (e) { console.error(e); process.exitCode = 1; }
  process.stdin.pause();
});
'''
        loader = INSTALLER_PATH.parents[2] / "inject-main.cjs"
        process = subprocess.Popen(["node", "-e", script, str(self.runtime), str(loader)],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
        try:
            self.assertEqual(process.stdout.readline().strip(), "ready")
            before = {name: (self.runtime / name).stat().st_mtime_ns for name in ("overlay.js", "zusage.py")}
            self.write_file(self.plugin / "overlay.js", b"globalThis.overlayRevision = 2;")
            self.write_file(self.plugin / "zusage.py", b"# revision 2\n")
            self.assertEqual((self.plugin / "overlay.js").stat().st_mtime_ns, before["overlay.js"])
            result, _ = self.sync()
            self.assertEqual(result["changed"], ["overlay.js", "zusage.py"])
            output, errors = process.communicate("updated\n", timeout=10)
            self.assertEqual(process.returncode, 0, errors)
            self.assertEqual(json.loads(output), {"overlayReloaded": True, "pythonRestarted": True})
        finally:
            if process.poll() is None:
                process.kill()
            process.communicate(timeout=5)

    def test_installer_syntax_is_python38_compatible(self):
        ast.parse(INSTALLER_PATH.read_text(encoding="utf-8"), feature_version=(3, 8))


class SessionStartDiagnosticTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        self.home = self.root / "home"
        self.home.mkdir()
        spec = importlib.util.spec_from_file_location(
            "plugin_session_start_fixture", INSTALLER_PATH.parent / "hooks" / "session-start.py")
        self.hook = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.hook)
        self.hook.PLUGIN_ROOT = self.root / "plugin"
        self.result = {"suppressOutput": True, "systemMessage": "隔离自检结果"}
        self.overlay = mock.Mock(spec=["run_hook", "_atomic_write"])
        self.overlay.run_hook.return_value = self.result
        self.overlay._atomic_write = mock.Mock(wraps=installer._atomic_write)
        self.rate = mock.Mock(spec=["write_session_state"])

    def run_hook(self, raw):
        output, errors = io.StringIO(), io.StringIO()
        environment = {"HOME": str(self.home), "USERPROFILE": str(self.home),
                       "ZUSAGE_PLUGIN_RUNTIME": str(self.runtime),
                       "ZCODE_SESSION_ID": "test-session", "CLAUDE_SESSION_ID": "fallback-session"}
        with mock.patch.dict(os.environ, environment, clear=True), \
                mock.patch.dict(sys.modules, {"overlay_install": self.overlay, "token_rate": self.rate}), \
                mock.patch.object(sys, "path", list(sys.path)), \
                mock.patch.object(sys, "stdin", io.StringIO(raw)), \
                mock.patch.object(self.hook.time, "time", return_value=1600000000.5), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            self.hook.main()
        self.assertEqual(json.loads(output.getvalue()), self.result)
        self.assertEqual(output.getvalue(), json.dumps(self.result, ensure_ascii=False) + "\n")
        self.overlay.run_hook.assert_called_once_with()
        self.assertEqual(self.rate.mock_calls,
                         [mock.call.write_session_state("test-session", "session-start")])
        self.assertEqual(len(self.overlay._atomic_write.call_args_list), 1)
        destination, data = self.overlay._atomic_write.call_args[0]
        self.assertEqual(destination, self.runtime / "plugin-session-start.json")
        return json.loads(data), errors.getvalue()

    def test_normal_source_records_all_fields_without_changing_hook_result_or_rate_call(self):
        record, errors = self.run_hook(json.dumps({"source": "resume", "sessionId": "stdin-session"}))
        self.assertEqual(record, {"time": 1600000000.5, "pluginRoot": str(self.hook.PLUGIN_ROOT),
                                  "source": "resume", "sessionId": "test-session", "result": self.result})
        self.assertEqual(json.loads((self.runtime / "plugin-session-start.json").read_text(encoding="utf-8")),
                         record)
        self.assertEqual(errors, "")
        self.assertEqual(list(self.runtime.iterdir()), [self.runtime / "plugin-session-start.json"])
        self.assertEqual(list(self.home.iterdir()), [])

    def test_invalid_stdin_records_empty_source_and_keeps_stdout_json(self):
        record, errors = self.run_hook("{invalid json")
        self.assertEqual(record["source"], "")
        self.assertEqual(record["sessionId"], "test-session")
        self.assertEqual(json.loads((self.runtime / "plugin-session-start.json").read_text(encoding="utf-8")),
                         record)
        self.assertEqual(errors, "")

    def test_diagnostic_write_failure_only_uses_stderr_and_does_not_block(self):
        self.overlay._atomic_write.side_effect = OSError("diagnostic denied")
        record, errors = self.run_hook('{"source": "startup"}')
        self.assertEqual(record["source"], "startup")
        self.assertIn("会话启动诊断写入失败", errors)
        self.assertIn("diagnostic denied", errors)
        self.assertEqual(list(self.runtime.iterdir()), [])
        self.assertEqual(list(self.home.iterdir()), [])


class OrphanPendingReviveTests(unittest.TestCase):
    """issue #228 自愈检查的真实链路形态：真 sidecar + 真实例锁 + 桩拉起。
    判据与 usage_mcp.revive_finalize_monitor 同款（合法 pending + 锁空闲），
    这里锁的是 _revive_orphan_pending 对真实锁/sidecar 语义的契约。"""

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
        self.tmp = self.asar.with_name("app.asar.zusage.tmp")
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        spec = importlib.util.spec_from_file_location(
            "revive_patch_test", Path(__file__).resolve().parents[1] / "patch_install.py")
        self.patch = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.patch)
        self.patch.set_target(self.asar)
        self.patch.set_runtime(self.runtime)

    def write_pending(self, operation="install"):
        source = self.patch.source_fingerprint(self.asar)
        self.tmp.write_bytes(b"pending package")
        with mock.patch.object(self.patch, "self_check", return_value=True), \
                mock.patch.object(self.patch, "syntax_check", return_value=True):
            self.patch.write_tmp_metadata(source, operation)

    def revive(self):
        captured = {}
        def launch(epoch):
            captured["quiet"] = os.environ.get("ZUSAGE_MONITOR_QUIET")
        with mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_QUIET": ""}), \
                mock.patch.object(self.patch, "launch_monitor", side_effect=launch) as launch_mock:
            installer._revive_orphan_pending(self.patch)
            captured["after"] = os.environ.get("ZUSAGE_MONITOR_QUIET")   # patch.dict 还原前取样
        return launch_mock, captured

    def test_orphan_pending_with_free_lock_is_revived_quietly(self):
        self.write_pending()
        launch, captured = self.revive()
        self.assertEqual(launch.call_count, 1)
        self.assertEqual(captured["quiet"], "1")   # 静默接管，SessionStart 不弹监控黑窗
        self.assertEqual(captured["after"], "")   # 开关用完即还原

    def test_held_monitor_lock_is_not_revived(self):
        # 已有监控存活（实例锁被持有）：不叠加进程。
        self.write_pending()
        with self.patch.monitor_instance_lock() as acquired:
            self.assertTrue(acquired)
            launch, _ = self.revive()
        launch.assert_not_called()

    def test_cancelled_journal_is_not_revived(self):
        # 落定 cancelled（remove 撤销/中断遗留）不是待收尾包；发布中 journal 同样被
        # pending_operation 判为 cancelled 而跳过——由发布方自己的 launch 链负责。
        self.write_pending()
        meta = json.loads(self.tmp.with_name(self.tmp.name + ".json").read_text(encoding="utf-8"))
        meta["operation"] = "cancelled"
        self.tmp.with_name(self.tmp.name + ".json").write_text(json.dumps(meta), encoding="utf-8")
        launch, _ = self.revive()
        launch.assert_not_called()

    def test_revive_launch_failure_never_pollutes_stdout(self):
        # launch_monitor 的 spawn 失败回退 print 走 stdout：revive 必须把 launch 整体
        # 重定向到 stderr，hook 协议 stdout 零污染（issue #228 review 补强）。
        self.write_pending()
        stdout = io.StringIO()
        with mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_QUIET": ""}), \
                mock.patch.object(self.patch, "launch_monitor",
                                  side_effect=lambda epoch: print("monitor launch failed")), \
                contextlib.redirect_stdout(stdout):
            installer._revive_orphan_pending(self.patch)
        self.assertEqual(stdout.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
