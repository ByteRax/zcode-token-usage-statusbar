# -*- coding: utf-8 -*-
"""使用临时微型 asar 验证目标迁移、客户端升级覆盖及配置安全。"""
import contextlib
import ctypes
import importlib.util
import io
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock


from tests.helpers.py_test_support import (
    PLUGIN_ROOT,
    cached_plugin_runtime_bytes,
    load_module,
    make_asar,
)


class PluginUpgradeTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.runtime = self.root / "runtime"
        self.plugin = self.root / "plugin"
        self.asar = self.root / "custom-location" / "resources" / "app.asar"
        self.installer = load_module("overlay_upgrade_test", PLUGIN_ROOT / "overlay_install.py")
        self.real_candidates = self.installer.asar_candidates
        self.real_sync_verifier = self.installer._sync_verifier
        self.pi = load_module("patch_upgrade_test", PLUGIN_ROOT / "patch_install.py")
        self.pi._LANG = "zh"  # 不读取真实用户的语言配置。
        self.body = b"export const clientVersion = '1.0.0';\n"
        self.write_asar(self.asar)
        manifest = self.plugin / ".zcode-plugin" / "plugin.json"
        manifest.parent.mkdir(parents=True)
        manifest.write_text('{"name":"zcode-token-usage-statusbar","version":"1.0.0"}', encoding="utf-8")
        for name, data in cached_plugin_runtime_bytes(PLUGIN_ROOT, self.installer.RUNTIME_FILES).items():
            (self.plugin / name).write_bytes(data)
        self.updater = types.SimpleNamespace(start_auto_update=mock.Mock())
        self.notice = load_module("upgrade_restart_notice", PLUGIN_ROOT / "restart_notice.py")

        @contextlib.contextmanager
        def fixture_verifier(runtime, target_asar=None):
            yield lambda: None

        # Windows 上 SystemRoot 缺失会让 node 验收子进程启动即崩（ncrypto CSPRNG 断言），
        # 清空环境时必须保留系统关键变量；同时固定子进程 IO 编码为 UTF-8——被清空后
        # 子进程会回落到 GBK 控制台编码输出中文，父进程 UTF-8 解码在读线程崩溃（stdout 变 None）。
        windows_essentials = {name: os.environ[name] for name in
                              ("SystemRoot", "TEMP", "TMP") if os.name == "nt" and name in os.environ}
        windows_essentials.update({"PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"})
        for patcher in (
                mock.patch.object(self.installer, "PLUGIN_ROOT", self.plugin),
                mock.patch.object(self.installer, "load_patch_install", return_value=self.pi),
                mock.patch.object(self.installer, "asar_candidates", return_value=[]),
                mock.patch.object(self.installer, "_sync_verifier", fixture_verifier),
                mock.patch.object(self.pi, "syntax_check", return_value=True),
                mock.patch.object(self.pi, "launch_monitor"),
                mock.patch.object(self.pi, "client_running", return_value=False),
                mock.patch.dict(sys.modules, {"plugin_auto_update": self.updater,
                    "restart_notice": self.notice}),
                mock.patch.dict(os.environ, {"ZUSAGE_PLUGIN_RUNTIME": str(self.runtime),
                    "HOME": str(self.root / "home"), "USERPROFILE": str(self.root / "home"),
                    "PATH": os.environ.get("PATH", ""), **windows_essentials}, clear=True)):
            patcher.start()
            self.addCleanup(patcher.stop)

    def notice_context(self, runtime, **kwargs):
        """reminder() 的 context 文案；无提醒时空串。"""
        got = self.notice.reminder(runtime, **kwargs)
        return got["context"] if got else ""

    def write_asar(self, path, entry=None, name="zcode-desktop", version="1.0.0", unpacked=False):
        files = {
            "package.json": json.dumps({"name": name, "version": version}).encode("utf-8"),
            "out/main/index.js": self.body if entry is None else entry,
            "assets/unchanged.txt": b"official resource",
        }
        make_asar(path, files=files, unpacked=unpacked)

    def write_config(self, config):
        self.runtime.mkdir(parents=True, exist_ok=True)
        (self.runtime / "config.json").write_text(json.dumps(config), encoding="utf-8")

    def config(self):
        return json.loads((self.runtime / "config.json").read_text(encoding="utf-8"))

    def main(self, command):
        output, errors = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "argv", ["overlay_install.py", command]), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            with self.assertRaises(SystemExit) as exit_code:
                self.installer.main()
        return exit_code.exception.code, output.getvalue(), errors.getvalue()

    def hook(self):
        output, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
            result = self.installer.run_hook()
        self.assertEqual(output.getvalue(), "")
        return result, errors.getvalue()

    def test_platform_candidates_include_common_and_nonstandard_windows_programs(self):
        local = self.root / "LocalAppData"
        custom = local / "Programs" / "custom-channel" / "resources" / "app.asar"
        self.write_asar(custom)
        os.environ.update({"LOCALAPPDATA": str(local), "ProgramFiles": str(self.root / "ProgramFiles")})
        with mock.patch.object(self.installer.sys, "platform", "win32"):
            candidates = self.real_candidates()
            self.assertIn(local / "Programs/ZCode/resources/app.asar", candidates)
            self.assertIn(local / "ZCode/resources/app.asar", candidates)
            self.assertIn(self.root / "ProgramFiles/ZCode/resources/app.asar", candidates)
            self.assertIn(custom, candidates)
        with mock.patch.object(self.installer, "asar_candidates", return_value=[custom]):
            self.assertEqual(self.installer.resolve_paths()[1].ASAR, custom)
        with mock.patch.object(self.installer.sys, "platform", "darwin"), \
                mock.patch.object(self.installer.Path, "home", return_value=self.root):
            self.assertIn(self.root / "Applications/ZCode.app/Contents/Resources/app.asar",
                          self.real_candidates())
        with mock.patch.object(self.installer.sys, "platform", "linux"):
            self.assertIn(Path("/opt/ZCode/resources/app.asar"), self.real_candidates())
            self.assertIn(Path("/usr/lib/zcode/resources/app.asar"), self.real_candidates())

    def test_production_precedence_environment_config_candidates(self):
        configured = self.root / "configured" / "app.asar"
        discovered = self.root / "discovered" / "app.asar"
        self.write_asar(configured)
        self.write_asar(discovered)
        self.write_config({"asar_path": str(configured)})
        os.environ["ZCODE_ASAR"] = str(self.asar)
        with mock.patch.object(self.installer, "asar_candidates", return_value=[discovered]):
            self.assertEqual(self.installer.resolve_paths()[1].ASAR, self.asar)
            del os.environ["ZCODE_ASAR"]
            self.assertEqual(self.installer.resolve_paths()[1].ASAR, configured)
            configured.unlink()
            self.assertEqual(self.installer.resolve_paths()[1].ASAR, discovered)

    def test_test_override_has_explicit_priority_and_skips_package_validation(self):
        foreign = self.root / "foreign.asar"
        self.write_asar(foreign, name="another-electron-client")
        self.write_config({"asar_path": str(self.asar)})
        os.environ.update({"ZUSAGE_PLUGIN_ASAR": str(foreign), "ZCODE_ASAR": str(self.asar)})
        with mock.patch.object(self.installer, "is_zcode_asar", side_effect=AssertionError("validated test")):
            self.assertEqual(self.installer.resolve_paths()[1].ASAR, foreign)

    def test_foreign_asar_is_rejected_for_every_production_source(self):
        foreign = self.root / "ZCode" / "resources" / "app.asar"
        self.write_asar(foreign, name="another-electron-client")
        # 文件名甚至可执行文件名均不是身份依据。
        (foreign.parent.parent / "ZCode.exe").write_bytes(b"not ZCode")
        self.write_config({"asar_path": str(foreign)})
        os.environ["ZCODE_ASAR"] = str(foreign)
        before = foreign.read_bytes()
        with mock.patch.object(self.installer, "asar_candidates", return_value=[foreign]):
            self.assertIsNone(self.installer.resolve_paths()[1].ASAR)
            code, _, errors = self.main("install")
        self.assertEqual(code, 1)
        self.assertIn("未找到有效 ZCode", errors)
        self.assertEqual(foreign.read_bytes(), before)
        self.assertEqual(self.config(), {"asar_path": str(foreign)})
        self.pi.launch_monitor.assert_not_called()

    def test_invalid_environment_and_stale_config_fall_back_to_valid_candidate(self):
        foreign = self.root / "foreign.asar"
        self.write_asar(foreign, name="electron")
        os.environ["ZCODE_ASAR"] = str(foreign)
        self.write_config({"asar_path": str(self.root / "removed" / "app.asar"), "lang": "en"})
        with mock.patch.object(self.installer, "asar_candidates", return_value=[self.asar]):
            code, _, _ = self.main("install")
        self.assertEqual(code, 0)
        self.assertEqual(self.config()["asar_path"], str(self.asar))
        self.assertEqual(self.config()["lang"], "en")
        self.assertEqual(self.pi.entry_bytes_of(self.asar), self.body + self.pi.INJECT_LINE.encode())

    def test_no_target_never_reuses_cached_patch_module_target(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.assertEqual(self.installer.resolve_paths()[1].ASAR, self.asar)
        del os.environ["ZUSAGE_PLUGIN_ASAR"]
        self.assertIsNone(self.installer.resolve_paths()[1].ASAR)
        for name in ("BAK", "TMP", "ZCODE_EXE"):
            self.assertIsNone(getattr(self.pi, name))
        self.assertIsNone(self.installer.injected_status(self.pi))
        self.assertFalse((self.runtime / "config.json").exists())

    def test_unpacked_missing_or_invalid_package_is_not_a_production_target(self):
        for name, unpacked in (("zcode", True), (None, False), (["zcode"], False)):
            with self.subTest(name=name, unpacked=unpacked):
                self.write_asar(self.asar, name=name, unpacked=unpacked)
                self.assertFalse(self.installer.is_zcode_asar(self.pi, self.asar))
        self.asar.write_bytes(b"not an asar")
        self.assertFalse(self.installer.is_zcode_asar(self.pi, self.asar))

    def test_first_install_creates_only_python_and_actual_target_configuration(self):
        os.environ["ZCODE_ASAR"] = str(self.asar)
        self.assertEqual(self.main("install")[0], 0)
        # 新配置同时带来源标记：auto 供 reconcile 自愈判定
        self.assertEqual(self.config(), {"python_path": sys.executable, "python_path_source": "auto",
                                         "asar_path": str(self.asar)})
        self.assertTrue(self.installer.injected_status(self.pi))
        self.pi.launch_monitor.assert_called_once()
        self.pi.syntax_check.assert_called_once()
        checked = self.pi.syntax_check.call_args.args[0]
        self.assertEqual(checked.parent, self.pi.TMP.parent)
        self.assertTrue(checked.name.startswith(self.pi.TMP.name + ".") and checked.name.endswith(".stage"))
        self.assertFalse(self.pi.TMP.exists())
        # 后续卸载仅靠已记住的非标准位置，不依赖环境变量或缓存目标。
        del os.environ["ZCODE_ASAR"]
        self.pi.ASAR = self.root / "incorrect-cached.asar"
        self.assertEqual(self.main("remove")[0], 0)
        self.assertEqual(self.pi.entry_bytes_of(self.asar), self.body)

    def test_install_preserves_existing_python_and_unrelated_nested_settings(self):
        settings = {"asar_path": str(self.asar), "python_path": "custom-python", "lang": "en",
                    "remote": {"enabled": True, "host": "my-host"}, "plugin_auto_update": True,
                    "plugin_auto_install_overlay": False, "hot_reload": False}
        self.write_config(settings)
        with mock.patch.object(self.installer, "_atomic_write", wraps=self.installer._atomic_write) as atomic:
            self.assertEqual(self.main("install")[0], 0)
        self.assertEqual(self.config(), settings)
        self.assertNotIn(self.runtime / "config.json", [call.args[0] for call in atomic.call_args_list])

    def test_missing_python_is_added_without_enabling_or_disabling_user_optins(self):
        settings = {"asar_path": str(self.asar), "plugin_auto_install_overlay": True,
                    "plugin_auto_update": False, "remote": {"enabled": False}}
        self.write_config(settings)
        self.assertEqual(self.main("install")[0], 0)
        self.assertEqual(self.config(), dict(settings, python_path=sys.executable, python_path_source="auto"))

    def test_corrupt_config_is_never_overwritten_even_after_successful_install(self):
        os.environ["ZCODE_ASAR"] = str(self.asar)
        self.runtime.mkdir(parents=True)
        config_path = self.runtime / "config.json"
        for content in (b"{bad JSON", b"[]", b"null", b'"not an object"'):
            with self.subTest(content=content):
                config_path.write_bytes(content)
                self.assertEqual(self.main("install")[0], 0)
                self.assertEqual(config_path.read_bytes(), content)
        self.assertTrue(self.installer.injected_status(self.pi))

    def test_config_save_is_atomic_and_failed_replace_preserves_settings(self):
        settings = {"asar_path": str(self.asar), "lang": "en", "remote": {"enabled": True}}
        self.write_config(settings)
        self.installer.resolve_paths()
        config_path = self.runtime / "config.json"
        before = config_path.read_bytes()
        real_replace = os.replace

        def inspect_replace(source, destination):
            self.assertEqual(Path(source).parent, config_path.parent)
            self.assertEqual(destination, config_path)
            self.assertEqual(json.loads(Path(source).read_text(encoding="utf-8")),
                             dict(settings, python_path=sys.executable, python_path_source="auto"))
            raise OSError("config replace denied")

        with mock.patch.object(self.installer.os, "replace", side_effect=inspect_replace):
            self.assertFalse(self.installer.save_runtime_config(self.runtime, self.pi))
        self.assertEqual(config_path.read_bytes(), before)
        self.assertFalse(list(self.runtime.glob("config.json.*.tmp")))
        with mock.patch.object(self.installer.os, "replace", wraps=real_replace) as replace:
            self.assertTrue(self.installer.save_runtime_config(self.runtime, self.pi))
        self.assertEqual(replace.call_count, 1)
        self.assertEqual(self.config(), dict(settings, python_path=sys.executable, python_path_source="auto"))

    def test_state_rejects_history_wrong_paths_and_duplicate_injections(self):
        self.pi.set_target(self.asar)
        self.pi.set_runtime(self.runtime)
        current = self.pi.INJECT_LINE.encode()
        old = self.pi.INJECT_LINE_TMPL.format(url=(self.root / "old-plugin/inject-main.cjs").as_uri()).encode()
        for suffix in (b"", old, old + current, current * 2,
                       current.replace(b"inject-main.cjs", b"wrong-loader.cjs")):
            with self.subTest(suffix=suffix):
                self.write_asar(self.asar, entry=self.body + suffix)
                self.assertFalse(self.installer.injected_status(self.pi))
        self.write_asar(self.asar, entry=self.body + current)
        self.assertTrue(self.installer.injected_status(self.pi))
        self.asar.unlink()
        self.assertIsNone(self.installer.injected_status(self.pi))

    def test_state_accepts_exact_bytes_injection_line_stub(self):
        line = b"\n;stub();"
        stub = types.SimpleNamespace(ASAR=self.asar, INJECT_LINE=line,
                                     ZUSAGE_LINE_RE=re.compile(rb"historical-line"),
                                     entry_bytes_of=lambda _: self.body + line)
        self.assertTrue(self.installer.injected_status(stub))
        stub.entry_bytes_of = lambda _: self.body + line * 2
        self.assertFalse(self.installer.injected_status(stub))

    def test_first_session_installs_and_ignores_legacy_auto_install_switch(self):
        # v172：自动安装恒开——plugin_auto_install_overlay/ZUSAGE_PLUGIN_AUTO_INSTALL 已移除，
        # 遗留值只被保留不被消费；安装成功与待加载均不再注入会话文字（红点承载）。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        result, _ = self.hook()
        self.assertTrue(self.installer.injected_status(self.pi))
        self.assertNotIn("systemMessage", result)
        self.assertNotIn("plugin_auto_install_overlay", self.config())
        self.assertEqual(self.config()["asar_path"], str(self.asar))
        for config in ({"plugin_auto_install_overlay": False},
                       {"plugin_auto_install_overlay": "true"}):
            self.write_asar(self.asar)
            self.write_config(config)
            result, _ = self.hook()
            self.assertTrue(self.installer.injected_status(self.pi))
            self.assertNotIn("systemMessage", result)
            self.assertEqual(self.config()["plugin_auto_install_overlay"], config["plugin_auto_install_overlay"])
        self.write_config({"plugin_auto_install_overlay": False})
        os.environ["ZUSAGE_PLUGIN_AUTO_INSTALL"] = "1"
        self.write_asar(self.asar)
        result, _ = self.hook()
        self.assertTrue(self.installer.injected_status(self.pi))
        self.assertNotIn("systemMessage", result)
        self.assertIs(self.config()["plugin_auto_install_overlay"], False)

    def test_default_install_preserves_corrupt_config_and_ignores_legacy_env(self):
        # v172：损坏配置不被重建但安装照常；遗留 ZUSAGE_PLUGIN_AUTO_INSTALL=0 不再被
        # 消费；optout 豁免仍是唯一的静默出口（阻止重注入）。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.runtime.mkdir()
        config = self.runtime / "config.json"
        for content in ('{bad', '[]', 'null'):
            self.write_asar(self.asar)
            config.write_text(content, encoding="utf-8")
            self.hook()
            self.assertEqual(config.read_text(), content)
            self.assertTrue(self.installer.injected_status(self.pi))
        config.unlink()
        os.environ["ZUSAGE_PLUGIN_AUTO_INSTALL"] = "0"
        self.write_asar(self.asar)
        self.hook()
        self.assertTrue(self.installer.injected_status(self.pi))
        os.environ.pop("ZUSAGE_PLUGIN_AUTO_INSTALL")
        (self.runtime / ".plugin-overlay-optout").write_text("1")
        self.write_asar(self.asar)
        self.assertEqual(self.hook()[0], {"suppressOutput": True})
        self.assertFalse(self.installer.injected_status(self.pi))

    def test_clean_first_session_installs_and_prompt_stays_notice_free(self):
        # v172：首会话未注入直接自动安装（不再有安装提醒文字）；issue #108 约束不变——
        # prompt-submit 在待加载状态也不注入提醒；CLI（/install-overlay 反馈）给重启提醒直至 ack。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        result, _ = self.hook()
        self.assertTrue(self.installer.injected_status(self.pi))
        self.assertNotIn("systemMessage", result)
        # hook 的 stdout 是 UTF-8：父进程按 UTF-8 解码（text=True 走区域代码页，默认中文
        # Windows 上读线程抛 UnicodeDecodeError、stdout 收成 None；本文件同款调用同理）。
        prompt = subprocess.run([sys.executable, str(PLUGIN_ROOT / "hooks" / "prompt-submit.py")],
                                input="{}", capture_output=True, encoding="utf-8", timeout=10)
        self.assertEqual(prompt.returncode, 0, prompt.stderr)
        context = json.loads(prompt.stdout)["hookSpecificOutput"]["additionalContext"]
        self.assertNotIn("用户可见·", context)
        self.assertNotIn("插件提醒", context)
        self.assertIn("【内部背景·勿展示】", context)
        self.assertNotIn("本轮统计指令", context)
        context = self.notice_context(self.runtime)
        self.assertIn("用户可见·重启提醒", context)
        self.assertIn("完全退出 ZCode", context)
        helper = load_module("first_install_runtime_lock", PLUGIN_ROOT / "runtime_lock.py")
        marker = json.loads((self.runtime / ".plugin-restart-required").read_text())
        helper.ack_restart(self.runtime, dict(marker.get("hashes", {}), _loadedAt=marker["publishedAt"] + 1))
        self.assertEqual(self.notice_context(self.runtime), "")
        self.assertEqual(self.hook()[0], {"suppressOutput": True})

    def test_remove_suppresses_session_and_prompt_notices_with_leftover_marker(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.assertEqual(self.main("install")[0], 0)
        self.assertEqual(self.main("remove")[0], 0)
        self.assertTrue((self.runtime / ".plugin-restart-required").exists())
        self.assertEqual(self.hook()[0], {"suppressOutput": True})
        self.assertEqual(self.notice_context(self.runtime), "")
        prompt = subprocess.run([sys.executable, str(PLUGIN_ROOT / "hooks" / "prompt-submit.py")],
                                input="{}", capture_output=True, encoding="utf-8", timeout=10)
        self.assertEqual(prompt.returncode, 0, prompt.stderr)
        context = json.loads(prompt.stdout)["hookSpecificOutput"]["additionalContext"]
        self.assertNotIn("用户可见·", context)
        self.assertIn("【内部背景·勿展示】", context)
        self.assertNotIn("本轮统计指令", context)

    def test_client_upgrade_overwrite_reinstalls_and_stays_silent(self):
        # v172：客户端升级覆盖注入后 hook 一律自动重装修复（遗留开关值不被消费），
        # 修复与待加载均不注入会话文字；待加载由 marker → 红点承载，ack 后彻底静默。
        self.write_config({"asar_path": str(self.asar)})
        self.assertEqual(self.main("install")[0], 0)
        upgraded = b"export const clientVersion = '2.0.0';\n"
        self.write_asar(self.asar, entry=upgraded, version="2.0.0")
        result, _ = self.hook()
        self.assertTrue(self.installer.injected_status(self.pi))
        self.assertEqual(self.pi.entry_bytes_of(self.asar), upgraded + self.pi.INJECT_LINE.encode())
        self.assertNotIn("systemMessage", result)
        self.assertTrue((self.runtime / ".plugin-restart-required").is_file())
        self.assertEqual(self.pi.entry_bytes_of(self.asar), upgraded + self.pi.INJECT_LINE.encode())
        with mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repack:
            unchanged, _ = self.hook()
        self.assertEqual(unchanged, {"suppressOutput": True})   # 已注入 + 待加载：无文字
        repack.assert_not_called()
        helper = load_module("upgrade_runtime_lock", PLUGIN_ROOT / "runtime_lock.py")
        published = json.loads((self.runtime / ".plugin-restart-required").read_text())
        helper.ack_restart(self.runtime, dict(published.get("hashes", {}), _loadedAt=published["publishedAt"] + 1))
        after_restart, _ = self.hook()
        self.assertEqual(after_restart, {"suppressOutput": True})
        with self.asar.open("rb") as stream:
            header, base = self.pi.read_header(stream)
            node = header["files"]["package.json"]
            stream.seek(base + int(node["offset"]))
            self.assertEqual(json.loads(stream.read(node["size"]))["version"], "2.0.0")
            asset = header["files"]["assets"]["files"]["unchanged.txt"]
            stream.seek(base + int(asset["offset"]))
            self.assertEqual(stream.read(asset["size"]), b"official resource")

    def test_hook_repairs_old_runtime_paths_and_duplicate_lines_using_real_install(self):
        # 遗留 plugin_auto_install_overlay 值只保留不消费（v172 开关移除），hook 照常修复。
        self.write_config({"asar_path": str(self.asar), "plugin_auto_install_overlay": True})
        self.pi.set_runtime(self.runtime)
        current = self.pi.INJECT_LINE.encode()
        old = self.pi.INJECT_LINE_TMPL.format(url=(self.root / "removed-cache/inject-main.cjs").as_uri()).encode()
        for suffix in (old, old + current, current * 2):
            with self.subTest(suffix=suffix):
                self.write_asar(self.asar, entry=self.body + suffix)
                result, _ = self.hook()
                self.assertNotIn("systemMessage", result)
                self.assertEqual(self.pi.entry_bytes_of(self.asar), self.body + current)
                self.assertTrue(self.installer.injected_status(self.pi))

    def test_publication_intent_precedes_asar_and_ack_is_not_rebuilt(self):
        import runtime_lock
        import time
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        original_publish = self.pi.publish_install
        original_prepare = self.pi._prepare_tmp
        original_repack = self.pi.repack
        starts = []

        def unconfirmed_start(*args, **kwargs):
            marker = json.loads((self.runtime / self.notice.MARKER).read_text())
            starts.append(time.time() * 1000)
            self.assertNotIn("publishedAt", marker)
            # 新启动时间也不能确认重包前/发布前意图，旧loader无时间字段同样拒绝。
            self.assertFalse(runtime_lock.ack_restart(self.runtime, dict(marker["hashes"],
                                                                        _loadedAt=starts[-1]))["cleared"])
            self.assertFalse(runtime_lock.ack_restart(self.runtime, marker["hashes"])["cleared"])

        def prepare(*args, **kwargs):
            unconfirmed_start()
            return original_prepare(*args, **kwargs)

        def repack(*args, **kwargs):
            unconfirmed_start()
            return original_repack(*args, **kwargs)

        @contextlib.contextmanager
        def publish(runtime, installation):
            unconfirmed_start()
            with original_publish(runtime, installation):
                yield
            marker_path = self.runtime / self.notice.MARKER
            marker = json.loads(marker_path.read_text())
            self.assertEqual(marker["installation"], installation)
            self.assertTrue(self.installer.injected_status(self.pi))
            # 进程在旧入口开始、动态import却在发布后执行，也不能用新磁盘内容确认。
            for start in starts:
                self.assertFalse(runtime_lock.ack_restart(runtime, dict(marker["hashes"], _loadedAt=start))["cleared"])
            loaded = dict(marker["hashes"], _loadedAt=marker["publishedAt"] + 1)
            self.assertTrue(runtime_lock.ack_restart(runtime, loaded)["cleared"])

        for mode in ("auto", "explicit"):
            with self.subTest(mode=mode):
                self.pi.set_runtime(self.runtime)
                old = self.pi.INJECT_LINE_TMPL.format(url=(self.root / "old/inject-main.cjs").as_uri()).encode()
                self.write_asar(self.asar, entry=self.body + old + self.pi.INJECT_LINE.encode())
                starts.clear()
                with mock.patch.object(self.pi, "publish_install", publish), \
                        mock.patch.object(self.pi, "_prepare_tmp", side_effect=prepare), \
                        mock.patch.object(self.pi, "repack", side_effect=repack):
                    if mode == "auto":
                        self.assertEqual(self.hook()[0], {"suppressOutput": True})
                    else:
                        code, output, _ = self.main("install")
                        self.assertEqual(code, 0)
                        self.assertNotIn(self.notice.PREFIX, output)
                self.assertGreaterEqual(len(starts), 3)
                self.assertFalse((self.runtime / self.notice.MARKER).exists())
                self.assertEqual(self.hook()[0], {"suppressOutput": True})

    def test_delayed_finalize_blocks_prepublication_start_and_allows_new_boot(self):
        import runtime_lock
        import time
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.pi.set_runtime(self.runtime)
        old = self.pi.INJECT_LINE_TMPL.format(url=(self.root / "old/inject-main.cjs").as_uri()).encode()
        self.write_asar(self.asar, entry=self.body + old + self.pi.INJECT_LINE.encode())
        real_replace = os.replace
        def occupied(source, destination):
            if Path(destination) == self.asar:
                raise PermissionError("occupied")
            real_replace(source, destination)
        with mock.patch.object(self.pi.os, "replace", side_effect=occupied):
            code, _, _ = self.main("install")
        self.assertEqual(code, self.installer.EXIT_PENDING)   # 待收尾不是失败（issue #847）
        marker_path = self.runtime / self.notice.MARKER
        before = marker_path.read_bytes()
        self.assertNotIn("publishedAt", json.loads(before))
        self.assertTrue(self.pi.TMP.exists())
        # 模拟的 loader 启动时刻取 50ms 前：Windows Python≤3.12 的 time.time() 走
        # GetSystemTimeAsFileTime，粒度最坏 ≈15.6ms（默认定时器分辨率，被
        # timeBeginPeriod 调高时更小），与 finalize_tmp 里 publish_install 写入的
        # publishedAt（同为 time.time()*1000）落在同一 tick 时两值恒等、严格大于
        # 必假（2026-11-16 本机同 tick 连续读零增量实证，修复前间歇红）。
        loaded = dict(json.loads(before)["hashes"], _loadedAt=time.time() * 1000 - 50)
        # 发布前 ack 不得销账：不带 _loadedAt 绕开 created_at 早退分支（模拟启动
        # 早于 createdAt 时会先被它拦下），确定性行使 pending-install 无
        # publishedAt 的拦截门控（本测试的同名契约，2026-11-16 变异实证）。
        self.assertFalse(runtime_lock.ack_restart(
            self.runtime, dict(json.loads(before)["hashes"]))["cleared"])
        self.assertFalse(runtime_lock.ack_restart(self.runtime, loaded)["cleared"])
        self.assertEqual(marker_path.read_bytes(), before)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(self.pi.finalize_tmp(client_closed=lambda: True))
        published = json.loads(marker_path.read_text())
        self.assertEqual(published["createdAt"], json.loads(before)["createdAt"])
        self.assertGreater(published["publishedAt"], loaded["_loadedAt"])
        self.assertFalse(runtime_lock.ack_restart(self.runtime, loaded)["cleared"])
        # 恰等边界（loaded_at == publishedAt）同样不销账：publishedAt 从 marker
        # 读回（晚于 createdAt），created_at 早退分支不触发，确定性走
        # loaded_at <= published_at 拦截分支。
        self.assertFalse(runtime_lock.ack_restart(self.runtime, dict(published["hashes"],
            _loadedAt=published["publishedAt"]))["cleared"])
        self.assertIn("用户可见·重启提醒", self.notice_context(self.runtime))
        self.assertTrue(runtime_lock.ack_restart(self.runtime, dict(published["hashes"],
            _loadedAt=published["publishedAt"] + 1))["cleared"])
        self.assertEqual(self.hook()[0], {"suppressOutput": True})

    def test_published_asar_record_failure_is_conservative_not_retried(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        real_replace = os.replace
        marker_path = self.runtime / self.notice.MARKER
        def deny_publication_record(source, destination):
            if Path(destination) == marker_path and "publishedAt" in json.loads(Path(source).read_text()):
                raise OSError("publication record denied")
            real_replace(source, destination)
        with mock.patch.object(self.pi.os, "replace", side_effect=deny_publication_record):
            code, output, errors = self.main("install")
        self.assertEqual(code, 0)  # ASAR 已实际替换；不能让收尾重复 rename。
        self.assertTrue(self.installer.injected_status(self.pi))
        self.assertFalse(self.pi.TMP.exists())
        self.assertIn("publication record denied", errors)
        self.assertIn("记录无法确认", output)
        self.assertNotIn(self.notice.MESSAGE, output)
        self.assertNotIn("publishedAt", json.loads(marker_path.read_text()))

    def run_monitor_process(self, backend):
        script = r'''
import json, sys
sys.path.insert(0, sys.argv[1])
sys.argv = ["install_monitor.py", "0", sys.argv[2], sys.argv[3]]
import install_monitor as monitor
import patch_install as pi
operations = []
finalize = pi.finalize_tmp
def observed_finalize(*args, **kwargs):
    operations.append(kwargs.get("operation", "missing"))
    return finalize(*args, **kwargs)
pi.finalize_tmp = observed_finalize
monitor.zcode_pids = lambda: set()
monitor.main()
print(json.dumps(operations))
'''
        result = subprocess.run([sys.executable, "-B", "-c", script, str(backend),
                                 str(self.asar), str(self.runtime)], capture_output=True, encoding="utf-8",
                                env=dict(os.environ, ZUSAGE_MONITOR_QUIET="1",
                                         PYTHONDONTWRITEBYTECODE="1"), timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout.splitlines()[-1]), [None])
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())

    def ack_process(self, backend, loaded):
        result = subprocess.run([sys.executable, "-B", str(backend / "runtime_lock.py"),
                                 "--ack-restart", str(self.runtime), json.dumps(loaded)],
                                capture_output=True, encoding="utf-8",
                                env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"), timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_real_monitor_operation_none_installs_and_removes_without_false_publication(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        real_replace = os.replace
        def occupied(source, destination):
            if Path(destination) == self.asar:
                raise PermissionError("occupied")
            real_replace(source, destination)
        for backend in (PLUGIN_ROOT.parents[1], PLUGIN_ROOT):
            for operation in ("install", "remove"):
                with self.subTest(backend=backend, operation=operation):
                    self.pi.set_runtime(self.runtime)
                    entry = self.body + (self.pi.INJECT_LINE.encode() if operation == "remove" else b"")
                    self.write_asar(self.asar, entry=entry)
                    marker_path = self.runtime / self.notice.MARKER
                    if operation == "remove":
                        self.notice.record_restart(self.runtime, {"state": "pending-install", "installation": {
                            "asar": str(self.asar), "entryHash": hashlib.sha256(entry).hexdigest()}})
                    with mock.patch.object(self.pi.os, "replace", side_effect=occupied):
                        self.assertEqual(self.main(operation)[0], self.installer.EXIT_PENDING)
                    before = marker_path.read_bytes()
                    self.assertNotIn("publishedAt", json.loads(before))
                    self.run_monitor_process(backend)
                    if operation == "install":
                        marker = json.loads(marker_path.read_text())
                        self.assertIn("publishedAt", marker)
                        self.assertTrue(self.installer.injected_status(self.pi))
                        self.assertTrue(self.ack_process(backend, dict(marker["hashes"],
                            _loadedAt=marker["publishedAt"] + 1))["cleared"])
                    else:
                        self.assertEqual(marker_path.read_bytes(), before)
                        self.assertFalse(self.installer.injected_status(self.pi))

    def test_cold_sync_intent_real_monitor_then_new_start_partial_and_full_ack(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        real_replace = os.replace
        def occupied(source, destination):
            if Path(destination) == self.asar:
                raise PermissionError("occupied")
            real_replace(source, destination)
        for backend in (PLUGIN_ROOT.parents[1], PLUGIN_ROOT):
            with self.subTest(backend=backend):
                self.write_asar(self.asar)
                with mock.patch.object(self.pi.os, "replace", side_effect=occupied):
                    self.assertEqual(self.main("install")[0], self.installer.EXIT_PENDING)
                marker_path = self.runtime / self.notice.MARKER
                intent = json.loads(marker_path.read_text())["installation"]
                for name in ("inject-main.cjs", "plugin-storage.cjs"):
                    source = self.plugin / name
                    source.write_bytes(source.read_bytes() + b"\n// test cold sync before monitor\n")
                self.installer.sync_runtime(self.runtime)
                merged = json.loads(marker_path.read_text())
                self.assertEqual(merged["state"], "pending-sync")
                self.assertEqual(merged["installation"], intent)
                self.assertNotIn("publishedAt", merged)
                self.assertFalse(self.ack_process(backend, dict(merged["hashes"],
                    _loadedAt=merged["createdAt"] * 1000 + 1))["cleared"])
                self.run_monitor_process(backend)
                published = json.loads(marker_path.read_text())
                self.assertEqual(published["state"], "pending-sync")
                self.assertEqual(published["installation"], intent)
                self.assertEqual(published["hashes"], merged["hashes"])
                self.assertIn("publishedAt", published)
                start = published["publishedAt"] + 1
                self.assertIn("用户可见·重启提醒", self.notice_context(self.runtime))
                acknowledged_name = next(iter(published["hashes"]))
                partial_loaded = {"_loadedAt": start, acknowledged_name: published["hashes"][acknowledged_name]}
                self.assertFalse(self.ack_process(backend, partial_loaded)["cleared"])
                partial = json.loads(marker_path.read_text())
                self.assertEqual(partial["installation"], intent)
                self.assertEqual(partial["publishedAt"], published["publishedAt"])
                self.assertEqual(partial["hashes"], {name: digest for name, digest in published["hashes"].items()
                                                  if name != acknowledged_name})
                self.assertTrue(self.ack_process(backend, dict(partial["hashes"], _loadedAt=start))["cleared"])
                self.assertFalse(marker_path.exists())
                self.assertEqual(self.hook()[0], {"suppressOutput": True})

    def _occupied_asar_replace(self):
        """让目标 app.asar 的替换失败（运行中的客户端占用归档），其余 os.replace 照常。"""
        real_replace = os.replace
        def occupied(source, destination):
            if Path(destination) == self.asar:
                raise PermissionError("occupied")
            real_replace(source, destination)
        return mock.patch.object(self.pi.os, "replace", side_effect=occupied)

    def test_staged_install_arms_update_watcher_and_exits_pending(self):
        # issue #847：全新安装在 Windows 上几乎必然走待收尾（客户端正占用 app.asar）。排定即算
        # 安装已受理——系统级自愈监听当场注册，不再等收尾后的首次会话启动；退出码与真失败分开，
        # 脚本调用方不必解析人类可读文本。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        with mock.patch.object(self.installer, "_sync_launchd_watcher") as sync_watcher, \
                self._occupied_asar_replace():
            code, _, _ = self.main("install")
        self.assertEqual(self.pi.pending_operation(), "install")
        self.assertEqual(self.installer.EXIT_PENDING, 3)   # 安装技能与命令文档按这个数字判读
        self.assertEqual(code, self.installer.EXIT_PENDING)
        sync_watcher.assert_called_once_with(self.runtime, self.pi, enabled=True)

    def test_staged_removal_exits_pending_too(self):
        # 同一判据对两个方向一致：卸载待收尾同样是「有效待替换包已排定」，不是安装器故障。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.write_asar(self.asar, entry=self.body + self.pi.INJECT_LINE.encode())
        with self._occupied_asar_replace():
            code, output, _ = self.main("remove")
        self.assertEqual(self.pi.pending_operation(), "remove")
        self.assertEqual(code, self.installer.EXIT_PENDING)
        self.assertIn("待替换文件保留", output)

    def _stage_removal_while_client_runs(self):
        """已注入的归档 + 客户端运行中 + app.asar 被占用：卸载进入待收尾（Windows 常态）。"""
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.write_asar(self.asar, entry=self.body + self.pi.INJECT_LINE.encode())
        with mock.patch.object(self.pi, "client_running", return_value=True), self._occupied_asar_replace():
            return self.main("remove")

    def test_staged_removal_records_optout_and_starts_the_finalizer(self):
        # issue #860：卸载一经受理（排定待收尾）就写豁免标记，并拉起收尾监控负责收尾——此前标记只在
        # 当场成功时写，待收尾的卸载也没有任何进程负责收尾，只能退出后在外部终端重跑。
        code, output, _ = self._stage_removal_while_client_runs()
        self.assertEqual(code, self.installer.EXIT_PENDING)
        self.assertEqual(self.pi.pending_operation(), "remove")
        self.assertTrue(self.installer.optout_marker(self.runtime).exists(), "排定即写豁免标记")
        self.pi.launch_monitor.assert_called_once()
        self.assertIn("无需重跑", output)

    def test_staged_removal_message_does_not_claim_an_optout_that_failed_to_write(self):
        # 标记写不进去（运行目录只读等）时不能还说「豁免标记已写入」：说明没写成，并指向会话启动时的补写。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.write_asar(self.asar, entry=self.body + self.pi.INJECT_LINE.encode())
        with mock.patch.object(self.pi, "client_running", return_value=True), self._occupied_asar_replace(), \
                mock.patch.object(self.installer, "write_marker", return_value=False), \
                mock.patch.object(self.installer, "_sync_launchd_watcher"):
            code, output, _ = self.main("remove")
        self.assertEqual(code, self.installer.EXIT_PENDING)
        self.assertIn("豁免标记写入失败", output)
        self.assertNotIn("豁免标记已写入", output)
        self.assertIn("未能写入", output)
        self.assertFalse(self.installer.optout_marker(self.runtime).exists())
        self.pi.launch_monitor.assert_called_once()   # 收尾监控照常拉起

    def test_staged_removal_message_does_not_claim_a_monitor_that_is_disabled(self):
        # 设了 ZUSAGE_NO_MONITOR 时 patch_install.launch_monitor 不拉监控也不出声：
        # 排定提示不能说「已拉起收尾监控」，要改指重跑或新建会话补拉。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.write_asar(self.asar, entry=self.body + self.pi.INJECT_LINE.encode())
        with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""}), \
                mock.patch.object(self.pi, "client_running", return_value=True), self._occupied_asar_replace(), \
                mock.patch.object(self.installer, "_sync_launchd_watcher"):
            code, output, _ = self.main("remove")
        self.assertEqual(code, self.installer.EXIT_PENDING)
        self.assertIn("不拉起收尾监控", output)
        self.assertNotIn("已拉起收尾监控", output)
        self.pi.launch_monitor.assert_not_called()

    def test_finalized_staged_removal_stays_removed(self):
        # issue #860 的核心症状：收尾监控完成剥离后，下一次 SessionStart 不得再把状态条装回去。
        self._stage_removal_while_client_runs()
        with mock.patch.object(self.pi, "client_running", return_value=False):
            self.assertTrue(self.pi.finalize_tmp(operation="remove", client_closed=lambda: True))
        self.assertFalse(self.installer.injected_status(self.pi))
        with mock.patch.object(self.installer, "_sync_launchd_watcher"), mock.patch.object(self.pi, "launch_monitor"):
            self.hook()
        self.assertFalse(self.installer.injected_status(self.pi), "卸载被自动装回了")
        self.assertIsNone(self.pi.pending_operation())

    def test_session_start_keeps_a_staged_removal_moving_despite_the_optout(self):
        # 豁免标记在、卸载还没收尾：hook 在豁免分支就返回，必须先把收尾监控补起来——
        # 排定时拉起的监控被关掉或随宿主回收时，靠这条兜底，否则待替换包没人收尾。
        self._stage_removal_while_client_runs()
        self.assertTrue(self.installer.optout_marker(self.runtime).exists(), "前提：豁免标记已在，hook 走豁免分支")
        with mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.installer, "_revive_orphan_pending") as revive, \
                mock.patch.object(self.installer, "_sync_launchd_watcher"), \
                mock.patch.object(self.pi, "launch_monitor"):
            self.hook()
        revive.assert_called_once_with(self.pi)

    def test_session_start_backfills_optout_for_a_removal_staged_by_an_older_version(self):
        # 升级前就已排定的待收尾卸载没有豁免标记：hook 看到合法的卸载待收尾包就补写——
        # 卸载意图先于自动安装，收尾完成后不得再装回。
        self._stage_removal_while_client_runs()
        self.installer.optout_marker(self.runtime).unlink()   # 抹掉标记，模拟旧版本排定的状态
        with mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.installer, "_revive_orphan_pending"), \
                mock.patch.object(self.pi, "launch_monitor"):
            self.hook()
        self.assertTrue(self.installer.optout_marker(self.runtime).exists(), "补写豁免标记")
        with mock.patch.object(self.pi, "client_running", return_value=False):
            self.assertTrue(self.pi.finalize_tmp(operation="remove", client_closed=lambda: True))
        with mock.patch.object(self.installer, "_sync_launchd_watcher"), mock.patch.object(self.pi, "launch_monitor"):
            self.hook()
        self.assertFalse(self.installer.injected_status(self.pi), "旧版本排定的卸载收尾后被自动装回了")

    def test_session_start_does_not_backfill_optout_from_a_stale_removal(self):
        # 排定后归档被官方升级重写（来源戳失效）：这份卸载待收尾包已作废，不据它补写豁免标记——
        # 补写只认对当前归档仍然有效的待收尾包（review B 的变异 M8）。
        self._stage_removal_while_client_runs()
        self.installer.optout_marker(self.runtime).unlink()
        self.write_asar(self.asar, entry=b"console.log('official upgrade');\n" * 40)
        self.assertEqual(self.pi.pending_operation(), "remove")   # sidecar 还在，只看操作名会被骗
        with mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.installer, "_revive_orphan_pending"), \
                mock.patch.object(self.pi, "launch_monitor"):
            self.hook()
        self.assertFalse(self.installer.optout_marker(self.runtime).exists())

    def test_failed_removal_without_staged_package_writes_no_optout(self):
        # 只有「卸载已受理」（当场完成或有效待收尾包已排定）才写豁免标记；读不到归档等真失败照旧不写。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        with mock.patch.object(self.pi, "remove", return_value=False), \
                mock.patch.object(self.installer, "_sync_launchd_watcher"):
            code, _, _ = self.main("remove")
        self.assertEqual(code, 1)
        self.assertFalse(self.installer.optout_marker(self.runtime).exists())
        self.pi.launch_monitor.assert_not_called()

    def test_failed_install_without_staged_package_keeps_failure_exit_and_no_watcher(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        with mock.patch.object(self.installer, "_install_overlay", return_value=False), \
                mock.patch.object(self.installer, "_sync_launchd_watcher") as sync_watcher:
            code, _, _ = self.main("install")
        self.assertIsNone(self.pi.pending_operation())
        self.assertEqual(code, 1)
        sync_watcher.assert_not_called()

    def test_stale_staged_package_does_not_count_as_scheduled(self):
        # 排定之后 app.asar 变了（等待期间客户端升级）：sidecar 还写着 install，但已不匹配当前归档，
        # 不算「已排定」——退出码回到 1、不注册监听，留给重新安装处理。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        with self._occupied_asar_replace():
            self.assertEqual(self.main("install")[0], self.installer.EXIT_PENDING)
        self.assertTrue(self.installer._staged_operation(self.pi, "install"))
        self.write_asar(self.asar, entry=self.body + b"// upgraded meanwhile\n" * 40)
        self.assertEqual(self.pi.pending_operation(), "install")   # 只看 sidecar 的操作名会被骗
        with mock.patch.object(self.installer, "_install_overlay", return_value=False), \
                mock.patch.object(self.installer, "_sync_launchd_watcher") as sync_watcher:
            self.assertEqual(self.main("install")[0], 1)
        sync_watcher.assert_not_called()

    def test_session_start_arms_update_watcher_while_install_is_staged(self):
        # issue #847 的另一条路径：SessionStart 自动安装排定后同样当场注册（多数用户不手动跑安装器）。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        with mock.patch.object(self.pi, "client_running", return_value=True), self._occupied_asar_replace():
            with mock.patch.object(self.installer, "_sync_launchd_watcher") as sync_watcher:
                result, _ = self.hook()
        self.assertEqual(self.pi.pending_operation(), "install")
        self.assertIn("补丁已排定", result["systemMessage"])
        sync_watcher.assert_called_once_with(self.runtime, self.pi, enabled=True)

    def test_session_start_arms_update_watcher_whenever_an_install_is_staged(self):
        # 「排定即注册」不以「本次会话能收尾」为前提：受保护目录（无提权写不了，判据 waiting 为 False）
        # 与客户端已退出（waiting 为 None）两种状态下同样注册，和手动安装、独立链同一判据。
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        with mock.patch.object(self.pi, "client_running", return_value=True), self._occupied_asar_replace():
            self.main("install")   # 先在可写状态下排定
        for protected, running in ((True, True), (False, False)):
            with self.subTest(protected=protected, running=running), \
                    mock.patch.object(self.pi, "client_running", return_value=running), \
                    mock.patch.object(self.pi, "target_writable", return_value=not protected), \
                    self._occupied_asar_replace(), \
                    mock.patch.object(self.installer, "_sync_launchd_watcher") as sync_watcher:
                self.hook()
            self.assertEqual(self.pi.pending_operation(), "install")
            sync_watcher.assert_called_once_with(self.runtime, self.pi, enabled=True)

    def test_session_start_leaves_watcher_alone_when_nothing_is_staged(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        with mock.patch.object(self.installer, "_install_overlay", return_value=False), \
                mock.patch.object(self.installer, "_sync_launchd_watcher") as sync_watcher:
            result, _ = self.hook()
        self.assertIsNone(self.pi.pending_operation())
        self.assertIn("自动安装未完成", result["systemMessage"])
        sync_watcher.assert_not_called()

    def test_published_asar_record_failure_is_conservative_not_retried(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        real_replace = os.replace
        before = self.asar.read_bytes()

        def deny_publication(source, destination):
            if Path(destination) == self.asar:
                self.assertEqual(json.loads((self.runtime / self.notice.MARKER).read_text())["state"],
                                 "pending-install")
                raise OSError("asar denied")
            real_replace(source, destination)

        with mock.patch.object(self.pi.os, "replace", side_effect=deny_publication):
            result, _ = self.hook()
        self.assertEqual(self.asar.read_bytes(), before)
        self.assertIn("自动安装未完成", result["systemMessage"])
        self.assertNotIn("已安装或更新", result["systemMessage"])
        self.assertIn("用户可见·安装提醒", self.notice_context(self.runtime))
        self.assertEqual(json.loads((self.runtime / self.notice.MARKER).read_text())["state"],
                         "pending-install")
        self.assertEqual(self.main("install")[0], 0)  # 同一意图可由正常重试完成。
        self.assertIn("用户可见·重启提醒", self.notice_context(self.runtime))

    def test_intent_write_failure_blocks_even_pending_tmp_publication(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        before = self.asar.read_bytes()
        self.installer.resolve_paths()
        self.installer.sync_runtime(self.runtime)
        with mock.patch.object(self.notice, "record_restart", side_effect=OSError("intent denied")), \
                mock.patch.object(self.pi, "_prepare_tmp") as prepare:
            result, _ = self.hook()
        prepare.assert_not_called()
        self.assertEqual(self.asar.read_bytes(), before)
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertNotIn("已安装或更新", result["systemMessage"])

    def test_before_publish_callback_is_optional_and_skipped_for_noop(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.installer.resolve_paths()
        self.installer.sync_runtime(self.runtime)
        callback = mock.Mock()
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertTrue(self.pi.install(before_publish=callback))
            callback.assert_called_once_with({"asar": str(self.asar),
                "entryHash": hashlib.sha256(self.pi.entry_bytes_of(self.asar)).hexdigest()})
            callback.reset_mock()
            self.assertTrue(self.pi.install(before_publish=callback))
            callback.assert_not_called()
            self.assertTrue(self.pi.install())

    def test_existing_injection_cold_update_notice_wins_over_noop_log(self):
        os.environ["ZUSAGE_PLUGIN_ASAR"] = str(self.asar)
        self.assertEqual(self.main("install")[0], 0)
        helper = load_module("noop_runtime_lock", PLUGIN_ROOT / "runtime_lock.py")
        marker = json.loads((self.runtime / self.notice.MARKER).read_text())
        self.assertTrue(helper.ack_restart(self.runtime, dict(marker["hashes"],
                          _loadedAt=marker.get("publishedAt", marker["createdAt"] * 1000) + 1))["cleared"])
        loader = self.plugin / "plugin-updater.cjs"
        loader.write_bytes(loader.read_bytes() + b"\n// test cold update\n")
        # 该文件为验收器，运行时验收使用同步前的可信快照。
        code, output, _ = self.main("install")
        self.assertEqual(code, 0)
        self.assertIn("已安装，注入行已指向当前目录", output)
        self.assertIn(self.notice.MESSAGE, output)
        marker = json.loads((self.runtime / self.notice.MARKER).read_text())
        self.assertTrue(helper.ack_restart(self.runtime, dict(marker["hashes"],
                          _loadedAt=marker.get("publishedAt", marker["createdAt"] * 1000) + 1))["cleared"])
        code, output, _ = self.main("install")
        self.assertEqual(code, 0)
        self.assertIn("已安装，注入行已指向当前目录", output)
        self.assertNotIn(self.notice.PREFIX, output)
        self.assertFalse((self.runtime / self.notice.MARKER).exists())

    def test_hook_existing_valid_target_backfills_config_without_enabling_auto(self):
        self.pi.set_runtime(self.runtime)
        self.write_asar(self.asar, entry=self.body + self.pi.INJECT_LINE.encode())
        os.environ["ZCODE_ASAR"] = str(self.asar)
        result, _ = self.hook()
        self.assertEqual(result, {"suppressOutput": True})   # v172 已注入无会话文字提醒
        # 新配置同时带来源标记：auto 供 reconcile 自愈判定
        self.assertEqual(self.config(), {"python_path": sys.executable, "python_path_source": "auto",
                                         "asar_path": str(self.asar)})
        self.pi.launch_monitor.assert_not_called()

    def test_hook_starts_update_after_sync_even_without_target(self):
        def assert_runtime_ready(runtime, pi):
            self.assertTrue((runtime / "plugin-runtime.json").exists())
            self.assertTrue((runtime / "plugin-updater.cjs").exists())
            self.assertIsNone(pi.ASAR)

        self.updater.start_auto_update.side_effect = assert_runtime_ready
        result, _ = self.hook()
        self.assertEqual(result, {"suppressOutput": True})
        self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=False)
        self.assertFalse((self.runtime / "config.json").exists())

    def test_update_failure_does_not_block_overlay_install(self):
        # 更新后台启动失败只走 stderr；遗留开关值不被消费（v172 移除）。
        self.write_config({"asar_path": str(self.asar), "plugin_auto_install_overlay": True})
        self.updater.start_auto_update.side_effect = RuntimeError("update unavailable")
        result, errors = self.hook()
        self.assertNotIn("systemMessage", result)
        self.assertIn("update unavailable", errors)
        self.assertTrue(self.installer.injected_status(self.pi))

    def test_hook_starts_update_when_current_injection_is_already_valid(self):
        self.write_config({"asar_path": str(self.asar)})
        self.assertEqual(self.main("install")[0], 0)
        result, _ = self.hook()
        self.assertEqual(result, {"suppressOutput": True})   # v172 已注入无会话文字提醒
        self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=False)
        self.pi.launch_monitor.assert_called_once()

    def test_hook_forces_update_when_host_build_is_unregistered(self):
        # issue #247：未注入且已装版本未登记适配当前宿主 build——只重装旧版修不好，
        # 自动更新必须绕过 1h 限频立即尝试（force=True）；安装成功且桥正常时保持既有静默。
        # 夹具包不是 @zcode/desktop，只读预判无法判定（None），同样按未适配处理。
        self.write_config({"asar_path": str(self.asar)})
        self.write_asar(self.asar, version="9.9.9")
        with mock.patch.object(self.installer, "_host_registered", return_value=False):
            result, _ = self.hook()
        self.assertEqual(result, {"suppressOutput": True})
        self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=True)

    def test_hook_forces_update_when_unregistered_host_refuses_derivation(self):
        # issue #592：真正需要强制更新的是「表外版本且结构推导也被拒」——走真实的只读预判：
        # 宿主包身份合法、版本未登记、归档里没有可推导的渲染资产。
        self.write_config({"asar_path": str(self.asar)})
        self.write_asar(self.asar, name="@zcode/desktop", version="9.9.9")
        with mock.patch.object(self.installer, "_host_registered", return_value=False):
            self.hook()
        self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=True)

    def test_hook_does_not_force_update_when_unregistered_host_is_derivable(self):
        # issue #592：表外版本由安装链 derive 适配（ZCode 4.x 即如此）时，「未登记」不再
        # 触发强制更新——已是最新版的用户只会原地绕圈。
        self.write_config({"asar_path": str(self.asar)})
        self.write_asar(self.asar, version="9.9.9")
        bridge = importlib.import_module("renderer_bridge")   # 安装器按同名解析到的同一个模块对象
        with mock.patch.object(bridge, "bridge_applicable", return_value=True), \
                mock.patch.object(self.installer, "_host_registered", return_value=False):
            result, _ = self.hook()
        self.assertEqual(result, {"suppressOutput": True})
        self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=False)

    def test_hook_does_not_probe_adaptation_when_injected(self):
        # 预判只属于「未登记 ∧ 未注入」分支：夹具版本 1.0.0 同样未登记，但注入在位时
        # 每次 SessionStart 都不得白跑一次整包结构探测（4.x 用户恒为未登记）。
        self.write_config({"asar_path": str(self.asar)})
        self.assertEqual(self.main("install")[0], 0)
        bridge = importlib.import_module("renderer_bridge")
        probe = mock.Mock(side_effect=AssertionError("已注入分支不预判"))
        with mock.patch.object(bridge, "bridge_applicable", probe):
            result, _ = self.hook()
        self.assertEqual(result, {"suppressOutput": True})
        self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=False)
        probe.assert_not_called()

    def test_hook_stays_plain_when_injection_state_is_undeterminable(self):
        # 归档读不出注入态（st=None）时 hook 静默返回：不预判、不强制更新、不带兼容性尾注——
        # 「未适配」判定只属于确凿未注入的分支。
        self.write_config({"asar_path": str(self.asar)})
        self.write_asar(self.asar, version="9.9.9")
        bridge = importlib.import_module("renderer_bridge")
        probe = mock.Mock(side_effect=AssertionError("注入态不明不预判"))
        with mock.patch.object(self.installer, "injected_status", return_value=None), \
                mock.patch.object(self.installer, "_host_registered", return_value=False), \
                mock.patch.object(bridge, "bridge_applicable", probe):
            result, _ = self.hook()
        self.assertEqual(result, {"suppressOutput": True})
        self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=False)
        probe.assert_not_called()

    def test_compat_notice_fires_once_per_host_build_and_plugin_version(self):
        # issue #247：已注入但渲染桥按未知版本跳过（skipped-unknown）→ 去重提示 +
        # 二次强制更新；同一宿主版本 × 已装版本只提示一次。
        self.write_config({"asar_path": str(self.asar)})
        self.write_asar(self.asar, version="9.9.9")
        self.assertEqual(self.main("install")[0], 0)   # 注入行由安装器写入（指向本临时运行目录）
        with mock.patch.object(self.installer, "ensure_archive_patches", return_value=(
                {"status": "skipped-unknown", "version": "9.9.9"}, {"status": "present"})), \
                mock.patch.object(self.installer, "_host_registered", return_value=False):
            output, _ = self.hook()
        self.assertIn("未登记适配 ZCode 9.9.9", output["systemMessage"])
        self.assertIn("v1.0.0", output["systemMessage"])
        marker = json.loads((self.runtime / ".plugin-compat-notice.json").read_text(encoding="utf-8"))
        self.assertEqual(marker, {"hostBuild": "9.9.9", "pluginVersion": "1.0.0"})
        self.updater.start_auto_update.assert_has_calls(
            [mock.call(self.runtime, self.pi, force=False), mock.call(self.runtime, self.pi, force=True)])
        self.updater.start_auto_update.reset_mock()
        with mock.patch.object(self.installer, "ensure_archive_patches", return_value=(
                {"status": "skipped-unknown", "version": "9.9.9"}, {"status": "present"})), \
                mock.patch.object(self.installer, "_host_registered", return_value=False):
            output2, _ = self.hook()
        self.assertNotIn("systemMessage", output2)   # 去重：不再提示（运行时动态桥兜底）
        self.updater.start_auto_update.assert_has_calls(
            [mock.call(self.runtime, self.pi, force=False), mock.call(self.runtime, self.pi, force=True)])

    def test_compat_notice_includes_last_update_failure_reason(self):
        # issue #247：plugin-update.json 的 lastError（检查阶段失败此前完全不落盘）进提示
        self.runtime.mkdir(parents=True, exist_ok=True)
        (self.runtime / "plugin-update.json").write_text(json.dumps(
            {"lastError": {"message": "市场清单刷新连续 3 次失败: x", "at": 1}}), encoding="utf-8")
        line = self.installer._compat_notice_line(self.runtime, "9.9.9")
        self.assertIn("当前插件 v1.0.0 未登记适配 ZCode 9.9.9", line)
        self.assertIn("已触发插件自动更新", line)
        self.assertIn("最近一次自动更新失败：市场清单刷新连续 3 次失败: x", line)

    def test_compat_notice_undetermined_states_facts_instead_of_blaming_the_version(self):
        # issue #592 review：只读预判没能给出结论（无法判定）时不得断言「未登记适配、升级新版才恢复」
        self.runtime.mkdir(parents=True, exist_ok=True)
        (self.runtime / "plugin-update.json").write_text(json.dumps(
            {"lastError": {"message": "api.github.com unreachable", "at": 1}}), encoding="utf-8")
        line = self.installer._compat_notice_line(self.runtime, "4.1.2", undetermined=True)
        self.assertIn("当前插件 v1.0.0 暂时无法确认能否适配 ZCode 4.1.2（渲染桥预判没能给出结论）", line)
        self.assertIn("下次会话会重新确认", line)
        self.assertIn("已触发插件自动更新", line)
        self.assertIn("最近一次自动更新失败：api.github.com unreachable", line)
        for forbidden in ("未登记适配", "状态条才会恢复", "升级到新版"):
            self.assertNotIn(forbidden, line)
        self.write_config({"plugin_auto_update": False})
        line = self.installer._compat_notice_line(self.runtime, "4.1.2", undetermined=True)
        self.assertIn("自动更新已被显式关闭，可手动检查", line)
        self.assertNotIn("已触发插件自动更新", line)
        # 默认（推导被拒）文案不因新增参数而变化
        (self.runtime / "plugin-update.json").unlink()
        self.write_config({})
        self.assertEqual(self.installer._compat_notice_line(self.runtime, "9.9.9"),
                         "当前插件 v1.0.0 未登记适配 ZCode 9.9.9：已触发插件自动更新，"
                         "升级到新版并重启 ZCode 后状态条才会恢复。")

    def test_compat_notice_guides_manual_check_when_auto_update_disabled(self):
        # issue #247 review：显式关闭自动更新时不得谎称「已触发」；口径与拉起层逐值
        # 一致——非布尔值与损坏 config 同样不拉起，提示同样不称「已触发」。
        self.runtime.mkdir(parents=True, exist_ok=True)
        for value in (False, 0, 1, "false", None, [], {}):
            with self.subTest(value=value):
                (self.runtime / "config.json").write_text(
                    json.dumps({"plugin_auto_update": value}), encoding="utf-8")
                line = self.installer._compat_notice_line(self.runtime, "9.9.9")
                self.assertIn("未登记适配 ZCode 9.9.9", line)
                self.assertIn("自动更新已被显式关闭", line)
                self.assertNotIn("已触发插件自动更新", line)
        (self.runtime / "config.json").write_text("{broken", encoding="utf-8")
        self.assertIn("自动更新已被显式关闭", self.installer._compat_notice_line(self.runtime, "9.9.9"))
        (self.runtime / "config.json").unlink()
        self.assertIn("已触发插件自动更新", self.installer._compat_notice_line(self.runtime, "9.9.9"))

    def test_compat_notice_refires_after_the_plugin_version_changes(self):
        # 去重粒度是 宿主版本 × 已装版本：同宿主换插件版本必须重新提示
        self.write_config({"asar_path": str(self.asar)})
        self.write_asar(self.asar, version="9.9.9")
        self.assertEqual(self.main("install")[0], 0)
        marker_file = self.runtime / ".plugin-compat-notice.json"
        marker_file.write_text(json.dumps({"hostBuild": "9.9.9", "pluginVersion": "0.0.9"}), encoding="utf-8")
        with mock.patch.object(self.installer, "ensure_archive_patches", return_value=(
                {"status": "skipped-unknown", "version": "9.9.9"}, {"status": "present"})), \
                mock.patch.object(self.installer, "_host_registered", return_value=False):
            output, _ = self.hook()
        self.assertIn("未登记适配 ZCode 9.9.9", output["systemMessage"])
        self.assertEqual(json.loads(marker_file.read_text(encoding="utf-8")),
                         {"hostBuild": "9.9.9", "pluginVersion": "1.0.0"})

    def test_fresh_install_on_unregistered_host_names_the_gap_instead_of_silence(self):
        # issue #247 review：自动安装刚成功但桥按未知版本跳过——不能静默交差
        self.write_config({"asar_path": str(self.asar)})
        self.write_asar(self.asar, version="9.9.9")
        with mock.patch.object(self.installer, "ensure_renderer_bridge",
                               return_value={"status": "skipped-unknown", "version": "9.9.9"}), \
                mock.patch.object(self.installer, "_host_registered", return_value=False):
            output, _ = self.hook()
        self.assertIn("未登记适配 ZCode 9.9.9", output["systemMessage"])
        self.assertTrue(self.installer.LAST_DIAG["injected"])
        self.assertEqual(self.installer.LAST_DIAG["bridge"], "skipped-unknown")

    def test_run_hook_publishes_host_diagnostic_for_session_start_record(self):
        # LAST_DIAG 是 session-start.py 写入 plugin-session-start.json 的诊断来源；
        # 夹具 package 名不满足渲染桥身份（@zcode/desktop），bridge 如实记 skipped-error。
        self.write_config({"asar_path": str(self.asar)})
        self.write_asar(self.asar, version="9.9.9")
        self.hook()
        self.assertEqual(self.installer.LAST_DIAG,
                         {"hostBuild": "9.9.9", "pluginVersion": "1.0.0", "injected": True, "bridge": "skipped-error"})

    def test_run_hook_removes_legacy_cli_mcp_registration(self):
        # 独立安装遗留的 CLI MCP 注册会与插件 .mcp.json 并存，每会话双份 usage_mcp；
        # SessionStart 清理只认指向本插件脚本的条目，并在诊断里留下清理结果。
        self.write_config({"asar_path": str(self.asar)})
        self.write_asar(self.asar, version="9.9.9")
        cli = self.root / "home" / ".zcode" / "cli" / "config.json"
        cli.parent.mkdir(parents=True)
        cli.write_text(json.dumps({"mcp": {"servers": {
            "zcode-token-usage-statusbar": {"command": "python", "args": [str(self.runtime / "usage_mcp.py")]},
            "other-tool": {"command": "node", "args": ["other.js"]},
        }}}, ensure_ascii=False), encoding="utf-8")
        self.hook()
        servers = json.loads(cli.read_text(encoding="utf-8"))["mcp"]["servers"]
        self.assertEqual(servers, {"other-tool": {"command": "node", "args": ["other.js"]}})
        self.assertEqual(self.installer.LAST_DIAG.get("legacyMcp"), "removed")
        self.assertTrue(cli.with_name("config.json.zusage-mcp.bak").is_file())

    def test_windows_candidates_cover_custom_drive_program_files(self):
        # 回归：ZCode 装在 D:\Program Files\ZCode 等非默认位置时探测不到，
        # 只能靠手工设 ZCODE_ASAR（1.4.2 Windows 实机问题）。盘符只枚举本地固定盘。
        # setUp 把 asar_candidates 打成恒空以隔离真机探测，这里用保存的真实实现。
        with mock.patch.object(self.installer.sys, "platform", "win32"), \
                mock.patch.object(self.installer, "fixed_drives", return_value=["D", "E"]) as fixed:
            candidates = self.real_candidates()
        fixed.assert_called_once_with("DEFGHIJKLMNOPQRSTUVWXYZ")
        self.assertIn(Path("D:/Program Files/ZCode/resources/app.asar"), candidates)
        self.assertIn(Path("D:/Programs/ZCode/resources/app.asar"), candidates)
        self.assertIn(Path("E:/ZCode/resources/app.asar"), candidates)
        self.assertNotIn(Path("F:/ZCode/resources/app.asar"), candidates)

    def test_fixed_drives_skip_network_removable_and_missing_drives(self):
        # 离线映射网络盘一被访问就触发重连，光驱/读卡器可能无介质：只保留 DRIVE_FIXED(3)。
        kinds = {"D:\\": 3, "E:\\": 4, "F:\\": 2}   # 固定/网络/可移动；其余 1=DRIVE_NO_ROOT_DIR
        kernel32 = mock.Mock()
        kernel32.GetDriveTypeW.side_effect = lambda root: kinds.get(root, 1)
        with mock.patch.object(ctypes, "windll", mock.Mock(kernel32=kernel32), create=True):
            self.assertEqual(self.installer.fixed_drives("DEFG"), ["D"])


if __name__ == "__main__":
    unittest.main()
