# -*- coding: utf-8 -*-
"""SessionStart 输出通道回归；HOME、运行时和 asar 全部使用临时夹具。"""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock


from tests.helpers.py_test_support import load_module, make_asar as _shared_make_asar

PLUGIN = Path(__file__).resolve().parents[1] / "plugins" / "zcode-token-usage-statusbar"


class SessionStartChannelTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.runtime = self.root / "runtime"
        self.asar = self.root / "client" / "resources" / "app.asar"
        self.home.mkdir()
        self.runtime.mkdir()
        self.asar.parent.mkdir(parents=True)
        environment = {"HOME": str(self.home), "USERPROFILE": str(self.home),
                       "ZUSAGE_PLUGIN_RUNTIME": str(self.runtime), "ZUSAGE_PLUGIN_ASAR": str(self.asar),
                       "ZCODE_SESSION_ID": "sess_channel_test", "PYTHONDONTWRITEBYTECODE": "1",
                       # 子进程输出编码必须与父进程的解码一致：默认中文 Windows 上清空环境会
                       # 丢掉全局 PYTHONUTF8，子进程按 GBK 写中文诊断、父进程读线程按
                       # UTF-8 解码直接抛 UnicodeDecodeError（stdout 收成 None，测试炸在
                       # json.loads(None)）。补回 UTF-8 模式保证两种 locale 的机器行为一致。
                       "PYTHONUTF8": "1",
                       "PATH": os.environ.get("PATH", ""),
                       **{name: os.environ[name] for name in ("SystemRoot", "TEMP", "TMP")
                          if os.name == "nt" and name in os.environ}}
        self.patch(mock.patch.dict(os.environ, environment, clear=True))
        self.patch(mock.patch.object(sys, "path", list(sys.path)))
        self.installer = load_module("channel_installer", PLUGIN / "overlay_install.py")
        self.notice = load_module("channel_notice", PLUGIN / "restart_notice.py")
        self.pi = load_module("channel_patch_install", PLUGIN / "patch_install.py")
        self.hook = load_module("channel_session_start", PLUGIN / "hooks" / "session-start.py")
        self.updater = mock.Mock(spec=["start_auto_update"])
        self.rate = mock.Mock(spec=["write_session_state"])
        self.patch(mock.patch.dict(sys.modules, {"overlay_install": self.installer,
                   "restart_notice": self.notice, "plugin_auto_update": self.updater,
                   "token_rate": self.rate}))
        self.patch(mock.patch.object(self.installer, "load_patch_install", return_value=self.pi))
        self.sync = self.patch(mock.patch.object(self.installer, "sync_runtime", return_value={"changed": []}))
        self.install = self.patch(mock.patch.object(self.pi, "install", return_value=False))
        self.supplement = self.patch(mock.patch.object(self.pi, "supplement_patches", return_value={
            "archive": {"status": "present"}, "relay": {"status": "present"}, "bridge": {"status": "present"}}))
        self.pi.set_runtime(self.runtime)
        self.pi.set_target(self.asar)
        self.make_asar()
        self.config = self.runtime / "config.json"
        self.config.write_text('{"plugin_auto_update": false, "python_path": "custom"}', encoding="utf-8")

    def patch(self, patcher):
        result = patcher.start()
        self.addCleanup(patcher.stop)
        return result

    def make_asar(self, injected=False):
        entry = b"official;" + (self.pi.INJECT_LINE.encode("utf-8") if injected else b"")
        _shared_make_asar(self.asar, entry=entry)

    def invoke(self):
        stdout, stderr = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "stdin", io.StringIO('{"source": "resume"}')), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            self.hook.main()
        output = json.loads(stdout.getvalue())
        self.assertEqual(stdout.getvalue(), json.dumps(output, ensure_ascii=False) + "\n")
        self.assertIsNot(output.get("continue"), False)
        self.assertNotEqual(output.get("decision"), "block")
        self.assertNotIn("stopReason", output)
        self.assertTrue(output["suppressOutput"])
        self.assertEqual(list(self.home.iterdir()), [])
        diagnostic = self.runtime / "plugin-session-start.json"
        if diagnostic.exists():
            record = json.loads(diagnostic.read_text(encoding="utf-8"))
            self.assertEqual(record["result"], output)
            self.assertEqual(record["source"], "resume")
            self.assertEqual(record["sessionId"], "sess_channel_test")
            self.assertEqual(record["pluginRoot"], str(PLUGIN))
            self.assertGreater(record["time"], 0)
        return output, stderr.getvalue()

    def context(self, output):
        specific = output.get("hookSpecificOutput")
        self.assertIsInstance(specific, dict, "SessionStart 提示不能只留在 systemMessage")
        self.assertEqual(specific["hookEventName"], "SessionStart")
        self.assertIsInstance(specific["additionalContext"], str)
        self.assertIn(output["systemMessage"], specific["additionalContext"])
        self.assertNotIn("additionalContext", output, "避免同一提示通过两个有效通道重复注入")
        return specific["additionalContext"]

    def test_run_hook_resolution_sync_and_install_errors_reach_context_and_diagnostic(self):
        for target in ("resolve_paths", "sync_runtime", "_install_overlay"):
            with self.subTest(target=target), mock.patch.object(
                    self.installer, target, side_effect=OSError("fixture denied: " + target)):
                before = self.asar.read_bytes()
                output, errors = self.invoke()
                self.assertIn("自检失败（已忽略）", self.context(output))
                self.assertIn("fixture denied: " + target, self.context(output))
                self.assertEqual(self.asar.read_bytes(), before)
                self.assertEqual(errors, "")
                self.assertTrue((self.runtime / "plugin-session-start.json").is_file())
        self.assertEqual(self.rate.write_session_state.call_count, 3)

    def test_entry_catches_unexpected_run_hook_failure_with_context_and_diagnostic(self):
        with mock.patch.object(self.installer, "run_hook", side_effect=RuntimeError("fixture bootstrap failed")):
            output, errors = self.invoke()
        self.assertIn("fixture bootstrap failed", self.context(output))
        self.assertEqual(errors, "")
        self.assertTrue((self.runtime / "plugin-session-start.json").is_file())

    def test_entry_import_failure_keeps_json_and_context_without_notice_helper(self):
        with mock.patch.dict(sys.modules, {"overlay_install": None, "restart_notice": None}):
            output, errors = self.invoke()
        self.assertIn("自检失败（已忽略）", self.context(output))
        self.assertIn("会话启动诊断写入失败", errors)
        self.assertFalse((self.runtime / "plugin-session-start.json").exists())

    def test_diagnostic_failure_does_not_hide_error_context_or_pollute_stdout(self):
        self.sync.side_effect = ValueError("fixture corrupt record")
        with mock.patch.object(self.installer, "_atomic_write", side_effect=OSError("fixture diagnostic denied")):
            output, errors = self.invoke()
        self.assertIn("fixture corrupt record", self.context(output))
        self.assertIn("会话启动诊断写入失败", errors)
        self.assertIn("fixture diagnostic denied", errors)
        self.assertFalse((self.runtime / "plugin-session-start.json").exists())

    def test_uninstalled_attempts_auto_install_and_preserves_config(self):
        # v172：自动安装不再有开关——未注入时 hook 一律尝试安装，失败走重试提示；
        # 用户其余配置与旧 nudge 标记不被触碰。
        self.config.write_text('{"plugin_auto_update": false, '
                               '"python_path": "custom", "other": 7}', encoding="utf-8")
        legacy = self.runtime / ".plugin-overlay-nudge"
        legacy.write_text("1", encoding="utf-8")
        for _ in range(2):
            output, _ = self.invoke()
            self.assertIn("自动安装未完成", self.context(output))
            self.assertIn("install-overlay", self.context(output))
        self.assertEqual(self.install.call_count, 2)
        config = json.loads(self.config.read_text(encoding="utf-8"))
        self.assertIs(config["plugin_auto_update"], False)
        self.assertEqual(config["python_path"], "custom")
        self.assertEqual(config["other"], 7)
        self.assertEqual(config["asar_path"], str(self.asar))
        self.assertEqual(legacy.read_text(encoding="utf-8"), "1")

    def test_corrupt_config_still_attempts_auto_install(self):
        # v172：损坏/异常配置不再静默跳过安装尝试（旧行为「损坏→不装」随开关一起移除）；
        # 损坏配置保持原样不重建，合法配置只合并所需键。
        for raw in ("{broken", "null", '{"plugin_auto_install_overlay": "false"}'):
            with self.subTest(raw=raw):
                self.config.write_text(raw, encoding="utf-8")
                output, _ = self.invoke()
                self.assertIn("自动安装未完成", self.context(output))
                self.install.assert_called()
                if raw in ("{broken", "null"):
                    self.assertEqual(self.config.read_text(encoding="utf-8"), raw)
                else:
                    self.assertEqual(json.loads(self.config.read_text())["plugin_auto_install_overlay"], "false")

    def test_unfinished_auto_install_nudge_restores_monitor_flags_and_redirects_logs(self):
        def unfinished(before_publish, extra_modify):
            self.assertEqual(os.environ["ZUSAGE_NO_MONITOR"], "1")
            self.assertEqual(os.environ["ZUSAGE_MONITOR_QUIET"], "1")
            print("fixture install unfinished")
            return False
        self.install.side_effect = unfinished
        with mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "custom", "ZUSAGE_MONITOR_QUIET": "0"}):
            for _ in range(2):
                output, errors = self.invoke()
                self.assertIn("自动安装未完成", self.context(output))
                self.assertIn("install-overlay", self.context(output))
                self.assertIn("fixture install unfinished", errors)
                self.assertEqual(os.environ["ZUSAGE_NO_MONITOR"], "custom")
                self.assertEqual(os.environ["ZUSAGE_MONITOR_QUIET"], "0")

    def test_pending_install_failure_nudges_full_quit_instead_of_retry(self):
        # issue #120：客户端运行中、待收尾包已排定的失败，重试 /install-overlay 无法
        # 前进（只会再 repack 一次再失败）；提示必须指向「完全退出 ZCode 等自动收尾」，
        # 并保留卸载豁免出口，不能继续引导无效重试。
        self.install.side_effect = lambda before_publish, extra_modify: False
        with mock.patch.object(self.pi, "pending_tmp", return_value={"operation": "install"}) as pending, \
                mock.patch.object(self.pi, "client_running", return_value=True):
            output, _ = self.invoke()
        pending.assert_called_with("install")   # 变异 M15 补强：操作类型必须锁死为 install
        context = self.context(output)
        self.assertIn("已排定", context)
        self.assertIn("完全退出 ZCode", context)
        # issue #185：关窗常被当成退出，Windows 驻留托盘/后台时收尾等不到空档，
        # nudge 必须点名「关窗不等于退出」并给出核对办法。
        self.assertIn("关闭窗口不等于退出", context)
        self.assertIn("任务管理器", context)
        self.assertNotIn("install-overlay 重试", context)
        self.assertIn("uninstall-overlay", context)

    def test_pending_nudge_names_host_incompatibility_when_build_unregistered(self):
        # issue #247：已装版本未登记适配当前宿主 build 时，反复「已排定」必须讲清为什么
        # 排定也修不好（需要升级插件），且自动更新绕过 1h 限频立即尝试。
        # 夹具归档不是宿主包、预判只能得到 None；这里钉的是「推导被拒」的文案，所以显式喂 False。
        self.install.side_effect = lambda before_publish, extra_modify: False
        with mock.patch.object(self.installer, "_host_build", return_value="3.17.2"), \
                mock.patch.object(self.installer, "_host_registered", return_value=False), \
                mock.patch.object(importlib.import_module("renderer_bridge"), "bridge_applicable",
                                  return_value=False), \
                mock.patch.object(self.pi, "pending_tmp", return_value={"operation": "install"}), \
                mock.patch.object(self.pi, "client_running", return_value=True):
            output, _ = self.invoke()
        context = self.context(output)
        self.assertIn("已排定", context)
        self.assertIn("未登记适配 ZCode 3.17.2", context)
        self.assertIn("状态条才会恢复", context)
        self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=True)

    def test_protected_dir_nudge_also_carries_the_compat_note(self):
        # issue #247 review：受保护目录提示分支同样要补兼容性说明
        self.install.side_effect = lambda before_publish, extra_modify: False
        with mock.patch.object(self.installer, "_host_build", return_value="3.17.2"), \
                mock.patch.object(self.installer, "_host_registered", return_value=False), \
                mock.patch.object(importlib.import_module("renderer_bridge"), "bridge_applicable",
                                  return_value=False), \
                mock.patch.object(self.pi, "pending_tmp", return_value={"operation": "install"}), \
                mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi, "target_writable", return_value=False):
            output, _ = self.invoke()
        context = self.context(output)
        self.assertIn("受保护目录", context)
        self.assertIn("未登记适配 ZCode 3.17.2", context)

    def test_generic_retry_nudge_also_carries_the_compat_note(self):
        # issue #247 review：普通安装失败提示分支同样要补兼容性说明
        self.install.side_effect = lambda before_publish, extra_modify: False
        with mock.patch.object(self.installer, "_host_build", return_value="3.17.2"), \
                mock.patch.object(self.installer, "_host_registered", return_value=False), \
                mock.patch.object(importlib.import_module("renderer_bridge"), "bridge_applicable",
                                  return_value=False):
            output, _ = self.invoke()
        context = self.context(output)
        self.assertIn("自动安装未完成", context)
        self.assertIn("未登记适配 ZCode 3.17.2", context)

    def test_pending_nudge_drops_compat_note_when_unregistered_host_is_derivable(self):
        # issue #592：宿主版本不在指纹表 ≠ 未适配——4.x 起按设计不登记、由安装链 derive。
        # 未注入分支的兼容性尾注与强制更新只在只读预判确认「装上也带不动」时成立：
        # 可推导的宿主只剩正常的「已排定」提示（完全退出即装回），不再让人空等插件新版。
        # 预判失败同样强制更新（issue #247 的 fail-safe），但文案只说「暂时无法确认」，
        # 不下「升级到新版才会恢复」的结论。
        bridge = mock.Mock(spec=["bridge_applicable"])
        self.install.side_effect = lambda before_publish, extra_modify: False
        for applicable in (True, False, None):
            with self.subTest(applicable=applicable), \
                    mock.patch.dict(sys.modules, {"renderer_bridge": bridge}), \
                    mock.patch.object(self.installer, "_host_build", return_value="4.1.2"), \
                    mock.patch.object(self.installer, "_host_registered", return_value=False), \
                    mock.patch.object(self.pi, "pending_tmp", return_value={"operation": "install"}), \
                    mock.patch.object(self.pi, "client_running", return_value=True):
                bridge.bridge_applicable.return_value = applicable
                self.updater.start_auto_update.reset_mock()
                output, _ = self.invoke()
            unsupported = applicable is not True
            context = self.context(output)
            self.assertIn("已排定", context)
            self.assertIn("完全退出 ZCode", context)
            self.assertEqual("未登记适配" in context, applicable is False)
            self.assertEqual("状态条才会恢复" in context, applicable is False)
            self.assertEqual("暂时无法确认能否适配 ZCode 4.1.2" in context, applicable is None)
            self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=unsupported)
            self.assertEqual(bridge.bridge_applicable.call_args.args, (self.asar,))

    def test_host_adapted_fails_safe_when_the_probe_is_unavailable(self):
        # 预判导出缺失（旧副本）或自身抛错都返回 None，调用方据此按未适配处理，绝不冒充
        # 「已适配」；表内版本不探测，直接算适配。
        with mock.patch.object(self.installer, "_host_registered", return_value=False):
            stale = mock.Mock(spec=[])   # 旧副本没有 bridge_applicable
            with mock.patch.dict(sys.modules, {"renderer_bridge": stale}):
                self.assertIsNone(self.installer._host_adapted(self.pi, "4.1.2"))
            broken = mock.Mock(spec=["bridge_applicable"])
            broken.bridge_applicable.side_effect = OSError("fixture denied")
            with mock.patch.dict(sys.modules, {"renderer_bridge": broken}):
                self.assertIsNone(self.installer._host_adapted(self.pi, "4.1.2"))
                broken.bridge_applicable.assert_called_once_with(self.asar)
        table = mock.Mock(spec=["bridge_applicable", "HOST_TARGETS"])
        table.HOST_TARGETS = [{"version": "3.19.0"}]
        with mock.patch.dict(sys.modules, {"renderer_bridge": table}):
            self.assertIs(self.installer._host_adapted(self.pi, "3.19.0"), True)
            table.bridge_applicable.assert_not_called()

    def test_pending_nudge_stays_plain_when_host_build_is_undetectable(self):
        # 宿主版本读不出（夹具无 package.json → hostBuild=None）不算「未登记」：不预判、
        # 不带兼容性尾注、不强制更新——探测失败不得被当成「未适配」。
        self.install.side_effect = lambda before_publish, extra_modify: False
        probe = mock.Mock(side_effect=AssertionError("宿主版本不明不预判"))
        with mock.patch.object(importlib.import_module("renderer_bridge"), "bridge_applicable", probe), \
                mock.patch.object(self.pi, "pending_tmp", return_value={"operation": "install"}), \
                mock.patch.object(self.pi, "client_running", return_value=True):
            output, _ = self.invoke()
        context = self.context(output)
        self.assertIn("已排定", context)
        self.assertNotIn("未登记适配", context)
        self.updater.start_auto_update.assert_called_once_with(self.runtime, self.pi, force=False)
        probe.assert_not_called()
        record = json.loads((self.runtime / "plugin-session-start.json").read_text(encoding="utf-8"))
        self.assertIsNone(record["host"]["hostBuild"])

    def test_session_record_carries_host_diagnostic(self):
        # issue #247：plugin-session-start.json 带 host 诊断，排障不再只有「补丁已排定」；
        # 夹具 asar 无 package.json，hostBuild 如实为 None（探测失败不猜），bridge 字段
        # 在已注入分支由归档补装结果补充，未注入失败分支缺省不写。
        self.invoke()
        record = json.loads((self.runtime / "plugin-session-start.json").read_text(encoding="utf-8"))
        self.assertIsNone(record["host"]["hostBuild"])
        self.assertTrue(record["host"]["pluginVersion"])
        self.assertIs(record["host"]["injected"], False)
        self.assertNotIn("bridge", record["host"])   # 安装未成功：如实缺省，不冒充桥状态

    def test_session_record_carries_bridge_status_when_injected(self):
        # 已注入分支的桥状态进诊断（变异 B-8a：此前只走安装成功分支测不到）
        self.make_asar(injected=True)
        self.supplement.return_value["bridge"] = {"status": "skipped-unknown", "version": None}
        self.invoke()
        record = json.loads((self.runtime / "plugin-session-start.json").read_text(encoding="utf-8"))
        self.assertIs(record["host"]["injected"], True)
        self.assertEqual(record["host"]["bridge"], "skipped-unknown")

    def test_pending_without_running_client_keeps_retry_hint(self):
        # 待收尾包有效但客户端未在跑（如杀软瞬时占用的 POSIX 场景）：重试仍然有意义，
        # 维持原有提示。
        self.install.side_effect = lambda before_publish, extra_modify: False
        with mock.patch.object(self.pi, "pending_tmp", return_value={"operation": "install"}), \
                mock.patch.object(self.pi, "client_running", return_value=False):
            output, _ = self.invoke()
        context = self.context(output)
        self.assertIn("自动安装未完成", context)
        self.assertIn("install-overlay", context)

    def test_install_exception_restores_previously_absent_monitor_flags(self):
        self.install.side_effect = OSError("fixture install denied")
        output, _ = self.invoke()
        self.assertIn("fixture install denied", self.context(output))
        self.assertNotIn("ZUSAGE_NO_MONITOR", os.environ)
        self.assertNotIn("ZUSAGE_MONITOR_QUIET", os.environ)

    def test_installed_no_session_text_notice_and_marker_untouched(self):
        # v172：已注入时不再注入重启提醒文字——待重启由状态条齿轮红点承载（overlay 消费
        # pluginUpdate.restartRequired）；marker 只读不动，等新进程 loader ack。
        self.make_asar(injected=True)
        self.notice.record_restart(self.runtime)
        marker = self.runtime / self.notice.MARKER
        before = (marker.read_bytes(), marker.stat().st_mtime_ns)
        self.sync.return_value = {"changed": ["inject-main.cjs"]}
        output, _ = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.assertEqual((marker.read_bytes(), marker.stat().st_mtime_ns), before)
        self.install.assert_not_called()
        self.supplement.assert_called_once()

    def test_successful_auto_install_stays_silent(self):
        # v172：自动安装成功同样不注入文字（红点由 marker → restartRequired 推送驱动）。
        def install(before_publish, extra_modify):
            # 真实 patch_install 模块带并入能力：hook 链会把桥钩子交给安装器（specs/asar-single-transaction.md）
            self.assertTrue(callable(extra_modify), "支持并入能力的模块应收到桥钩子")
            import runtime_lock
            installation = {"asar": str(self.asar), "entryHash": "a" * 64}
            before_publish(installation)
            with runtime_lock.publish_install(self.runtime, installation):
                self.make_asar(injected=True)
            print("fixture installed")
            return True
        self.install.side_effect = install
        output, errors = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.assertIn("fixture installed", errors)

    def test_incomplete_restart_record_stays_silent_in_session(self):
        # v172：已注入时记录不可验证也不注入文字；修复文案只由 /install-overlay CLI 反馈。
        self.make_asar(injected=True)
        self.notice.record_restart(self.runtime, {"state": "pending-sync", "hashes": {"inject-main.cjs": "a" * 64}})
        (self.runtime / "plugin-runtime-pending.json").write_text("{}", encoding="utf-8")
        output, _ = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})

    def test_pending_mobile_only_remove_yields_to_uninstall(self):
        self.make_asar(injected=False)
        revive = mock.patch.object(self.installer, "_revive_orphan_pending")
        with mock.patch.object(self.pi, "pending_operation", return_value="remove"), revive as revive_pending:
            output, _ = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.install.assert_not_called()
        revive_pending.assert_called_once_with(self.pi)

    def test_injected_client_without_restart_marker_supplements_mobile_silently(self):
        self.make_asar(injected=True)
        output, _ = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.install.assert_not_called()
        self.supplement.assert_called_once()

    def test_unreadable_client_stays_silent_and_skips_mobile_supplement(self):
        self.asar.write_bytes(b"fixture unreadable asar")
        output, _ = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.install.assert_not_called()

    def test_optout_suppresses_normal_and_failed_selfcheck_without_config_changes(self):
        optout = self.runtime / ".plugin-overlay-optout"
        optout.write_text("1", encoding="utf-8")
        # Zero-Patch 纯原生模式的一次性运行模式说明（specs/zero-patch-mode.md §4）是 optout 下唯一允许的
        # 会话提示，每个插件版本发一次，专门用例在 tests/test_zero_patch_mode.py；这里预置「本版本已
        # 提示过」的记账，只看静默出口本身。
        nudge = self.runtime / ".plugin-overlay-nudge"
        nudge.write_text(self.installer._plugin_version(), encoding="utf-8")
        self.notice.record_restart(self.runtime)
        before = self.config.read_bytes()
        for fail in (False, True):
            with self.subTest(fail=fail):
                self.sync.side_effect = OSError("fixture opted-out failure") if fail else None
                output, errors = self.invoke()
                self.assertEqual(output, {"suppressOutput": True})
                self.assertEqual("fixture opted-out failure" in errors, fail)
                self.assertEqual(self.config.read_bytes(), before)
                self.assertEqual(optout.read_text(encoding="utf-8"), "1")
                self.assertEqual(nudge.read_text(encoding="utf-8"), self.installer._plugin_version())
        self.install.assert_not_called()

    def test_optout_suppresses_entry_and_import_failures(self):
        (self.runtime / ".plugin-overlay-optout").write_text("1", encoding="utf-8")
        with mock.patch.object(self.installer, "run_hook", side_effect=RuntimeError("fixture entry denied")):
            output, errors = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.assertIn("fixture entry denied", errors)
        self.assertTrue((self.runtime / "plugin-session-start.json").is_file())
        with mock.patch.dict(sys.modules, {"overlay_install": None}):
            output, errors = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.assertIn("自检失败", errors)

    def test_unreadable_optout_in_entry_failure_keeps_legal_json(self):
        stat = Path.stat
        def unreadable(path, *args, **kwargs):
            if path.name == ".plugin-overlay-optout":
                raise PermissionError("fixture stat denied")
            return stat(path, *args, **kwargs)
        with mock.patch.object(self.installer, "run_hook", side_effect=RuntimeError("fixture entry denied")), \
                mock.patch.object(Path, "stat", unreadable):
            output, errors = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.assertIn("fixture entry denied", errors)

    def test_background_update_failure_is_stderr_only(self):
        # v172：已注入时后台更新失败只走 stderr 诊断，不再有会话内重启提醒文字。
        self.make_asar(injected=True)
        self.notice.record_restart(self.runtime)
        self.updater.start_auto_update.side_effect = OSError("fixture updater denied")
        output, errors = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.assertIn("后台更新启动失败（已忽略）", errors)
        self.assertIn("fixture updater denied", errors)

    def test_process_failure_exits_zero_and_emits_single_json_with_diagnostic(self):
        script = ("import runpy, sys; sys.path.insert(0, {!r}); import overlay_install; "
                  "overlay_install.sync_runtime = lambda runtime, target_asar=None: (_ for _ in ()).throw(ValueError('fixture sync rejected')); "
                  "runpy.run_path({!r}, run_name='__main__')"
                  ).format(str(PLUGIN), str(PLUGIN / "hooks" / "session-start.py"))
        environment = dict(os.environ)
        environment.pop("ZCODE_SESSION_ID")
        # hook 入口把 stdout 钉成 UTF-8；父进程按 UTF-8 解码（text=True 走本进程启动时的区域
        # 编码，默认中文 Windows 上是 GBK——子进程 env 里的 PYTHONUTF8 救不了读线程）。
        process = subprocess.run([sys.executable, "-B", "-c", script], input='{"source": "startup"}',
                                 capture_output=True, encoding="utf-8",
                                 env=environment, cwd=str(self.home), timeout=10)
        self.assertEqual(process.returncode, 0, process.stderr)
        output = json.loads(process.stdout)
        self.assertEqual(process.stdout, json.dumps(output, ensure_ascii=False) + "\n")
        self.assertIn("fixture sync rejected", self.context(output))
        self.assertTrue(output["suppressOutput"])
        self.assertNotIn("decision", output)
        record = json.loads((self.runtime / "plugin-session-start.json").read_text(encoding="utf-8"))
        self.assertEqual(record["result"], output)
        self.assertEqual(record["source"], "startup")
        self.assertEqual(record["sessionId"], "")
        self.assertEqual(list(self.home.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
