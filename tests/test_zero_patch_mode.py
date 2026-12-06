# -*- coding: utf-8 -*-
"""Zero-Patch 纯原生降级模式（specs/zero-patch-mode.md）：SessionStart 一次性运行模式说明、体检的
「原生链路」一组检查与 [INFO] 运行模式结论行、无运行目录配置时 usage_mcp.py 的 stdio 契约。
HOME、运行目录、归档与宿主存储全部是临时夹具，不读真机安装、不写用户目录。"""
import contextlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from tests.helpers.py_test_support import load_module, make_asar

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "plugins" / "zcode-token-usage-statusbar"
HOOK = PLUGIN / "hooks" / "session-start.py"
NOTICE = "Zero-Patch 纯原生模式"
INFO_LINE = "  [INFO] 运行模式：Zero-Patch 纯原生模式（原生扩展 / CLI / MCP 就绪）"
# 原生链路的全部文件：上下文扩展（manifest 声明 + 入口 + 四个视图页面，含市场行情与会话资源中心）、MCP、三份命令
NATIVE_FILES = (".zcode-plugin/plugin.json", ".claude-plugin/plugin.json", ".mcp.json", "extension-main.cjs",
                "extension-view-insights.js", "extension-view-context.js", "extension-view-market.js",
                "extension-view-assets.js", "usage_mcp.py",
                "commands/usage.md", "commands/context.md", "commands/zusage-doctor.md")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0

INSTALLER = load_module("zero_patch_overlay_install", PLUGIN / "overlay_install.py")
PLUGIN_ASAR = load_module("zero_patch_patch_install", PLUGIN / "patch_install.py")


def windows_env(**extra):
    """隔离环境：HOME / USERPROFILE 指向临时目录，不带宿主与插件的接缝变量。"""
    environment = {"HOME": str(extra.pop("home")), "USERPROFILE": None, "PYTHONDONTWRITEBYTECODE": "1",
                   "PYTHONUTF8": "1", "PATH": os.environ.get("PATH", "")}
    environment["USERPROFILE"] = environment["HOME"]
    for name in ("SystemRoot", "TEMP", "TMP"):
        if os.name == "nt" and name in os.environ:
            environment[name] = os.environ[name]
    environment.update(extra)
    return environment


def copy_native_plugin(root):
    """只带原生链路文件的插件副本（没有运行目录那一套文件）。"""
    for name in NATIVE_FILES:
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(PLUGIN / name, target)
    return root


class IsolatedTestCase(unittest.TestCase):
    def patch(self, patcher):
        result = patcher.start()
        self.addCleanup(patcher.stop)
        return result


class ZeroPatchHintTests(IsolatedTestCase):
    """SessionStart 一次性运行模式说明（specs/zero-patch-mode.md §4）。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="zusage-zero-patch-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.runtime = self.root / "runtime"      # 没有注入链：不带 config.json / inject-main.cjs
        self.asar = self.root / "client" / "resources" / "app.asar"
        self.home.mkdir()
        self.runtime.mkdir()
        self.asar.parent.mkdir(parents=True)
        self.patch(mock.patch.dict(os.environ, windows_env(
            home=self.home, ZUSAGE_PLUGIN_RUNTIME=str(self.runtime), ZUSAGE_PLUGIN_ASAR=str(self.asar),
            ZCODE_SESSION_ID="sess_zero_patch"), clear=True))
        self.patch(mock.patch.object(sys, "path", list(sys.path)))
        self.installer = load_module("zero_patch_installer", PLUGIN / "overlay_install.py")
        self.notice = load_module("zero_patch_restart_notice", PLUGIN / "restart_notice.py")
        self.pi = load_module("zero_patch_patch_install", PLUGIN / "patch_install.py")
        self.hook = load_module("zero_patch_session_start", HOOK)
        self.updater = mock.Mock(spec=["start_auto_update"])
        self.rate = mock.Mock(spec=["write_session_state"])
        self.patch(mock.patch.dict(sys.modules, {"overlay_install": self.installer, "restart_notice": self.notice,
                                                 "plugin_auto_update": self.updater, "token_rate": self.rate}))
        self.patch(mock.patch.object(self.installer, "load_patch_install", return_value=self.pi))
        self.sync = self.patch(mock.patch.object(self.installer, "sync_runtime", return_value={"changed": []}))
        self.install = self.patch(mock.patch.object(self.pi, "install", return_value=False))
        self.patch(mock.patch.object(self.pi, "supplement_patches", return_value={
            "archive": {"status": "present"}, "relay": {"status": "present"}, "bridge": {"status": "present"}}))
        self.pi.set_runtime(self.runtime)
        self.pi.set_target(self.asar)
        self.optout = self.runtime / ".plugin-overlay-optout"
        self.nudge = self.runtime / ".plugin-overlay-nudge"
        self.make_asar()

    def make_asar(self, injected=False):
        entry = b"official;" + (self.pi.INJECT_LINE.encode("utf-8") if injected else b"")
        make_asar(self.asar, entry=entry)

    def invoke(self, record_expected=True):
        """跑一次 hook 入口（真入口函数，不是 run_hook 替身）；返回 (输出, stderr)。"""
        stdout, stderr = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "stdin", io.StringIO('{"source": "startup"}')), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            self.hook.main()
        output = json.loads(stdout.getvalue())
        self.assertEqual(stdout.getvalue(), json.dumps(output, ensure_ascii=False) + "\n", "stdout 只有 hook 协议 JSON")
        self.assertIsNot(output.get("continue"), False)
        self.assertNotEqual(output.get("decision"), "block")
        self.assertEqual(list(self.home.iterdir()), [], "不往家目录写东西")
        if record_expected:   # 其它宿主在写诊断记录之前就已静默返回
            record = self.runtime / "plugin-session-start.json"
            self.assertEqual(json.loads(record.read_text(encoding="utf-8"))["result"], output)
        return output, stderr.getvalue()

    def assert_hint(self, output, errors):
        self.assertTrue(output["suppressOutput"])
        specific = output["hookSpecificOutput"]
        self.assertEqual(specific["hookEventName"], "SessionStart")
        self.assertIn(output["systemMessage"], specific["additionalContext"])
        self.assertNotIn("additionalContext", output, "同一条说明不走两个有效通道")
        self.assertEqual(output["systemMessage"], self.installer.ZERO_PATCH_NOTICE)
        for guidance in ("/install-overlay", "/uninstall-overlay", "重试", "重新开启", "重新安装", "sudo"):
            self.assertNotIn(guidance, output["systemMessage"], "中性说明不含安装指引")
        for available in ("原生扩展", "/usage", "/context", "token_usage"):
            self.assertIn(available, output["systemMessage"])
        self.assertNotIn(NOTICE, errors, "提示只走 additionalContext，不夹进 stderr")
        self.assertIs(self.installer.LAST_DIAG["zeroPatch"], True)
        self.assertEqual(self.nudge.read_text(encoding="utf-8"), self.installer._plugin_version(),
                         "marker 记下已提示过的插件版本")

    def assert_silent(self, output, errors):
        self.assertEqual(output, {"suppressOutput": True})
        self.assertNotIn(NOTICE, errors)

    def test_optout_announces_zero_patch_once_per_plugin_version(self):
        self.optout.write_text("1", encoding="utf-8")
        before = self.asar.read_bytes()
        hinted = 0
        for session in range(1, 11):
            output, errors = self.invoke()
            hinted += NOTICE in json.dumps(output, ensure_ascii=False)
            if session == 1:
                self.assert_hint(output, errors)
            else:
                self.assert_silent(output, errors)
        self.assertEqual(hinted, 1, "连续 10 次会话启动只有第一次带提示")
        self.assertEqual(self.asar.read_bytes(), before, "不碰客户端归档")
        self.install.assert_not_called()
        self.assertEqual(self.optout.read_text(encoding="utf-8"), "1", "豁免标记原样保留")

    def test_new_plugin_version_or_legacy_marker_announces_again(self):
        self.optout.write_text("1", encoding="utf-8")
        # 旧版留下的 marker（内容恒为 1）不等于任何版本号：算没提示过，提示一次后改写成版本
        self.nudge.write_text("1", encoding="utf-8")
        self.assert_hint(*self.invoke())
        self.assert_silent(*self.invoke())
        for stale in ("0.0.1", "", "  \n"):
            with self.subTest(marker=stale):
                self.nudge.write_text(stale, encoding="utf-8")
                self.assert_hint(*self.invoke())
                self.assert_silent(*self.invoke())

    def test_unwritable_marker_or_unknown_version_stays_silent(self):
        self.optout.write_text("1", encoding="utf-8")
        with mock.patch.object(self.installer, "write_marker", return_value=False):
            self.assert_silent(*self.invoke())
        self.assertFalse(self.nudge.exists(), "记不了账就不提示：不留半截 marker")
        with mock.patch.object(self.installer, "_plugin_version", return_value=""):
            self.assert_silent(*self.invoke())
        self.assertFalse(self.nudge.exists())
        # marker 的位置被目录占着：读写都失败，同样静默
        self.nudge.mkdir()
        self.assert_silent(*self.invoke())

    def test_no_hint_until_the_native_chain_is_ready(self):
        self.optout.write_text("1", encoding="utf-8")
        for missing in NATIVE_FILES[2:] + ("extension",):
            with self.subTest(missing=missing):
                root = copy_native_plugin(self.root / ("copy-" + missing.replace("/", "-")))
                if missing == "extension":   # manifest 不再声明扩展
                    manifest = root / ".zcode-plugin" / "plugin.json"
                    body = json.loads(manifest.read_text(encoding="utf-8"))
                    del body["extension"]
                    manifest.write_text(json.dumps(body), encoding="utf-8")
                    (root / ".claude-plugin" / "plugin.json").write_text("{}", encoding="utf-8")
                else:
                    (root / missing).unlink()
                with mock.patch.object(self.installer, "PLUGIN_ROOT", root):
                    self.assert_silent(*self.invoke())
                self.assertFalse(self.nudge.exists(), "原生链路未就绪：不谎称就绪，也不记账")
        # usage_mcp.py 在位但里面没有声明 token_usage（改坏了的副本）：MCP 那一项不算就绪
        root = copy_native_plugin(self.root / "copy-mcp-without-tool")
        (root / "usage_mcp.py").write_text("# no tool declared here\n", encoding="utf-8")
        with mock.patch.object(self.installer, "PLUGIN_ROOT", root):
            self.assert_silent(*self.invoke())
        self.assertFalse(self.nudge.exists())
        # 对照：缺的是 Claude manifest（宿主只读 ZCode manifest）时原生链路照常就绪，提示照发
        root = copy_native_plugin(self.root / "copy-single-zcode-manifest")
        (root / ".claude-plugin" / "plugin.json").unlink()
        with mock.patch.object(self.installer, "PLUGIN_ROOT", root):
            self.assert_hint(*self.invoke())
        self.nudge.unlink()
        # 反过来只剩 Claude manifest：原生三项都认（native_chain 两份 manifest 都读），但已提示版本无从
        # 记账（_plugin_version 只读 ZCode manifest）——记不了账就不提示
        root = copy_native_plugin(self.root / "copy-single-claude-manifest")
        (root / ".zcode-plugin" / "plugin.json").unlink()
        with mock.patch.object(self.installer, "PLUGIN_ROOT", root):
            self.assertTrue(self.installer._native_ready())
            self.assert_silent(*self.invoke())
        self.assertFalse(self.nudge.exists())
        with mock.patch.object(self.installer, "PLUGIN_ROOT", copy_native_plugin(self.root / "copy-ready")):
            self.assert_hint(*self.invoke())   # 文件齐了就提示：上面每一轮确实只缺那一个文件

    def test_optout_failures_stay_on_stderr_and_never_hint(self):
        self.optout.write_text("1", encoding="utf-8")
        for target in ("sync_runtime", "injected_status", "_host_build"):
            with self.subTest(target=target), mock.patch.object(
                    self.installer, target, side_effect=OSError("fixture opted-out failure")):
                output, errors = self.invoke()
                self.assert_silent(output, errors)
                self.assertIn("fixture opted-out failure", errors)
                self.assertFalse(self.nudge.exists(), "出错的那一轮不提示")
        # hook 入口自己的兜底（run_hook 整体抛错）同样只走 stderr
        with mock.patch.object(self.installer, "run_hook", side_effect=RuntimeError("fixture entry denied")):
            output, errors = self.invoke()
        self.assert_silent(output, errors)
        self.assertIn("fixture entry denied", errors)
        self.assertFalse(self.nudge.exists())
        self.assertEqual(list(self.runtime.glob("config.json")), [], "optout 不写 config.json")

    def test_other_host_agent_stays_silent(self):
        self.optout.write_text("1", encoding="utf-8")
        other = types.SimpleNamespace(AGENT_ZCODE="zcode", detect_agent=lambda: "workbuddy")
        with mock.patch.dict(sys.modules, {"zusage": other}):
            self.assert_silent(*self.invoke(record_expected=False))
        self.sync.assert_not_called()
        self.assertFalse(self.nudge.exists())

    def test_without_a_desktop_client_or_with_injection_in_place_stays_silent(self):
        self.optout.write_text("1", encoding="utf-8")
        # 远端会话 / 没有可定位的桌面客户端：asar 读不出
        self.asar.write_bytes(b"fixture unreadable asar")
        self.assert_silent(*self.invoke())
        self.assertFalse(self.nudge.exists())
        # 注入仍在位：那是状态条模式，不是 Zero-Patch
        self.make_asar(injected=True)
        self.assert_silent(*self.invoke())
        self.assertFalse(self.nudge.exists())

    def test_unwritable_target_without_pending_hints_once_beside_the_retry_notice(self):
        self.install.return_value = False
        with mock.patch.object(self.pi, "pending_tmp", side_effect=Exception("no valid pending package")), \
                mock.patch.object(self.pi, "target_writable", return_value=False):
            output, errors = self.invoke()
            message = output["systemMessage"]
            context = output["hookSpecificOutput"]["additionalContext"]
            self.assertIn("自动安装未完成", message, "故障指引原样保留")
            self.assertIn("/install-overlay", context)
            self.assertIn(NOTICE, message, "明确无法注入：同一条提醒里带一次运行模式说明")
            self.assertIn(NOTICE, context)
            self.assertEqual(self.nudge.read_text(encoding="utf-8"), self.installer._plugin_version())
            second, _ = self.invoke()
            self.assertIn("自动安装未完成", second["systemMessage"])
            self.assertNotIn(NOTICE, second["systemMessage"], "同一个插件版本只带一次")
        self.assertFalse(self.optout.exists(), "这种情况不写豁免标记")

    def test_writable_target_or_staged_install_is_not_zero_patch(self):
        self.install.return_value = False
        # 目标可写的通用失败：可能只是瞬时故障，不是 Zero-Patch
        with mock.patch.object(self.pi, "pending_tmp", side_effect=Exception("no valid pending package")):
            output, _ = self.invoke()
        self.assertIn("自动安装未完成", output["systemMessage"])
        self.assertNotIn(NOTICE, output["systemMessage"])
        self.assertFalse(self.nudge.exists())
        # 待替换包已排定（完全退出后会完成注入）与受保护目录里已排定的包：都不属于 Zero-Patch
        with mock.patch.object(self.pi, "pending_tmp", return_value={"operation": "install"}), \
                mock.patch.object(self.pi, "client_running", return_value=True):
            with mock.patch.object(self.pi, "target_writable", return_value=True):
                output, _ = self.invoke()
            self.assertIn("已排定", output["systemMessage"])
            self.assertNotIn("受保护目录", output["systemMessage"])
            with mock.patch.object(self.pi, "target_writable", return_value=False):
                output, _ = self.invoke()
            self.assertIn("受保护目录", output["systemMessage"])
        self.assertNotIn(NOTICE, output["systemMessage"])
        self.assertFalse(self.nudge.exists())
        # 待替换包有效、客户端没在跑（waiting 判据不成立，落到通用失败分支）、目标写不了：有 pending
        # 就不是 Zero-Patch——它只差一次安装收尾，不是「明确无法注入」
        with mock.patch.object(self.pi, "pending_tmp", return_value={"operation": "install"}), \
                mock.patch.object(self.pi, "pending_operation", return_value="install"), \
                mock.patch.object(self.pi, "client_running", return_value=False), \
                mock.patch.object(self.pi, "target_writable", return_value=False):
            output, _ = self.invoke()
        self.assertIn("自动安装未完成", output["systemMessage"])
        self.assertNotIn(NOTICE, output["systemMessage"])
        self.assertFalse(self.nudge.exists())

    def test_successful_install_clears_the_marker_and_the_next_zero_patch_entry_hints_again(self):
        self.optout.write_text("1", encoding="utf-8")
        self.assert_hint(*self.invoke())
        self.assertTrue(self.nudge.exists())

        def install(before_publish, extra_modify):
            import runtime_lock
            installation = {"asar": str(self.asar), "entryHash": "a" * 64}
            before_publish(installation)
            with runtime_lock.publish_install(self.runtime, installation):
                self.make_asar(injected=True)
            return True
        self.optout.unlink()
        self.install.side_effect = install
        output, _ = self.invoke()
        self.assertEqual(output, {"suppressOutput": True})
        self.assertFalse(self.nudge.exists(), "安装成功后 clear_markers 仍清除它")

        self.install.side_effect = None
        self.optout.write_text("1", encoding="utf-8")
        self.make_asar(injected=False)
        self.assert_hint(*self.invoke())   # 之后再次进入 Zero-Patch 会再提示一次

    def test_real_hook_process_hints_once_and_exits_zero(self):
        """真子进程走一遍入口（含解释器版本门与 UTF-8 输出钉子）：首会话一行 JSON 带提示，退出码 0；
        第二个会话静默。更新器与运行目录同步换成空操作——这里只验证提示链，不拉更新器。"""
        self.optout.write_text("1", encoding="utf-8")
        script = ("import runpy, sys, types; sys.path.insert(0, " + repr(str(PLUGIN)) + "); import overlay_install; "
                  "overlay_install.sync_runtime = lambda runtime, target_asar=None: dict(changed=[]); "
                  "updater = types.ModuleType('plugin_auto_update'); "
                  "updater.start_auto_update = lambda *args, **kwargs: None; "
                  "sys.modules['plugin_auto_update'] = updater; "
                  "runpy.run_path(" + repr(str(HOOK)) + ", run_name='__main__')")
        environment = dict(os.environ)
        environment.pop("ZCODE_SESSION_ID", None)   # 速率状态文件不在本用例范围：不带会话 id
        outputs = []
        for _ in range(2):
            process = subprocess.run([sys.executable, "-B", "-c", script], input='{"source": "startup"}',
                                     capture_output=True, encoding="utf-8", env=environment,
                                     cwd=str(self.home), timeout=60, creationflags=NO_WINDOW)
            self.assertEqual(process.returncode, 0, process.stdout + process.stderr)
            self.assertNotIn("\r", process.stdout)
            output = json.loads(process.stdout)
            self.assertEqual(process.stdout, json.dumps(output, ensure_ascii=False) + "\n")
            self.assertNotIn(NOTICE, process.stderr)
            outputs.append(output)
        self.assertIn(NOTICE, json.dumps(outputs[0], ensure_ascii=False))
        self.assertEqual(outputs[1], {"suppressOutput": True})
        self.assertEqual(self.nudge.read_text(encoding="utf-8"), self.installer._plugin_version())
        self.assertEqual(list(self.home.iterdir()), [])


class ZeroPatchDoctorTests(IsolatedTestCase):
    """/zusage-doctor 的「原生链路」一组检查与 [INFO] 运行模式结论行（specs/zero-patch-mode.md §5）。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="zusage-zero-doctor-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.runtime = self.home / ".zcode" / "zcode-token-usage-statusbar"
        self.runtime.mkdir(parents=True)
        self.storage = self.root / "storage" / "cli" / "plugins"
        self.storage.mkdir(parents=True)
        self.config = self.root / "host" / "config.json"
        self.config.parent.mkdir()
        self.config.write_text(json.dumps({"plugins": {"enabledPlugins": {INSTALLER.PLUGIN_ID: True}}}),
                               encoding="utf-8")
        self.asar = self.root / "client" / "app.asar"
        self.patch(mock.patch.dict(os.environ, {
            "HOME": str(self.home), "USERPROFILE": str(self.home),
            "ZCODE_STORAGE_DIR": str(self.storage.parents[1]), "ZUSAGE_PLUGIN_HOST_CONFIG": str(self.config),
            "ZUSAGE_PLUGIN_RUNTIME": str(self.runtime), "ZUSAGE_PLUGIN_ASAR": str(self.asar),
            "ZCODE_ASAR": "", "ZUSAGE_NO_MONITOR": "1"}))
        self.patch(mock.patch.object(PLUGIN_ASAR, "client_running", return_value=False))
        bridge = mock.Mock()
        bridge._inspect_deploy.return_value = ("result", {"status": "present", "detail": "deployed"})
        self.patch(mock.patch.dict(sys.modules, {"patch_install": PLUGIN_ASAR, "renderer_bridge": bridge}))
        # 宿主登记正常（正式渠道）、运行目录已同步：报告里剩下的问题只来自归档与豁免标记
        (self.storage / "installed_plugins.json").write_text(json.dumps({"version": 1, "plugins": [
            {"id": INSTALLER.PLUGIN_ID, "name": "zcode-token-usage-statusbar",
             "marketplace": INSTALLER.MARKETPLACE_ID, "scope": "user",
             "version": INSTALLER._plugin_version(), "installPath": str(PLUGIN)}]}), encoding="utf-8")
        (self.storage / "known_marketplaces.json").write_text(json.dumps({"version": 1, "marketplaces": [
            {"id": INSTALLER.MARKETPLACE_ID, "source": {"source": "git", "ref": "plugin-releases",
                                                        "url": "https://github.com/ByteRax/x.git"}}]}),
            encoding="utf-8")
        for name in INSTALLER.RUNTIME_FILES:
            shutil.copyfile(PLUGIN / name, self.runtime / name)
        (self.runtime / "plugin-runtime.json").write_text(json.dumps(
            {"version": INSTALLER._plugin_version(), "plugin_root": str(PLUGIN)}), encoding="utf-8")
        self.loader_line = (self.runtime / "inject-main.cjs").as_uri()
        self.injected_entry = (b"console.log('official');\n;import(\"%s\").then(() => null, "
                               b"(e) => console.error(\"[zusage] load failed\", e));" % self.loader_line.encode())
        self.host_package = json.dumps({"name": "@zcode/desktop", "version": "3.19.0",
                                        "type": "module"}).encode()
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    def snapshot(self):
        """runtime / 归档目录 / 宿主存储 / 宿主配置下全部文件的名字与字节。"""
        return {name: {str(path.relative_to(base)): path.read_bytes()
                       for path in sorted(base.rglob("*")) if path.is_file()}
                for name, base in (("runtime", self.runtime), ("asar", self.root / "client"),
                                   ("storage", self.storage), ("host", self.config.parent))}

    def write_archive(self, injected):
        files = {"out/main/index.js": self.injected_entry if injected else b"console.log('official');",
                 "package.json": self.host_package}
        self.asar.parent.mkdir(parents=True, exist_ok=True)
        make_asar(self.asar, files=files)

    def run_doctor(self):
        runtime, pi = INSTALLER.resolve_paths()
        self.assertIs(pi, PLUGIN_ASAR)
        return INSTALLER.doctor(runtime, pi)

    @staticmethod
    def info_lines(report):
        return [line for line in report.splitlines() if line.lstrip().startswith("[INFO]")]

    def test_zero_patch_by_optout_with_native_ready_prints_the_info_line(self):
        self.write_archive(injected=False)
        (self.runtime / ".plugin-overlay-optout").write_text("1", encoding="utf-8")
        before = self.snapshot()
        with mock.patch.object(PLUGIN_ASAR, "target_writable", return_value=False):
            report, counts = self.run_doctor()
        after = self.snapshot()
        self.assertEqual(after, before, "体检只读：前后盘面一致")
        self.assertEqual(self.info_lines(report), [INFO_LINE])
        self.assertRegex(report, r"(?m)^原生链路$")
        for item, detail in (("上下文扩展", "入口与 4 个视图文件在位"), ("MCP", "已声明 token_usage"),
                             ("命令", "三份命令文件在位")):
            self.assertRegex(report, r"(?m)^  \[OK\] " + item + r": .*" + detail)
        # [INFO] 是中性行：三类计数就是报告里三类行的条数，汇总行不带它
        self.assertEqual(sorted(counts), ["FAIL", "OK", "WARN"])
        for level in ("OK", "WARN", "FAIL"):
            self.assertEqual(counts[level], sum(1 for line in report.splitlines()
                                                if line.startswith("  [%s] " % level)), level)
        self.assertRegex(report, r"(?m)^体检结果: OK %d / WARN %d / FAIL %d$"
                         % (counts["OK"], counts["WARN"], counts["FAIL"]))
        self.assertNotIn("INFO", report.split("体检结果:")[1].splitlines()[0])
        self.assertNotIn("Zero-Patch", "\n".join(line for line in report.splitlines()
                                                 if re.match(r"^\d+\. ", line.strip())), "不进建议动作")

    def test_unwritable_target_without_optout_prints_the_info_line(self):
        self.write_archive(injected=False)
        with mock.patch.object(PLUGIN_ASAR, "target_writable", return_value=False):
            report, _ = self.run_doctor()
        self.assertEqual(self.info_lines(report), [INFO_LINE])

    def test_optout_report_does_not_promise_auto_install(self):
        """豁免下注入行的建议动作不写「新建或恢复会话也会自动安装」，只给手动入口；无豁免时说法不变。"""
        self.write_archive(injected=False)
        optout = self.runtime / ".plugin-overlay-optout"
        optout.write_text("1", encoding="utf-8")
        with mock.patch.object(PLUGIN_ASAR, "target_writable", return_value=False):
            exempt_report, _ = self.run_doctor()
        optout.unlink()
        with mock.patch.object(PLUGIN_ASAR, "target_writable", return_value=False):
            plain_report, _ = self.run_doctor()
        self.assertRegex(exempt_report, r"(?m)^  \[FAIL\] 状态条注入: 未注入（已豁免自动安装）$")
        exempt_actions = "\n".join(line.strip() for line in exempt_report.splitlines()
                                  if re.match(r"^\d+\. ", line.strip()))
        self.assertNotIn("自动安装", exempt_actions)
        self.assertIn("需要状态条时运行 /install-overlay", exempt_actions)
        self.assertRegex(plain_report, r"(?m)^  \[FAIL\] 状态条注入: 未注入$")
        self.assertIn("新建或恢复会话也会自动安装", "\n".join(
            line.strip() for line in plain_report.splitlines() if re.match(r"^\d+\. ", line.strip())))

    def test_info_line_is_withheld_outside_zero_patch(self):
        self.write_archive(injected=True)
        self.assertEqual(self.info_lines(self.run_doctor()[0]), [], "注入在位：状态条模式")
        (self.runtime / ".plugin-overlay-optout").write_text("1", encoding="utf-8")
        self.assertEqual(self.info_lines(self.run_doctor()[0]), [], "豁免标记在、注入仍在位：同样是状态条模式")
        (self.runtime / ".plugin-overlay-optout").unlink()
        self.write_archive(injected=False)
        self.assertEqual(self.info_lines(self.run_doctor()[0]), [], "未注入但目标可写：自动安装会完成")
        with mock.patch.object(PLUGIN_ASAR, "target_writable", return_value=False), \
                mock.patch.object(PLUGIN_ASAR, "pending_operation", return_value="install"):
            self.assertEqual(self.info_lines(self.run_doctor()[0]), [], "待替换安装包在等客户端退出：pending 不属于本模式")
        self.asar.unlink()
        with mock.patch.dict(os.environ), mock.patch.object(INSTALLER, "asar_candidates", return_value=[]):
            os.environ.pop("ZUSAGE_PLUGIN_ASAR", None)
            self.assertEqual(self.info_lines(self.run_doctor()[0]), [], "找不到归档：判不了运行模式")

    def test_info_line_needs_the_whole_native_chain(self):
        self.write_archive(injected=False)
        (self.runtime / ".plugin-overlay-optout").write_text("1", encoding="utf-8")
        for missing in NATIVE_FILES[2:]:   # 两份 manifest 轮流作废时自然带出「没声明」的结论，单列在后
            with self.subTest(missing=missing):
                broken = copy_native_plugin(self.root / ("broken-" + missing.replace("/", "-")))
                (broken / missing).unlink()
                with mock.patch.object(INSTALLER, "PLUGIN_ROOT", broken):
                    report, _ = self.run_doctor()
                self.assertEqual(self.info_lines(report), [], "原生链路未就绪：不给结论行")
                self.assertRegex(report, r"(?m)^  \[WARN\] (上下文扩展|MCP|命令): .*(缺失|没有)")
        for broken_manifest in ("{broken", "{}"):
            with self.subTest(manifest=broken_manifest):
                broken = copy_native_plugin(self.root / ("broken-manifest-" + str(len(broken_manifest))))
                (broken / ".zcode-plugin" / "plugin.json").write_text(broken_manifest, encoding="utf-8")
                (broken / ".claude-plugin" / "plugin.json").write_text(broken_manifest, encoding="utf-8")
                (broken / ".mcp.json").write_text(broken_manifest, encoding="utf-8")
                with mock.patch.object(INSTALLER, "PLUGIN_ROOT", broken):
                    report, _ = self.run_doctor()
                self.assertEqual(self.info_lines(report), [])
                self.assertRegex(report, r"(?m)^  \[WARN\] 上下文扩展: ")
                self.assertRegex(report, r"(?m)^  \[WARN\] MCP: ")
                self.assertRegex(report, r"(?m)^  \[OK\] 命令: 三份命令文件在位", "命令文件不看 manifest")
        # usage_mcp.py 在位但没有声明 token_usage：同样按 MCP 未就绪报 WARN
        root = copy_native_plugin(self.root / "broken-mcp-tool-name")
        (root / "usage_mcp.py").write_text("# no tool declared here\n", encoding="utf-8")
        with mock.patch.object(INSTALLER, "PLUGIN_ROOT", root):
            report, _ = self.run_doctor()
        self.assertEqual(self.info_lines(report), [])
        self.assertRegex(report, r"(?m)^  \[WARN\] MCP: usage_mcp\.py 缺失，或其中没有声明 token_usage 工具")
        self.assertRegex(report, r"(?m)^  \[OK\] 上下文扩展: manifest 已声明")
        # 原生链路缺文件时的 WARN 带修法。宿主登记看的不是 PLUGIN_ROOT（记录里的 installPath 仍指真实
        # 副本），所以「插件没有装上」这条建议在完整副本的报告里不出现，只会由原生链路那一行带出。
        def actions_of(report):
            return [re.sub(r"^\d+\. ", "", line.strip()) for line in report.splitlines()
                    if re.match(r"^\d+\. ", line.strip())]
        with mock.patch.object(INSTALLER, "PLUGIN_ROOT", copy_native_plugin(self.root / "intact-copy")):
            report, _ = self.run_doctor()
        self.assertEqual(self.info_lines(report), [INFO_LINE])
        intact = actions_of(report)
        self.assertFalse(any("插件没有装上" in text for text in intact), intact)
        broken = copy_native_plugin(self.root / "broken-usage-mcp")
        (broken / "usage_mcp.py").unlink()
        with mock.patch.object(INSTALLER, "PLUGIN_ROOT", broken):
            report, counts = self.run_doctor()
        self.assertEqual(self.info_lines(report), [])
        self.assertRegex(report, r"(?m)^  \[WARN\] MCP: usage_mcp\.py 缺失")
        actions = actions_of(report)
        self.assertTrue(actions[0].startswith("插件没有装上"), actions)
        self.assertEqual(sum("插件没有装上" in text for text in actions), 1, "同一条建议动作去重")
        self.assertEqual(actions[1:], intact, "除新增的那一条外，其余建议动作与完整副本一致")
        self.assertEqual(sorted(counts), ["FAIL", "OK", "WARN"])

    def test_session_record_with_the_neutral_notice_is_not_a_fault(self):
        self.write_archive(injected=True)
        neutral = {"suppressOutput": True, "systemMessage": INSTALLER.ZERO_PATCH_NOTICE,
                   "hookSpecificOutput": {"hookEventName": "SessionStart",
                                          "additionalContext": INSTALLER.ZERO_PATCH_CONTEXT}}
        (self.runtime / "plugin-session-start.json").write_text(
            json.dumps({"time": 1700000000, "source": "startup", "result": neutral}), encoding="utf-8")
        report, _ = self.run_doctor()
        self.assertRegex(report, r"(?m)^  \[OK\] 会话启动记录: .*带着一次性的 Zero-Patch 纯原生模式运行说明$")
        self.assertNotIn("带着故障提示", report)
        (self.runtime / "plugin-session-start.json").write_text(json.dumps({
            "time": 1700000000, "source": "startup",
            "result": {"systemMessage": "🔴 插件提醒：自动安装未完成\n" + INSTALLER.ZERO_PATCH_NOTICE,
                       "hookSpecificOutput": {"additionalContext": "自动安装未完成"}}}), encoding="utf-8")
        self.assertRegex(self.run_doctor()[0], r"(?m)^  \[WARN\] 会话启动记录: .*带着故障提示")

    def test_native_chain_is_complete_in_the_package(self):
        """三份命令文件与原生扩展、MCP 声明在位；命令文件不依赖运行目录配置（specs §2 第 3 条）。"""
        chain = INSTALLER.native_chain()
        self.assertEqual({key: ok for key, (ok, _detail) in chain.items()},
                         {"extension": True, "mcp": True, "commands": True}, chain)
        self.assertTrue(INSTALLER._native_ready())
        for name in ("usage", "context", "zusage-doctor"):
            text = (PLUGIN / "commands" / (name + ".md")).read_text(encoding="utf-8")
            self.assertNotIn("python_path", text)
            self.assertNotIn("config.json", text, "取数指引不经过运行目录配置")
        usage = (PLUGIN / "commands" / "usage.md").read_text(encoding="utf-8")
        for step in ("zcode-python", "python3", "python", "py -3"):
            self.assertIn(step, usage, "解释器回退链与 hooks 同款")
        servers = json.loads((PLUGIN / ".mcp.json").read_text(encoding="utf-8"))["mcpServers"]
        self.assertEqual(servers["zusage"]["args"], ["${ZCODE_PLUGIN_ROOT}/usage_mcp.py"])
        # 市场行情的第二个 MCP 服务：默认关闭（宿主侧第一道门），与 usage_mcp.py 各自启动各自的脚本
        self.assertIs(servers["market"]["enabled"], False)
        self.assertEqual(servers["market"]["args"], ["${ZCODE_PLUGIN_ROOT}/market_mcp.py"])


class ZeroPatchMcpTests(IsolatedTestCase):
    def test_token_usage_answers_without_any_runtime_config(self):
        """usage_mcp.py 从插件目录独立启动：没有 config.json、运行目录不存在，stdio 帧契约不变。"""
        home = Path(tempfile.mkdtemp(prefix="zusage-zero-mcp-"))
        self.addCleanup(shutil.rmtree, str(home), True)
        plugin = home / "plugin"
        plugin.mkdir()
        for name in ("usage_mcp.py", "zusage.py", "usage_stats.py", "token_pricing.py"):
            shutil.copyfile(PLUGIN / name, plugin / name)
        environment = windows_env(home=home)   # 不继承宿主与插件的接缝变量（ZCODE_ASAR 等）
        frames = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
                "protocolVersion": "2024-11-05", "capabilities": {},
                "clientInfo": {"name": "zero-patch-test", "version": "0"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
             "params": {"name": "token_usage", "arguments": {"scope": "current"}}},
        ]
        process = subprocess.run(
            [sys.executable, "-B", str(plugin / "usage_mcp.py")],
            input="".join(json.dumps(frame, ensure_ascii=False) + "\n" for frame in frames),
            capture_output=True, encoding="utf-8", env=environment, cwd=str(home), timeout=90,
            creationflags=NO_WINDOW)
        self.assertEqual(process.returncode, 0, process.stderr)
        self.assertNotIn("\r", process.stdout, "stdout 不允许 CR（Windows 换行翻译回归）")
        self.assertTrue(process.stdout.endswith("\n"))
        replies = [json.loads(line) for line in process.stdout.splitlines()]
        self.assertEqual([reply["id"] for reply in replies], [1, 2, 3], "三帧请求各一条响应，通知不回帧")
        self.assertEqual(replies[0]["result"]["protocolVersion"], "2024-11-05")
        self.assertEqual(replies[0]["result"]["serverInfo"]["name"], "zcode-token-usage")
        self.assertEqual([tool["name"] for tool in replies[1]["result"]["tools"]], ["token_usage"])
        call = replies[2]["result"]
        self.assertIsInstance(call["content"][0]["text"], str)
        self.assertTrue(call["content"][0]["text"].strip(), "无库也要如实回一段文本，不能回空")
        self.assertEqual(list(plugin.glob("config.json")), [], "启动过程不在脚本目录写 config.json")
        self.assertFalse((home / ".zcode" / "zcode-token-usage-statusbar" / "config.json").exists())
        # 没有 config.json 不是故障：启动自愈静默返回，不往 stderr 写误导性的「revive skipped」
        self.assertNotIn("monitor revive skipped", process.stderr)


if __name__ == "__main__":
    unittest.main()
